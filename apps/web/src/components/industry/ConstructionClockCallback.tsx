'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Clock={id:string;receiptSha256:string;review:{target:{label:string};term:{reference:string};startsOn:string;endsOn:string}};
type Input={activationId:string;activationSha256:string;title:string;reported:string;due:string;contact:string;note:string;reportReference:string};
type Review=Input&{projectId:string;targetLabel:string;termReference:string;startsOn:string;endsOn:string;dateFinding:string;legalCoverageDetermined:false;dispatchRecorded:false;sha256:string};
type Receipt={id:string;requestId:string;claimId:string;snapshot:Omit<Review,'contact'|'note'>};
type Command={input:Input;requestId:string;expectedSha256:string;confirmedReportedOnly:true};
const field={width:'100%',boxSizing:'border-box' as const,minHeight:44};
const findings:Record<string,string>={before_recorded_start:'Reported before written start',after_recorded_end:'Reported after written expiry',within_recorded_dates:'Reported within recorded date interval'};
export function ConstructionClockCallback({tenantId,projectId,clocks,openClaim}:{tenantId:string;projectId:string;clocks:Clock[];openClaim:(id:string)=>void}){
 const [clockId,setClockId]=useState(''),[review,setReview]=useState<Review>(),[input,setInput]=useState<Input>(),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<Receipt>(),[lookup,setLookup]=useState(''),[confirmed,setConfirmed]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState('');
 const ctrl=useRef<AbortController>(),busy=useRef(false);
 const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty-clock';
 useEffect(()=>()=>ctrl.current?.abort(),[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(busy.current)return;const c=new AbortController();ctrl.current=c;busy.current=true;setWorking(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Exact callback not confirmed.');}
  finally{if(ctrl.current===c){ctrl.current=undefined;busy.current=false;if(!c.signal.aborted)setWorking(false);}}
 }
 async function api<T>(signal:AbortSignal,url:string,body?:object):Promise<T>{
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');
  const r=await fetch(base+url,{signal,method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
  const result=await r.json();
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');
  if(!r.ok)throw Object.assign(Error(result.error??'Exact callback could not be verified.'),{status:r.status});
  return result as T;
 }
 const clear=()=>{setReview(undefined);setInput(undefined);setConfirmed(false);setReceipt(undefined);};
 function prepare(e:FormEvent<HTMLFormElement>){e.preventDefault();const selected=clocks.find(c=>c.id===clockId);if(!selected)return;
  const f=new FormData(e.currentTarget),read=(key:string)=>String(f.get(key)??'').trim();
  const data={activationId:selected.id,activationSha256:selected.receiptSha256,title:read('title'),reported:read('reported'),due:read('due'),contact:read('contact'),note:read('note'),reportReference:read('reportReference')};
  clear();void run(async signal=>{
   const {review:r}=await api<{review:Review}>(signal,'/callback-review',data);
   if(r.projectId!==projectId||r.legalCoverageDetermined!==false||r.dispatchRecorded!==false||!findings[r.dateFinding]||!/^[a-f0-9]{64}$/.test(r.sha256)||!Object.entries(data).every(([key,value])=>r[key as keyof Input]===value))throw Error('Review did not match the exact report.');
   setInput(data);setReview(r);
  });
 }
 function create(){void run(async signal=>{
  if(!review||!input||!confirmed)return;
  const command=pending??{input,expectedSha256:review.sha256,requestId:crypto.randomUUID(),confirmedReportedOnly:true as const};
  setPending(command);setLookup(command.requestId);
  let result:{receipt:Receipt};
  try{result=await api(signal,'/callback-create',command);}
  catch(e){if(!pending&&[400,403,404,409].includes((e as {status?:number}).status??0)){setPending(undefined);setConfirmed(false);setReview(undefined);throw e;}
   try{result=await api(signal,'/callback-receipts/'+command.requestId);}catch{throw e;}}
  const r=result.receipt;
  if(r.requestId!==command.requestId||!r.claimId||r.snapshot.projectId!==projectId||r.snapshot.sha256!==command.expectedSha256||
    r.snapshot.activationId!==command.input.activationId||r.snapshot.reportReference!==command.input.reportReference||r.snapshot.legalCoverageDetermined!==false||r.snapshot.dispatchRecorded!==false)throw Error('The native callback receipt did not match the exact report.');
  setReceipt(r);setReview(undefined);setInput(undefined);setPending(undefined);setConfirmed(false);
 });}
 return <details><summary>Record a reported callback from a written clock</summary>
  <section aria-label="Native callback from written warranty clock" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
   <p>Use an actual received service report to create a normal native callback, retain its reviewed clock reference and report date, then use normal triage. Date comparison does not determine coverage or approve service.</p>
   {error&&<p role="alert">{error}</p>}
   <form onSubmit={prepare} onChange={clear}>
    <fieldset disabled={working||!!pending} style={{display:'grid',gap:space.sm,minWidth:0}}>
     <label>Current written clock<select required style={field} value={clockId} onChange={e=>setClockId(e.target.value)}><option value="">Select a current clock</option>{clocks.map(c=><option key={c.id} value={c.id}>{c.review.target.label} - {c.review.term.reference} ({c.review.startsOn} to {c.review.endsOn})</option>)}</select></label>
     <label>Actual received report reference<input name="reportReference" required minLength={3} maxLength={180} style={field}/></label>
     <label>Reported issue title<input name="title" required minLength={2} maxLength={160} style={field}/></label>
     <label>Actual date reported<input name="reported" required type="date" style={field}/></label>
     <label>Internal follow-up due<input name="due" required type="date" style={field}/></label>
     <label>Verified callback contact<input name="contact" required maxLength={120} style={field}/></label>
     <label>Actual reported issue notes<textarea name="note" required minLength={6} maxLength={550} style={field}/></label>
     <button type="submit" style={buttonStyles.secondary}>Review reported callback and clock</button>
    </fieldset>
   </form>
   {review&&<section aria-label="Reviewed reported callback"><h4>{review.title} / {review.targetLabel}</h4><p>Written reference {review.termReference}: {review.startsOn} through {review.endsOn}. Reported {review.reported}; follow-up due {review.due}.</p><p>{findings[review.dateFinding]}. Manual eligibility review remains required.</p>
    <label><input type="checkbox" checked={confirmed} disabled={working||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> I verified this actual report and selected clock; this records a reported callback only.</label>
    <button type="button" style={buttonStyles.primary} disabled={!confirmed||working} onClick={create}>{pending?'Retry exact callback request':'Create reported native callback'}</button>
   </section>}
   {pending&&<p>Original callback request: {pending.requestId}. Keep the same request if the response is uncertain.</p>}
   {!pending&&<><label>Recover original callback request ID<input style={field} value={lookup} onChange={e=>setLookup(e.target.value)}/></label><button type="button" style={buttonStyles.secondary} disabled={working||!lookup.trim()} onClick={()=>void run(async signal=>{const {receipt:r}=await api<{receipt:Receipt}>(signal,'/callback-receipts/'+encodeURIComponent(lookup.trim()));if(r.requestId!==lookup.trim()||r.snapshot.projectId!==projectId||r.snapshot.legalCoverageDetermined!==false||!r.claimId)throw Error('The exact receipt did not match.');setReceipt(r);})}>Load original linked callback receipt</button></>}
   {receipt&&<section role="status"><p>Native reported callback recorded. No coverage or dispatch decision was made.</p><p>{receipt.snapshot.reportReference} / {findings[receipt.snapshot.dateFinding]}</p><button type="button" style={buttonStyles.secondary} onClick={()=>openClaim(receipt.claimId)}>Open native callback for triage</button></section>}
  </section>
 </details>;
}
