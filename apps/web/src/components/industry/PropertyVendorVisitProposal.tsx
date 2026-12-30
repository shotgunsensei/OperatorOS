'use client';
import PropertyGovernanceReview from './PropertyGovernanceReview';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {PropertyResidentAvailabilityManager} from './PropertyResidentAvailability';
type Source={offerHash:string;holdHash:string;zoneHash:string;zone:string};
type Receipt={id:string;zone:string;revision:number;localStart:string;localEnd:string;proposalHash:string};
type ProposalReceipt=Receipt&Pick<Source,'offerHash'|'holdHash'|'zoneHash'>&{priorHash:string|null;internalProposalOnly:true};
type Ack={proposalHash:string;receiptHash:string;recordedAt:string};
type Cancel={requestId:string;proposalHash:string;revision:number;reason:string;internalOnlyConfirmed:true};
type Cancellation={jobId:string;requestId:string;proposalHash:string;revision:number;reason:string;actorId:string};
type Desk={unitWindows?:{startAt:string;endAt:string;localStart:string;localEnd:string;zone:string}[];unitWindowsTruncated?:boolean;cancellationHistory?:{proposalHash:string;revision:number;reason:string;vendorDeclined?:true}[];busyWindows?:{startAt:string;endAt:string;localStart:string;localEnd:string;zone:string}[];busyWindowsTruncated?:boolean;acknowledgment?:Ack|null;acknowledgmentHistory?:Ack[];source:Source|null;history:Receipt[];current:Receipt|null;priorHash:string|null};
type Props={tenantId:string;jobId:string};
export default function PropertyVendorVisitProposal(props:Props){
 return <DeskBody key={props.tenantId+'/'+props.jobId} {...props}/>;
}
function DeskBody({tenantId,jobId}:Props){
 const base='/api/modules/hoa-property-management/vendor-visit-proposals/'+encodeURIComponent(jobId);
 const pending=useRef<{id:string;identity:string}|null>(null);
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Receipt|null>(null);
 const [busy,setBusy]=useState(false);
 const [needsRefresh,setNeedsRefresh]=useState(false);
 const [cancelDraft,setCancelDraft]=useState<Cancel|null>(null),[cancelNote,setCancelNote]=useState('');
 const current=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown,recover=false):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(base+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   method:body?recover?'POST':'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok){if(response.status===409){const detail=await response.json().catch(()=>null);if(detail?.code==='HOA_VISIT_WINDOW_OVERLAP')throw 'overlap';if(detail?.code==='HOA_VISIT_UNIT_WINDOW_OVERLAP')throw 'unit-overlap';}throw response.status;}
  return await response.json() as T;
 }
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(status===401||status===403||status===404){setDesk(null);setRecorded(null);}
  setError(status==='unit-overlap'?'This overlaps another current internal window at the exact managed unit. Choose a separate coordination window.':status==='overlap'?'This overlaps another current internal window for the assigned vendor. Choose a different time or refresh the schedule.':status===409?'The assignment or time zone changed, or a local time was ambiguous or invalid. Refresh and verify the window.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the proposal. No visit was booked.');
 }
 async function refresh(){
  const c=begin();
  try{const data=await request<Desk>(c.signal);if(!c.signal.aborted){setDesk(data);setNeedsRefresh(false);}}
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }


 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId,jobId]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!desk?.source||busy||needsRefresh||cancelDraft)return;
  const form=new FormData(event.currentTarget);
  const {offerHash,holdHash,zoneHash,zone}=desk.source;
  const body={offerHash,holdHash,zoneHash,priorHash:desk.priorHash,localStart:form.get('localStart'),
    localEnd:form.get('localEnd'),internalOnlyConfirmed:true};
  const identity=JSON.stringify(body);
  if(!pending.current||pending.current.identity!==identity)pending.current={id:crypto.randomUUID(),identity};
  const submitted=pending.current;
  setRecorded(null);
  const c=begin();
  try{
   const saved=await request<ProposalReceipt>(c.signal,'/proposals/'+submitted.id,body);
   if(c.signal.aborted)return;
   if(!saved||saved.id!==submitted.id||saved.localStart!==body.localStart||saved.localEnd!==body.localEnd||
     saved.offerHash!==offerHash||saved.holdHash!==holdHash||saved.zoneHash!==zoneHash||saved.zone!==zone||
     saved.priorHash!==body.priorHash||saved.internalProposalOnly!==true||
     !Number.isSafeInteger(saved.revision)||saved.revision<1||!/^[a-f0-9]{64}$/.test(saved.proposalHash)){
    setNeedsRefresh(true);
    setError('The reply did not confirm this exact window. Refresh the source before retrying. No visit was booked.');
    return;
   }
   pending.current=null;setRecorded(saved);await refresh();
  }catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function cancelWindow(draft:Cancel,recover=false){
  if(busy||getActiveTenantId()!==tenantId)return;
  setCancelDraft(draft);setCancelNote('');setRecorded(null);const c=begin();
  try{const r=await request<Cancellation>(c.signal,'/cancel'+(recover?'/recover':''),draft,recover);if(c.signal.aborted)return;
   if(r.jobId!==jobId||r.requestId!==draft.requestId||r.proposalHash!==draft.proposalHash||r.revision!==draft.revision||r.reason!==draft.reason||typeof r.actorId!=='string')throw Error('Unconfirmed');
   setCancelDraft(null);setCancelNote('Exact internal window withdrawn. No visit was booked or external notice sent.');await refresh();
  }catch(status){if(!c.signal.aborted){if([401,403,404].includes(status as number)){setDesk(null);setCancelDraft(null);}setError('Internal window withdrawal is not confirmed. Check the original saved withdrawal before retrying.');}}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 function submitCancellation(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!desk?.current||cancelDraft||busy)return;
  const form=new FormData(event.currentTarget),reason=String(form.get('reason')??'').trim();
  if(form.get('confirmed')!=='on'||reason.length<8)return;
  void cancelWindow({requestId:crypto.randomUUID(),proposalHash:desk.current.proposalHash,revision:desk.current.revision,reason,internalOnlyConfirmed:true});
 }
 return <section aria-label="Internal vendor visit proposal" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal vendor visit proposal</h2>
  <p>This is an internal window only. It does not book, dispatch or notify the vendor.</p>
  <div><button type="button" onClick={()=>void refresh()} disabled={busy}>Refresh appointment source</button></div>
  {error&&<p role="alert">{error}</p>}
  {cancelNote&&<p role="status">{cancelNote}</p>}
  {cancelDraft&&<section aria-label="Unconfirmed internal window withdrawal"><p>Check the original internal withdrawal without another write.</p><button type="button" disabled={busy} onClick={()=>void cancelWindow(cancelDraft,true)}>Check saved internal withdrawal</button><button type="button" disabled={busy} onClick={()=>void cancelWindow(cancelDraft)}>Retry exact withdrawal</button><button type="button" disabled={busy} onClick={()=>{setCancelDraft(null);void refresh();}}>Reload without repeating withdrawal</button></section>}
  {recorded&&<p role="status">Internal proposal version {recorded.revision} saved. No visit was booked.</p>}
  {desk&&!desk.source&&<p>No current accepted offer, scheduling hold and verified unit time zone are available together.</p>}
  {desk?.source&&<form onSubmit={event=>void submit(event)} style={{display:'grid',gap:10}}>
   <p>Use the unit's declared time zone: {desk.source.zone}.</p>
   {!!desk.unitWindows?.length&&<aside aria-label="Other current managed unit windows"><h3>Other active internal windows at this managed unit</h3><p>Coordinate separate access windows even when vendors differ. No vendor, job, resident or instructions are exposed here. These are proposals, not bookings.</p><ul>{desk.unitWindows.map((window,index)=><li key={window.startAt+'/'+window.endAt+'/'+index}>{window.localStart} to {window.localEnd} ({window.zone}) · UTC {window.startAt} to {window.endAt}</li>)}</ul>{desk.unitWindowsTruncated&&<p>More windows exist. All current overlaps are checked when saving.</p>}</aside>}
   {!!desk.busyWindows?.length&&<aside aria-label="Other current vendor windows"><h3>Other internal windows for this vendor</h3><p>Choose a non-overlapping time. These are coordination windows, not confirmed bookings.</p><ul>{desk.busyWindows.map((window,index)=><li key={window.startAt+'/'+window.endAt+'/'+index}>{window.localStart} to {window.localEnd} ({window.zone}) Â· UTC {window.startAt} to {window.endAt}</li>)}</ul>{desk.busyWindowsTruncated&&<p>More windows exist. All current overlaps are checked when saving.</p>}</aside>}

   <label>Local start <input name="localStart" type="datetime-local" required style={{display:'block',maxWidth:'100%'}}/></label>
   <label>Local end <input name="localEnd" type="datetime-local" required style={{display:'block',maxWidth:'100%'}}/></label>
   <label><input type="checkbox" required/> Record this as an internal proposal only.</label>
   <div><button type="submit" disabled={busy||needsRefresh||!!cancelDraft}>Record proposed window</button></div>
  </form>}
  {desk?.current&&<PropertyGovernanceReview tenantId={tenantId} kind="visit" sourceId={jobId} sourceVersion={desk.current.revision}/>}
  {desk?.current&&<p>Current internal proposal: {desk.current.localStart} to {desk.current.localEnd} ({desk.current.zone}).</p>}
  {desk?.current&&!cancelDraft&&<form aria-label="Withdraw current internal vendor window" onSubmit={submitCancellation} style={{display:'grid',gap:8,minWidth:0}}>
   <p>Withdraw this exact future internal coordination window and free its internal slot. Prior vendor acknowledgment remains historical; no booking, notice or vendor assignment is changed.</p>
   <label>Internal withdrawal reason<textarea name="reason" required minLength={8} maxLength={500} rows={3} disabled={busy} style={{width:'100%',boxSizing:'border-box'}}/></label>
   <label><input type="checkbox" name="confirmed" required disabled={busy}/> I confirm internal scheduling withdrawal only.</label>
   <button type="submit" disabled={busy}>Withdraw internal vendor window</button></form>}
  {desk?.current&&desk.acknowledgment&&<p role="status">Assigned vendor acknowledged this exact window. No visit was booked.</p>}
  {desk&&desk.history.length>0&&<details><summary>Proposal history</summary><ul>
   {desk.history.map(item=><li key={item.id}>Version {item.revision}: {item.localStart} to {item.localEnd} ({item.zone}){desk.acknowledgmentHistory?.some(receipt=>receipt.proposalHash===item.proposalHash)&&' Â· Vendor acknowledgment retained'}{desk.cancellationHistory?.find(c=>c.proposalHash===item.proposalHash)&&(desk.cancellationHistory.find(c=>c.proposalHash===item.proposalHash)?.vendorDeclined?' / Vendor declined this window: ':' / Internal withdrawal retained: ')+desk.cancellationHistory.find(c=>c.proposalHash===item.proposalHash)?.reason}</li>)}
  </ul></details>}
 <PropertyResidentAvailabilityManager tenantId={tenantId} jobId={jobId} onApplied={()=>void refresh()}/>
 </section>;
}
