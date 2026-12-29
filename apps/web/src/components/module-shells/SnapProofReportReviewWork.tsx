'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {ClipboardCheck, Clock3, RefreshCw} from 'lucide-react';
import {buttonStyles} from '@/lib/design-tokens';
import {SnapProofReportReview} from './SnapProofReportReview';
type Work={id:string;caseId:string;title:string;status:'in_review';version:number;contentHash:string;updatedAt:string;jobTitle:string;jobReference:string;proofStatus:string;caseVersion:number};
const uid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v),version=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
function valid(r:Work){return r&&uid(r.id)&&uid(r.caseId)&&typeof r.title==='string'&&typeof r.jobTitle==='string'&&typeof r.jobReference==='string'&&typeof r.proofStatus==='string'&&r.status==='in_review'&&version(r.version)&&version(r.caseVersion)&&/^[a-f0-9]{64}$/.test(r.contentHash)&&Number.isFinite(Date.parse(r.updatedAt));}
export function SnapProofReportReviewWork({canManage,canWrite,saving,onRecorded}:{canManage:boolean;canWrite:boolean;saving:boolean;onRecorded:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=getActiveTenantId(),[open,setOpen]=useState(false),[rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<Work>(),[truncated,setTruncated]=useState(false),[loading,setLoading]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController>(),scope=useRef({tenant,user,selected,canManage,canWrite});scope.current={tenant,user,selected,canManage,canWrite};
 useEffect(()=>()=>active.current?.abort(),[tenant,user]);useEffect(()=>{setRows(undefined);setSelected(undefined);setPending(false);setNotice('');setError('');setLoading(false);},[tenant,user]);
 function bind(caseId:string,write=false){const original=scope.current.selected,owns=captureIdentity(user);return ()=>owns()&&getActiveTenantId()===tenant&&scope.current.tenant===tenant&&scope.current.user===user&&scope.current.selected===original&&original?.caseId===caseId&&scope.current.canManage&&(!write||scope.current.canWrite);}
 function refresh(){if(!tenant||!user||!canManage||!canWrite||loading||pending||active.current||saving)return;const owns=captureIdentity(user),c=new AbortController();active.current=c;setLoading(true);setRows(undefined);setSelected(undefined);setError('');setNotice('');void(async()=>{try{const response=await fetch('/api/modules/snapproofos/report-review-work',{signal:c.signal,cache:'no-store',redirect:'error',credentials:'same-origin',headers:{'X-Tenant-Id':tenant}}),data=await response.json();if(c.signal.aborted||!owns()||getActiveTenantId()!==tenant)return;if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||data.work.some((r:Work)=>!valid(r)))throw Error('Current native submitted report review work could not be verified.');setRows(data.work);setTruncated(data.truncated);}catch(e){if(!c.signal.aborted&&owns())setError(e instanceof Error?e.message:'Current review queue unavailable.');}finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted&&owns())setLoading(false);}}})();}
 if(!canManage||!canWrite)return null;
 return <section aria-label="Manager report review across jobs" className="snapproof-review-desk">
  <header className="snapproof-review-desk-header">
   <span className="snapproof-review-desk-icon" aria-hidden="true"><ClipboardCheck size={25}/></span>
   <div><span className="snapproof-hero-kicker">Independent manager work</span><h3>Review submitted field reports across jobs</h3></div>
  </header>
  <p>Review a frozen report without switching jobs. The underlying proof case must already be approved before you approve a report. Returning a report for changes remains separate. Nothing is exported or sent here.</p>
  <div className="snapproof-review-actions">
   <button type="button" style={open?buttonStyles.secondary:buttonStyles.primary} aria-expanded={open} disabled={loading||pending||saving} onClick={()=>setOpen(v=>!v)}>{open?'Hide report review work':'Open report review work'}</button>
   {open&&<button type="button" style={buttonStyles.primary} disabled={loading||pending||saving} onClick={refresh}><RefreshCw size={16} aria-hidden="true"/>Load current submitted field reports</button>}
  </div>
  {open&&<>
  {loading&&<p role="status">Checking the current native queue…</p>}
  {rows&&<strong>{rows.length} submitted report{rows.length===1?'':'s'} loaded{truncated?' (first 100)':''}</strong>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 submitted field reports shown.</p>}{rows?.length===0&&<p>No current submitted field reports.</p>}
  {rows?.map(r=><article key={r.id+':'+r.version} className="snapproof-review-record" data-selected={selected?.id===r.id}><span className="snapproof-review-badge"><Clock3 size={13} aria-hidden="true"/>Awaiting report review</span><strong>{r.jobReference} / {r.jobTitle}</strong><h4>{r.title}</h4><small>Frozen report v{r.version} / proof case v{r.caseVersion}: {r.proofStatus}. Submitted {new Date(r.updatedAt).toLocaleString()}.</small><button type="button" style={selected?.id===r.id?buttonStyles.secondary:buttonStyles.primary} aria-expanded={selected?.id===r.id} disabled={loading||saving||pending||!!selected&&selected.id!==r.id} onClick={()=>setSelected(old=>old?.id===r.id?undefined:r)}>{selected?.id===r.id?'Close this report review':'Review exact report: '+r.title}</button>
   {selected?.id===r.id&&<SnapProofReportReview key={r.id+':'+r.version} job={{id:r.caseId,version:r.caseVersion,proofStatus:r.proofStatus}} report={r} canReview={canManage&&canWrite} canSubmit={false} saving={saving} bind={bind} onWorkPending={setPending} onDecisionRecorded={id=>{setNotice('Original manager report decision confirmed. Receipt '+id+'. Nothing was sent.');setRows(old=>old?.filter(x=>x.id!==r.id));setSelected(undefined);onRecorded();}} mutate={task=>{void task();}}/>}
  </article>)}
 </>}</section>;
}
