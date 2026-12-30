'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionWarrantyAssignedService} from './ConstructionWarrantyAssignedService';
type Work={projectId:string;projectTitle:string;claimId:string;claimTitle:string;claimVersion:number;claimStatus:string;visitId:string;visitVersion:number;status:string;startsAt:string;endsAt:string;workNote:string;canAcknowledgeDispatch?:boolean;dispatchAcknowledgedAt?:string|null;canArrive:boolean;canReportMissedWindow:boolean;canHandBack:boolean;canSubmit:boolean;proofRecheckReason?:string};
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const stamp=(v:string)=>new Date(v).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});
const stage=(w:Work)=>w.canSubmit&&w.proofRecheckReason?'Correct returned repair documentation: '+w.proofRecheckReason:w.canSubmit?'Record actual repair proof':w.canReportMissedWindow?'Check missed window or actual late arrival':w.canAcknowledgeDispatch?'Acknowledge current dispatch instructions':w.canArrive?'Record actual arrival or handback':w.canHandBack?'Review planned visit or report blocker':w.status==='proof_submitted'?'Awaiting independent review':'Awaiting manager follow-up';
export function ConstructionMyWarrantyService({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(job:string,claim:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[truncated,setTruncated]=useState(false),[withheld,setWithheld]=useState(0);
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[tenantId]);
 async function refresh(){
  if(controller.current||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();controller.current=c;setBusy(true);setRows(undefined);setSelected(undefined);setError('');
  try{
   const response=await fetch('/api/modules/permit-warranty/my-warranty-service',{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   const data=await response.json();if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified)||
     data.work.some((w:Work)=>!w.visitId||!w.claimId||!w.projectId||!Number.isSafeInteger(w.visitVersion)||!Number.isSafeInteger(w.claimVersion)||!(Date.parse(w.startsAt)<Date.parse(w.endsAt))||!['assigned','arrived','proof_submitted','handed_back'].includes(w.status)))throw Error('Current assigned warranty service could not be verified.');
   setRows(data.work);setTruncated(data.truncated);setWithheld(data.unverified);
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Assigned warranty service unavailable.');}
  finally{if(controller.current===c){controller.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="My assigned warranty visits" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>My assigned warranty visits</h3><p>Current named warranty service work across your jobs. Open an exact visit to record actual arrival, handback or repair reference without looking through every callback. Independent review stays separate.</p>
  <button type="button" style={buttonStyles.primary} disabled={busy||!!selected} onClick={()=>void refresh()}>Refresh my assigned warranty visits</button>
  {selected&&<p>Finish or recheck the open native visit before closing, then refresh to see its current stage.</p>}
  {error&&<p role="alert">{error}</p>}{rows&&<p role="status">{rows.length} current assigned visits.{truncated?' First 100 candidates checked.':''}{withheld?' '+withheld+' unverified visits withheld.':''}</p>}
  {rows?.map(w=><article key={w.visitId} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{w.projectTitle} / {w.claimTitle}</strong><p>{stamp(w.startsAt)} to {stamp(w.endsAt)} (device local time)</p><p>{stage(w)}. {w.workNote}</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!selected&&selected!==w.visitId} aria-expanded={selected===w.visitId} onClick={()=>setSelected(old=>old===w.visitId?undefined:w.visitId)}>{selected===w.visitId?'Close exact visit':'Work exact visit: '+w.claimTitle}</button>
   {selected===w.visitId&&<ConstructionWarrantyAssignedService key={w.visitId} tenantId={tenantId} projectId={w.projectId} claimId={w.claimId} claimVersion={w.claimVersion} claimStatus={w.claimStatus} canManage={false} canWrite={canWrite} focusVisitId={w.visitId}/>}
   <button style={buttonStyles.secondary} type="button" disabled={busy||!!selected} onClick={()=>{if(getActiveTenantId()===tenantId)openJob(w.projectId,w.claimId);}}>Open original warranty callback</button>
  </article>)}
 </section>;
}
