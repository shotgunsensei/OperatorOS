'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {PropertyRetiredPreventivePlan} from './PropertyRetiredPreventivePlan';
import PropertyPreventiveCadenceRevision from './PropertyPreventiveCadenceRevision';
import {PropertyReplacementPreventivePlan} from './PropertyReplacementPreventivePlan';
import PropertyPreventiveAcceptedInspection from './PropertyPreventiveAcceptedInspection';
export type PreventiveNativeOrder={workOrderId:string;unitId:string};
type Row=PreventiveNativeOrder&{dueOn:string;sourceDigest:string;workState?:string;verifiedCorrection?:boolean};
type Review={status:string;sourceDigest:string|null;receipt:Row|null;workState:string|null;canCreate:boolean};
type Archive={receipts:Row[];more:boolean};
const workId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digestId=/^[a-f0-9]{64}$/;
const nativeStates=['reported','assigned','scheduled','awaiting_acceptance','accepted'];
const labels:Record<string,string>={eligible:'Exact occurrence is due','unit-unavailable':'Managed unit no longer available',
 'asset-unavailable':'Linked physical asset unavailable; no new work may be recorded','occurrence-changed':'The schedule moved to another occurrence','not-due':'This occurrence is not due yet',
 'internal-review-hold':'A future internal review hold is still active'};
type BoundAsset={id:string;version:number;title:string;assetTag:string};
type Binding={planId:string;unitId:string;assetId:string;assetVersion:number;planDigest:string};
type BindingReview={planId:string;unitId:string;planDigest:string;binding:Binding|null;currentAsset:BoundAsset|null;canBind:boolean;assets:BoundAsset[];more:boolean};
type ScheduledAuthorization={version:number;assetId:string;assetVersion:number;enabled:boolean};
type ScheduledConfig={planId:string;unitId:string;planDigest:string;assetId:string|null;assetVersion:number|null;config:ScheduledAuthorization|null;canAuthorize:boolean;nextDue:string};
function ScheduledGeneration({tenantId,planId,unitId,onChanged}:{tenantId:string;planId:string;unitId:string|null;onChanged:()=>void}){
 const [snapshot,setSnapshot]=useState<ScheduledConfig|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 const [pending,setPending]=useState<{version:number;enabled:boolean;assetId:string;assetVersion:number}|null>(null);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function request<T>(signal:AbortSignal,data?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const r=await fetch('/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId)+'/auto-order',{method:data?'PUT':'GET',
   credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw r.status;
  return await r.json() as T;
 }
 async function review(enabled?:boolean){
  if(active.current||!unitId)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNote('');
  try{
   let expected=pending;
   if(enabled!==undefined){
    if(!snapshot?.assetId||(!snapshot.canAuthorize&&enabled))throw 409;
    const assetVersion=enabled?snapshot.assetVersion:snapshot.config?.assetVersion;
    if(!assetVersion)throw 409;
    expected={version:(snapshot.config?.version??0)+1,enabled,assetId:snapshot.assetId,assetVersion};
    setPending(expected);
    await request(c.signal,{expectedVersion:expected.version-1,planDigest:snapshot.planDigest,assetVersion,enabled,confirmed:true});
   }
   const next=await request<ScheduledConfig>(c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(next.planId!==planId||next.unitId!==unitId||!digestId.test(next.planDigest))throw 409;
   if(expected&&(!next.config||Object.entries(expected).some(([key,value])=>next.config![key as keyof ScheduledAuthorization]!==value)))throw 409;
   setSnapshot(next);if(expected){setPending(null);setNote('Exact scheduled generation authorization confirmed. No inspection is completed or dispatched.');onChanged();}
  }catch(status){if(!c.signal.aborted){setSnapshot(null);setError(status===404?'Automatic order generation is not available in this workspace.':'The exact setting was not confirmed. Check its current saved state before another change.');}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="Scheduled preventive generation" style={{display:'grid',gap:7,minWidth:0}}>
  <h4>Automatic internal work-order generation</h4><p>Explicitly authorize actual recurring due work for the bound physical asset. It never assigns, dispatches, sends a notice, or completes an inspection.</p>
  <button type="button" disabled={busy||!unitId} onClick={()=>void review()}>{pending?'Check exact saved setting':'Review automatic generation setting'}</button>
  {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  {snapshot&&!pending&&<><p>{snapshot.config?.enabled?'Enabled authorization':'Not enabled'}. Next native due date: {snapshot.nextDue}.</p>
   {snapshot.config?.enabled&&snapshot.config.assetVersion!==snapshot.assetVersion&&<p>The asset revision changed. New automatic orders are withheld until reviewed again.</p>}
   {snapshot.canAuthorize&&<form onSubmit={e=>{e.preventDefault();if(new FormData(e.currentTarget).get('confirm')==='on')void review(true);}}><label><input type="checkbox" name="confirm" required/> Authorize one unassigned order per exact due occurrence, while this asset revision and my current authority remain valid.</label><div><button disabled={busy}>{snapshot.config?.enabled?'Renew exact reviewed authorization':'Enable reviewed scheduled generation'}</button></div></form>}
   {!snapshot.canAuthorize&&<p>Requires an active bound asset and an existing explicit tenant owner/admin write grant.</p>}
   {snapshot.config?.enabled&&<form onSubmit={e=>{e.preventDefault();if(new FormData(e.currentTarget).get('confirm')==='on')void review(false);}}><label><input type="checkbox" name="confirm" required/> Disable future automatic orders. Existing work stays intact.</label><div><button disabled={busy}>Disable future automatic generation</button></div></form>}
  </>}
  {pending&&<button type="button" disabled={busy} onClick={()=>{setPending(null);setSnapshot(null);setError('Previous operation remains unconfirmed. Review current saved setting.');}}>Discard unconfirmed selection</button>}
 </section>;
}
function PhysicalAssetBinding({tenantId,planId,unitId,onChanged,onPlanReplaced}:{tenantId:string;planId:string;unitId:string|null;onChanged:()=>void;onPlanReplaced?:()=>void}){
 const [view,setView]=useState<BindingReview|null>(null),[choice,setChoice]=useState(''),[pending,setPending]=useState<Binding|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function request<T>(signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const r=await fetch('/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId)+'/asset-binding',{method:body?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw r.status;
  return await r.json() as T;
 }
 async function review(command?:Binding){
  if(active.current||!unitId)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  if(command)setPending(command);
  try{
   if(command)await request<Binding>(c.signal,{planDigest:command.planDigest,assetId:command.assetId,assetVersion:command.assetVersion,confirmed:true});
   const data=await request<BindingReview>(c.signal);
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(data.planId!==planId||data.unitId!==unitId||!digestId.test(data.planDigest)||!Array.isArray(data.assets))throw 409;
   const expected=command??pending;
   if(expected&&(!data.binding||Object.keys(expected).some(key=>expected[key as keyof Binding]!==data.binding![key as keyof Binding])))throw 409;
   setView(data);setChoice('');if(expected){setPending(null);setNotice('Exact physical asset binding confirmed. Future due occurrences use this identity.');onChanged();}
  }catch{if(!c.signal.aborted){setView(null);setError('The exact asset binding was not confirmed. Check saved binding before changing any work.');}}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 const selected=view?.assets.find(asset=>asset.id===choice);
 return <section aria-label="Preventive physical asset binding" style={{display:'grid',gap:7,minWidth:0,overflowWrap:'anywhere'}}>
 <h4>Link the physical asset to this recurring plan</h4><p>Available only before the first recorded occurrence. A retired or replaced asset will block new linked work; this does not silently transfer the plan to replacement equipment.</p>
 <button type="button" disabled={busy||!unitId} onClick={()=>void review()}>{pending?'Check exact saved binding':'Review current physical assets'}</button>
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 {view?.binding?<p>Bound asset: {view.currentAsset?view.currentAsset.title+' / '+view.currentAsset.assetTag:'Original asset not currently active'}. Original binding revision {view.binding.assetVersion}.</p>:view&&!view.canBind?<p>Plan already has history. Physical binding cannot change its prior occurrences.</p>:view?.canBind&&!pending&&<form onSubmit={e=>{e.preventDefault();if(!selected||!unitId||new FormData(e.currentTarget).get('confirm')!=='on')return;void review({planId,unitId,assetId:selected.id,assetVersion:selected.version,planDigest:view.planDigest});}}>
 <label>Active physical asset<select required value={choice} onChange={e=>setChoice(e.target.value)} disabled={busy} style={{display:'block',maxWidth:'100%'}}><option value="">Choose an asset</option>{view.assets.map(asset=><option key={asset.id} value={asset.id}>{asset.title} / {asset.assetTag} / v{asset.version}</option>)}</select></label>
 {view.more&&<p>First 50 assets only; unavailable assets are not inferred.</p>}
 <label><input type="checkbox" name="confirm" required/> Confirm this permanent exact plan-to-asset identity.</label><div><button type="submit" disabled={busy||!selected}>Bind physical asset</button></div></form>}
 {view?.binding&&view.currentAsset&&unitId&&<PropertyPreventiveCadenceRevision tenantId={tenantId} planId={planId} unitId={unitId} assetId={view.binding.assetId} onChanged={onPlanReplaced??onChanged}/>}
 {view?.binding&&!view.currentAsset&&unitId&&<><PropertyReplacementPreventivePlan tenantId={tenantId} planId={planId} unitId={unitId} oldAssetId={view.binding.assetId} onChanged={onPlanReplaced??onChanged}/><PropertyRetiredPreventivePlan tenantId={tenantId} planId={planId} unitId={unitId} assetId={view.binding.assetId} onChanged={onPlanReplaced??onChanged}/></>}
 </section>;
}
export default function PropertyPreventiveWorkOrderDesk({tenantId,planId,dueOn,unitId,onOpenOrder,onInspectionRecorded,onPlanReplaced}:{tenantId:string;planId:string;dueOn:string;unitId:string|null;onOpenOrder?:(order:PreventiveNativeOrder)=>void;onInspectionRecorded?:(nextDue:string)=>void;onPlanReplaced?:()=>void}){
 const root='/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId);
 const suffix='/occurrences/'+encodeURIComponent(dueOn);
 const [review,setReview]=useState<Review|null>(null),[archive,setArchive]=useState<Archive|null>(null);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [archiveDate,setArchiveDate]=useState(''),[archiveError,setArchiveError]=useState(''),[archiveBusy,setArchiveBusy]=useState(false);
 const archiveScope=JSON.stringify([tenantId,planId,dueOn,unitId]);
 const currentArchiveScope=useRef(archiveScope);currentArchiveScope.current=archiveScope;
 const archivedRequest=useRef<AbortController|null>(null);
 useEffect(()=>{
  setArchiveDate('');setArchiveError('');setArchiveBusy(false);
  return ()=>{archivedRequest.current?.abort();archivedRequest.current=null;};
 },[tenantId,planId,dueOn]);
 async function findArchived(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy||archivedRequest.current)return;
  const chosen=archiveDate;
  const stamp=new Date(chosen+'T00:00:00Z');
  if(!onOpenOrder||!/^20\d{2}-\d{2}-\d{2}$/.test(chosen)||!Number.isFinite(+stamp)||stamp.toISOString().slice(0,10)!==chosen)return;
  const c=new AbortController();archivedRequest.current=c;
  setArchiveError('');setArchiveBusy(true);
  try{
   const fresh=await request<Review>(c.signal,'/occurrences/'+encodeURIComponent(chosen));
   if(c.signal.aborted||currentArchiveScope.current!==archiveScope||getActiveTenantId()!==tenantId)return;
   const r=fresh?.receipt,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
   if(!r||r.dueOn!==chosen||r.unitId!==unitId||!['eligible','occurrence-changed'].includes(fresh.status)||fresh.canCreate!==false||
      typeof r.workOrderId!=='string'||!uuid.test(r.workOrderId)||typeof r.unitId!=='string'||!uuid.test(r.unitId)||
      typeof r.sourceDigest!=='string'||!(/^[a-f0-9]{64}$/).test(r.sourceDigest)||
      (fresh.status==='eligible'&&fresh.sourceDigest!==r.sourceDigest)||
      !['reported','assigned','scheduled','awaiting_acceptance','accepted'].includes(fresh.workState??''))throw 404;
   onOpenOrder({workOrderId:r.workOrderId,unitId:r.unitId});
  }catch{if(!c.signal.aborted)setArchiveError('No verified native work order is available for that exact date.');}
  finally{if(archivedRequest.current===c){archivedRequest.current=null;setArchiveBusy(false);}}
 }
 const active=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(root+path,{signal,method:body?'PUT':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 const matchesReceipt=(receipt:Row|null|undefined,day:string,digest?:string)=>
  !!receipt&&receipt.unitId===unitId&&receipt.dueOn===day&&workId.test(receipt.workOrderId)&&
  digestId.test(receipt.sourceDigest)&&(digest===undefined||receipt.sourceDigest===digest);
 async function run(digest?:string){
  if(digest&&active.current)return;
  active.current?.abort();
  const c=new AbortController();active.current=c;setBusy(true);setNotice('');setError('');
  const scoped=()=>!c.signal.aborted&&getActiveTenantId()===tenantId&&currentArchiveScope.current===archiveScope;
  try{
   let direct:Row|null=null;
   if(digest){
    try{
     const receipt=await request<Row>(AbortSignal.any([c.signal,AbortSignal.timeout(8000)]),suffix,
      {sourceDigest:digest,internalOrderConfirmed:true});
     if(matchesReceipt(receipt,dueOn,digest))direct=receipt;
    }catch(cause){
     if(c.signal.aborted||[400,401,403,404,409].includes(Number(cause)))throw cause;
    }
   }
   if(!scoped())return;
   const view=await request<Review>(AbortSignal.any([c.signal,AbortSignal.timeout(8500)]),suffix);
   if(!scoped())return;
   if(digest&&(!matchesReceipt(view?.receipt,dueOn,digest)||view.canCreate!==false||
      (direct&&view.receipt?.workOrderId!==direct.workOrderId)||
      (view.status==='eligible'&&view.sourceDigest!==digest)||
      !['eligible','occurrence-changed'].includes(view.status)||!nativeStates.includes(view.workState??'')))throw Error('unconfirmed');
   if(!view||typeof view.canCreate!=='boolean'||(view.receipt&&!matchesReceipt(view.receipt,dueOn)))throw Error('unconfirmed');
   setReview(view);
   if(digest)setNotice(direct?(view.workState==='reported'?'Internal work order recorded. Not assigned or dispatched.':
    'Internal work order confirmed. Current status is shown below.'):'Verified the retained internal work order. No request was repeated.');
   try{
    const history=await request<Archive>(AbortSignal.any([c.signal,AbortSignal.timeout(8500)]),'/history');
    if(scoped())setArchive({...history,receipts:history.receipts.filter(r=>matchesReceipt(r,r.dueOn))});
   }catch{
    if(scoped()){setArchive(null);setError('The work order history could not be loaded. Refresh to check the archive.');}
   }
  }catch(status){
   if(!scoped())return;
   setReview(null);setArchive(null);
   setError(status===409?'The occurrence or hold changed. Refresh this exact schedule.':
    digest?'This exact work order could not be verified. Refresh the occurrence before recording another order.':
    'The scoped work order could not be confirmed.');
  }finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 useEffect(()=>{void run();return()=>active.current?.abort();},[tenantId,planId,dueOn,unitId]);
 async function openExact(row:Row){
  if(!onOpenOrder||busy||archivedRequest.current)return;
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setNotice('');setError('');
  try{
   const fresh=await request<Review>(c.signal,'/occurrences/'+encodeURIComponent(row.dueOn));
   if(c.signal.aborted)return;
   const receipt=fresh.receipt;
   if(!receipt||receipt.workOrderId!==row.workOrderId||receipt.unitId!==row.unitId||
      receipt.sourceDigest!==row.sourceDigest||receipt.dueOn!==row.dueOn||
      !matchesReceipt(receipt,row.dueOn,row.sourceDigest)||!nativeStates.includes(fresh.workState??''))throw 404;
   onOpenOrder({workOrderId:receipt.workOrderId,unitId:receipt.unitId});
  }catch{
   if(!c.signal.aborted){setReview(null);setArchive(null);setError('This exact native work order is no longer available. Refresh the preventive plan.');}
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 const mayOpen=(state:string|null|undefined)=>Boolean(onOpenOrder&&nativeStates.includes(state??''));
 function confirm(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(unitId&&!busy&&!archivedRequest.current&&review?.status==='eligible'&&review.canCreate&&review.sourceDigest&&digestId.test(review.sourceDigest)&&new FormData(event.currentTarget).get('confirmed')==='on')void run(review.sourceDigest);
 }
 return <section aria-label="Preventive occurrence work order" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Internal work order for {dueOn}</h3>
  <PhysicalAssetBinding key={archiveScope} tenantId={tenantId} planId={planId} unitId={unitId} onChanged={()=>void run()} onPlanReplaced={onPlanReplaced}/>
  <ScheduledGeneration key={archiveScope+"auto"} tenantId={tenantId} planId={planId} unitId={unitId} onChanged={()=>void run()}/>
  <p>Creates an unassigned native work order. It does not complete the inspection, dispatch a vendor, or notify anyone.</p>
  <div><button type="button" disabled={busy||archiveBusy} onClick={()=>void run()}>Refresh work order evidence</button></div>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {review&&<p>{labels[review.status]??'Occurrence not verified'}.</p>}
  {unitId&&review?.status==='eligible'&&review.canCreate&&review.sourceDigest&&digestId.test(review.sourceDigest)&&<form onSubmit={confirm}>
   <label><input type="checkbox" name="confirmed" required/> I verified this exact current scheduled occurrence.</label>
   <div><button type="submit" disabled={busy||archiveBusy}>Record one internal work order</button></div>
  </form>}
  {review?.receipt&&<div><p>Current receipt: {review.receipt.workOrderId}. Native work state: {review.workState}.</p>
    {mayOpen(review.workState)&&<button type="button" disabled={busy||archiveBusy} onClick={()=>void openExact(review.receipt!)}>Open linked work order</button>}
  </div>}
  {unitId&&review?.status==='eligible'&&review.workState==='accepted'&&review.receipt&&review.sourceDigest===review.receipt.sourceDigest&&
    <PropertyPreventiveAcceptedInspection key={planId+':'+dueOn+':'+review.receipt.workOrderId+':'+review.sourceDigest}
      tenantId={tenantId} planId={planId} unitId={unitId} dueOn={dueOn} workOrderId={review.receipt.workOrderId}
      sourceDigest={review.receipt.sourceDigest} onRecorded={onInspectionRecorded}/>}
  {archive&&<details><summary>Work order receipt history</summary>
   {onOpenOrder&&<form aria-label="Find archived preventive work order" onSubmit={findArchived}>
    <label>Original due date (UTC) <input type="date" value={archiveDate} required onChange={e=>{
     archivedRequest.current?.abort();archivedRequest.current=null;setArchiveBusy(false);setArchiveError('');setArchiveDate(e.target.value);
    }}/></label>
    <div><button type="submit" disabled={busy||archiveBusy||!archiveDate}>Find and open archived work order</button></div>
    {archiveBusy&&<p role="status">Checking the original due date…</p>}
    {archiveError&&<p role="alert">{archiveError}</p>}
   </form>}
   <ul>
   {archive.receipts.map(row=><li key={row.workOrderId}>{row.dueOn}: {row.workOrderId} ({row.workState})
    {mayOpen(row.workState)&&row.workOrderId!==review?.receipt?.workOrderId&&<button type="button" disabled={busy||archiveBusy}
      onClick={()=>void openExact(row)}>Open linked work order for {row.dueOn}</button>}</li>)}
  </ul>{archive.more&&<p>Showing the most recent 100 receipts.</p>}</details>}
 </section>;
}

type CompletedReview={correctionDue?:string|null;status:string;dueOn:string;unitId:string|null;today:string;sourceDigest:string|null;completedAt:string|null;observation:string|null;receipt:Row|null;workState?:string|null;canCreate:boolean};
type CorrectionCommand={sourceDigest:string;correctionDue:string;correctionRequiredConfirmed:true};
async function correctionReceiptDigest(command:Pick<CorrectionCommand,'sourceDigest'|'correctionDue'>){
 const payload=JSON.stringify(['hoa-preventive-corrective-work-v1',command.sourceDigest,command.correctionDue,'standard','reported']);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
/** The source observation stays in the manager's existing inspection archive. */
export function PropertyPreventiveCompletedCorrection({tenantId,planId,unitId,dueOn,completedAt,observation,onOpenOrder}:{
 tenantId:string;planId:string;unitId:string;dueOn:string;completedAt:string;observation:string;onOpenOrder?:(order:PreventiveNativeOrder)=>void;
}){
 const path='/api/modules/hoa-property-management/preventive-work-orders/'+encodeURIComponent(planId)+
  '/occurrences/'+encodeURIComponent(dueOn)+'?basis=completed-correction';
 const [review,setReview]=useState<CompletedReview|null>(null),[receipt,setReceipt]=useState<Row|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState<CorrectionCommand|null>(null);
 const workLabels:Record<string,string>={reported:'reported',assigned:'assigned',scheduled:'scheduled',
   awaiting_acceptance:'awaiting manager acceptance',accepted:'accepted'};
 const workLabel=receipt?.verifiedCorrection&&receipt.workState&&Object.hasOwn(workLabels,receipt.workState)?workLabels[receipt.workState]:null;
 const active=useRef<AbortController|null>(null);
 const verifiedReceipt=(r:Row|null)=>r?.dueOn===dueOn&&r.unitId===unitId&&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.workOrderId)&&/^[a-f0-9]{64}$/.test(r.sourceDigest);
 async function run(command?:CorrectionCommand,expected?:Row){
  if(active.current)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const expectedDigest=command?await correctionReceiptDigest(command):null;
   if(c.signal.aborted)return;
   if(getActiveTenantId()!==tenantId)throw 403;
   const response=await fetch(path,{signal:c.signal,credentials:'same-origin',redirect:'error',cache:'no-store',
    method:command?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},
    ...(command?{body:JSON.stringify(command)}:{})});
   if(!response.ok)throw response.status;
   const body=await response.json();
   if(c.signal.aborted)return;
   if(getActiveTenantId()!==tenantId)throw 403;
   if(command){
    const r=body as Row;
    if(!verifiedReceipt(r)||r.sourceDigest!==expectedDigest)throw new Error('Unconfirmed corrective receipt');
    setRetry(null);setReview(null);setReceipt({...r,verifiedCorrection:true});
   }else{
    const data=body as CompletedReview;
    if(data.status!=='completion-verified'||data.unitId!==unitId||data.dueOn!==dueOn||data.completedAt!==completedAt||data.observation!==observation||
       !data.sourceDigest||!/^[a-f0-9]{64}$/.test(data.sourceDigest)||!/^20\d\d-\d\d-\d\d$/.test(data.today))throw 409;
    if(data.receipt){
     if(!verifiedReceipt(data.receipt)||data.canCreate)throw 409;
     const witness=data.correctionDue;
     const verifiedCorrection=Boolean(typeof witness==='string'&&/^20\d\d-\d\d-\d\d$/.test(witness)&&globalThis.crypto?.subtle&&
       data.receipt.sourceDigest===await correctionReceiptDigest({sourceDigest:data.sourceDigest,correctionDue:witness}));
     if(c.signal.aborted)return;
     if(getActiveTenantId()!==tenantId)throw 403;
     if(expected){
      if(data.receipt.workOrderId!==expected.workOrderId||data.receipt.sourceDigest!==expected.sourceDigest||
         !verifiedCorrection||!data.workState||!Object.hasOwn(workLabels,data.workState)||!onOpenOrder)throw 409;
      onOpenOrder({workOrderId:data.receipt.workOrderId,unitId});
      return;
     }
     setReceipt({...data.receipt,workState:data.workState??'work-order-unavailable',
      verifiedCorrection});setReview(null);
    }else if(data.canCreate&&!expected){setReview(data);setReceipt(null);}
    else throw 409;
   }
  }catch(cause){
   if(c.signal.aborted)return;
   setReview(null);setReceipt(null);
   if(command&&![400,401,403,404,409].includes(Number(cause))){
    setRetry(command);setError('The corrective work result is unconfirmed. Retry the same exact request.');
   }else{
    setRetry(null);setError('This exact completed inspection or corrective work could not be verified. Refresh the inspection history.');
   }
  }finally{
   if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}
  }
 }
 useEffect(()=>{void run();return()=>{active.current?.abort();active.current=null;};},[path,tenantId,unitId,completedAt,observation]);
 function confirm(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!review?.sourceDigest||!review.canCreate||retry)return;
  const form=new FormData(event.currentTarget),due=String(form.get('correctionDue')??'');
  if(!/^20\d\d-\d\d-\d\d$/.test(due)||due<review.today||form.get('required')!=='on')return;
  if(!globalThis.crypto?.subtle){setError('A secure connection is required to verify the corrective work receipt. Nothing was submitted.');return;}
  void run({sourceDigest:review.sourceDigest,correctionDue:due,correctionRequiredConfirmed:true});
 }
 return <section aria-label="Corrective work from completed inspection" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  {busy&&<p role="status">Checking the exact inspection…</p>}{error&&<p role="alert">{error}</p>}
  {receipt&&<div role="status">
    {receipt.verifiedCorrection?<p>An internal order is recorded for this exact inspection: {receipt.workOrderId}. This review does not dispatch work.</p>:
      <p>An order receipt exists, but it is not verified as this inspection’s corrective order.</p>}
    {workLabel?<p>Current native work status: {workLabel}.</p>:receipt.workState==='work-order-unavailable'?
      <p>The original receipt is retained, but its native work status is unavailable.</p>:null}
  </div>}
  {receipt?.verifiedCorrection&&workLabel&&onOpenOrder&&<button type="button" disabled={busy}
   onClick={()=>void run(undefined,receipt)}>Continue in native maintenance</button>}
  {retry&&<button type="button" disabled={busy} onClick={()=>void run(retry)}>Retry the same corrective work order</button>}
  {review&&<form onSubmit={confirm} style={{display:'grid',gap:8}}>
   <label>Internal correction due (UTC) <input type="date" name="correctionDue" min={review.today} max="2099-12-31" required disabled={busy}/></label>
   <label><input type="checkbox" name="required" required disabled={busy}/> I reviewed the original observation and this inspection needs corrective work.</label>
   <button type="submit" disabled={busy}>Record standard internal corrective work</button>
  </form>}
 </section>;
}
