'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionSubcontractorBatchReview} from './ConstructionSubcontractorBatchReview';
import {ConstructionWorkOrderCompletion} from './ConstructionWorkOrderCompletion';
type Work={projectId:string;projectTitle:string;id:string;title:string;version:number;editionSha256:string;due:string;assigneeName:string;trade:string;workArea:string;workOn:string;reportedAt:string;receiptId:string};
const layout={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const base='/api/modules/permit-warranty/subcontractor-completion-reviews';
export function ConstructionSubcontractorReviewDesk({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[activeId,setActiveId]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[withheld,setWithheld]=useState(0),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function refresh(){
  if(active.current||getActiveTenantId()!==tenantId)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setRows(undefined);setActiveId('');
  try{
   const response=await fetch(base,{signal:c.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
   const data=await response.json();
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.work)||data.work.length>100||
     !Number.isSafeInteger(data.withheld)||typeof data.truncated!=='boolean'||data.work.some((r:Work)=>!r.id||!r.projectId||!r.receiptId||!Number.isSafeInteger(r.version)||!/^[a-f0-9]{64}$/.test(r.editionSha256)))throw Error('Current independent work review could not be verified.');
   setRows(data.work);setWithheld(data.withheld);setTruncated(data.truncated);
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Current work review unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section aria-label="Subcontractor completion review desk" style={{...cardStyle,...layout,padding:space.md}}>
  <h3>Subcontractor completion review desk</h3>
  {canWrite&&<ConstructionSubcontractorBatchReview key={tenantId} tenantId={tenantId}/>}
  <p>Work through submitted actual scope across jobs. Review the current exact work and evidence, then independently verify it or return it for correction. This is internal only, not contract acceptance or milestone completion.</p>
  <button style={buttonStyles.secondary} type="button" disabled={busy} onClick={()=>void refresh()}>Refresh submitted subcontractor completions</button>
  {error&&<p role="alert">{error}</p>}
  {rows&&<p role="status">{rows.length} current submissions awaiting independent review.{withheld>0?' '+withheld+' changed or unverified candidates withheld.':''}{truncated?' First 100 candidate directions checked.':''}</p>}
  {rows?.map(r=><article key={r.id+':'+r.receiptId} style={{...layout,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.title}</strong><p>{r.assigneeName} / {r.trade} / {r.workArea}</p><p>Actual work date {r.workOn}. Direction due {r.due}.</p>
   <button type="button" style={buttonStyles.secondary} aria-expanded={activeId===r.id} onClick={()=>setActiveId(old=>old===r.id?'':r.id)}>{activeId===r.id?'Close exact review':'Review submitted scope: '+r.title}</button>
   {activeId===r.id&&<ConstructionWorkOrderCompletion tenantId={tenantId} projectId={r.projectId} orderId={r.id} orderVersion={r.version} editionSha256={r.editionSha256} canWrite={canWrite} disabled={busy}/>}
   <button type="button" style={buttonStyles.secondary} onClick={()=>openJob(r.projectId)}>Open original job</button>
  </article>)}
 </section>;
}
