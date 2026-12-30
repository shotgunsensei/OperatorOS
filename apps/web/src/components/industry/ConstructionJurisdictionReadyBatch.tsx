'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Template={id:string;version:number;title:string;authority:string;labels:string[];digest:string};
type Selection={projectId:string;permitId:string;permitVersion:number;draftVersion:number;reviewToken:string;sourceReviewId:string;sourceDigest:string};
type Candidate=Selection&{projectTitle:string;title:string;authority:string;sourceReviewedAt:string;requirements:{label:string;reference:string}[];previousDigest:string|null};
type Review={anchorProjectId:string;anchorPermitId:string;sha256:string;template:Template;selected:Omit<Candidate,'projectTitle'>[]};
type Input={templateId:string;templateVersion:number;templateDigest:string;permits:Selection[]};
type Command={input:Input;requestId:string;expectedSha256:string;confirmedInternalReadiness:true};
type Receipt={id:string;requestId:string;templateDigest:string;packets:{projectId:string;permitId:string;packetId:string;digest:string;serial:number;sourceReviewId:string}[]};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const sha=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const exact=(p:Selection,r:Selection)=>p.projectId===r.projectId&&p.permitId===r.permitId&&p.permitVersion===r.permitVersion&&p.draftVersion===r.draftVersion&&p.reviewToken===r.reviewToken&&p.sourceReviewId===r.sourceReviewId&&p.sourceDigest===r.sourceDigest;
const pick=({projectId,permitId,permitVersion,draftVersion,reviewToken,sourceReviewId,sourceDigest}:Selection):Selection=>({projectId,permitId,permitVersion,draftVersion,reviewToken,sourceReviewId,sourceDigest});
export function ConstructionJurisdictionReadyBatch({tenantId,projectId,permitId,template,disabled,onRefresh}:{tenantId:string;projectId:string;permitId:string;template:Template;disabled:boolean;onRefresh:()=>Promise<void>}){
 const [candidates,setCandidates]=useState<Candidate[]>(),[truncated,setTruncated]=useState(false),[chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<Review>(),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<Receipt>(),[lookup,setLookup]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const ctrl=useRef<AbortController>(),running=useRef(false);
 const root='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/permits/'+encodeURIComponent(permitId)+'/submission-packets/jurisdiction-library';
 const basis={templateId:template.id,templateVersion:template.version,templateDigest:template.digest};
 useEffect(()=>()=>ctrl.current?.abort(),[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(disabled||running.current)return;const c=new AbortController();ctrl.current=c;running.current=true;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'The exact readiness batch could not be confirmed.');}
  finally{if(ctrl.current===c){running.current=false;ctrl.current=undefined;if(!c.signal.aborted)setBusy(false);}}
 }
 async function api<T>(signal:AbortSignal,path:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen permit.');
  const r=await fetch(root+path,{method:body?'POST':'GET',signal,cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
  const result=await r.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen permit.');
  if(!r.ok)throw Object.assign(Error(result.error??'The exact readiness batch could not be confirmed.'),{status:r.status});return result as T;
 }
 const clear=()=>{setReview(undefined);setChecked(false);setReceipt(undefined);};
 function load(){void run(async signal=>{
  const r=await api<{template:Template;candidates:Candidate[];truncated:boolean}>(signal,'/readiness-candidates',basis);
  if(r.template.digest!==template.digest||!Array.isArray(r.candidates)||r.candidates.some(c=>!sha(c.reviewToken)||!sha(c.sourceDigest)||!c.sourceReviewId))throw Error('The exact source-reviewed permit list could not be verified.');
  setCandidates(r.candidates);setTruncated(r.truncated);setChosen([]);clear();
 });}
 function prepare(){void run(async signal=>{
  const permits=(candidates??[]).filter(c=>chosen.includes(c.permitId)).map(pick);
  if(permits.length!==chosen.length||permits.length<2)return;
  const {review:r}=await api<{review:Review}>(signal,'/readiness-review',{...basis,permits});
  if(r.anchorProjectId!==projectId||r.anchorPermitId!==permitId||r.template.digest!==template.digest||!sha(r.sha256)||r.selected.length!==permits.length||!permits.every(p=>r.selected.some(s=>exact(p,s))))throw Error('The exact reviewed sources did not match.');
  setReview(r);setChecked(false);
 });}
 function freeze(){void run(async signal=>{
  if(!review||!checked)return;
  const command=pending??{input:{...basis,permits:review.selected.map(pick)},requestId:crypto.randomUUID(),expectedSha256:review.sha256,confirmedInternalReadiness:true as const};
  setPending(command);setLookup(command.requestId);
  let result:{receipt:Receipt};
  try{result=await api(signal,'/readiness-freeze',command);}
  catch(e){if(!pending&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);clear();throw e;}try{result=await api(signal,'/readiness-receipts/'+command.requestId);}catch{throw e;}}
  const r=result.receipt;
  if(r.requestId!==command.requestId||r.templateDigest!==template.digest||r.packets.length!==command.input.permits.length||!command.input.permits.every(p=>r.packets.some(x=>x.projectId===p.projectId&&x.permitId===p.permitId&&x.sourceReviewId===p.sourceReviewId&&sha(x.digest)&&!!x.packetId)))throw Error('The exact readiness receipt did not match.');
  setReceipt(r);setPending(undefined);setReview(undefined);setChecked(false);setCandidates(undefined);setChosen([]);
 });}
 return <details><summary>Freeze source-reviewed permit packets together</summary><section aria-label="Cross-job internal packet readiness" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Only pending or denied permits with this exact saved jurisdiction edition and their own current verified document review may participate. Freeze immutable internal packets together; no authority filing, receipt, or status change is made.</p>
  {error&&<p role="alert">{error}</p>}
  <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={load}>Find source-reviewed permit drafts</button>
  {truncated&&<p>First 200 matching draft records checked. This is a bounded list.</p>}
  {candidates&&<>{!candidates.length&&<p>No drafts have all current source reviews ready to freeze.</p>}{candidates.map(c=><label key={c.permitId}><input type="checkbox" checked={chosen.includes(c.permitId)} disabled={busy||disabled||!!pending||(!chosen.includes(c.permitId)&&chosen.length>=20)} onChange={e=>{setChosen(old=>e.target.checked?[...old,c.permitId]:old.filter(id=>id!==c.permitId));clear();}}/> {c.projectTitle} / {c.title}, checklist V{c.draftVersion}; {c.requirements.length} reviewed references</label>)}
   <button type="button" style={button} disabled={busy||disabled||!!pending||chosen.length<2} onClick={prepare}>Review exact packet readiness batch</button></>}
  {review&&<section aria-label="Exact cross-job packet readiness review"><h4>{review.selected.length} internally source-reviewed packets</h4>{review.selected.map(r=><article key={r.permitId}><h5>{r.title}</h5><p>Exact source review {r.sourceReviewedAt.slice(0,10)} / checklist V{r.draftVersion}</p><ul>{r.requirements.map(d=><li key={d.label}>{d.label}: {d.reference}</li>)}</ul></article>)}
   <label><input type="checkbox" checked={checked} disabled={busy||disabled||!!pending} onChange={e=>setChecked(e.target.checked)}/> I reviewed all selected exact source records; this freezes only internal reference packets.</label>
   <button type="button" style={buttonStyles.primary} disabled={busy||disabled||!checked} onClick={freeze}>{pending?'Retry exact readiness freeze':'Freeze all reviewed internal packets'}</button></section>}
  {pending&&<p>Original readiness request: {pending.requestId}. Retry only the exact request after an uncertain response.</p>}
  {!pending&&<><label>Original readiness request ID<input style={{width:'100%',boxSizing:'border-box',minHeight:44}} value={lookup} onChange={e=>setLookup(e.target.value)}/></label><button type="button" style={button} disabled={busy||disabled||!lookup.trim()} onClick={()=>void run(async signal=>{const {receipt:r}=await api<{receipt:Receipt}>(signal,'/readiness-receipts/'+encodeURIComponent(lookup.trim()));if(r.requestId!==lookup.trim()||r.templateDigest!==template.digest||!Array.isArray(r.packets))throw Error('The retained readiness receipt did not match.');setReceipt(r);})}>Load original readiness batch receipt</button></>}
  {receipt&&<section role="status"><p>{receipt.packets.length} native internal packets frozen. Nothing was filed or approved by a jurisdiction.</p><p>Request ID: {receipt.requestId}</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void onRefresh()}>Refresh current packet history</button></section>}
 </section></details>;
}
