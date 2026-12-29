'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionWarrantyResponseGroup} from './ConstructionWarrantyResponseGroup';
import {ConstructionWarrantyAssignedService} from './ConstructionWarrantyAssignedService';
type Work={projectId:string;projectTitle:string;claimId:string;claimTitle:string;claimVersion:number;claimStatus:string;visitId:string;visitVersion:number;status:string;recordedAt:string;due:string};
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionWarrantyReviewWork({tenantId,canWrite,onPending}:{tenantId:string;canWrite:boolean;onPending:(pending:boolean)=>void}){
 const [rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<Work>(),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[withheld,setWithheld]=useState(0),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 useEffect(()=>{onPending(pending);},[pending,onPending]);
 useEffect(()=>()=>onPending(false),[onPending]);
 async function refresh(){
  if(active.current||pending||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();active.current=c;setBusy(true);setSelected(undefined);setRows(undefined);setError('');
  try{
   const response=await fetch('/api/modules/permit-warranty/warranty-review-work',{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   const data=await response.json();if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified)||data.work.some((w:Work)=>!w.projectId||!w.claimId||!w.visitId||!Number.isSafeInteger(w.visitVersion)||!Number.isSafeInteger(w.claimVersion)||!['proof_submitted','handed_back'].includes(w.status)||!['reported','scheduled'].includes(w.claimStatus)||!Number.isFinite(Date.parse(w.recordedAt))))throw Error('Current independent warranty work could not be verified.');
   setRows(data.work);setWithheld(data.unverified);setTruncated(data.truncated);
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Current independent warranty work unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="Independent warranty service review across jobs" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Independent warranty service review across jobs</h3><p>Review actual submitted repair references or technician handbacks in one workday. Use the native visit controls to record a response actually received or review the blocker. This does not determine coverage or send messages.</p>
  {canWrite&&!selected&&<ConstructionWarrantyResponseGroup key={tenantId} tenantId={tenantId} onPending={setPending}/>}
  <button type="button" style={buttonStyles.primary} disabled={busy||pending} onClick={()=>void refresh()}>{selected?'Finish review and refresh queue':'Load warranty visits awaiting independent review'}</button>
  {rows&&<p role="status">{rows.length} current visits awaiting review.{truncated?' First 100 candidates checked.':''}{withheld?' '+withheld+' unverified candidates withheld.':''}</p>}{error&&<p role="alert">{error}</p>}
  {rows?.map(w=><article key={w.visitId} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{w.projectTitle} / {w.claimTitle}</strong><p>{w.status==='proof_submitted'?'Repair reference submitted':'Technician handed back visit'} on {new Date(w.recordedAt).toLocaleString()}. Callback due {w.due}.</p>
   <button type="button" aria-expanded={selected?.visitId===w.visitId} disabled={busy||pending||!!selected&&selected.visitId!==w.visitId} style={buttonStyles.secondary} onClick={()=>setSelected(old=>old?.visitId===w.visitId?undefined:w)}>{selected?.visitId===w.visitId?'Close native review':'Review exact warranty visit: '+w.claimTitle}</button>
   {selected?.visitId===w.visitId&&<ConstructionWarrantyAssignedService key={w.visitId} tenantId={tenantId} projectId={w.projectId} claimId={w.claimId} claimVersion={w.claimVersion} claimStatus={w.claimStatus} canManage canWrite={canWrite} focusVisitId={w.visitId} onWorkPending={setPending}/>}
  </article>)}
 </section>;
}
