'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionSinglePreinspectionReview} from './ConstructionSinglePreinspectionReview';
type Selection={projectId:string;inspectionId:string;planId:string;planSha256:string;preparationId:string;preparationSha256:string;decision:'accept'|'return';note:string};
type Candidate=Omit<Selection,'decision'|'note'>&{projectTitle:string;head:{title:string;scheduledDate:string;permitId:string;authority:string};templateTitle:string;trade:string;preparationNote:string;evidence:{label:string;category:string;sourceId:string;sourceVersion:number;title:string;reference:string;observed:string}[]};
type Review={tenantId:string;sha256:string;selected:(Omit<Candidate,'projectTitle'>&{decision:'accept'|'return';note:string})[]};
type Command={selections:Selection[];requestId:string;expectedSha256:string;confirmedInternalOnly:true};
type Receipt={id:string;requestId:string;decisions:{projectId:string;inspectionId:string;preparationId:string;decision:'accept'|'return';decisionId:string;decisionSha256:string}[]};
const base='/api/modules/permit-warranty/preinspection-daily-review';
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const identity=(r:Candidate|Omit<Candidate,'projectTitle'>)=>({projectId:r.projectId,inspectionId:r.inspectionId,planId:r.planId,planSha256:r.planSha256,preparationId:r.preparationId,preparationSha256:r.preparationSha256});
export function ConstructionPreinspectionDailyReview({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string,inspection:string,permit:string)=>void}){
 const [rows,setRows]=useState<Candidate[]>(),[truncated,setTruncated]=useState(false),[selection,setSelection]=useState<Record<string,{decision:'accept'|'return';note:string}>>({}),[review,setReview]=useState<Review>(),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<Receipt>(),[lookup,setLookup]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [single,setSingle]=useState<{candidate:Candidate;selection:Selection}>(),[singlePending,setSinglePending]=useState(false);
 const running=useRef<AbortController|null>(null);
 useEffect(()=>()=>running.current?.abort(),[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(running.current)return;const c=new AbortController();running.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'The exact readiness batch was not confirmed.');}
  finally{if(running.current===c){running.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function api<T>(signal:AbortSignal,path:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
  const r=await fetch(base+path,{signal,method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const packet=await r.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the desk.');
  if(!r.ok)throw Object.assign(Error(packet.error??'The exact preparation review was refused.'),{status:r.status});return packet as T;
 }
 const clear=()=>{setReview(undefined);setConfirmed(false);setReceipt(undefined);};
 function load(){setSingle(undefined);void run(async signal=>{const r=await api<{candidates:Candidate[];truncated:boolean}>(signal,'');if(!Array.isArray(r.candidates)||r.candidates.some(c=>!sha(c.planSha256)||!sha(c.preparationSha256)||!Array.isArray(c.evidence)))throw Error('The current independent queue could not be verified.');setRows(r.candidates);setTruncated(r.truncated);setSelection({});clear();});}
 const selected=(rows??[]).filter(r=>selection[r.inspectionId]).map(r=>({...identity(r),...selection[r.inspectionId],note:selection[r.inspectionId].note.trim()}));
 const edit=(id:string,v:{decision:'accept'|'return';note:string}|null)=>{setSelection(old=>{const next={...old};if(v)next[id]=v;else delete next[id];return next;});clear();};
 function prepare(){void run(async signal=>{
  if(selected.length<2||selected.some(r=>r.note.length<6))return;
  const {review:r}=await api<{review:Review}>(signal,'/review',{selections:selected});
  if(r.tenantId!==tenantId||!sha(r.sha256)||r.selected.length!==selected.length||!selected.every(p=>r.selected.some(s=>Object.entries({...identity(s),decision:s.decision,note:s.note}).every(([k,v])=>p[k as keyof Selection]===v))))throw Error('The exact independently reviewed preparations did not match.');
  setReview(r);setConfirmed(false);
 });}
 function apply(){void run(async signal=>{
  if(!review||!confirmed||!canWrite)return;
  const command=pending??{selections:review.selected.map(r=>({...identity(r),decision:r.decision,note:r.note})),requestId:crypto.randomUUID(),expectedSha256:review.sha256,confirmedInternalOnly:true as const};
  setPending(command);setLookup(command.requestId);let result:{receipt:Receipt};
  try{result=await api(signal,'/apply',command);}
  catch(e){if(!pending&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);clear();throw e;}try{result=await api(signal,'/receipts/'+command.requestId);}catch{throw e;}}
  const r=result.receipt;
  if(r.requestId!==command.requestId||r.decisions.length!==command.selections.length||!command.selections.every(p=>r.decisions.some(d=>d.projectId===p.projectId&&d.inspectionId===p.inspectionId&&d.preparationId===p.preparationId&&d.decision===p.decision&&sha(d.decisionSha256)&&!!d.decisionId)))throw Error('The exact native review receipt did not match.');
  const next=await api<{candidates:Candidate[];truncated:boolean}>(signal,'');if(!Array.isArray(next.candidates))throw Error('Original decision recorded; current queue requires refresh. Check the original receipt.');
  setRows(next.candidates);setTruncated(next.truncated);setReceipt(r);setPending(undefined);setReview(undefined);setSelection({});setConfirmed(false);
 });}
 return <section aria-label="Daily independent preinspection review" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Daily independent preinspection review</h3><p>Review prepared scheduled inspections across projects. Only current evidence not authored or prepared by you is eligible. Accept or return each exact preparation internally; no official inspection result or appointment changes.</p>
  {error&&<p role="alert">{error}</p>}
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||singlePending} onClick={load}>Load independent inspection review queue</button>
  {truncated&&<p>First 200 scheduled preparation rows examined; this is not a complete inventory.</p>}
  {rows&&rows.length===0&&<p>No current independent preparation review is available.</p>}
  {rows?.map(r=><article key={r.inspectionId} style={{display:'grid',gap:space.xs,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.head.title}</strong><p>{r.head.scheduledDate} - {r.head.authority} - {r.trade} / {r.templateTitle}</p>
   <p>{r.preparationNote}</p><ul>{r.evidence.map(e=><li key={e.sourceId}>{e.label}: {e.reference} ({e.observed})</li>)}</ul>
   <button type="button" style={buttonStyles.secondary} disabled={busy||singlePending} onClick={()=>openJob(r.projectId,r.inspectionId,r.head.permitId)}>Open native inspection</button>
   {canWrite&&<><label><input type="checkbox" checked={!!selection[r.inspectionId]} disabled={busy||!!pending||!!single||(!selection[r.inspectionId]&&selected.length>=20)} onChange={e=>edit(r.inspectionId,e.target.checked?{decision:'accept',note:''}:null)}/> Select {r.head.title} for reviewed decision</label>
    {selection[r.inspectionId]&&<><label>Independent decision for {r.head.title}<select style={field} disabled={busy||!!pending||!!single} value={selection[r.inspectionId].decision} onChange={e=>edit(r.inspectionId,{...selection[r.inspectionId],decision:e.target.value as 'accept'|'return'})}><option value="accept">Accept internal preparation</option><option value="return">Return for corrected evidence</option></select></label>
    <label>Review findings for {r.head.title}<textarea style={field} disabled={busy||!!pending||!!single} value={selection[r.inspectionId].note} onChange={e=>edit(r.inspectionId,{...selection[r.inspectionId],note:e.target.value})} maxLength={750}/></label></>}</>}
  </article>)}
  {canWrite&&rows&&<button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||!!single||selected.length<2||selected.some(r=>r.note.length<6)} onClick={prepare}>Review selected independent decisions</button>}
  {canWrite&&selected.length===1&&!review&&!pending&&!single&&<button type="button" style={buttonStyles.primary} disabled={busy||selected[0].note.length<6} onClick={()=>{const candidate=rows?.find(r=>r.inspectionId===selected[0].inspectionId);if(candidate)setSingle({candidate,selection:selected[0]});}}>Review one exact preparation</button>}
  {single&&<><ConstructionSinglePreinspectionReview key={single.candidate.preparationId} tenantId={tenantId} candidate={single.candidate} decision={single.selection.decision} note={single.selection.note} canWrite={canWrite} onPending={setSinglePending} onOriginal={()=>openJob(single.candidate.projectId,single.candidate.inspectionId,single.candidate.head.permitId)}/><button type="button" style={buttonStyles.secondary} disabled={singlePending||busy} onClick={load}>Finish single review and refresh queue</button></>}
  {review&&<section aria-label="Exact readiness decisions review"><h4>{review.selected.length} independently reviewed preparations</h4>{review.selected.map(r=><p key={r.inspectionId}>{r.head.title} / {r.head.scheduledDate}: {r.decision==='accept'?'Accept internal preparation':'Return for corrected evidence'} - {r.note}</p>)}
   <label><input type="checkbox" checked={confirmed} disabled={busy||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed all exact evidence references and confirm internal decisions only.</label><button type="button" style={buttonStyles.primary} disabled={busy||!confirmed||!canWrite} onClick={apply}>{pending?'Retry exact independent decision batch':'Record all reviewed readiness decisions'}</button></section>}
  {pending&&<p>Original review request: {pending.requestId}. Retry only this exact command if response was uncertain.</p>}
  {!pending&&!single&&<><label>Original independent review request ID<input style={field} value={lookup} onChange={e=>setLookup(e.target.value)}/></label><button type="button" style={buttonStyles.secondary} disabled={busy||!lookup.trim()} onClick={()=>void run(async signal=>{const {receipt:r}=await api<{receipt:Receipt}>(signal,'/receipts/'+encodeURIComponent(lookup.trim()));if(r.requestId!==lookup.trim()||!Array.isArray(r.decisions))throw Error('The recovered readiness receipt did not match.');setReceipt(r);})}>Load original independent review receipt</button></>}
  {receipt&&<p role="status">{receipt.decisions.length} exact native internal readiness decisions recorded. No official inspection result changed. Request ID: {receipt.requestId}</p>}
 </section>;
}
