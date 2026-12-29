'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Candidate={projectId:string;inspectionId:string;planId:string;planSha256:string;preparationId:string;preparationSha256:string;head:{title:string;scheduledDate:string;permitId:string;authority:string};templateTitle:string;trade:string;preparationNote:string;evidence:{label:string;category:string;sourceId:string;sourceVersion:number;title:string;reference:string;observed:string}[]};
type Command={requestId:string;planId:string;preparationId:string;preparationSha256:string;decision:'accept'|'return';note:string};
type Row=Record<string,unknown>;
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionSinglePreinspectionReview({tenantId,candidate,decision,note,canWrite,onPending,onOriginal}:{tenantId:string;candidate:Candidate;decision:Command['decision'];note:string;canWrite:boolean;onPending:(pending:boolean)=>void;onOriginal:()=>void}){
 const [ready,setReady]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<Row>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null),write=useRef(canWrite);write.current=canWrite;
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(candidate.projectId)+'/inspections/'+encodeURIComponent(candidate.inspectionId)+'/preinspection-plan';
 useEffect(()=>()=>active.current?.abort(),[]);
 useEffect(()=>{onPending(busy||!!pending);},[busy,pending,onPending]);useEffect(()=>()=>onPending(false),[onPending]);
 async function request(signal:AbortSignal,command?:Command){
  if(signal.aborted||getActiveTenantId()!==tenantId||command&&!write.current)throw Error('Current organization or access changed.');
  const r=await fetch(path+(command?'/decision':''),{signal,method:command?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(command?{body:JSON.stringify(command)}:{})});
  const result:unknown=await r.json();if(!r.ok||signal.aborted||getActiveTenantId()!==tenantId||!r.headers.get('cache-control')?.includes('no-store')||!object(result))throw Error('Exact private preparation response could not be verified.');return result;
 }
 async function read(signal:AbortSignal){const r=await request(signal);if(!object(r.head)||r.head.projectId!==candidate.projectId||r.head.inspectionId!==candidate.inspectionId||!Array.isArray(r.decisions)||r.decisions.length>100||!object(r.current))throw Error('Original preparation history unavailable.');return r;}
 function reviewMatches(r:Row){
  const h=r.head,current=r.current;if(!object(h)||!object(current)||current.canReview!==true||current.current!==true||!object(current.plan)||!object(current.preparation))return false;
  const p=current.plan,q=current.preparation;
  if(h.title!==candidate.head.title||h.scheduledDate!==candidate.head.scheduledDate||h.permitId!==candidate.head.permitId||h.authority!==candidate.head.authority||p.id!==candidate.planId||p.sha256!==candidate.planSha256||!hash(p.sha256)||q.id!==candidate.preparationId||q.sha256!==candidate.preparationSha256||!hash(q.sha256)||!object(p.facts)||!object(p.facts.template)||p.facts.template.title!==candidate.templateTitle||p.facts.template.trade!==candidate.trade||!object(q.facts)||q.facts.note!==candidate.preparationNote||q.facts.planId!==candidate.planId||q.facts.planSha256!==candidate.planSha256||!Array.isArray(q.facts.evidence)||q.facts.evidence.length!==candidate.evidence.length)return false;
  return candidate.evidence.every((e,i)=>{const x=(q.facts as Row).evidence as unknown[],v=x[i];return object(v)&&v.label===e.label&&v.category===e.category&&object(v.source)&&v.source.id===e.sourceId&&v.source.version===e.sourceVersion&&v.source.title===e.title&&v.source.reference===e.reference&&v.source.observed===e.observed;});
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');void fn(c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Independent preparation review unavailable.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});}
 function load(){setReady(false);setConfirmed(false);run(async signal=>{if(!reviewMatches(await read(signal)))throw Error('The current independent readiness evidence changed. Refresh the queue.');setReady(true);});}
 function exact(result:unknown,c:Command):result is Row{return object(result)&&!!result.id&&result.requestId===c.requestId&&hash(result.sha256)&&object(result.facts)&&result.facts.projectId===candidate.projectId&&result.facts.inspectionId===candidate.inspectionId&&result.facts.planId===c.planId&&result.facts.planSha256===candidate.planSha256&&result.facts.preparationId===c.preparationId&&result.facts.preparationSha256===c.preparationSha256&&result.facts.decision===c.decision&&result.facts.note===c.note;}
 async function recover(signal:AbortSignal,c:Command,direct?:unknown){
  const r=await read(signal),matches=(r.decisions as unknown[]).filter(x=>exact(x,c)),saved=matches[0];
  if(matches.length!==1||!exact(saved,c)||direct&&(!exact(direct,c)||direct.id!==saved.id))throw Error('Original independent decision unconfirmed. Recheck this exact request before any separate decision.');
  setReceipt(saved);setPending(undefined);setConfirmed(false);
 }
 function save(retry=false){if(!write.current||!ready||(!confirmed&&!retry)||busy||receipt||retry&&!pending)return;
  const command=pending??{requestId:crypto.randomUUID(),planId:candidate.planId,preparationId:candidate.preparationId,preparationSha256:candidate.preparationSha256,decision,note};
  run(async signal=>{if(!retry&&!reviewMatches(await read(signal)))throw Error('Current preparation changed. No decision was sent.');setPending(command);
   let direct:unknown;try{const r=await request(signal,command);direct=r.decision;}catch{/* Recover only original request from retained native history. */}await recover(signal,command,direct);
  });
 }
 return <section aria-label="Single independent readiness decision" style={{...cardStyle,...stack,padding:space.sm}}>
  <strong>{candidate.head.title} / {candidate.trade}</strong><p>Review actual evidence for one exact preparation without waiting for a second inspection. No official result, booking or legal determination is changed.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||!!receipt} onClick={load}>Load exact preparation for this decision</button>
  {error&&<p role="alert">{error}</p>}
  {ready&&<><p>{candidate.preparationNote}</p><ul>{candidate.evidence.map(e=><li key={e.sourceId}>{e.label}: {e.reference} / revision {e.sourceVersion} / observed {e.observed}</li>)}</ul><p>{decision==='accept'?'Accept internal preparation':'Return for corrected evidence'}: {note}</p></>}
  {ready&&!pending&&!receipt&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed this exact readiness evidence for an internal decision only.</label><button type="button" style={buttonStyles.primary} disabled={busy||!confirmed||!canWrite} onClick={()=>save()}>Record single readiness decision</button></>}
  {pending&&<><p>Original request: {pending.requestId}. Recover only this request.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>run(signal=>recover(signal,pending))}>Recheck original single decision</button><button type="button" style={buttonStyles.secondary} disabled={busy||!canWrite} onClick={()=>save(true)}>Retry exact original decision</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={onOriginal}>Inspect original inspection without another decision</button></>}
  {receipt&&<p role="status">Exact single native readiness decision recorded: {String(receipt.id)}. No official inspection result changed.</p>}
 </section>;
}
