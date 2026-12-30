'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Requirement={label:string;category:string};
type Evidence={id:string;version:number;title:string;category:string;reference:string;observed:string};
type Selected={requirementIndex:number;evidenceId:string;evidenceVersion:number};
type Basis={planId:string;planSha256:string;preparationId:string;preparationSha256:string;returnId:string;returnSha256:string};
type Input=Basis&{evidence:Selected[];note:string};
type Review=Basis&{projectId:string;inspectionId:string;returnNote:string;sha256:string;evidence:{requirementIndex:number;label:string;category:string;source:Evidence}[];note:string};
type Command={input:Input;requestId:string;expectedSha256:string;confirmedCorrectedEvidence:true};
type Receipt={id:string;requestId:string;projectId:string;inspectionId:string;returnId:string;previousPlanId:string;reviewSha256:string;planId:string;planSha256:string;preparationId:string;preparationSha256:string};
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const field={width:'100%',boxSizing:'border-box' as const,minHeight:44};
export function ConstructionReturnedPreparation({tenantId,projectId,inspectionId,basis,requirements,evidence,previous,returnNote,onRefresh}:{tenantId:string;projectId:string;inspectionId:string;basis:Basis;requirements:Requirement[];evidence:Evidence[];previous:{requirementIndex:number;source:Evidence}[];returnNote:string;onRefresh:()=>void}){
 const [sources,setSources]=useState<Record<number,string>>(()=>Object.fromEntries(previous.map(p=>[p.requirementIndex,p.source.id]))),[note,setNote]=useState(''),[review,setReview]=useState<Review>(),[pending,setPending]=useState<Command>(),[confirmed,setConfirmed]=useState(false),[receipt,setReceipt]=useState<Receipt>(),[lookup,setLookup]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const running=useRef<AbortController|null>(null);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspections/'+encodeURIComponent(inspectionId)+'/preinspection-plan';
 useEffect(()=>()=>running.current?.abort(),[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(running.current)return;const c=new AbortController();running.current=c;setBusy(true);setError('');try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'The exact correction could not be confirmed.');}finally{if(running.current===c){running.current=null;if(!c.signal.aborted)setBusy(false);}}}
 async function api<T>(signal:AbortSignal,url:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen inspection.');
  const res=await fetch(path+url,{signal,method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const result=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen inspection.');
  if(!res.ok)throw Object.assign(Error(result.error??'The exact correction was refused.'),{status:res.status});return result as T;
 }
 const clear=()=>{setReview(undefined);setConfirmed(false);setReceipt(undefined);};
 const chosen=requirements.map((r,i)=>evidence.find(e=>e.id===sources[i]&&e.category===r.category));
 const changed=chosen.some((e,i)=>e&&e.id!==previous.find(p=>p.requirementIndex===i)?.source.id);
 function input():Input|undefined{if(chosen.some(x=>!x)||new Set(chosen.map(e=>e?.id)).size!==requirements.length||!changed||note.trim().length<6)return undefined;
  return {...basis,evidence:chosen.map((e,i)=>({requirementIndex:i,evidenceId:e!.id,evidenceVersion:e!.version})),note:note.trim()};}
 function prepare(){void run(async signal=>{const c=input();if(!c)return;const {review:r}=await api<{review:Review}>(signal,'/corrected-review',c);
  if(r.projectId!==projectId||r.inspectionId!==inspectionId||!sha(r.sha256)||r.note!==c.note||Object.entries(basis).some(([k,v])=>r[k as keyof Basis]!==v)||r.evidence.length!==c.evidence.length||!c.evidence.every(e=>r.evidence.some(x=>x.requirementIndex===e.requirementIndex&&x.source.id===e.evidenceId&&x.source.version===e.evidenceVersion)))throw Error('The exact corrected evidence review did not match.');
  setReview(r);setConfirmed(false);
 });}
 function submit(){void run(async signal=>{
  if(!review||!confirmed)return;
  const command=pending??{input:{...basis,evidence:review.evidence.map(e=>({requirementIndex:e.requirementIndex,evidenceId:e.source.id,evidenceVersion:e.source.version})),note:review.note},requestId:crypto.randomUUID(),expectedSha256:review.sha256,confirmedCorrectedEvidence:true as const};
  setPending(command);setLookup(command.requestId);let result:{receipt:Receipt};
  try{result=await api(signal,'/corrected-submit',command);}catch(e){if(!pending&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);clear();throw e;}try{result=await api(signal,'/corrected-receipts/'+command.requestId);}catch{throw e;}}
  const r=result.receipt;if(r.requestId!==command.requestId||r.projectId!==projectId||r.inspectionId!==inspectionId||r.returnId!==basis.returnId||r.previousPlanId!==basis.planId||r.reviewSha256!==command.expectedSha256||!r.planId||!r.preparationId||!sha(r.planSha256)||!sha(r.preparationSha256))throw Error('The corrected native preparation receipt did not match the reviewed evidence.');
  setReceipt(r);setReview(undefined);setPending(undefined);setConfirmed(false);
 });}
 return <details><summary>Correct this returned preparation in one step</summary>
 <section aria-label="Corrected preparation successor" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Manager return: {returnNote}. Retain the returned evidence and create a new native plan plus corrected submission together. Record at least one new actual reference after the return; a different manager must still review.</p>
  {error&&<p role="alert">{error}</p>}
  <fieldset disabled={busy||!!pending||!!receipt} style={{display:'grid',gap:space.sm,minWidth:0}}>
   {requirements.map((r,i)=><label key={i}>{r.label} - prior reference {previous.find(p=>p.requirementIndex===i)?.source.reference??'unavailable'}<select style={field} value={sources[i]??''} onChange={e=>{setSources(old=>({...old,[i]:e.target.value}));clear();}}><option value="">Choose exact corrected reference</option>{evidence.filter(e=>e.category===r.category).map(e=><option key={e.id} value={e.id} disabled={Object.entries(sources).some(([j,v])=>Number(j)!==i&&v===e.id)}>{e.title} - {e.reference} ({e.observed})</option>)}</select></label>)}
   <label>Corrected preparation findings<textarea style={field} maxLength={750} value={note} onChange={e=>{setNote(e.target.value);clear();}}/></label>
   <button type="button" style={buttonStyles.secondary} disabled={!input()} onClick={prepare}>Review corrected successor evidence</button>
  </fieldset>
  {review&&<section aria-label="Exact corrected successor review"><h4>Corrected preparation</h4><p>{review.note}</p><ul>{review.evidence.map(e=><li key={e.source.id}>{e.label}: {e.source.reference}</li>)}</ul>
   <label><input type="checkbox" checked={confirmed} disabled={busy||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the actual corrected references; submit for independent internal review only.</label>
   <button type="button" style={buttonStyles.primary} disabled={busy||!confirmed} onClick={submit}>{pending?'Retry exact corrected submission':'Create successor and submit corrected preparation'}</button></section>}
  {pending&&<p>Original corrected request: {pending.requestId}. Retry the exact command only after an uncertain response.</p>}
  {!pending&&<><label>Original correction request ID<input style={field} value={lookup} onChange={e=>setLookup(e.target.value)}/></label><button type="button" style={buttonStyles.secondary} disabled={busy||!lookup.trim()} onClick={()=>void run(async signal=>{const {receipt:r}=await api<{receipt:Receipt}>(signal,'/corrected-receipts/'+encodeURIComponent(lookup.trim()));if(r.requestId!==lookup.trim()||r.projectId!==projectId||r.inspectionId!==inspectionId||!sha(r.preparationSha256))throw Error('The retained correction receipt did not match.');setReceipt(r);})}>Load original correction receipt</button></>}
  {receipt&&<div role="status"><p>Corrected native preparation submitted for independent review. Prior return retained; no official result changed.</p><p>Request ID: {receipt.requestId}</p><button type="button" style={buttonStyles.secondary} onClick={onRefresh}>Refresh current preparation</button></div>}
 </section></details>;
}
