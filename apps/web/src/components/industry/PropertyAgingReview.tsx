'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Worksheet={asOf:string;policy:{digest:string;revision:number;cutoffDays:number};position:'unresolved';
 reviewOnly:true;noBalanceOrRecipientDetermined:true;
 assessmentEvidence:{effectiveOn:string;sourceCents:number;reviewHash:string;ageDays:number;cutoffBand:string}|null;
 evidenceCoverage:{unresolved:string;partial:string;returned:string;waived:string}};
type Policy={id:string;title:string;digest:string;revision:number;cutoffDays:number;indexedOn:string};
type Choices={currentEvidence:boolean;policies:Policy[]};
type Props={tenantId:string;reviewId:string;unitId:string;isCurrent:()=>boolean};
function utcDay(value:string){
 if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return NaN;
 const time=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value?time:NaN;
}
function matchesWorksheet(result:Worksheet|null,policy:Policy,asOf:string):result is Worksheet{
 if(!result||result.asOf!==asOf||result.position!=='unresolved'||result.reviewOnly!==true||
   result.noBalanceOrRecipientDetermined!==true||result.policy?.digest!==policy.digest||
   result.policy.revision!==policy.revision||result.policy.cutoffDays!==policy.cutoffDays)return false;
 const coverage=result.evidenceCoverage;
 if(!coverage||![coverage.unresolved,coverage.partial,coverage.returned,coverage.waived].every(v=>typeof v==='string'&&v.trim()))return false;
 const source=result.assessmentEvidence;
 if(source===null)return true;
 if(!source||!Number.isSafeInteger(source.sourceCents)||source.sourceCents<0)return false;
 const age=(utcDay(asOf)-utcDay(source.effectiveOn))/86400000;
 return Number.isSafeInteger(age)&&age>=0&&source.ageDays===age&&
   source.cutoffBand===(age>=policy.cutoffDays?'at-or-beyond-reference-cutoff':'before-reference-cutoff');
}


export default function PropertyAgingReview(props:Props){
 return <WorksheetDesk key={props.tenantId+'/'+props.reviewId+'/'+props.unitId} {...props}/>;
}
function WorksheetDesk({tenantId,reviewId,unitId,isCurrent}:Props){
 const base='/api/modules/hoa-property-management/assessment-aging-review/'+encodeURIComponent(reviewId)+'/units/'+encodeURIComponent(unitId);
 const [choices,setChoices]=useState<Choices|null>(null);
 const [selected,setSelected]=useState('');
 const [alternate,setAlternate]=useState('');
 const [comparison,setComparison]=useState<Worksheet|null>(null);
 const [result,setResult]=useState<Worksheet|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 function clear(){active.current?.abort();setBusy(false);setResult(null);setComparison(null);setError('');}
 function begin(){clear();const c=new AbortController();active.current=c;setBusy(true);return c;}
 async function request<T>(signal:AbortSignal,suffix:string):Promise<T>{
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  const reply=await fetch(base+suffix,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    headers:{'X-Tenant-Id':tenantId}});
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  if(!reply.ok)throw reply.status;
  return await reply.json() as T;
 }
 function refuse(status:unknown,signal:AbortSignal){
  if(signal.aborted)return;
  if(status===401||status===403||status===404){setChoices(null);setSelected('');setAlternate('');return;}
  setError(status===409?'The indexed cutoff or evidence changed. Refresh policy choices.':'Could not confirm this exact worksheet.');
 }
 async function loadChoices(){
  const c=begin();setSelected('');setAlternate('');
  try{const snapshot=await request<Choices>(c.signal,'?mode=choices');if(!c.signal.aborted&&isCurrent())setChoices(snapshot);}
  catch(status){refuse(status,c.signal);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void loadChoices();return()=>active.current?.abort();},[tenantId,reviewId,unitId]);
 async function inspect(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const policy=choices?.policies.find(item=>item.id===selected);
  if(!policy||!choices?.currentEvidence)return;
  const asOf=String(new FormData(event.currentTarget).get('asOf')??''),c=begin();
  try{
   const other=choices.policies.find(item=>item.id===alternate&&item.id!==policy.id);
   if(alternate&&!other)throw 409;
   const read=(item:Policy)=>request<Worksheet>(c.signal,'?'+new URLSearchParams({asOf,policyDocumentId:item.id,policyDigest:item.digest}));
   const [snapshot,second]=await Promise.all([read(policy),other?read(other):Promise.resolve(null)]);
   if(!c.signal.aborted&&isCurrent()&&getActiveTenantId()===tenantId){
    if(!matchesWorksheet(snapshot,policy,asOf))throw 409;
    if(other){
     if(!matchesWorksheet(second,other,asOf))throw 409;
     const a=snapshot.assessmentEvidence,b=second.assessmentEvidence;
     if(!a||!b||typeof a.reviewHash!=='string'||!a.reviewHash||a.reviewHash!==b.reviewHash||a.effectiveOn!==b.effectiveOn||a.sourceCents!==b.sourceCents||a.ageDays!==b.ageDays)throw 409;
     const keys=['unresolved','partial','returned','waived'] as const;
     if(keys.some(key=>snapshot.evidenceCoverage[key]!==second.evidenceCoverage[key]))throw 409;
     setComparison(second);
    }
    setResult(snapshot);
   }
  }catch(status){refuse(status,c.signal);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 if(!choices||!isCurrent())return null;
 const policy=choices.policies.find(item=>item.id===selected);
 return <section aria-label="Internal assessment evidence aging review" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal assessment evidence aging review</h2>
  <p>One exact assessment and unit. No amount due, recipient or notice is determined.</p>
  <div><button type="button" disabled={busy} onClick={()=>void loadChoices()}>Refresh indexed policies</button></div>
  {choices.currentEvidence&&choices.policies.length?<form onSubmit={event=>void inspect(event)} style={{display:'grid',gap:8}}>
   <label>Current indexed association policy <select name="policy" required value={selected} onChange={event=>{clear();setAlternate('');setSelected(event.target.value);}}
      style={{display:'block',width:'100%',minWidth:0}}>
    <option value="">Select a policy</option>
    {choices.policies.map(item=><option key={item.id} value={item.id}>{item.title} · revision {item.revision} · {item.cutoffDays} days</option>)}
   </select></label>
   {policy&&choices.policies.some(item=>item.id!==policy.id)&&
    <label>Compare with another indexed policy (optional) <select value={alternate}
      onChange={event=>{clear();setAlternate(event.target.value);}} style={{display:'block',width:'100%',minWidth:0}}>
      <option value="">No comparison</option>
      {choices.policies.filter(item=>item.id!==policy.id).map(item=><option key={item.id} value={item.id}>{item.title} · revision {item.revision} · {item.cutoffDays} days</option>)}
    </select></label>}
   <label>Worksheet as-of date (UTC) <input type="date" name="asOf" required min={[policy?.indexedOn??'',choices.policies.find(item=>item.id===alternate)?.indexedOn??''].sort().at(-1)||undefined} onChange={clear} style={{display:'block'}}/></label>
   <div><button type="submit" disabled={busy||!policy}>{alternate?'Compare indexed cutoffs':'Review one assessment source'}</button></div>
  </form>:<p>No exact independently reviewed source and current indexed cutoff are both available.</p>}
  {error&&<p role="alert">{error}</p>}
  {result&&getActiveTenantId()===tenantId&&<>
   <p>As of {result.asOf} UTC · Indexed policy revision {result.policy.revision}; review cutoff {result.policy.cutoffDays} days.</p>
   <p>Position unresolved. No balance or recipient determined.</p>
   {result.assessmentEvidence?<div>
    <p>Reviewed assessment evidence: {result.assessmentEvidence.sourceCents} cents. Reference age:
     {' '}{result.assessmentEvidence.ageDays} days from {result.assessmentEvidence.effectiveOn}. This is not days past due.</p>
    <p>{result.assessmentEvidence.cutoffBand==='before-reference-cutoff'?'Before':'At or beyond'} the {result.policy.cutoffDays}-day reference cutoff.</p>
   </div>:
    <p>No exact independently reviewed assessment evidence was available for this date.</p>}
   {comparison&&<div aria-label="Indexed cutoff comparison">
    <p>Comparison policy: {choices.policies.find(item=>item.id===alternate)?.title}, revision {comparison.policy.revision}, {comparison.policy.cutoffDays}-day reference cutoff.
     {' '}{comparison.assessmentEvidence?.cutoffBand==='before-reference-cutoff'?'Before':'At or beyond'} this cutoff.</p>
    <p>{comparison.assessmentEvidence?.cutoffBand===result.assessmentEvidence?.cutoffBand
      ?'Both indexed cutoffs give the same reference classification.'
      :'The indexed cutoffs give different reference classifications on the same reviewed evidence.'}
     {' '}This does not select a governing policy or authorize a collection action.</p>
   </div>}
   <dl><dt>Unresolved</dt><dd>{result.evidenceCoverage.unresolved}</dd><dt>Partial</dt><dd>{result.evidenceCoverage.partial}</dd>
   <dt>Returned</dt><dd>{result.evidenceCoverage.returned}</dd><dt>Waived</dt><dd>{result.evidenceCoverage.waived}</dd></dl>
  </>}
 </section>;
}
