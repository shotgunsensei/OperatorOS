'use client';
import ConsignmentIntakeCsv from './ConsignmentIntakeCsv';
import ConsignmentCameraScan from './ConsignmentCameraScan';
import {useEffect,useRef,useState,useId,type FormEvent} from 'react';
import {getActiveTenantId,industryOperationsApi} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {intakeBatchPreview,similarBatchDraft} from './consignment-intake-price-preview';
import ConsignmentIntakeCustodyLabels from './ConsignmentIntakeCustodyLabels';
import ConsignmentBatchPhotoCoverage from './ConsignmentBatchPhotoCoverage';
import ConsignmentIntakeReceiptDownload from './ConsignmentIntakeReceiptDownload';
import ConsignmentIntakeIssueAgenda from './ConsignmentIntakeIssueAgenda';
import ConsignmentIntakeReview from './ConsignmentIntakeReview';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const conditions={new:'New',excellent:'Excellent',good:'Good',fair:'Fair',needs_review:'Needs review'};
type Draft={title:string;sku:string;price:string;category:string;condition:string};
const blank=():Draft=>({title:'',sku:'',price:'',category:'',condition:'good'});
type Proof={id:string;sku:string;title:string;askingCents:number;condition:keyof typeof conditions;category:string};
function proof(raw:unknown):Proof[]{
  if(typeof raw!=='string')return [];
  try{const rows=JSON.parse(raw);return Array.isArray(rows)&&rows.length<=8?rows:[];}catch{return [];}
}
type Intent={consignorId:string;reference:string;share:number;lines:Omit<Proof,'id'>[];reviewedBasis?:string};
type Preparation={ready:boolean;reviewedBasis:string|null;conflicts:string[];referenceUsed:boolean;ambiguousTerms:boolean;shareMatches:boolean;custodyTerms:{expiresOn:string;minimumNoticeDays:number;donationAllowed:boolean}|null};
function exactReceipt(row:IndustryRecord,tenantId:string,intent:Intent){
  if(!row.id||row.tenantId!==tenantId||row.kind!=='batch_intake'||row.status!=='recorded'||row.version!==1||
    row.data.consignorId!==intent.consignorId||row.data.reference!==intent.reference||row.data.consignorShareBps!==intent.share||
    (intent.reviewedBasis!==undefined&&row.data.reviewedBasis!==intent.reviewedBasis)||row.data.itemCount!==intent.lines.length||typeof row.data.receivedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.data.receivedOn))return false;
  const lines=proof(row.data.receiptRows);
  return lines.length===intent.lines.length&&new Set(lines.map(line=>line?.id)).size===lines.length&&lines.every((line,index)=>
    line&&typeof line.id==='string'&&line.id.length>0&&(['sku','title','askingCents','condition','category'] as const).every(key=>line[key]===intent.lines[index][key]));
}
function definitive(error:unknown){
  const cause=error instanceof Error?error.cause:undefined;
  return !!cause&&typeof cause==='object'&&'status' in cause&&typeof cause.status==='number'&&[400,401,403,404,409,422,429].includes(cause.status);
}
function decimal(raw:string,maximum:number,min:number){
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(raw.trim()))throw new Error('Use decimal amounts with at most two cents places.');
  const [whole,fraction='']=raw.trim().split('.'),n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(n<min||n>maximum)throw new Error('A price or split is outside the supported range.');
  return n;
}
export default function ConsignmentBatchIntake({tenantId,ops,canEdit,notice,onNotice,onOpenMatched,initialConsignorId}:{
  tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;notice:string;onNotice:(text:string)=>void;initialConsignorId?:string;
  onOpenMatched?:(batch:IndustryRecord,review:IndustryRecord,exact:IndustryRecord)=>void;
}){
  const [captureTag,setCaptureTag]=useState(''),[captureNotice,setCaptureNotice]=useState(''),captureInput=useRef<HTMLInputElement>(null),categoryListId=useId();
  const [rows,setRows]=useState<Draft[]>([blank()]),[consignor,setConsignor]=useState(initialConsignorId??''),[error,setError]=useState('');
  const [reference,setReference]=useState(''),[manualShare,setManualShare]=useState(''),[reviewedBasis,setReviewedBasis]=useState('');
  const [preparation,setPreparation]=useState<{basis:string;value:Preparation}|null>(null),[preparing,setPreparing]=useState(false),[preparationAttempted,setPreparationAttempted]=useState(false);
  const prepareReader=useRef<AbortController|null>(null);
  const [uncertain,setUncertain]=useState<Intent|null>(null),[checking,setChecking]=useState(false);
  const skuInputs=useRef<Record<number,HTMLInputElement|null>>({}),titleInputs=useRef<Record<number,HTMLInputElement|null>>({});
  const focusNextSku=useRef<number|null>(null);
  const skus=rows.map(row=>row.sku.trim().toUpperCase());
  const existingTags=ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)).map(r=>String(r.data.sku??'').trim().toUpperCase());
  const knownCategories=Array.from(new Set(ops.records.filter(r=>r.tenantId===tenantId&&r.kind==='stock_item'&&typeof r.data.batchCategory==='string'&&r.data.batchCategory.trim().length>=2&&r.data.batchCategory.length<=32).map(r=>String(r.data.batchCategory)))).sort().slice(0,40);
  const observedConditions=rows.every(r=>Object.hasOwn(conditions,r.condition));
  function capture(raw=captureTag){
    if(!canEdit||uncertain||preparing||ops.refreshRequired||getActiveTenantId()!==tenantId)return;
    const tag=raw.trim().toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(tag)){setCaptureNotice('Use the actual supported physical tag; no item was staged.');return;}
    if(skus.includes(tag)||existingTags.includes(tag)){setCaptureNotice('This scanned tag is already staged or assigned in the loaded shop stock. Recheck the actual tag; nothing was added.');return;}
    const index=rows.findIndex(r=>!r.sku.trim()&&!r.title.trim()&&!r.price.trim()&&!r.category.trim());
    if(index===-1&&rows.length>=8){setCaptureNotice('Eight tags are staged. Finish this original intake review before starting another.');return;}
    // The scanner stages identity only. Physical condition, price and title
    // remain blank until an employee explicitly enters the observed facts.
    setRows(old=>index<0?[...old,{...blank(),sku:tag,condition:''}]:old.map((r,i)=>i===index?{...r,sku:tag,condition:''}:r));setReviewedBasis('');setPreparation(null);setCaptureTag('');
    setCaptureNotice('Staged exact tag '+tag+'. Enter its actual title, condition, category and price before sealing.');captureInput.current?.focus();
  }

  const duplicateAt=(index:number)=>!!skus[index]&&skus.some((sku,i)=>i!==index&&sku===skus[index]);
  useEffect(()=>{if(focusNextSku.current!==null){skuInputs.current[focusNextSku.current]?.focus();focusNextSku.current=null;}},[rows.length]);
  const formRef=useRef<HTMLFormElement>(null),locked=useRef(false),reader=useRef<AbortController|null>(null),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;reader.current?.abort();prepareReader.current?.abort();};},[]);
  const parties=ops.records.filter(item=>item.kind==='consignor'&&item.tenantId===tenantId&&item.status==='active');
  const party=parties.find(row=>row.id===consignor);
  const today=new Date().toISOString().slice(0,10);
  const active=ops.records.filter(item=>item.kind==='consignor_agreement'&&item.tenantId===tenantId&&item.data.consignorId===consignor&&String(item.data.effectiveOn)<=today)
    .sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)))[0];
  let split:unknown=active?.data.consignorShareBps;
  if(!active){try{split=decimal(manualShare,10_000,0);}catch{split=null;}}
  const estimate=party?intakeBatchPreview(rows.map(row=>row.price),split):null;
  const basis=JSON.stringify([tenantId,party?.id,party?.version,reference,active?.id,active?.version,split,rows]);
  const latestBasis=useRef(basis);latestBasis.current=basis;
  const prepared=preparation?.basis===basis?preparation.value:null;
  const reviewed=Boolean(party&&estimate&&observedConditions&&reviewedBasis===basis);
  function addRow(similar:boolean){
    if(!canEdit||uncertain||rows.length>=8)return;
    setReviewedBasis('');focusNextSku.current=rows.length;
    setRows(current=>[...current,similar?{...similarBatchDraft(current[current.length-1]),...(current[current.length-1].condition===''?{condition:''}:{})}:blank()]);
  }
  const receipts=ops.records.filter(item=>item.kind==='batch_intake');
  function update(index:number,key:keyof Draft,value:string){
    setReviewedBasis('');
    setRows(current=>current.map((row,i)=>i===index?{...row,[key]:value}:row));
  }
  function reset(){
    formRef.current?.reset();setCaptureTag('');setCaptureNotice('');setRows([blank()]);setConsignor('');setReference('');setManualShare('');setReviewedBasis('');setPreparation(null);setPreparationAttempted(false);setUncertain(null);
  }
  async function checkReceipt(){
    if(!uncertain||locked.current||!ops.canManage||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController(),intent=uncertain;
    reader.current=controller;locked.current=true;setChecking(true);setError('');
    try{
      const seen=new Set<string>(),matches:IndustryRecord[]=[];
      let next:string|undefined;
      for(let page=0;page<20;page++){
        const result=await industryOperationsApi.list('consignment',tenantId,next,controller.signal);
        if(controller.signal.aborted||getActiveTenantId()!==tenantId||result.capabilities?.manager!==true||
          result.records.some(row=>row.tenantId!==tenantId))throw new Error();
        matches.push(...result.records.filter(row=>row.kind==='batch_intake'&&row.data.reference===intent.reference));
        if(!result.nextCursor){
          if(matches.length!==1||!exactReceipt(matches[0],tenantId,intent))throw new Error();
          reset();onNotice('Original batch receipt verified. No new intake was submitted.');ops.reload();return;
        }
        if(seen.has(result.nextCursor))throw new Error();
        seen.add(result.nextCursor);next=result.nextCursor;
      }
      throw new Error();
    }catch{if(!controller.signal.aborted&&mounted.current)setError('The original receipt could not be verified. Do not receive these tags again until the batch has been checked.');}
    finally{reader.current=null;locked.current=false;if(mounted.current)setChecking(false);}
  }
  async function prepare(){
    if(!canEdit||!ops.canManage||ops.refreshRequired||uncertain||locked.current||prepareReader.current||!party||!estimate||!observedConditions||getActiveTenantId()!==tenantId)return;
    const ctl=new AbortController(),pin=basis;prepareReader.current=ctl;setPreparationAttempted(true);setPreparing(true);setPreparation(null);setReviewedBasis('');setError('');
    try{
      const packed=rows.map((row,i)=>({title:row.title.trim(),sku:skus[i],askingCents:decimal(row.price,99_999_999,1),condition:row.condition,category:row.category.trim()}));
      const currentReference=reference.trim().toUpperCase(),share=Number(split);
      const response=await fetch('/api/modules/consignment/industry-operations/batch-intake-preparation',{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({consignorId:consignor,reference:currentReference,consignorShareBps:share,rowsA:JSON.stringify(packed.slice(0,4)),rowsB:JSON.stringify(packed.slice(4)),verified:true})});
      const value=await response.json();
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId||latestBasis.current!==pin)return;
      if(!response.ok||value.consignorId!==consignor||value.reference!==currentReference||value.split!==share||typeof value.ready!=='boolean'||!Array.isArray(value.conflicts)||value.conflicts.some((sku:unknown)=>typeof sku!=='string'||!skus.includes(sku))||(value.ready&&(!/^[a-f0-9]{64}$/.test(String(value.reviewedBasis))||value.conflicts.length||value.referenceUsed||value.ambiguousTerms||!value.shareMatches)))throw Error('Could not verify the complete current intake draft.');
      setPreparation({basis:pin,value});
    }catch(e){if(!ctl.signal.aborted&&mounted.current&&getActiveTenantId()===tenantId&&latestBasis.current===pin)setError(e instanceof Error?e.message:'Current preparation unavailable.');}
    finally{if(prepareReader.current===ctl){prepareReader.current=null;if(mounted.current)setPreparing(false);}}
  }
  async function receive(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||uncertain||preparing||locked.current||!ops.canManage||ops.refreshRequired||getActiveTenantId()!==tenantId)return;
    if(preparationAttempted&&(!prepared||!prepared.ready)){setError('Recheck the current intake preparation before sealing.');return;}
    if(!reviewed){setError('Review the current tags, prices, consignor and split before sealing this batch.');return;}
    onNotice('');setError('');
    const data=new FormData(event.currentTarget);
    let intent:Intent|undefined;
    locked.current=true;
    try{
      const skus=rows.map(row=>row.sku.trim().toUpperCase());
      if(new Set(skus).size!==skus.length)throw new Error('Every item in this batch needs a distinct SKU.');
      const packed=rows.map((row,i)=>({title:row.title.trim(),sku:skus[i],askingCents:decimal(row.price,99_999_999,1),
        condition:row.condition as keyof typeof conditions,category:row.category.trim()}));
      const reference=String(data.get('reference')??'').trim().toUpperCase();
      const share=active?Number(active.data.consignorShareBps):decimal(String(data.get('share')??''),10_000,0);
      const reviewed={consignorId:consignor,reference,share,lines:packed,...(prepared?.reviewedBasis?{reviewedBasis:prepared.reviewedBasis}:{})};
      intent=reviewed;
      await ops.create({kind:'batch_intake',title:'Reviewed batch intake',data:{
        consignorId:consignor,reference,consignorShareBps:share,
        rowsA:JSON.stringify(packed.slice(0,4)),rowsB:JSON.stringify(packed.slice(4)),verified:data.get('verified')==='on',...(reviewed.reviewedBasis?{reviewedBasis:reviewed.reviewedBasis}:{}),
      }},saved=>exactReceipt(saved,tenantId,reviewed));
      if(!mounted.current||getActiveTenantId()!==tenantId)return;
      reset();onNotice('All batch items received. One intake receipt was sealed; no sales or balances changed.');ops.reload();
    }catch(err){
      if(!mounted.current||getActiveTenantId()!==tenantId)return;
      if(intent&&!definitive(err)){setUncertain(intent);setError('The intake response could not be verified. Check the original receipt before handling these tags again.');}
      else setError(err instanceof Error?err.message:'Could not confirm this batch. Refresh before retrying.');
    }finally{locked.current=false;}
  }
  return <section aria-label="Reviewed batch intake" style={panel}>
    <h2>Reviewed batch intake</h2>
    <p>Receive up to eight tagged items for one consignor. Every SKU must be distinct across the shop. If one line conflicts, nothing is received.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {uncertain&&<button type="button" style={buttonStyles.secondary} disabled={checking} onClick={()=>void checkReceipt()}>
      Check original batch receipt</button>}
    <form ref={formRef} aria-label="Receive a reviewed batch" onSubmit={receive}>
      <fieldset style={panel} aria-label="Reviewed intake fields" disabled={!canEdit||!!uncertain}>
      <label>Batch consignor <select value={consignor} onChange={event=>{setConsignor(event.target.value);setManualShare('');setReviewedBasis('');}} required>
        <option value="">Choose consignor</option>{parties.map(party=><option key={party.id} value={party.id}>{party.title}{parties.filter(other=>other.title===party.title).length>1?' · '+party.id:''}</option>)}
      </select></label>
      <label>Intake receipt reference <input name="reference" value={reference} onChange={e=>{setReference(e.target.value);setReviewedBasis('');}} required minLength={3} maxLength={80}/></label>
      {active?<p>Current written split: {(Number(active.data.consignorShareBps)/100).toFixed(2)}% · Frozen on receipt.</p>:
        <label>Reviewed consignor share (%) <input name="share" value={manualShare} onChange={e=>{setManualShare(e.target.value);setReviewedBasis('');}} inputMode="decimal" maxLength={6} required/></label>}
      <ConsignmentIntakeCsv mode="consigned" tenantId={tenantId} enabled={canEdit&&!uncertain&&ops.canManage} existingTags={ops.records.filter(r=>r.kind==="stock_item"||r.kind==="owned_stock_item").map(r=>String(r.data.sku??""))} hasDraft={rows.some(r=>!!(r.title||r.sku||r.price||r.category||r.condition!=='good'))} onStage={staged=>{setReviewedBasis("");setRows(staged);setError("");}}/>
      <section style={panel} aria-label="Scan receiving tags into one batch"><strong>Capture actual receiving tags first</strong><p>Scan each physical label in succession before entering the remaining item details. Each scan stages only a distinct SKU, never condition, title or an assumed price.</p><label>Scan next receiving tag<input ref={captureInput} value={captureTag} autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={48} onChange={e=>{setCaptureTag(e.target.value);setCaptureNotice('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();capture();}}} style={{minHeight:44,width:'100%',boxSizing:'border-box'}}/></label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!canEdit||preparing||!!uncertain||!captureTag.trim()} onClick={()=>capture()}>Stage scanned receiving tag</button><ConsignmentCameraScan tenantId={tenantId} disabled={!canEdit||preparing||!!uncertain||ops.refreshRequired} onTag={tag=>capture(tag)}/><small>{skus.filter(Boolean).length} / 8 original tags staged. Native intake will recheck all current tag assignments.</small>{captureNotice&&<p role="status">{captureNotice}</p>}</section>
      <datalist id={categoryListId}>{knownCategories.map(c=><option key={c} value={c}/>)}</datalist>
      {rows.map((row,index)=><fieldset key={index} style={panel}>
        <legend>Intake item {index+1}</legend>
        <label>Exact item SKU <input ref={node=>{skuInputs.current[index]=node;}} value={row.sku} onChange={e=>update(index,'sku',e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(row.sku.trim()&&!duplicateAt(index))titleInputs.current[index]?.focus();}}}
          aria-invalid={duplicateAt(index)||undefined} maxLength={48} required/></label>
        {duplicateAt(index)&&<small role="status">Duplicate staged tag. Each item needs its own SKU.</small>}
        <label>Item title <input ref={node=>{titleInputs.current[index]=node;}} value={row.title} onChange={e=>update(index,'title',e.target.value)} minLength={2} maxLength={96} required/></label>
        <label>Asking price (USD) <input value={row.price} onChange={e=>update(index,'price',e.target.value)} inputMode="decimal" maxLength={9} required/></label>
        <label>Condition <select value={row.condition} onChange={e=>update(index,'condition',e.target.value)} required>
          <option value="">Choose observed condition</option>{Object.entries(conditions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label><div aria-label={'Observed condition shortcuts for item '+(index+1)} role="group" style={{display:'flex',gap:4,flexWrap:'wrap'}}>{Object.entries(conditions).map(([key,label])=><button type="button" key={key} aria-pressed={row.condition===key} style={{...(row.condition===key?buttonStyles.primary:buttonStyles.secondary),minHeight:44}} onClick={()=>update(index,'condition',key)}>{label}</button>)}</div>
        <label>Category <input list={categoryListId} value={row.category} onChange={e=>update(index,'category',e.target.value)} minLength={2} maxLength={32} required/></label>
        {rows.length>1&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setReviewedBasis('');setRows(current=>current.filter((_,i)=>i!==index));}}>Remove item {index+1}</button>}
      </fieldset>)}
      <button type="button" style={buttonStyles.secondary} disabled={rows.length>=8||!canEdit} onClick={()=>addRow(false)}>Add another intake item</button>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={rows.length>=8||!canEdit||!rows.at(-1)?.category.trim()}
        onClick={()=>addRow(true)}>Add similar item (category and condition only)</button>
      {estimate&&<section aria-label="Batch asking-price estimate" style={panel}>
        <strong>{rows.length} tags · total asking price {usd.format(estimate.askingCents/100)}</strong>
        <span>Estimated consignor share {usd.format(estimate.sellerCents/100)} · estimated store share {usd.format(estimate.storeCents/100)}</span>
        <small>Assumes each tag sells at its asking price, with per-item rounding. Not a sale or payable.</small>
      </section>}
      {party&&!estimate&&<small>Enter a valid asking price for every item and an exact split to see the batch estimate.</small>}
      <section style={panel} aria-label="Prepare exact intake draft">
        <strong>Check today's actual intake basis before sealing</strong><p>Check all tags across the shop, including retained sold and shop-owned stock, the receipt reference, and current written terms. This does not receive any items.</p>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||!party||!estimate||!observedConditions||preparing||!!uncertain} onClick={()=>void prepare()}>{preparing?'Checking current draft…':'Check tags, reference and current terms'}</button>
        {preparation&&!prepared&&<p role="alert">The original preparation changed. Check the current draft again.</p>}
        {prepared&&<article style={panel}>
          {prepared.ready?<strong>All original tags and reference are available now. Terms are pinned for the native intake.</strong>:<strong role="alert">Resolve these issues before receiving any item.</strong>}
          {prepared.conflicts.length>0&&<p>Already assigned tags: {prepared.conflicts.join(', ')}. Use the correct distinct physical tags.</p>}
          {prepared.referenceUsed&&<p>This intake receipt reference already exists. Open the original receipt or enter the correct new reference.</p>}
          {prepared.ambiguousTerms&&<p>Current written agreement or custody terms are ambiguous. Manager review is required.</p>}
          {!prepared.shareMatches&&<p>The current written split changed. Refresh before receiving.</p>}
          {prepared.custodyTerms?<span>Frozen proposed sale-window end {prepared.custodyTerms.expiresOn} UTC · minimum notice {prepared.custodyTerms.minimumNoticeDays} days · donation {prepared.custodyTerms.donationAllowed?'permitted by written terms only':'not permitted'}</span>:<small>No current written custody terms were selected; no new terms are created here.</small>}
          <small>Availability is not a reservation. The native locked intake rechecks this source before recording.</small>
        </article>}
      </section>
      <label><input name="verified" type="checkbox" checked={reviewed} disabled={!party||!estimate||!observedConditions||preparing||preparationAttempted&&(!prepared||!prepared.ready)} onChange={e=>setReviewedBasis(e.currentTarget.checked?basis:'')} required/> I reviewed the physical items, tags, condition, prices, and consignor. This records intake only.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||!parties.length||!!uncertain||preparing||preparationAttempted&&(!prepared||!prepared.ready)}>Seal reviewed batch intake</button>
      </fieldset>
    </form>
    <ConsignmentIntakeIssueAgenda key={tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit}/>
    <section aria-label="Batch intake receipts" style={panel}>
      <h3>Batch intake receipts</h3>
      {!receipts.length&&<p>No reviewed batches are recorded.</p>}
      {receipts.map(receipt=><details key={receipt.id}>
        <summary>{String(receipt.data.reference)} · {String(receipt.data.itemCount)} received · {String(receipt.data.receivedOn)} UTC</summary>
        <p>Intake receipt {receipt.id}</p>
        <ul>{proof(receipt.data.receiptRows).map(row=><li key={row.id}>
          {row.sku} · {row.title} · {usd.format(row.askingCents/100)} · {conditions[row.condition]} · {row.category}
        </li>)}</ul>
        <ConsignmentIntakeReceiptDownload key={receipt.tenantId+':'+receipt.id+':'+receipt.version} receipt={receipt}/>
        {canEdit&&<ConsignmentBatchPhotoCoverage key={receipt.tenantId+':'+receipt.id+':'+receipt.version} tenantId={tenantId} batch={receipt} records={ops.records} canEdit={!ops.refreshRequired}/>}
        {canEdit&&<ConsignmentIntakeCustodyLabels key={receipt.tenantId+':'+receipt.id+':'+receipt.version} batch={receipt} records={ops.records} canEdit={canEdit&&!ops.refreshRequired}/>}
        {canEdit&&<ConsignmentIntakeReview ops={ops} batch={receipt} canEdit={canEdit} onOpenMatched={onOpenMatched}/>}
      </details>)}
    </section>
  </section>;
}
