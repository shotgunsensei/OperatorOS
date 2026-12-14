'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyPeriodEvidenceDesk from './PropertyPeriodEvidenceDesk';
import PropertyBankReferencePreview from './PropertyBankReferencePreview';
import PropertyAgingReview from './PropertyAgingReview';
import {getActiveTenantId} from '@/lib/auth';
type Source={reviewDigest:string;effectiveOn:string;cents:number};
type Receipt={id:string;receiptHash:string;referenceToken:string;cents:number;reviewHash:string|null};
type Desk={source:Source|null;attestation:Receipt|null;sourceCurrent:boolean;canReview:boolean;projection:'unresolved';withholding:string[];agingWorksheetAvailable?:true;bankReferencePreviewAvailable?:true;periodEvidenceAvailable?:true};
const exactSourceMissing=Symbol('exact historical source missing');
type Props={tenantId:string;unitId:string;reviewId:string;isCurrent:()=>boolean;onUnavailable:(exactSourceMissing:boolean)=>void};
export default function PropertyReceivableReview(props:Props){
 return <Body key={props.tenantId+'/'+props.unitId+'/'+props.reviewId} {...props}/>;
}
function Body({tenantId,unitId,reviewId,isCurrent,onUnavailable}:Props){
 const base='/api/modules/hoa-property-management/receivable-source-review/'+encodeURIComponent(reviewId)+'/units/'+encodeURIComponent(unitId);
 const pending=useRef<{id:string;identity:string}|null>(null);
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [recorded,setRecorded]=useState<Receipt|null>(null);
 const [busy,setBusy]=useState(false);
 const current=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,path='',body?:unknown):Promise<T>{
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(base+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok){
   if(!body&&response.status===404){
    const failure:unknown=await response.json().catch(()=>null);
    if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
    if(failure&&typeof failure==='object'&&'code' in failure&&failure.code==='HOA_RECEIVABLE_REVIEW_NOT_FOUND')
     throw exactSourceMissing;
   }
   throw response.status;
  }
  return await response.json() as T;
 }
 function begin(){
  current.current?.abort();
  const controller=new AbortController();current.current=controller;
  setBusy(true);setError('');return controller;
 }
 function fail(status:unknown){
  if(status===401||status===403||status===404||status===exactSourceMissing){setDesk(null);setRecorded(null);onUnavailable(status===exactSourceMissing);}
  setError(status===409?'The exact source changed or the entered cents do not match. Refresh and review it.':
   status===401||status===403?'Current HOA manager access is required.':'Could not confirm the source review. No balance was calculated.');
 }
 async function refresh(){
  const c=begin();
  try{const data=await request<Desk>(c.signal);if(!c.signal.aborted)setDesk(data);}
  catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }



 useEffect(()=>{void refresh();return()=>current.current?.abort();},[tenantId,unitId,reviewId]);
 async function submit(event:FormEvent<HTMLFormElement>,witness=false){
  event.preventDefault();if(!desk||busy)return;
  const input=new FormData(event.currentTarget);
  if(witness?!desk.canReview||!desk.attestation:!desk.source||!!desk.attestation)return;
  const body=witness?{receiptHash:desk.attestation!.receiptHash,independentEvidenceReviewed:true}:
   {reviewDigest:desk.source!.reviewDigest,referenceToken:String(input.get('referenceToken')??'').trim(),
    enteredCents:Number(input.get('enteredCents')),historicalSourceAttested:true};
  const identity=JSON.stringify(body);
  if(!pending.current||pending.current.identity!==identity)pending.current={id:crypto.randomUUID(),identity};
  const c=begin();
  try{
    const saved=await request<Receipt>(c.signal,witness?'/review':'/entries/'+pending.current.id,body);
    if(c.signal.aborted)return;
    pending.current=null;setRecorded(saved);await refresh();
  }catch(status){if(!c.signal.aborted)fail(status);}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Internal receivable source review" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal receivable source review</h2>
  <p>Evidence only. Nothing is charged, posted, sent or collected.</p>
  <div><button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh exact source</button></div>
  {error&&<p role="alert">{error}</p>}{recorded&&<p role="status">{recorded.reviewHash?'Independent review recorded.':'Historical source attestation recorded.'} No balance available.</p>}
  {desk&&<><p>Projection unresolved.</p><ul>{desk.withholding.map(reason=><li key={reason}>{reason}</li>)}</ul></>}
  {desk?.source&&<p>Internal review evidence: {desk.source.cents} cents, effective {desk.source.effectiveOn}.</p>}
  {desk&&!desk.source&&<p>The originally approved source is not verified for this exact unit and date.</p>}
  {desk?.source&&!desk.attestation&&<form onSubmit={event=>void submit(event)} style={{display:'grid',gap:8}}>
   <label>Internal opaque reference<input name="referenceToken" required maxLength={32} placeholder="REF-EXAMPLE01" style={{display:'block',maxWidth:'100%'}}/></label>
   <label>Cents recorded in the historical source<input name="enteredCents" required type="number" min={1} max={1000000} step={1} style={{display:'block',maxWidth:'100%'}}/></label>
   <label><input required type="checkbox"/> I checked separately retained historical evidence. Do not enter an account number or personal data.</label>
   <div><button type="submit" disabled={busy}>Record source attestation</button></div>
  </form>}
  {desk?.attestation&&<p>{desk.attestation.referenceToken}: {desk.attestation.cents} cents of recorded evidence. {desk.attestation.reviewHash?'Independently reviewed.':'Awaiting independent review.'}</p>}
  {desk?.canReview&&<form onSubmit={event=>void submit(event,true)}>
   <label><input required type="checkbox"/> I independently compared the exact reference and dated source.</label>
   <div><button type="submit" disabled={busy}>Record independent review</button></div>
  </form>}
  {desk?.agingWorksheetAvailable===true&&desk.sourceCurrent&&desk.attestation?.reviewHash&&isCurrent()&&
   <PropertyAgingReview key={desk.attestation.reviewHash} tenantId={tenantId} unitId={unitId} reviewId={reviewId} isCurrent={isCurrent}/>}
  {desk?.bankReferencePreviewAvailable===true&&desk.attestation&&isCurrent()&&<PropertyBankReferencePreview
   key={desk.attestation.receiptHash} tenantId={tenantId} unitId={unitId} reviewId={reviewId} isCurrent={isCurrent}/>}
  {desk?.periodEvidenceAvailable===true&&desk.sourceCurrent&&desk.source&&desk.attestation?.reviewHash&&isCurrent()&&
   <PropertyPeriodEvidenceDesk tenantId={tenantId} unitId={unitId} reviewId={reviewId}
     effectiveOn={desk.source.effectiveOn} isCurrent={isCurrent} key={desk.attestation.reviewHash}/>}
 </section>;
}
