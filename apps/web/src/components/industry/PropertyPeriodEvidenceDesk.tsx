'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {checkSplitJournalDraft,formatPropertyJournalHandoff,MAX_JOURNAL_LINES,suggestJournalMissingAmount} from './property-journal-draft';
import {getActiveTenantId} from '@/lib/auth';
import {classifyExactPropertyPeriodReview} from './property-period-review-exact';
type Source={date:string;cents:number;receipt:string};
type Vendor=Source&{id:string};
type QueueState='source-changed'|'reviewed'|'independent-manager-needed'|'ready-for-review';
type Choice={id:string;reviewedAt:string|null;vendorDate:string;vendorCents:number;reviewState:QueueState};
type Choices={coverage:'ready-to-record'|'already-in-packets'|'no-current-verified-vendor';assessment:Source;sources:Vendor[];packets:Choice[]};
type Packet={id:string;evidence:{assessment:Source;vendor:Source};proposalHash:string;reviewHash:string|null;sourceCurrent:boolean;canReview:boolean;reviewedByCurrentActor:boolean;vendorSourceId:string|null};
type Original={id:string;reviewId:string;verificationHash:string;verifiedAt:string;occurredOn:string;amountCents:number};
const queueLabel:Record<QueueState,string>={'source-changed':'Historical only: exact evidence changed','reviewed':'Independently reviewed',
 'independent-manager-needed':'Your draft: another manager must review','ready-for-review':'Ready for your independent review'};
type Props={tenantId:string;unitId:string;reviewId:string;effectiveOn:string;isCurrent:()=>boolean};
const root='/api/modules/hoa-property-management/period-evidence-packets';
const safe=(value:string)=>encodeURIComponent(value);
function JournalWorksheet({allowed,recheck}:{allowed:()=>boolean;recheck:(signal:AbortSignal)=>Promise<boolean>}){
 const [result,setResult]=useState<ReturnType<typeof checkSplitJournalDraft>|null>(null);
 const [counts,setCounts]=useState({Debit:1,Credit:1});
 const [missing,setMissing]=useState('');
 const formElement=useRef<HTMLFormElement|null>(null);
 const [handoff,setHandoff]=useState<string|null>(null),[fileError,setFileError]=useState(''),[checking,setChecking]=useState(false);
 const verification=useRef<AbortController|null>(null);
 useEffect(()=>()=>verification.current?.abort(),[]);
 function clearCheck(){
  verification.current?.abort();verification.current=null;setChecking(false);setResult(null);setHandoff(null);setFileError('');setMissing('');
 }
 async function download(){
  if(!handoff||!allowed()||verification.current)return;
  const check=new AbortController();
  verification.current=check;setChecking(true);setFileError('');
  try{
   const current=await recheck(check.signal);
   if(check.signal.aborted||!allowed())return;
   if(!current)throw new Error('Evidence changed.');
   const url=URL.createObjectURL(new Blob([handoff],{type:'text/plain;charset=utf-8'}));
   const link=document.createElement('a');
   link.href=url;link.download='hoa-balancing-draft.txt';link.click();
   window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{
   if(!check.signal.aborted)setFileError('Could not reverify the exact reviewed packet. No file was created.');
  }finally{
   if(verification.current===check){verification.current=null;setChecking(false);}
  }
 }
 const sides=['Debit','Credit'] as const;
 function resize(side:typeof sides[number],change:number){
  if(!allowed())return;
  clearCheck();setCounts(previous=>({...previous,[side]:Math.min(MAX_JOURNAL_LINES,Math.max(1,previous[side]+change))}));
 }
 function readDraft(element:HTMLFormElement){
  const form=new FormData(element);
  const lines=(side:typeof sides[number])=>Array.from({length:counts[side]},(_,i)=>({
   fund:String(form.get(side+'Fund')??''),label:String(form.get(side+'Label'+i)??''),amount:String(form.get(side+'Amount'+i)??'')}));
  return [lines('Debit'),lines('Credit')] as const;
 }
 function validate(event:FormEvent<HTMLFormElement>){
  event.preventDefault();clearCheck();if(!allowed())return;
  const [debit,credit]=readDraft(event.currentTarget);
  setResult(checkSplitJournalDraft(debit,credit));setHandoff(formatPropertyJournalHandoff(debit,credit));
 }
 function showMissing(){
  const form=formElement.current;
  if(!form||!allowed())return;
  const suggestion=suggestJournalMissingAmount(...readDraft(form));
  setMissing(suggestion?suggestion.side+' line '+suggestion.line+' would need $'+suggestion.amount+' to balance. Confirm it against your records before entering it.':
   'No positive balancing amount could be calculated. Check that one amount is blank, all lines use the same fund, and the other amounts and account labels are valid.');
 }
 return <section aria-label="Local journal draft worksheet">
  <h3>Local journal draft worksheet</h3>
  <p>Split a payment across accounts in one fund. Enter amounts from your own records. This checks whether debit and credit totals match. Nothing is saved or posted, and this is not a bookkeeper approval.</p>
  <form ref={formElement} onSubmit={validate} onChange={clearCheck} onReset={()=>{clearCheck();setCounts({Debit:1,Credit:1});}}>
   {sides.map(side=><fieldset key={side} style={{minWidth:0}}><legend>{side}</legend>
    <label>{side} fund <select name={side+'Fund'} required defaultValue=""><option value="">Choose a fund</option><option value="operating">Operating</option><option value="reserve">Reserve</option></select></label>
    {Array.from({length:counts[side]},(_,i)=>{
     const prefix=i===0?side:side+' line '+(i+1);
     return <div key={i} style={{display:'grid',gap:4,marginBlock:8,minWidth:0}}>
      <label>{prefix} account label <input name={side+'Label'+i} required maxLength={60} autoComplete="off" style={{display:'block',maxWidth:'100%'}}/></label>
      <label>{prefix} amount (USD) <input name={side+'Amount'+i} required maxLength={10} inputMode="decimal" autoComplete="off" style={{display:'block',maxWidth:'100%'}}/></label>
     </div>;
    })}
    <button type="button" style={{minHeight:44}} disabled={counts[side]>=MAX_JOURNAL_LINES} onClick={()=>resize(side,1)}>Add {side.toLowerCase()} line</button>{' '}
    {counts[side]>1&&<button type="button" style={{minHeight:44}} onClick={()=>resize(side,-1)}>Remove last {side.toLowerCase()} line</button>}
   </fieldset>)}
   <button type="button" style={{minHeight:44}} onClick={showMissing}>Calculate one missing amount</button>{' '}
   <button type="submit">Check draft balance</button>{' '}<button type="reset">Clear local worksheet</button>
  </form>
  <p aria-live="polite">{allowed()?missing:''}</p>
  {result&&allowed()&&(result.ok?<p role="status">Balanced draft: {result.amountCents} cents on each side in {result.fund}. Not saved or posted.</p>:<p role="alert">{result.error}</p>)}
  {handoff&&allowed()&&<div>
   <p>For an internal handoff, download the account labels and amounts you entered. Keep personal details out of labels.</p>
   <button type="button" style={{minHeight:44}} disabled={checking} onClick={()=>void download()}>
    {checking?'Rechecking reviewed evidence…':'Download balanced draft handoff'}
   </button>
  </div>}
  {fileError&&<p role="alert">{fileError}</p>}
 </section>;
}
export default function PropertyPeriodEvidenceDesk({tenantId,unitId,reviewId,effectiveOn,isCurrent}:Props){
 const [month,setMonth]=useState(effectiveOn.slice(0,7));
 const [choices,setChoices]=useState<Choices|null>(null);
 const [selected,setSelected]=useState('');
 const [packet,setPacket]=useState<Packet|null>(null);
 const [reviewAttempt,setReviewAttempt]=useState<Packet|null>(null);
 const [original,setOriginal]=useState<Original|null>(null);
 const [error,setError]=useState(''),[result,setResult]=useState(''),[busy,setBusy]=useState(false);
 const ref=useRef<AbortController|null>(null),pending=useRef<{id:string;key:string}|null>(null);
 useEffect(()=>()=>ref.current?.abort(),[tenantId,unitId,reviewId]);
 function clear(){ref.current?.abort();setOriginal(null);setError('');setResult('');setBusy(false);}
 function begin(){clear();const c=new AbortController();ref.current=c;setBusy(true);return c;}
 const path=(id:string)=>'/'+safe(unitId)+'/'+safe(id);
 async function request<T>(signal:AbortSignal,path:string,body?:unknown,urlRoot=root):Promise<T>{
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  const res=await fetch(urlRoot+path,{signal,cache:'no-store',redirect:'error',credentials:'same-origin',
   method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  if(!res.ok)throw res.status;
  const data=await res.json() as T;
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  return data;
 }
 function failed(e:unknown,signal:AbortSignal){
  if(signal.aborted)return;
  if(e===401||e===403||e===404){setChoices(null);setPacket(null);setSelected('');pending.current=null;setReviewAttempt(null);}
  setError(e===409?'The period or source changed, or the write conflicted. Reload sources or retry the exact proposal.':
   'Could not confirm this exact evidence packet.');
 }
 async function available(signal:AbortSignal){
  const data=await request<Choices>(signal,'/source-choices/'+safe(unitId)+'/'+safe(reviewId)+'?month='+safe(month));
  if(!signal.aborted)setChoices(data);
 }
 async function load(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(reviewAttempt)return;setChoices(null);setPacket(null);setSelected('');setReviewAttempt(null);
  const c=begin();
  try{await available(c.signal);}catch(e){failed(e,c.signal);}finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function open(id:string,signal:AbortSignal){
  const saved=await request<Packet>(signal,path(id));if(!signal.aborted)setPacket(saved);
 }
 async function choose(id:string){
  if(reviewAttempt)return;
  setPacket(null);
  if(!id)return;
  const c=begin();try{await open(id,c.signal);}catch(e){failed(e,c.signal);}finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function propose(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(reviewAttempt)return;
  const fields=new FormData(event.currentTarget),vendor=choices?.sources.find(row=>row.id===selected);
  if(!vendor||!choices||fields.get('scope')!=='on')return;
  const body={month,assessmentId:reviewId,vendorEvidenceId:vendor.id,assessmentSeal:choices.assessment.receipt,
   vendorSeal:vendor.receipt,limitedEvidenceConfirmed:true};
  const key=JSON.stringify(body);
  if(!pending.current||pending.current.key!==key)pending.current={id:crypto.randomUUID(),key};
  const id=pending.current.id,c=begin();
  try{
   await request(c.signal,path(id),body);
   if(c.signal.aborted)return;
   pending.current=null;
   await open(id,c.signal);await available(c.signal);
   if(!c.signal.aborted)setResult('Evidence packet recorded. An independent manager must review it.');
  }catch(e){failed(e,c.signal);}finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function openOriginal(){
  const selectedPacket=packet;
  if(!selectedPacket?.sourceCurrent||!selectedPacket.vendorSourceId||busy)return;
  const c=begin();
  try{
   const sourceId=selectedPacket.vendorSourceId;
   const loaded=await request<{reference:Original}>(c.signal,'/'+safe(sourceId),undefined,'/api/modules/hoa-property-management/vendor-historical-refs');
   const latest=await request<Packet>(c.signal,path(selectedPacket.id));
   if(c.signal.aborted)return;
   setPacket(latest);
   const entry=loaded.reference;
   if(!latest.sourceCurrent||latest.vendorSourceId!==sourceId||latest.proposalHash!==selectedPacket.proposalHash||
     !entry?.verifiedAt||entry.id!==sourceId||
     entry.verificationHash!==latest.evidence.vendor.receipt||entry.occurredOn!==latest.evidence.vendor.date||
     entry.amountCents!==latest.evidence.vendor.cents){
    setError('This exact historical vendor source is no longer verified for the packet. Nothing was opened.');
    return;
   }
   setOriginal(entry);
  }catch(e){failed(e,c.signal);}finally{if(!c.signal.aborted)setBusy(false);}
 }
 async function verifyReview(original:Packet,c:AbortController){
  try{
   const latest=await request<Packet>(c.signal,path(original.id));
   if(c.signal.aborted)return;
   const outcome=classifyExactPropertyPeriodReview(original,latest);
   if(outcome==='unconfirmed')throw new Error('Exact review could not be confirmed.');
   setPacket(latest);setReviewAttempt(null);
   if(outcome==='reviewed-by-you')setResult('Independent evidence review recorded. No period was closed.');
   else if(outcome==='reviewed-by-other')setResult('Another manager recorded the independent review. No period was closed.');
   else setError('No independent review was recorded for this exact packet. Review it again only if appropriate.');
   // Choices are a secondary read. Failure must not re-open a proven review or obscure its exact receipt.
   try{await available(c.signal);}catch(e){if(!c.signal.aborted)setChoices(null);if(e===401||e===403||e===404)failed(e,c.signal);}
  }catch(e){
   if(c.signal.aborted)return;
   setPacket(null);
   if(e===401||e===403||e===404){failed(e,c.signal);return;}
   setError('Could not confirm the exact independent review. Check the original review without repeating the write.');
  }
 }
 async function review(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const fields=new FormData(event.currentTarget),selectedPacket=packet;
  if(reviewAttempt||busy||!selectedPacket?.canReview||selectedPacket.reviewedByCurrentActor!==false||fields.get('scope')!=='on')return;
  const c=begin();setReviewAttempt(selectedPacket);setPacket(null);
  try{
   // A response may be lost after the server commits. Never replay a mutation from this path.
   try{await request(c.signal,path(selectedPacket.id)+'/review',{proposalHash:selectedPacket.proposalHash,independentScopeConfirmed:true});}
   catch(e){if(c.signal.aborted)return;if(e===401||e===403){failed(e,c.signal);return;}}
   if(!c.signal.aborted)await verifyReview(selectedPacket,c);
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 function leaveReviewRecovery(){
  if(busy)return;
  clear();setReviewAttempt(null);setChoices(null);setPacket(null);setSelected('');pending.current=null;
 }
 async function checkOriginalReview(){
  if(!reviewAttempt||busy)return;
  const c=begin();
  try{await verifyReview(reviewAttempt,c);}finally{if(!c.signal.aborted)setBusy(false);}
 }
 if(!isCurrent())return null;
 return <section aria-label="Selected unit period evidence" style={{display:'grid',gap:9,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Selected unit period evidence</h2>
  <p>One assessment reference and one vendor reference. Not a balance, month close, or payment verification.</p>
  <form onSubmit={event=>void load(event)}>
   <label>Completed month (UTC)<input type="month" required value={month} disabled={busy||!!reviewAttempt}
     onChange={event=>{clear();setMonth(event.target.value);setChoices(null);setSelected('');setPacket(null);pending.current=null;}}
     style={{display:'block',maxWidth:'100%'}}/></label>
   <div><button type="submit" disabled={busy||!!reviewAttempt}>Find verified sources for this unit</button></div>
  </form>
  {error&&<p role="alert">{error}</p>}{result&&<p role="status">{result}</p>}
  {choices&&<p>Selected assessment evidence: {choices.assessment.date}; {choices.assessment.cents} cents.</p>}
  {choices?.sources.length?<form onSubmit={event=>void propose(event)} style={{display:'grid',gap:8}}>
   <label>Verified same-unit vendor reference<select required value={selected} disabled={busy||!!reviewAttempt}
     onChange={event=>{clear();setSelected(event.target.value);setPacket(null);pending.current=null;}} style={{display:'block',width:'100%'}}>
    <option value="">Select one exact reference</option>
    {choices.sources.map(row=><option key={row.id} value={row.id}>{row.date} · {row.cents} cents · {row.id.slice(-6)}</option>)}
   </select></label>
   <label><input type="checkbox" name="scope" required/> Freeze these two references only. This is not a financial posting.</label>
   <div><button type="submit" disabled={busy||!!reviewAttempt||!selected}>Record limited evidence packet</button></div>
  </form>:choices&&<p>{choices.coverage==='already-in-packets'?
    'All currently verified vendor references for this selection already have a packet. Open an existing packet below.':
    'No current verified same-unit vendor reference for this completed month. No packet can be recorded.'}</p>}
  {!!choices?.packets.length&&<label>Open existing packet<select value={packet?.id??reviewAttempt?.id??''} disabled={busy||!!reviewAttempt}
     onChange={event=>void choose(event.target.value)} style={{display:'block',width:'100%'}}>
   <option value="">Select a recorded packet</option>
   {choices.packets.map(row=><option key={row.id} value={row.id}>{row.vendorDate} · {row.vendorCents} cents · {queueLabel[row.reviewState]??(row.reviewedAt?'Independently reviewed':'Awaiting independent review')} · {row.id.slice(-6)}</option>)}
  </select></label>}
  {reviewAttempt&&<section aria-label="Original independent review recovery">
   <p>The original independent review is awaiting an exact read. No review write will be repeated here.</p>
   <button type="button" disabled={busy} onClick={()=>void checkOriginalReview()}>Check original independent review</button>{' '}
   <button type="button" disabled={busy} onClick={leaveReviewRecovery}>Return to fresh source selection</button>
  </section>}
  {packet&&<>
   <p>{packet.reviewHash?'Independently reviewed evidence packet.':'Evidence packet awaiting independent review.'}</p>
   <p>Assessment {packet.evidence.assessment.cents} cents; vendor reference {packet.evidence.vendor.cents} cents. These are separate evidence amounts.</p>
   {!packet.sourceCurrent&&<p>Current evidence could not be reverified. This receipt remains historical.</p>}
   {packet.sourceCurrent&&packet.vendorSourceId&&<button type="button" disabled={busy} onClick={()=>void openOriginal()}>Open exact vendor evidence</button>}
   {original&&<section aria-label="Original verified vendor reference">
    <h3>Original verified vendor reference</h3>
    <p>Historical evidence dated {original.occurredOn}; {original.amountCents} cents. Not proof of bank settlement.</p>
    <p>Native closeout reference: {original.reviewId}</p>
    <p>Independent verification receipt: {original.verificationHash}</p>
   </section>}
   {!busy&&packet.sourceCurrent&&packet.reviewHash&&isCurrent()&&getActiveTenantId()===tenantId&&
    <JournalWorksheet key={JSON.stringify([tenantId,unitId,reviewId,packet.id,packet.reviewHash])}
      allowed={()=>isCurrent()&&getActiveTenantId()===tenantId} recheck={async signal=>{
       const latest=await request<Packet>(signal,path(packet.id));
       return latest.id===packet.id&&latest.sourceCurrent===true&&latest.reviewHash===packet.reviewHash&&
        latest.proposalHash===packet.proposalHash&&latest.evidence?.assessment?.receipt===packet.evidence.assessment.receipt&&
        latest.evidence?.vendor?.receipt===packet.evidence.vendor.receipt&&latest.vendorSourceId===packet.vendorSourceId;
      }}/>}
   {packet.canReview&&<form onSubmit={event=>void review(event)}>
    <label><input name="scope" type="checkbox" required/> I verified both frozen references and the scope independently.</label>
    <div><button type="submit" disabled={busy}>Review exact evidence packet</button></div>
   </form>}
  </>}
 </section>;
}
