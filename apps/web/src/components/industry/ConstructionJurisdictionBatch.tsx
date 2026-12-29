'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Template={id:string;version:number;title:string;authority:string;labels:string[];digest:string};
type Selection={projectId:string;permitId:string;permitVersion:number;draftVersion:number};
type Candidate=Selection&{projectTitle:string;permitTitle:string;status:string;existingReferenceCount:number;additions:number};
type Requirement={label:string;reference:string};
type Review={anchorProjectId:string;anchorPermitId:string;sha256:string;template:Template;selected:(Selection&{title:string;existing:Requirement[];merged:Requirement[];missing:string[]})[]};
type Input={templateId:string;templateVersion:number;templateDigest:string;permits:Selection[]};
type Command={input:Input;requestId:string;expectedSha256:string;confirmedInternalDrafts:true};
type Receipt={id:string;requestId:string;templateDigest:string;applied:{projectId:string;permitId:string;applicationId:string;draftVersion:number}[]};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export function ConstructionJurisdictionBatch({tenantId,projectId,permitId,template,disabled,onRefresh}:{tenantId:string;projectId:string;permitId:string;template:Template;disabled:boolean;onRefresh:()=>Promise<void>}){
 const [candidates,setCandidates]=useState<Candidate[]>(),[truncated,setTruncated]=useState(false),[chosen,setChosen]=useState<string[]>([]),[review,setReview]=useState<Review>(),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<Receipt>(),[lookup,setLookup]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const ctrl=useRef<AbortController>(),running=useRef(false);
 const root='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/permits/'+encodeURIComponent(permitId)+'/submission-packets/jurisdiction-library';
 const templateBasis={templateId:template.id,templateVersion:template.version,templateDigest:template.digest};
 useEffect(()=>()=>ctrl.current?.abort(),[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(disabled||running.current)return;const c=new AbortController();ctrl.current=c;running.current=true;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'The exact batch could not be confirmed.');}
  finally{if(ctrl.current===c){running.current=false;ctrl.current=undefined;if(!c.signal.aborted)setBusy(false);}}
 }
 async function api<T>(signal:AbortSignal,path:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen permit.');
  const r=await fetch(root+path,{method:body?'POST':'GET',signal,cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
  const result=await r.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen permit.');
  if(!r.ok)throw Object.assign(Error(result.error??'The exact batch could not be confirmed.'),{status:r.status});return result as T;
 }
 const clear=()=>{setReview(undefined);setChecked(false);setReceipt(undefined);};
 function load(){void run(async signal=>{const r=await api<{template:Template;candidates:Candidate[];truncated:boolean}>(signal,'/batch-candidates',templateBasis);
  if(r.template.digest!==template.digest||!Array.isArray(r.candidates))throw Error('The exact jurisdiction edition changed.');setCandidates(r.candidates);setTruncated(r.truncated);setChosen([]);clear();
 });}
 function prepare(){void run(async signal=>{
  const permits=(candidates??[]).filter(c=>chosen.includes(c.permitId)).map(({projectId,permitId,permitVersion,draftVersion})=>({projectId,permitId,permitVersion,draftVersion}));
  if(permits.length!==chosen.length||permits.length<2)return;
  const {review:r}=await api<{review:Review}>(signal,'/batch-review',{...templateBasis,permits});
  if(r.anchorProjectId!==projectId||r.anchorPermitId!==permitId||r.template.digest!==template.digest||!/^[a-f0-9]{64}$/.test(r.sha256)||r.selected.length!==permits.length||!permits.every(p=>r.selected.some(s=>s.projectId===p.projectId&&s.permitId===p.permitId&&s.permitVersion===p.permitVersion&&s.draftVersion===p.draftVersion)))throw Error('The exact reviewed permit set did not match.');
  setReview(r);setChecked(false);
 });}
 function apply(){void run(async signal=>{
  if(!review||!checked)return;
  const cmd=pending??{input:{...templateBasis,permits:review.selected.map(({projectId,permitId,permitVersion,draftVersion})=>({projectId,permitId,permitVersion,draftVersion}))},requestId:crypto.randomUUID(),expectedSha256:review.sha256,confirmedInternalDrafts:true as const};
  setLookup(cmd.requestId);setPending(cmd);
  let result:{receipt:Receipt};
  try{result=await api(signal,'/batch-apply',cmd);}
  catch(e){if(!pending&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);clear();throw e;}
   try{result=await api(signal,'/batch-receipts/'+cmd.requestId);}catch{throw e;}}
  const r=result.receipt;
  if(r.requestId!==cmd.requestId||r.templateDigest!==template.digest||r.applied.length!==cmd.input.permits.length||!cmd.input.permits.every(p=>r.applied.some(a=>a.projectId===p.projectId&&a.permitId===p.permitId&&a.draftVersion===p.draftVersion+1&&!!a.applicationId)))throw Error('The exact batch receipt did not match.');
  setReceipt(r);setReview(undefined);setChecked(false);setPending(undefined);setCandidates(undefined);setChosen([]);
 });}
 return <details><summary>Apply this edition across pre-filing permits</summary>
 <section aria-label="Cross-job jurisdiction checklist application" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <p>{template.title} V{template.version} / {template.authority}. Select pending or denied permits sharing this recorded jurisdiction. Existing references and extra requirements stay; existing frozen packets remain historical. Each new draft still needs its own document review and internal freeze.</p>
  {error&&<p role="alert">{error}</p>}
  <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={load}>Find matching pre-filing permits</button>
  {truncated&&<p>First 500 pending or denied permit rows were checked. This list is bounded, not a complete inventory.</p>}
  {candidates&&<>{!candidates.length&&<p>No eligible matching drafts found.</p>}
   {candidates.map(c=><label key={c.permitId}><input type="checkbox" disabled={busy||disabled||!!pending||(!chosen.includes(c.permitId)&&chosen.length>=20)} checked={chosen.includes(c.permitId)} onChange={e=>{setChosen(old=>e.target.checked?[...old,c.permitId]:old.filter(id=>id!==c.permitId));clear();}}/> {c.projectTitle} / {c.permitTitle} - {c.status}, draft V{c.draftVersion}; {c.existingReferenceCount} existing references, {c.additions} new requirements</label>)}
   <button type="button" style={button} disabled={busy||disabled||!!pending||chosen.length<2} onClick={prepare}>Review all selected permit drafts</button></>}
  {review&&<section aria-label="Exact reviewed jurisdiction batch"><h4>{review.selected.length} native permit drafts</h4>{review.selected.map(p=><article key={p.permitId}><h5>{p.title}</h5><ul>{p.merged.map(d=><li key={d.label}>{d.label}: {d.reference||'Missing reference'}</li>)}</ul><p>{p.missing.length} references still missing.</p></article>)}
   <label><input type="checkbox" disabled={busy||disabled||!!pending} checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed every exact saved permit draft and confirm internal checklist changes only.</label>
   <button type="button" style={buttonStyles.primary} disabled={busy||disabled||!checked} onClick={apply}>{pending?'Retry exact checklist batch':'Apply reviewed edition to all selected permits'}</button>
  </section>}
  {pending&&<p>Original request: {pending.requestId}. An uncertain response may be retried with the same exact request.</p>}
  {!pending&&<><label>Original batch request ID<input style={{width:'100%',boxSizing:'border-box',minHeight:44}} value={lookup} onChange={e=>setLookup(e.target.value)}/></label><button type="button" style={button} disabled={busy||disabled||!lookup.trim()} onClick={()=>void run(async signal=>{const {receipt:r}=await api<{receipt:Receipt}>(signal,'/batch-receipts/'+encodeURIComponent(lookup.trim()));if(r.requestId!==lookup.trim()||r.templateDigest!==template.digest||!Array.isArray(r.applied))throw Error('The retained receipt did not match this edition.');setReceipt(r);})}>Load original checklist batch receipt</button></>}
  {receipt&&<section role="status"><p>{receipt.applied.length} native permit drafts updated. Nothing was filed or marked ready.</p><p>Request ID: {receipt.requestId}</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void onRefresh()}>Refresh current permit checklist</button></section>}
 </section></details>;
}
