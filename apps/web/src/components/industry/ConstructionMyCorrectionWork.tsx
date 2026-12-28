'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Proof={id:string;version:number;reference:string;observed:string;category:string};
type Work={id:string;projectId:string;projectTitle:string;inspectionId:string;failureId:string;status:'assigned'|'submitted'|'verified';version:number;due:string;instructions:string;findings:string;proof:Proof[];proofTruncated:boolean;submittedEvidenceId:string|null;submittedByMe:boolean};
type Pending={row:Work;proof:Proof};
const base='/api/modules/permit-warranty',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const valid=(r:Work)=>!!r&&typeof r.id==='string'&&typeof r.projectId==='string'&&typeof r.inspectionId==='string'&&Number.isSafeInteger(r.version)&&
 ['assigned','submitted','verified'].includes(r.status)&&Array.isArray(r.proof)&&r.proof.length<=50&&r.proof.every(p=>!!p.id&&Number.isSafeInteger(p.version)&&typeof p.reference==='string');
export function ConstructionMyCorrectionWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(job:string,correction:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[filter,setFilter]=useState('assigned'),[selection,setSelection]=useState<Record<string,string>>({}),
 [review,setReview]=useState<Pending>(),[pending,setPending]=useState<Pending>(),[confirmed,setConfirmed]=useState(false),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const res=await fetch(base+path,{method:body?'PATCH':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!res.ok||!res.headers.get('cache-control')?.includes('no-store'))throw Error(data.error??'Exact correction response unavailable.');
  return data;
 }
 async function load(signal:AbortSignal){
  const data=await request(signal,'/my-correction-work');if(!Array.isArray(data.work)||data.work.length>100||data.work.some((r:Work)=>!valid(r))||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified))throw Error('Current assigned corrections could not be verified.');
  setRows(data.work);setTruncated(data.truncated);setUnverified(data.unverified);return data.work as Work[];
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current correction unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setReview(undefined);setRows(undefined);setSelection({});setConfirmed(false);void run(async signal=>{await load(signal);});}
 async function verify(signal:AbortSignal,p:Pending){
  const work=await load(signal),exact=work.find(r=>r.id===p.row.id&&r.projectId===p.row.projectId&&r.inspectionId===p.row.inspectionId&&r.failureId===p.row.failureId&&r.version===p.row.version+1&&r.status==='submitted'&&r.submittedByMe&&r.submittedEvidenceId===p.proof.id);
  if(!exact)throw Error('Exact submission is unconfirmed. Recheck the original assignment or open its native job; the proof is not repeated.');
  setPending(undefined);setReview(undefined);setConfirmed(false);setSelection({});setNotice('Exact repair reference submitted for independent manager review. No inspection result was changed.');
 }
 function submit(){if(!canWrite||!review||!confirmed||pending)return;const p=review;
  void run(async signal=>{setPending(p);setReview(undefined);try{await request(signal,'/projects/'+encodeURIComponent(p.row.projectId)+'/inspection-corrections/'+encodeURIComponent(p.row.id),{action:'submit',expectedVersion:p.row.version,evidenceId:p.proof.id});}catch{/* exact original readback only */}await verify(signal,p);});
 }
 const visible=(rows??[]).filter(r=>filter==='all'||r.status===filter);
 return <section aria-label="My assigned inspection corrections" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>My assigned inspection corrections</h3><p>Your actual assigned failed-inspection repairs across jobs. Submit a dated reference you recorded after the failure and any return or reassignment. Actual private file selection and new evidence entry remain in the native job; reference-only submission is not an official result.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={refresh}>Refresh my assigned corrections</button>
  <label>Correction work stage<select value={filter} disabled={!!pending} onChange={e=>{setFilter(e.target.value);setReview(undefined);setConfirmed(false);}} style={{width:'100%',minHeight:44}}><option value="assigned">Awaiting my repair proof</option><option value="submitted">Submitted for review</option><option value="verified">Verified</option><option value="all">All my assignments</option></select></label>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 current assignments shown.</p>}{unverified>0&&<p>{unverified} assignments withheld because the original failure could not be verified.</p>}
  {pending&&<div style={stack}><strong>Unconfirmed original repair reference {pending.proof.reference}</strong><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>verify(signal,pending))}>Recheck original repair submission</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(pending.row.projectId,pending.row.id)}>Open original correction</button></div>}
  {rows&&visible.length===0&&<p>No assigned corrections match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.projectTitle} / {r.findings}</strong><p>Due {r.due}; {r.status}. Assignment: {r.instructions}</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={()=>openJob(r.projectId,r.id)}>Open native correction and evidence</button>
    {r.status==='assigned'&&canWrite&&!pending&&<>{r.proofTruncated&&<p>First 50 recorded evidence candidates checked.</p>}
      {r.proof.length===0?<p>No eligible current proof reference. Open the native correction to record actual fresh evidence.</p>:<>
       <label>My dated repair reference for {r.projectTitle}<select style={{width:'100%',minHeight:44}} value={selection[r.id]??''} disabled={busy||!!review} onChange={e=>setSelection(old=>({...old,[r.id]:e.target.value}))}><option value="">Select exact recorded reference</option>{r.proof.map(p=><option key={p.id} value={p.id}>{p.reference} / {p.observed} / {p.category}</option>)}</select></label>
       <button type="button" style={buttonStyles.primary} disabled={busy||!!review||!selection[r.id]} onClick={()=>{const p=r.proof.find(p=>p.id===selection[r.id]);if(p){setReview({row:r,proof:p});setConfirmed(false);}}}>Review this repair submission</button>
      </>}
    </>}
  </article>)}
  {review&&<div style={stack}><strong>Confirm exact reference {review.proof.reference}</strong><p>{review.row.projectTitle} / {review.row.findings}; observed {review.proof.observed}. This submits the reference only, not private file bytes.</p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I recorded this actual repair reference for this assigned correction.</label><button type="button" style={buttonStyles.primary} disabled={busy||!confirmed} onClick={submit}>Submit exact repair reference</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setReview(undefined)}>Cancel review</button></div>}
 </section>;
}
