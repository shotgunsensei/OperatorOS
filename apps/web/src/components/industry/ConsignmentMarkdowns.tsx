'use client';
import {useEffect,useRef,useState,type FormEvent,type MouseEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import {ConsignmentDueMarkdownBatch} from './ConsignmentDueMarkdownBatch';
import type {AgedMarkdownPin} from './ConsignmentStockReport';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:unknown)=>usd.format(Number(v)/100);
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const tagKey=(value:unknown)=>typeof value==='string'?value.trim().toUpperCase():'';
function calendarDay(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const at=new Date(value+'T00:00:00.000Z');
  return Number.isFinite(at.getTime())&&at.toISOString().slice(0,10)===value;
}
const inputMoney=(value:string)=>{
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value))throw new Error('Use a USD price with at most two decimal places.');
  const [whole,fraction='']=value.split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
};
const planIdPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type ReviewedLine={tag:string;stockId:string;expectedVersion:number;oldCents:number;newCents:number};
function BatchMarkdowns({ops,stock,canEdit,tomorrow,onResult,initialBatch}:{ops:ReturnType<typeof useIndustryRecords>;
  stock:ReturnType<typeof useIndustryRecords>['records'];canEdit:boolean;tomorrow:string;onResult:(message:string)=>void;initialBatch?:AgedMarkdownPin[]}){

  const [pinnedBatch,setPinnedBatch]=useState(initialBatch);
  const [size,setSize]=useState(initialBatch?.length??2),[review,setReview]=useState<{lines:ReviewedLine[];tenantId:string;effectiveOn:string;reference:string;reason:string;policy?:string}|null>(null);
  const [error,setError]=useState(''),[sending,setSending]=useState(false),[policyMode,setPolicyMode]=useState(false);
  const [draft,setDraft]=useState<typeof review>(null);
  const firstTag=useRef<HTMLInputElement>(null);
  const generated=useRef(new Map<number,{id:string;version:number;cents:number}>());
  const [fillNotice,setFillNotice]=useState('');
  useEffect(()=>{if(draft&&!review)firstTag.current?.focus();},[draft,review]);
  const livePinned=!pinnedBatch||pinnedBatch.every(p=>{const matches=ops.records.filter(r=>['stock_item','owned_stock_item'].includes(r.kind)&&tagKey(r.data.sku)===tagKey(p.sku));const item=matches[0];return matches.length===1&&item.kind==='stock_item'&&item.id===p.id&&item.version===p.version&&item.title===p.title&&item.data.sku===p.sku&&item.status==='on_floor';});
  const locked=!canEdit||ops.working||ops.loading||ops.refreshRequired||sending;
  function fillBlankPrices(event:MouseEvent<HTMLButtonElement>){
    const form=event.currentTarget.form;
    if(!form||locked)return;
    const data=new FormData(form),value=String(data.get('discountPercent')??'').trim();
    setError('');setFillNotice('');
    if(!/^(?:[1-9]|[1-9][0-9])$/.test(value)){setError('Enter a whole discount percent from 1 to 99.');return;}
    const percent=Number(value),tags=Array.from({length:size},(_,i)=>tagKey(data.get('tag'+i)));
    let count=0;
    tags.forEach((tag,i)=>{
      const field=form.elements.namedItem('price'+i);
      if(!tag||tags.indexOf(tag)!==tags.lastIndexOf(tag)||!(field instanceof HTMLInputElement)||field.value.trim())return;
      const matches=stock.filter(row=>tagKey(row.data.sku)===tag),item=matches[0];
      if(matches.length!==1||item.status!=='on_floor'||!Number.isSafeInteger(item.version)||item.version<1)return;
      const cents=item.data.askingPriceCents;
      if(typeof cents!=='number'||!Number.isSafeInteger(cents)||cents<=0||cents>99_999_999)return;
      const amount=Math.floor((cents*(100-percent)+50)/100);
      if(amount<1||amount>=cents)return;
      field.value=(amount/100).toFixed(2);
      generated.current.set(i,{id:item.id,version:item.version,cents});
      count++;
    });
    setFillNotice(count?count+' blank draft price'+(count===1?' filled.':'s filled.')+' Review all amounts before scheduling.':
      'No blank prices were filled. Check for exact, distinct on-floor tags and a price above zero.');
  }
  function clearSuggestedPrice(form:HTMLFormElement|null,index:number){
    if(generated.current.delete(index)){
      const field=form?.elements.namedItem('price'+index);
      if(field instanceof HTMLInputElement)field.value='';
    }
    setFillNotice('');
  }
  function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked)return;
    if(!livePinned){setError('Original aged cohort changed. Start a fresh stock report review.');return;}
    const f=new FormData(event.currentTarget);
    setError('');onResult('');
    try{
      const refs=new Set<string>();
      let policy:string|undefined,percent=0,minimum=0;
      if(policyMode){
        const reference=String(f.get('policyReference')??'').trim().toUpperCase(),version=String(f.get('policyVersion')??'').trim(),discount=String(f.get('policyPercent')??'').trim();
        minimum=inputMoney(String(f.get('policyMinimum')??'').trim());percent=Number(discount);
        if(!/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(reference)||!/^\d{1,10}$/.test(version)||Number(version)<1||Number(version)>2147483647||!/^([1-9]|[1-9][0-9])$/.test(discount)||minimum<1||minimum>99_999_999)throw new Error('Enter a valid policy reference, revision, percentage and positive minimum price.');
        policy=JSON.stringify({reference,version:Number(version),percent,minimumCents:minimum});
      }
      let tenantId='';
      const lines=Array.from({length:size},(_,i)=>{
        const tag=String(f.get('tag'+i)??'').trim().toUpperCase();
        const matches=stock.filter(row=>typeof row.data.sku==='string'&&row.data.sku.trim().toUpperCase()===tag);
        const item=matches[0];
        if(!tag||matches.length!==1||item.status!=='on_floor'||refs.has(item.id)||pinnedBatch&&(pinnedBatch[i]?.id!==item.id||pinnedBatch[i]?.version!==item.version||pinnedBatch[i]?.sku!==item.data.sku))
          throw new Error('Choose distinct exact on-floor tags. Unknown, held, sold or ambiguous tags cannot be reviewed.');
        if(!item.tenantId||(tenantId&&tenantId!==item.tenantId))throw new Error('Choose tags from the same shop.');
        tenantId=item.tenantId;
        refs.add(item.id);
        const oldCents=item.data.askingPriceCents,suggestion=generated.current.get(i);
        if(!policyMode&&suggestion&&(suggestion.id!==item.id||suggestion.version!==item.version||suggestion.cents!==oldCents))
          throw new Error('A draft calculation is out of date. Clear that price and fill it again from current stock.');
        const newCents=policyMode?Math.floor((Number(oldCents)*(100-percent)+50)/100):inputMoney(String(f.get('price'+i)??'').trim());
        if(policyMode&&newCents<minimum)throw new Error('Tag '+tag+' falls below the policy minimum. Remove that tag or review it separately; no plan was saved.');
        if(typeof oldCents!=='number'||!Number.isSafeInteger(oldCents)||oldCents>99_999_999||newCents<1||newCents>=oldCents)
          throw new Error('Each new price must be below the exact listed asking price and above zero.');
        return {tag,stockId:item.id,expectedVersion:item.version,oldCents,newCents};
      });
      const effectiveOn=String(f.get('effectiveOn')??'');
      if(!/^20\d\d-\d\d-\d\d$/.test(effectiveOn)||effectiveOn<tomorrow)throw new Error('Choose a future UTC date.');
      generated.current.clear();setFillNotice('');
      setReview({lines,tenantId,effectiveOn,reference:String(f.get('reference')??'').trim().toUpperCase(),reason:String(f.get('reason')??'').trim(),policy});
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not verify the selection.');}
  }
  async function seal(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked||!livePinned||!review||new FormData(event.currentTarget).get('reviewed')!=='on')return;
    setSending(true);setError('');
    try{
      const {lines,tenantId,effectiveOn,reference,reason,policy}=review;
      const identity=policy?JSON.parse(policy) as {reference:string;version:number}:undefined;
      const exactLines=JSON.stringify(lines.map(({stockId,expectedVersion,oldCents,newCents})=>({stockId,expectedVersion,oldCents,newCents})));
      await ops.create({kind:'markdown_batch_plan',title:'Scheduled markdown batch',data:{effectiveOn,reference,reason,reviewed:true,lines:exactLines,...(policy?{policy}:{})}},
        saved=>{
          if(!saved||saved.tenantId!==tenantId||saved.kind!=='markdown_batch_plan'||saved.status!=='scheduled'||saved.version!==1||
            !planIdPattern.test(saved.id)||saved.data?.effectiveOn!==effectiveOn||saved.data?.reference!==reference||
            saved.data?.reason!==reason||saved.data?.policy!==policy||saved.data?.policyReference!==identity?.reference||saved.data?.policyVersion!==identity?.version||saved.data?.lines!==exactLines||typeof saved.data?.planIds!=='string')return false;
          try{
            const ids:unknown=JSON.parse(saved.data.planIds);
            return Array.isArray(ids)&&ids.length===lines.length&&new Set(ids).size===ids.length&&
              ids.every(id=>typeof id==='string'&&id!==saved.id&&planIdPattern.test(id));
          }catch{return false;}
        });
      onResult(lines.length+' markdowns scheduled. No prices changed. Reference: '+reference+'.');
      setReview(null);setDraft(null);setPinnedBatch(undefined);setSize(2);setPolicyMode(false);ops.reload();
    }catch(cause){
      setError((cause instanceof Error?cause.message:'Could not verify the request.')+' Reload and verify this batch reference before changing or resubmitting it.');
    }finally{setSending(false);}
  }
  const savedPolicy=draft?.policy?JSON.parse(draft.policy) as {reference:string;version:number;percent:number;minimumCents:number}:undefined;
  const reviewedPolicy=review?.policy?JSON.parse(review.policy) as typeof savedPolicy:undefined;
  return <details style={panel} open={pinnedBatch?true:undefined}>
    <summary>Review multiple markdowns</summary>
    {pinnedBatch&&<p role="status">{pinnedBatch.length} exact aged floor tags carried from the original reviewed stock report. Enter the intended prices or reviewed policy, then schedule explicitly. No current price has changed.</p>}{pinnedBatch&&!livePinned&&<p role="alert">An original aged tag changed. Reopen the stock report before scheduling.</p>}
    <p>Enter or scan 2–8 shop tags and review every price together. Reviewing does not save a plan. Scheduling requires every exact floor version to still match; on the due day, apply an entire still-exact original batch together or review individual history.</p>
    {error&&<p role="alert">{error}</p>}
    {!review?<form onSubmit={preview} style={{display:'grid',gap:space.sm}}>
      <label><input type="checkbox" checked={policyMode} onChange={e=>{setPolicyMode(e.target.checked);generated.current.clear();setFillNotice('');}} disabled={locked}/> Apply a reviewed shop markdown policy</label>
      {policyMode&&<fieldset style={{display:'grid',gap:space.sm,minWidth:0}}><legend>Exact policy revision</legend>
        <label>Policy reference <input name="policyReference" disabled={locked} defaultValue={savedPolicy?.reference} required maxLength={64}/></label>
        <label>Policy revision <input name="policyVersion" disabled={locked} defaultValue={savedPolicy?.version} required inputMode="numeric" maxLength={10}/></label>
        <label>Policy discount (%) <input name="policyPercent" disabled={locked} defaultValue={savedPolicy?.percent} required inputMode="numeric" maxLength={2}/></label>
        <label>Policy minimum price (USD) <input name="policyMinimum" disabled={locked} defaultValue={savedPolicy?(savedPolicy.minimumCents/100).toFixed(2):undefined} required inputMode="decimal" maxLength={9}/></label>
        <p>Only selected items that meet the exact discount and minimum floor are eligible. Remove exceptions and review them separately. The policy revision and exact amounts are retained; no background repricing.</p>
      </fieldset>}
      {Array.from({length:size},(_,i)=><fieldset key={i} style={{display:'grid',gap:space.sm,minWidth:0}}>
        <legend>Selected item {i+1}</legend>
        <label>Shop tag {i+1} <input ref={i===0?firstTag:undefined} defaultValue={draft?.lines[i]?.tag??pinnedBatch?.[i]?.sku} name={'tag'+i} autoComplete="off" maxLength={80} required readOnly={!!pinnedBatch} disabled={locked}
          onChange={event=>clearSuggestedPrice(event.currentTarget.form,i)}/></label>
        {!policyMode&&<label>Batch price {i+1} (USD) <input defaultValue={draft?.lines[i]?(draft.lines[i].newCents/100).toFixed(2):undefined} name={'price'+i} inputMode="decimal" maxLength={9} required disabled={locked}
          onChange={()=>{generated.current.delete(i);setFillNotice('');}}/></label>}
      </fieldset>)}
      {!pinnedBatch&&size<8&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setSize(n=>n+1)}>Add another tag</button>}
      {!pinnedBatch&&size>2&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>{generated.current.delete(size-1);setFillNotice('');setSize(n=>n-1);}}>Remove last tag</button>}
      {!policyMode&&<fieldset style={{display:'grid',gap:space.sm,minWidth:0}}>
        <legend>Draft discounts</legend>
        <label>Discount for blank prices (%) <input name="discountPercent" inputMode="numeric" maxLength={2} disabled={locked}/></label>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={locked} onClick={fillBlankPrices}>Fill blank markdown prices</button>
        <p>Rounds to the nearest cent and keeps prices you already entered. Nothing is saved.</p>
        {fillNotice&&<p role="status">{fillNotice}</p>}
      </fieldset>}
      <label>Batch effective date (UTC) <input type="date" defaultValue={draft?.effectiveOn} name="effectiveOn" min={tomorrow} max="2099-12-31" required disabled={locked}/></label>
      <label>Batch reference <input defaultValue={draft?.reference} name="reference" minLength={3} maxLength={64} pattern="[A-Za-z0-9](?:[A-Za-z0-9_.:]|-){2,63}" autoComplete="off" required disabled={locked}/></label>
      <label>Batch reason <textarea defaultValue={draft?.reason} name="reason" minLength={5} maxLength={180} required disabled={locked}/></label>
      <button style={buttonStyles.secondary} disabled={locked}>Review selected tags</button>
    </form>:<section aria-label="Review exact markdown batch" style={panel}>
      <p>{review.reference} · {review.effectiveOn} UTC · {review.reason}</p>
      {reviewedPolicy&&<p>Policy {reviewedPolicy.reference} revision {reviewedPolicy.version}: {reviewedPolicy.percent}% discount, minimum {money(reviewedPolicy.minimumCents)}. Exceptions excluded from this batch.</p>}
      <ul>{review.lines.map(line=><li key={line.stockId}>{line.tag}: {money(line.oldCents)} → {money(line.newCents)}</li>)}</ul>
      <form onSubmit={seal} style={{display:'grid',gap:space.sm}}>
        <label><input type="checkbox" name="reviewed" required disabled={locked}/> I reviewed all selected tags and amounts.</label>
        <button style={buttonStyles.primary} disabled={locked}>Schedule all reviewed markdowns</button>
      </form>
      {ops.refreshRequired&&<button type="button" style={buttonStyles.secondary} disabled={ops.loading||ops.working} onClick={ops.reload}>Reload current inventory and plans</button>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>{setDraft(review);setReview(null);setError('');}}>Edit reviewed markdowns</button>
      <button type="button" style={buttonStyles.secondary} disabled={sending||ops.working} onClick={()=>{setDraft(null);setReview(null);setError('');}}>Discard reviewed selection</button>
    </section>}
  </details>;
}
export default function ConsignmentMarkdowns({ops,canEdit,canReviewBatch=canEdit,appliedNotice,onAppliedNotice,shelfTagBusy,shelfTagError,onShelfTag,initialFloor,initialBatch}:{ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;canReviewBatch?:boolean;appliedNotice:string;onAppliedNotice:(text:string)=>void;
  initialFloor?:AgedMarkdownPin;initialBatch?:AgedMarkdownPin[];shelfTagBusy?:boolean;shelfTagError?:string;onShelfTag?:(record:ReturnType<typeof useIndustryRecords>['records'][number],application:ReturnType<typeof useIndustryRecords>['records'][number])=>void}){
  const stock=ops.records.filter(row=>row.kind==='stock_item');
  const floor=stock.filter(item=>item.status==='on_floor');
  const [selected,setSelected]=useState(initialFloor?.id??'');
  const [pinned,setPinned]=useState(initialFloor);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(initialFloor)heading.current?.focus();},[initialFloor]);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [tagFilter,setTagFilter]=useState(''),[historyStatus,setHistoryStatus]=useState('all');
  const tagInput=useRef<HTMLInputElement>(null);
  const item=floor.find(row=>row.id===selected&&(!pinned||row.version===pinned.version&&row.data.sku===pinned.sku&&row.title===pinned.title));
  const plans=ops.records.filter(row=>row.kind==='markdown_plan');
  const events=ops.records.filter(row=>row.kind==='markdown_application');
  const withdrawals=ops.records.filter(row=>row.kind==='markdown_withdrawal');
  const closedPlans=new Set([...events,...withdrawals].map(row=>row.data.planId));
  const openPlans=plans.filter(plan=>plan.status==='scheduled'&&!closedPlans.has(plan.id));
  function activeFloorPlans(stockId:string,version:number,price:unknown){
    return openPlans.filter(plan=>plan.data.stockId===stockId&&plan.data.expectedVersion===version&&plan.data.oldCents===price);
  }
  const blockers=item?activeFloorPlans(item.id,item.version,item.data.askingPriceCents):[];
  const today=new Date().toISOString().slice(0,10);
  const tomorrow=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
  const history=plans.map(plan=>{
    const applied=events.find(event=>event.tenantId===plan.tenantId&&event.data.planId===plan.id);
    const withdrawn=withdrawals.find(event=>event.tenantId===plan.tenantId&&event.data.planId===plan.id);
    const matches=stock.filter(row=>row.tenantId===plan.tenantId&&row.id===plan.data.stockId);
    const current=matches.length===1?matches[0]:undefined;
    const stale=current?.status!=='on_floor'||current.version!==plan.data.expectedVersion||
      current.data.askingPriceCents!==plan.data.oldCents||current.data.sku!==plan.data.sku;
    const date=plan.data.effectiveOn,validDate=calendarDay(date),due=validDate&&date<=today;
    const overlap=current&&activeFloorPlans(current.id,current.version,current.data.askingPriceCents)
      .some(other=>other.id!==plan.id&&other.tenantId===plan.tenantId);
    return {plan,applied,withdrawn,current,stale,validDate,due,overlap,
      ready:plan.status==='scheduled'&&!applied&&!withdrawn&&!stale&&!overlap&&due};
  });
  const shown=history.filter(({plan,ready})=>(!tagFilter||tagKey(plan.data.sku)===tagFilter)&&(historyStatus!=='due'||ready));
  async function schedule(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    if(!item||blockers.length)return;
    const form=event.currentTarget, data=new FormData(form);
    try{
      const newCents=inputMoney(String(data.get('price')??'').trim()),oldCents=Number(item.data.askingPriceCents);
      if(newCents<1||newCents>=oldCents)throw new Error('Choose a positive price below the current asking price.');
      await ops.create({kind:'markdown_plan',title:'Scheduled markdown',data:{
        stockId:item.id,expectedVersion:item.version,oldCents,newCents,effectiveOn:String(data.get('due')??''),
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
      form.reset();setPinned(undefined);setSelected('');setNotice('Markdown scheduled. No stock price changed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown plan.');}
  }
  async function apply(event:FormEvent<HTMLFormElement>,planId:string){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    const reviewed=new FormData(event.currentTarget).get('reviewed')==='on';
    const exact=history.find(entry=>entry.plan.id===planId&&entry.ready);
    if(!canEdit||!reviewed||!exact?.current)return;
    const {plan,current}=exact;
    try{
      await ops.create({kind:'markdown_application',title:'Applied markdown',data:{planId,reviewed}},saved=>{
        const {data}=saved;
        return saved.kind==='markdown_application'&&saved.status==='applied'&&saved.tenantId===plan.tenantId&&
          data.planId===plan.id&&data.stockId===current.id&&data.reference===plan.data.reference&&
          data.oldCents===plan.data.oldCents&&data.newCents===plan.data.newCents&&
          data.priorVersion===current.version&&data.newVersion===current.version+1&&
          calendarDay(data.appliedOn)&&calendarDay(plan.data.effectiveOn)&&data.appliedOn>=plan.data.effectiveOn;
      });
      onAppliedNotice('Markdown applied to the current asking price. No payment or previous sale changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown application.');}
  }
  async function withdraw(event:FormEvent<HTMLFormElement>,plan:typeof plans[number]){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    const form=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'markdown_withdrawal',title:'Withdrawn markdown plan',data:{
        planId:plan.id,stockId:String(plan.data.stockId),expectedVersion:Number(plan.data.expectedVersion),
        oldCents:Number(plan.data.oldCents),newCents:Number(plan.data.newCents),effectiveOn:String(plan.data.effectiveOn),
        reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),reviewed:form.get('reviewed')==='on',
      }});
      setNotice('Markdown withdrawn. Stock price and sales history were not changed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown withdrawal.');}
  }
  return <section aria-label="Inventory markdowns" style={panel}>
    <h2 ref={heading} tabIndex={-1}>Inventory markdowns</h2>
    {pinned&&!item&&<p role="alert">This stock changed since the aging review. Select the current item again to continue.</p>}
    <p>Schedule a lower price for a future UTC date. Nothing changes automatically. Apply a due plan only if the original on-floor price and version are still current.</p>
    {(notice||appliedNotice)&&<p role="status">{notice||appliedNotice}</p>}
    {error&&<p role="alert">{error}</p>}
    {shelfTagError&&<p role="alert">{shelfTagError}</p>}
    <form aria-label="Schedule markdown" onSubmit={schedule} style={{display:'grid',gap:space.sm}}>
      <label>On-floor item <select value={pinned&&!item?'':selected} required onChange={event=>{setPinned(undefined);setSelected(event.target.value);}}>
        <option value="">Choose stock</option>
        {floor.map(row=><option key={row.id} value={row.id}>{String(row.data.sku)} · {row.title}</option>)}
      </select></label>
      {item&&<p>Current asking price: {money(item.data.askingPriceCents)}</p>}
      {!!blockers.length&&<p>Current floor price already has {blockers.length===1?'an open markdown':'overlapping open markdowns'}. Review {blockers.map(plan=>String(plan.data.reference)).join(', ')} in Markdown history before scheduling another.</p>}
      <label>New lower price (USD) <input name="price" inputMode="decimal" maxLength={9} required/></label>
      <label>Effective date (UTC) <input name="due" type="date" min={tomorrow} required/></label>
      <label>Markdown reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Why mark this item down? <textarea name="reason" minLength={5} maxLength={180} required/></label>
      <label><input type="checkbox" name="reviewed" required/> I reviewed the original price, new price and effective date.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||!item||blockers.length>0}>Schedule reviewed markdown</button>
    </form>
    {canReviewBatch&&<BatchMarkdowns initialBatch={initialBatch} ops={ops} stock={stock} canEdit={canEdit} tomorrow={tomorrow} onResult={result=>{setNotice('');onAppliedNotice(result);}}/>}
    {canReviewBatch&&<ConsignmentDueMarkdownBatch ops={ops} canEdit={canEdit} onResult={onAppliedNotice}/>}
    <section aria-label="Markdown history">
      <h3>Markdown history</h3>
      {plans.length>0&&<>
        <form onSubmit={event=>{event.preventDefault();setTagFilter(tagKey(new FormData(event.currentTarget).get('exactTag')));}}>
          <label>Exact markdown shop tag <input ref={tagInput} name="exactTag" autoComplete="off" maxLength={80}/></label>{' '}
          <button type="submit" style={buttonStyles.secondary}>Find tag</button>
        </form>
        <label>Markdown history status <select value={historyStatus} onChange={event=>setHistoryStatus(event.target.value)}>
          <option value="all">All loaded markdowns</option>
          <option value="due">Due with current floor evidence</option>
        </select></label>
        {(tagFilter||historyStatus!=='all')&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
          setTagFilter('');setHistoryStatus('all');if(tagInput.current){tagInput.current.value='';tagInput.current.focus();}
        }}>Clear markdown history filters</button>}
        {(tagFilter||historyStatus!=='all')&&<p role="status">{shown.length?`${shown.length} of ${plans.length} loaded markdowns match.`:'No loaded markdowns match these filters.'}</p>}
      </>}
      {!plans.length&&<p>No markdowns are scheduled.</p>}
      {shown.map(({plan,applied,withdrawn,current,stale,validDate,due,overlap})=>{
        return <details key={plan.id} style={panel}>
          <summary>{String(plan.data.reference)} · {String(plan.data.sku)} · {money(plan.data.oldCents)} to {money(plan.data.newCents)}</summary>
          <p>{String(plan.data.stockTitle)} · Effective {String(plan.data.effectiveOn)} UTC</p>
          <p>{String(plan.data.reason)}</p>
          {withdrawn?<p>Withdrawn {String(withdrawn.data.withdrawnOn)} UTC · {String(withdrawn.data.reference)} · {String(withdrawn.data.reason)} · Audit {withdrawn.id}</p>:
            applied?<>
              <p>Applied {String(applied.data.appliedOn)} UTC · Audit {applied.id}</p>
              {onShelfTag&&canEdit&&(current?.status==='on_floor'&&current.version===applied.data.newVersion&&
                current.data.askingPriceCents===applied.data.newCents&&applied.data.stockId===current.id&&current.tenantId===applied.tenantId?
                <button type="button" style={buttonStyles.secondary} disabled={shelfTagBusy||ops.refreshRequired}
                  onClick={()=>onShelfTag(current,applied)}>Download replacement shelf tag</button>:
                <p>The applied price is no longer the exact current floor version. Review Inventory before making a replacement shelf tag.</p>)}
            </>:
            stale?<p>Original floor price or version changed. This plan cannot be applied.</p>:
            overlap?<p>Multiple open markdowns cover this floor price/version. Withdraw overlaps before applying any price.</p>:
            !validDate?<p>The original effective date is invalid. This plan cannot be applied.</p>:
            plan.status!=='scheduled'?<p>This plan is not scheduled. No price action is available.</p>:
            due?<form aria-label={'Apply markdown '+String(plan.data.reference)} onSubmit={event=>void apply(event,plan.id)}>
              <label><input type="checkbox" name="reviewed" required/> Apply the reviewed price to current on-floor stock.</label>{' '}
              <button style={buttonStyles.secondary} disabled={!canEdit}>Apply due markdown</button>
            </form>:<p>Not due yet. No price has changed.</p>}
          {!withdrawn&&!applied&&!stale&&<details style={panel}>
            <summary>Withdraw unapplied markdown</summary>
            <form aria-label={'Withdraw markdown '+String(plan.data.reference)} style={panel} onSubmit={event=>void withdraw(event,plan)}>
              <label>Withdrawal evidence reference <input name="reference" required minLength={3} maxLength={80}/></label>
              <label>Why withdraw this plan? <textarea name="reason" required minLength={8} maxLength={180}/></label>
              <label><input type="checkbox" name="reviewed" required/> I verified the original plan and current asking price. Withdrawal does not change stock price.</label>
              <button style={buttonStyles.secondary} disabled={!canEdit}>Record markdown withdrawal</button>
            </form>
          </details>}
        </details>;
      })}
    </section>
  </section>;
}
