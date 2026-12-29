'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentPhysicalHandback from './ConsignmentPhysicalHandback';
import {findHandoffTag} from './consignment-handoff-tag';
import ConsignmentPickupRetrieval,{type RetrievalPartyPin} from './ConsignmentPickupRetrieval';
import ConsignmentPickupWindow from './ConsignmentPickupWindow';
import ConsignmentPickupFollowupBatch from './ConsignmentPickupFollowupBatch';
import ConsignmentPickupBatch,{type PickupStageHandle} from './ConsignmentPickupBatch';
import ConsignmentWithdrawToPickupBin,{type ExpiryWithdrawalHandle} from './ConsignmentWithdrawToPickupBin';
import ConsignmentExpiryWorklist from './ConsignmentExpiryWorklist';
import ConsignmentPickupRelocation from './ConsignmentPickupRelocation';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const recordedBin=(value:unknown)=>typeof value==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(value)?value:null;
const outcome:Record<string,string>={awaiting_pickup:'Awaiting pickup',verify_documents:'Verify documents or evidence',escalate_review:'Escalate for internal review'};
const date=(value:unknown)=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===value?value:null;
};
function QueueAction({tenantId,item,reviews,ops,canEdit,today,maxDate,onOpen,scanOpened,attention}:{
  tenantId:string;item:IndustryRecord;reviews:IndustryRecord[];ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;today:string;maxDate:string;
  onOpen:(id:string)=>void;scanOpened?:boolean;attention?:string;
}){
  const [error,setError]=useState(''),[success,setSuccess]=useState('');
  const latest=reviews[0];
  const evidenceKey=JSON.stringify([tenantId,item.id,item.version,item.status,item.data.noticeSentOn,item.data.noticeReference,
    item.data.pickupDueOn,latest?.id??null,latest?.version??null,latest?.data.nextCheckOn??null]);
  const due=date(item.data.pickupDueOn),notice=date(item.data.noticeSentOn);
  const bin=item.status==='withdrawn'?recordedBin(item.data.binCode):null;
  const complete=item.status==='picked_up'||item.status==='donated';
  const valid=!!due&&!!notice&&notice<=today&&due>=notice&&Boolean(item.data.noticeReference);
  const label=complete?(item.status==='picked_up'?'Pickup recorded':'Approved handoff recorded'):
    (!valid||!due)?'Deadline evidence needs review':due<today?'Overdue':due===today?'Due today':'Upcoming';
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||ops.working||ops.loading||!!ops.error||ops.refreshRequired||item.tenantId!==tenantId||getActiveTenantId()!==tenantId||
      complete||!valid||event.currentTarget.dataset.evidenceKey!==evidenceKey)return;
    setError('');setSuccess('');
    const form=event.currentTarget,data=new FormData(form);
    try{
      await ops.create({kind:'pickup_queue_review',title:'Internal pickup follow-up',data:{
        stockId:item.id,expectedVersion:item.version,lastReviewId:latest?.id??null,
        nextCheckOn:String(data.get('next')??''),outcome:String(data.get('outcome')??''),
        reason:String(data.get('reason')??''),reference:String(data.get('reference')??''),reviewed:data.get('reviewed')==='on',
      }});
      form.reset();setSuccess('Internal follow-up recorded. No notice or handoff was sent or approved.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the review.');}
  }
  return <details style={panel} open={scanOpened?true:undefined}>
    <summary>{label} · {String(item.data.sku)} · {item.title}{attention&&<strong> · {attention}</strong>}</summary>
    {bin&&<p>Last recorded bin: {bin}</p>}
    <p>Original pickup deadline: {due??'Evidence missing'} UTC</p>
    <p>Recorded notice: {notice??'Evidence missing'} UTC · {String(item.data.noticeReference??'No reference')}</p>
    {complete&&<p>Actual handoff: {String(item.data.handoffOn??'Evidence missing')} UTC · {String(item.data.handoffReference??'No reference')}</p>}
    {['picked_up','donated'].includes(item.status)&&<ConsignmentPhysicalHandback key={tenantId+':'+item.id+':'+item.version} tenantId={tenantId} stockId={item.id} version={item.version} originalOn={item.data.handoffOn} canEdit={canEdit} donation={item.status==='donated'}/>}
    {latest&&!complete&&<p>Next internal check: {String(latest.data.nextCheckOn)} UTC · {outcome[String(latest.data.outcome)]}</p>}
    <button type="button" style={buttonStyles.secondary} onClick={()=>onOpen(item.id)}>Open original custody record</button>
    {!complete&&valid&&<form key={evidenceKey} data-evidence-key={evidenceKey} aria-label={'Review pickup '+String(item.data.sku)} style={panel} onSubmit={save}>
      <label>Next internal check (UTC) <input name="next" type="date" min={today} max={maxDate} required/></label>
      <label>Internal outcome <select name="outcome" defaultValue="" required><option value="">Choose review outcome</option>
        {Object.entries(outcome).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Internal review reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Review reason <textarea name="reason" minLength={8} maxLength={240} required/></label>
      <label><input name="reviewed" type="checkbox" required/> I reviewed the original deadline. This is an internal follow-up only.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||ops.working||ops.loading||!!ops.error||ops.refreshRequired}>Record internal follow-up</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
    {success&&<p role="status">{success}</p>}
    {reviews.length>0&&<details aria-label="Pickup follow-up history">
      <summary>Pickup follow-up history</summary>
      {reviews.map(record=><section key={record.id} style={panel}>
        <strong>{String(record.data.reference)} · {outcome[String(record.data.outcome)]}</strong>
        <span>Reviewed {String(record.data.reviewedOn)} UTC · Next check {String(record.data.nextCheckOn)} UTC</span>
        <span>{String(record.data.reason)}</span>
      </section>)}
    </details>}
  </details>;
}
export default function ConsignmentPickupDesk({tenantId,ops,canEdit,onOpen,initialParty,onInitialConsumed}:{
  tenantId:string;
  ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onOpen:(id:string)=>void;initialParty?:RetrievalPartyPin;onInitialConsumed?:()=>void;
}){
  const now=Date.now(),today=new Date(now).toISOString().slice(0,10);
  const maxDate=new Date(now+90*86_400_000).toISOString().slice(0,10),weekEnd=new Date(now+7*86_400_000).toISOString().slice(0,10);
  const [view,setView]=useState('active');
  const [page,setPage]=useState(0);
  const [binFilter,setBinFilter]=useState('all');
  const [planError,setPlanError]=useState('');
  const [tag,setTag]=useState('');
  const [lookup,setLookup]=useState<{query:string;result:'missing'|'ambiguous'|'not_custody'}|
    {query:string;result:'found';id:string;version:number;stage:string}|null>(null);
  const scanner=useRef<HTMLInputElement>(null),stageRef=useRef<PickupStageHandle>(null),expiryRef=useRef<ExpiryWithdrawalHandle>(null);
  const recordsCurrent=()=>ops.canManage&&!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
  const current=recordsCurrent();
  const stock=ops.records.filter(row=>row.tenantId===tenantId&&row.kind==='stock_item');
  const knownTags=stock.filter(row=>typeof row.data.sku==='string').map(row=>({id:row.id,sku:String(row.data.sku)}));
  function find(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const query=tag.trim();if(!query||!recordsCurrent())return;
    const matched=findHandoffTag(knownTags,query);
    if(matched.status!=='unique'){setLookup({query,result:matched.status});return;}
    const item=stock.find(row=>row.id===matched.id);
    if(!item||!['withdrawn','picked_up','donated'].includes(item.status)){setLookup({query,result:'not_custody'});return;}
    setLookup({query,result:'found',id:item.id,version:item.version,stage:item.status});
  }
  const inLookup=Boolean(tag)||lookup!==null;
  const currentMatch=lookup?.result==='found'?findHandoffTag(knownTags,lookup.query):null;
  const found=lookup?.result==='found'&&currentMatch?.status==='unique'&&currentMatch.id===lookup.id?
    stock.find(row=>row.id===lookup.id&&row.version===lookup.version&&row.status===lookup.stage):undefined;
  const displayed=!inLookup?null:lookup?.query!==tag.trim()?null:found??null;
  const notice=!inLookup?null:lookup?.query!==tag.trim()?'Press Enter or choose Find custody record to look up this tag.':
    lookup.result==='missing'?'No exact tag in the loaded shop records.':lookup.result==='ambiguous'?'More than one loaded item has this tag. No custody record was opened.':
    lookup.result==='not_custody'?'The exact item has no current pickup or recorded handoff.':
    displayed?'Exact tag found. Review the original dated custody record.':'The original record changed. Scan or enter the tag again.';

  const reviewsByStock=new Map<string,IndustryRecord[]>();
  for(const review of ops.records){
    if(review.tenantId!==tenantId||review.kind!=='pickup_queue_review'||review.status!=='recorded'||typeof review.data.stockId!=='string')continue;
    const list=reviewsByStock.get(review.data.stockId)??[];
    list.push(review);reviewsByStock.set(review.data.stockId,list);
  }
  for(const list of reviewsByStock.values())list.sort((a,b)=>Number(b.data.reviewNumber)-Number(a.data.reviewNumber));
  const attention=new Map<string,{order:number;reason:string}>();
  const upcoming=new Map<string,{due:string;reason:string}>();
  for(const item of stock){
    if(item.status!=='withdrawn')continue;
    const due=date(item.data.pickupDueOn),noticeOn=date(item.data.noticeSentOn),reference=item.data.noticeReference;
    const last=reviewsByStock.get(item.id)?.[0],next=date(last?.data.nextCheckOn);
    const valid=due&&noticeOn&&noticeOn<=today&&due>=noticeOn&&typeof reference==='string'&&reference.trim()&&
      ['expiry_reviewed','consignor_request','recall'].includes(String(item.data.custodyCause));
    if(!valid)attention.set(item.id,{order:0,reason:'Original deadline evidence needs review.'});
    else if(last&&(!next||last.data.expectedVersion!==item.version||last.data.pickupDueOn!==due||
      last.data.noticeSentOn!==noticeOn||last.data.noticeReference!==reference))
      attention.set(item.id,{order:1,reason:'Original custody evidence changed since the latest internal review.'});
    else if(next&&next<=today)attention.set(item.id,{order:2,reason:next===today?'Internal follow-up due today.':'Internal follow-up overdue.'});
    else if(due<=today)attention.set(item.id,{order:3,reason:due===today?'Original pickup deadline is today.':'Original pickup deadline is overdue.'});
    else if(current){
      const internal=!!next&&next<due;
      const dateToCheck=internal?next:due;
      if(dateToCheck<=weekEnd)upcoming.set(item.id,{due:dateToCheck,
        reason:(internal?'Internal follow-up due ':'Original pickup due ')+dateToCheck+' UTC.'});
    }
  }
  const matchingView=stock.filter(row=>view==='completed'?['picked_up','donated'].includes(row.status):
    view==='attention'?attention.has(row.id):view==='upcoming'?upcoming.has(row.id):row.status==='withdrawn')
    .sort((a,b)=>(view==='upcoming'?upcoming.get(a.id)!.due.localeCompare(upcoming.get(b.id)!.due):0)||
      (view==='attention'?attention.get(a.id)!.order-attention.get(b.id)!.order:0)||
      String(view==='completed'?a.data.handoffOn:a.data.pickupDueOn).localeCompare(String(view==='completed'?b.data.handoffOn:b.data.pickupDueOn))||
      a.id.localeCompare(b.id));
  const binChoices=view==='completed'?[]:Array.from(new Set(matchingView.flatMap(item=>{
    const code=recordedBin(item.data.binCode);return code?[code]:[];
  }))).sort();
  const queue=view==='completed'||binFilter==='all'?matchingView:matchingView.filter(item=>
    recordedBin(item.data.binCode)===(binFilter==='none'?null:binFilter));
  const planLimit=100;
  function downloadUpcomingPlan(){
    if(!recordsCurrent()||ops.working||view!=='upcoming'||inLookup||!queue.length||queue.length>planLimit||
      new Date().toISOString().slice(0,10)!==today)return;
    const entries=queue.flatMap(item=>{
      const next=upcoming.get(item.id),tag=String(item.data.sku??'').trim();
      if(!next||!/^[-A-Za-z0-9_./: ]{1,48}$/.test(tag))return [];
      return [next.due+' | '+tag+' | '+(recordedBin(item.data.binCode)??'Verify bin')+' | '+next.reason];
    });
    // Do not quietly omit an item from the printed work plan.
    if(entries.length!==queue.length){setPlanError('A tag could not be verified for this work plan. Nothing was downloaded.');return;}
    setPlanError('');
    const body=['Internal pickup work plan','Loaded queue as of '+today+' UTC | Tomorrow through '+weekEnd+' UTC',
      'This is a staff checklist only. It does not change custody, approve a handoff or send notices.',
      'Before a handoff, confirm the physical bin and the original custody record.',
      'Date (UTC) | Tag | Last recorded bin | Why it is on the list',...entries,''].join('\n');
    const href=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=href;link.download='consignment-pickup-plan-'+today+'.txt';
    link.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  return <section aria-label="Internal pickup queue" style={panel}>
    <h2>Internal pickup queue</h2>
    <ConsignmentPickupRetrieval key={'pickup-retrieval:'+tenantId} tenantId={tenantId} records={ops.records} ready={current&&!ops.working} onOpen={onOpen} initialParty={initialParty} onInitialConsumed={onInitialConsumed} onStage={canEdit?(...args)=>stageRef.current?.stage(...args)??false:undefined}/>
    <ConsignmentPickupWindow tenantId={tenantId} canEdit={canEdit}/>
    {canEdit&&<ConsignmentPickupFollowupBatch key={'pickup-followup-batch:'+tenantId} tenantId={tenantId} stock={stock} reviews={ops.records} canEdit={current&&!ops.working} onRecorded={ops.reload}/>}
    <ConsignmentExpiryWorklist key={'expiry-worklist:'+tenantId} tenantId={tenantId} canEdit={canEdit&&current&&!ops.working} onStage={pins=>expiryRef.current?.stage(pins)??false}/>
    {canEdit&&<ConsignmentWithdrawToPickupBin key={'withdraw-to-pickup:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={current&&!ops.working} stageRef={expiryRef} onReload={ops.reload}/>}
    {canEdit&&<ConsignmentPickupRelocation key={'pickup-relocation:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={current&&!ops.working} onReload={ops.reload}/>}
    {canEdit&&<ConsignmentPickupBatch key={'pickup-batch:'+tenantId} tenantId={tenantId} stock={ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind))} stageRef={stageRef} donationEnabled={ops.consignmentDonationBatch} disabled={!current||ops.working} onReload={ops.reload}/>}
    <p>Original deadlines are recorded UTC dates. An overdue item does not change ownership or authorize donation. No notice is sent from this queue.</p>
    <form aria-label="Find exact pickup tag" style={panel} onSubmit={find}>
      <label>Scan or enter a pickup tag <input ref={scanner} value={tag} required maxLength={48} autoComplete="off" autoCorrect="off"
        autoCapitalize="none" spellCheck={false} enterKeyHint="search" onChange={e=>setTag(e.target.value)}/></label>
      <button style={buttonStyles.secondary} disabled={!current||!tag.trim()}>Find custody record</button>
      {inLookup&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setTag('');setLookup(null);scanner.current?.focus();}}>Clear pickup tag lookup</button>}
    </form>
    {!current&&<>
      <p role="status">Refresh pickup records before relying on a custody result.</p>
      <button type="button" style={buttonStyles.secondary}
        disabled={ops.loading||ops.working||getActiveTenantId()!==tenantId}
        onClick={ops.reload}>Refresh pickup records</button>
    </>}
    {current&&notice&&<p role="status">{notice}</p>}
    <label>Pickup queue view <select value={view} disabled={!current||inLookup} onChange={event=>{setView(event.target.value);setBinFilter('all');setPage(0);setPlanError('');}}>
      <option value="active">Outstanding pickups</option><option value="attention">Needs follow-up today</option><option value="upcoming">Due in the next 7 days</option><option value="completed">Recorded handoffs</option>
    </select></label>
    {current&&view!=='completed'&&<label>Last recorded bin filter <select value={binFilter} disabled={inLookup}
      onChange={event=>{setBinFilter(event.target.value);setPage(0);setPlanError('');}}>
      <option value="all">All bins</option><option value="none">No bin recorded</option>
      {binChoices.map(code=><option key={code} value={code}>{code}</option>)}
      {binFilter!=='all'&&binFilter!=='none'&&!binChoices.includes(binFilter)&&<option value={binFilter}>{binFilter} (no matches)</option>}
    </select></label>}
    {current&&((!inLookup&&binChoices.length>0)||(displayed?.status==='withdrawn'&&recordedBin(displayed.data.binCode)))&&
      <p>Confirm the physical location before handing over an item.</p>}
    {current&&!inLookup&&view==='upcoming'&&<p>
      {'Tomorrow through '+weekEnd+' UTC, ordered by the earlier original pickup deadline or current internal follow-up. Today and overdue items stay in Needs follow-up today.'}
    </p>}
    {current&&!inLookup&&view==='upcoming'&&queue.length>0&&<div>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={ops.working||queue.length>planLimit}
        onClick={downloadUpcomingPlan}>Download internal pickup plan</button>
      <p>{queue.length>planLimit?'Choose a bin to narrow the plan to 100 loaded items or fewer.':
        queue.length+' loaded tags for staff only. No consignor names, notice references or notes.'}</p>
      {planError&&<p role="alert">{planError}</p>}
    </div>}
    {current&&!inLookup&&!queue.length&&<p>{binFilter==='all'?'No custody records in this view.':'No custody records match this bin filter.'}</p>}
    {current&&(inLookup?(displayed?[displayed]:[]):queue.slice(page*25,(page+1)*25)).map(item=><QueueAction key={item.id} tenantId={tenantId} scanOpened={inLookup}
      item={item} today={today} maxDate={maxDate} ops={ops} canEdit={canEdit} onOpen={id=>{if(recordsCurrent())onOpen(id);}}
      attention={!inLookup?(view==='attention'?attention.get(item.id)?.reason:view==='upcoming'?upcoming.get(item.id)?.reason:undefined):undefined} reviews={reviewsByStock.get(item.id)??[]}/>)}
    {current&&!inLookup&&<div>
      {page>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>setPage(n=>n-1)}>Previous queue items</button>}{' '}
      {(page+1)*25<queue.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>setPage(n=>n+1)}>Next queue items</button>}
    </div>}
  </section>;
}
