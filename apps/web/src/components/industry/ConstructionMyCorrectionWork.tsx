'use client';
import {useEffect,useRef,useState} from 'react';
import {ConstructionCorrectionCaptureGroup} from './ConstructionCorrectionCaptureGroup';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Proof={id:string;version:number;reference:string;observed:string;category:string};
type Work={id:string;projectId:string;projectTitle:string;inspectionId:string;failureId:string;status:'assigned'|'submitted'|'verified';version:number;due:string;instructions:string;findings:string;proof:Proof[];proofTruncated:boolean;submittedEvidenceId:string|null;submittedByMe:boolean};
type Pending={row:Work;proof:Proof};
type CaptureDraft={title:string;category:string;observed:string;reference:string;observation:string};
type CaptureCommand=CaptureDraft&{requestId:string;expectedVersion:number;inspectionId:string;failureId:string;confirmedActualReference:true};
const emptyCapture:CaptureDraft={title:'',category:'correction',observed:'',reference:'',observation:''};
class Rejected extends Error{constructor(readonly status:number,message:string){super(message);}}
const base='/api/modules/permit-warranty',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const valid=(r:Work)=>!!r&&typeof r.id==='string'&&typeof r.projectId==='string'&&typeof r.inspectionId==='string'&&Number.isSafeInteger(r.version)&&
 ['assigned','submitted','verified'].includes(r.status)&&Array.isArray(r.proof)&&r.proof.length<=50&&r.proof.every(p=>!!p.id&&Number.isSafeInteger(p.version)&&typeof p.reference==='string');
type Focus={id:string;projectId:string;version:number};
export function ConstructionMyCorrectionWork({tenantId,canWrite,openJob,focus,onWorkPending}:{tenantId:string;canWrite:boolean;openJob:(job:string,correction:string)=>void;focus?:Focus;onWorkPending?:(pending:boolean)=>void}){
 const [rows,setRows]=useState<Work[]>(),[filter,setFilter]=useState(focus?'all':'assigned'),[selection,setSelection]=useState<Record<string,string>>({}),
 [review,setReview]=useState<Pending>(),[pending,setPending]=useState<Pending>(),[confirmed,setConfirmed]=useState(false),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const [captureRow,setCaptureRow]=useState<Work>(),[captureDraft,setCaptureDraft]=useState<CaptureDraft>(emptyCapture),[capturePending,setCapturePending]=useState<CaptureCommand>(),[captureConfirmed,setCaptureConfirmed]=useState(false);
 const [groupPending,setGroupPending]=useState(false);
 const active=useRef<AbortController|null>(null),focusVersion=useRef(focus?.version);
 useEffect(()=>{onWorkPending?.(busy||!!review||!!pending||!!captureRow||!!capturePending||groupPending);},[busy,review,pending,captureRow,capturePending,groupPending,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(signal:AbortSignal,path:string,body?:object,method='PATCH'){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const res=await fetch(base+path,{method:body?method:'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!res.ok)throw new Rejected(res.status,data.error??'Exact correction response unavailable.');if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private correction response unavailable.');
  return data;
 }
 async function load(signal:AbortSignal,expectedFocusVersion=focusVersion.current){
  const data=await request(signal,'/my-correction-work');if(!Array.isArray(data.work)||data.work.length>100||data.work.some((r:Work)=>!valid(r))||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified))throw Error('Current assigned corrections could not be verified.');
  const rows=data.work as Work[];const current=focus?rows.filter(r=>r.id===focus.id&&r.projectId===focus.projectId&&r.version===expectedFocusVersion):rows;
  if(focus&&current.length!==1)throw Error('This exact field-day correction changed or is no longer available. Close it and refresh your field day.');
  setRows(current);setTruncated(data.truncated);setUnverified(data.unverified);return current;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current correction unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setReview(undefined);setRows(undefined);setSelection({});setConfirmed(false);void run(async signal=>{await load(signal);});}
 async function verify(signal:AbortSignal,p:Pending){
  const work=await load(signal,p.row.version+1),exact=work.find(r=>r.id===p.row.id&&r.projectId===p.row.projectId&&r.inspectionId===p.row.inspectionId&&r.failureId===p.row.failureId&&r.version===p.row.version+1&&r.status==='submitted'&&r.submittedByMe&&r.submittedEvidenceId===p.proof.id);
  if(!exact)throw Error('Exact submission is unconfirmed. Recheck the original assignment or open its native job; the proof is not repeated.');
  if(focus)focusVersion.current=exact.version;setPending(undefined);setReview(undefined);setConfirmed(false);setSelection({});setNotice('Exact repair reference submitted for independent manager review. No inspection result was changed.');
 }
 function submit(){if(!canWrite||!review||!confirmed||pending)return;const p=review;
  void run(async signal=>{setPending(p);setReview(undefined);try{await request(signal,'/projects/'+encodeURIComponent(p.row.projectId)+'/inspection-corrections/'+encodeURIComponent(p.row.id),{action:'submit',expectedVersion:p.row.version,evidenceId:p.proof.id});}catch{/* exact original readback only */}await verify(signal,p);});
 }
 function startCapture(row:Work){setCaptureRow(row);setCaptureDraft(emptyCapture);setCaptureConfirmed(false);setCapturePending(undefined);}
 function changeCapture(key:keyof CaptureDraft,value:string){setCaptureDraft(old=>({...old,[key]:value}));setCaptureConfirmed(false);}
 const captureReady=captureDraft.title.trim().length>=2&&captureDraft.reference.trim().length>=2&&captureDraft.observation.trim().length>=6&&!!captureDraft.observed;
 function captureSubmit(){if(!canWrite||!captureRow||!captureReady||!captureConfirmed)return;const row=captureRow,c=capturePending??{...captureDraft,title:captureDraft.title.trim(),reference:captureDraft.reference.trim(),observation:captureDraft.observation.trim(),requestId:crypto.randomUUID(),expectedVersion:row.version,inspectionId:row.inspectionId,failureId:row.failureId,confirmedActualReference:true};setCapturePending(c);
  void run(async signal=>{
   let data;try{data=await request(signal,'/projects/'+encodeURIComponent(row.projectId)+'/inspection-corrections/'+encodeURIComponent(row.id)+'/capture-and-submit',c,'POST');}
   catch(e){if(e instanceof Rejected&&[400,401,403,404,409].includes(e.status)){setCapturePending(undefined);setCaptureConfirmed(false);}throw e;}
   const r=data.receipt;if(!r?.id||!r.evidenceId||r.evidenceVersion!==1||r.projectId!==row.projectId||r.correctionId!==row.id||r.status!=='submitted'||r.version!==row.version+1||r.requestId!==c.requestId||r.expectedVersion!==c.expectedVersion||r.inspectionId!==c.inspectionId||r.failureId!==c.failureId||r.title!==c.title||r.category!==c.category||r.observed!==c.observed||r.reference!==c.reference||r.observation!==c.observation)throw Error('Original captured reference unconfirmed. Recover only this same request.');
   if(focus)focusVersion.current=r.version;setCapturePending(undefined);setCaptureRow(undefined);setCaptureConfirmed(false);setCaptureDraft(emptyCapture);setRows(undefined);setNotice('Actual new repair reference recorded and submitted for independent manager review. No inspection result or file upload occurred.');
   try{await load(signal);}catch{if(!signal.aborted)setError('Original reference recorded. Refresh current assignments to continue.');}
  });}
 const visible=(rows??[]).filter(r=>filter==='all'||r.status===filter);
 return <section aria-label="My assigned inspection corrections" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>My assigned inspection corrections</h3><p>Your actual assigned failed-inspection repairs across jobs. Submit a dated reference you recorded after the failure and any return or reassignment. Record a fresh actual reference here or choose existing evidence; private file selection remains in the native job; reference-only submission is not an official result.</p>
  {!focus&&canWrite&&rows&&!pending&&!review&&!captureRow&&<ConstructionCorrectionCaptureGroup key={tenantId} tenantId={tenantId} rows={rows} onPending={setGroupPending} onSaved={()=>{void run(async signal=>{await load(signal);});}}/>}
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||!!captureRow||groupPending} onClick={refresh}>{focus?'Load exact assigned correction':'Refresh my assigned corrections'}</button>
  {!focus&&<label>Correction work stage<select value={filter} disabled={!!pending||!!captureRow||groupPending} onChange={e=>{setFilter(e.target.value);setReview(undefined);setConfirmed(false);}} style={{width:'100%',minHeight:44}}><option value="assigned">Awaiting my repair proof</option><option value="submitted">Submitted for review</option><option value="verified">Verified</option><option value="all">All my assignments</option></select></label>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 current assignments shown.</p>}{unverified>0&&<p>{unverified} assignments withheld because the original failure could not be verified.</p>}
  {pending&&<div style={stack}><strong>Unconfirmed original repair reference {pending.proof.reference}</strong><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>verify(signal,pending))}>Recheck original repair submission</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(pending.row.projectId,pending.row.id)}>Inspect original correction without repeating this submission</button></div>}
  {rows&&visible.length===0&&<p>No assigned corrections match this stage.</p>}
  {visible.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.projectTitle} / {r.findings}</strong><p>Due {r.due}; {r.status}. Assignment: {r.instructions}</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||!!captureRow||!!focus||groupPending} onClick={()=>openJob(r.projectId,r.id)}>Open native correction and evidence</button>
    {r.status==='assigned'&&canWrite&&!pending&&<>{r.proofTruncated&&<p>First 50 recorded evidence candidates checked.</p>}
      {r.proof.length===0?<p>No eligible current proof reference. Record actual fresh evidence here or open the native correction for private files.</p>:<>
       <label>My dated repair reference for {r.projectTitle}<select style={{width:'100%',minHeight:44}} value={selection[r.id]??''} disabled={busy||!!review||!!captureRow||groupPending} onChange={e=>setSelection(old=>({...old,[r.id]:e.target.value}))}><option value="">Select exact recorded reference</option>{r.proof.map(p=><option key={p.id} value={p.id}>{p.reference} / {p.observed} / {p.category}</option>)}</select></label>
       <button type="button" style={buttonStyles.primary} disabled={busy||!!review||!!captureRow||groupPending||!selection[r.id]} onClick={()=>{const p=r.proof.find(p=>p.id===selection[r.id]);if(p){setReview({row:r,proof:p});setConfirmed(false);}}}>Review this repair submission</button>
      </>}
      <button type="button" style={buttonStyles.secondary} disabled={busy||!!review||!!captureRow||groupPending} onClick={()=>startCapture(r)}>Record new actual repair reference: {r.projectTitle}</button>
    </>}
  </article>)}
  {captureRow&&<section aria-label="Record new actual correction reference" style={{...cardStyle,...stack,padding:space.sm}}><strong>{captureRow.projectTitle} / {captureRow.findings}</strong><p>Record only your own observed repair reference for this failed inspection. This records and submits an opaque reference, not private file bytes or authority acceptance.</p>
   <label>Actual repair reference title<input value={captureDraft.title} maxLength={160} disabled={busy||!!capturePending} onChange={e=>changeCapture('title',e.target.value)}/></label>
   <label>Actual evidence kind<select value={captureDraft.category} disabled={busy||!!capturePending} onChange={e=>changeCapture('category',e.target.value)}><option value="correction">Correction reference</option><option value="photo_reference">Photo reference</option><option value="report_reference">Report reference</option></select></label>
   <label>Actual repair observed date<input type="date" value={captureDraft.observed} disabled={busy||!!capturePending} onChange={e=>changeCapture('observed',e.target.value)}/></label>
   <label>New actual repair reference<input value={captureDraft.reference} maxLength={240} disabled={busy||!!capturePending} onChange={e=>changeCapture('reference',e.target.value)}/></label>
   <label>Actual repair observation<textarea value={captureDraft.observation} maxLength={750} disabled={busy||!!capturePending} onChange={e=>changeCapture('observation',e.target.value)}/></label>
   <label><input type="checkbox" checked={captureConfirmed} disabled={busy||!!capturePending} onChange={e=>setCaptureConfirmed(e.target.checked)}/> I recorded this actual new repair observation and reference for this exact assigned inspection correction.</label>
   <button type="button" style={buttonStyles.primary} disabled={busy||!captureReady||!captureConfirmed} onClick={captureSubmit}>{capturePending?'Recover exact captured repair reference':'Record and submit actual repair reference'}</button>
   {!capturePending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setCaptureRow(undefined)}>Cancel new reference</button>}
   {focus&&capturePending&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>openJob(captureRow.projectId,captureRow.id)}>Inspect original correction without repeating this reference</button>}
  </section>}
  {review&&<div style={stack}><strong>Confirm exact reference {review.proof.reference}</strong><p>{review.row.projectTitle} / {review.row.findings}; observed {review.proof.observed}. This submits the reference only, not private file bytes.</p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I recorded this actual repair reference for this assigned correction.</label><button type="button" style={buttonStyles.primary} disabled={busy||!confirmed} onClick={submit}>Submit exact repair reference</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setReview(undefined)}>Cancel review</button></div>}
 </section>;
}
