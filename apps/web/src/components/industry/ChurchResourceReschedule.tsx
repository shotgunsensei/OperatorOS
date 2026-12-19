'use client';
import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/resource-reschedule';
type Window={setupDate:string;setupStart:string;useDate:string;useStart:string;useEndDate:string;useEnd:string;resetDate:string;resetEnd:string};
type Facts={old:Window;proposed:Window;resource:string;campus:string;zone:string;
  reservationId:string;reservationVersion:number;resourceId:string;reason:string};
type Review=Facts&{digest:string};
export type RescheduleReceipt={id:string;originalId:string;originalVersion:number;replacementId:string;
  digest:string;recordedAt:string;review:Facts};
type Draft={reservationId:string;reservationVersion:number;date:string;setupStart:string;reason:string};
class MoveError extends Error{constructor(readonly status:number,message:string){super(message);}}
const phases=[['setupDate','setupStart'],['useDate','useStart'],['useEndDate','useEnd'],['resetDate','resetEnd']] as const;
const fields=phases.flat();
const digestOk=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const label=(value:unknown)=>typeof value==='string'&&Boolean(value.trim());
function civilLabels(window:Window|undefined){
  return phases.map(([date,time])=>{
    const stamp=window?.[date]+'T'+window?.[time],value=Date.parse(stamp+':00.000Z');
    return Number.isFinite(value)&&new Date(value).toISOString().slice(0,16)===stamp?value:NaN;
  });
}
function preservedWindow(old:Window,proposed:Window){
  // Compare the campus clock labels only; the server still authorizes the timezone and real instants.
  const a=civilLabels(old),b=civilLabels(proposed);
  return a.every(Number.isFinite)&&b.every(Number.isFinite)&&a[0]<=a[1]&&a[1]<a[2]&&a[2]<=a[3]&&a[0]!==b[0]&&
    a.every((stamp,index)=>stamp-a[0]===b[index]-b[0]);
}
const equalWindow=(a:Window,b:Window)=>fields.every(key=>a[key]===b[key]);
function matchesBooking(review:Facts|undefined,booking:IndustryRecord,originalVersion:number){
  const data=booking.data;
  const previous={setupDate:String(data.date),setupStart:String(data.setupStart),useDate:String(data.useDate||data.date),
    useStart:String(data.useStart),useEndDate:String(data.useEndDate||data.date),useEnd:String(data.useEnd),
    resetDate:String(data.resetDate||data.date),resetEnd:String(data.resetEnd)};
  return Boolean(review&&review.reservationId===booking.id&&review.reservationVersion===originalVersion&&
    review.resourceId===data.resourceId&&label(review.resource)&&label(review.campus)&&label(review.zone)&&label(review.reason)&&
    review.old&&review.proposed&&equalWindow(review.old,previous)&&preservedWindow(review.old,review.proposed));
}
function matchesReceipt(receipt:RescheduleReceipt|undefined,booking:IndustryRecord,version:number,review?:Review):receipt is RescheduleReceipt{
  return Boolean(receipt&&label(receipt.id)&&receipt.originalId===booking.id&&receipt.originalVersion===version&&
    label(receipt.replacementId)&&receipt.replacementId!==booking.id&&digestOk(receipt.digest)&&
    typeof receipt.recordedAt==='string'&&Number.isFinite(Date.parse(receipt.recordedAt))&&matchesBooking(receipt.review,booking,version)&&
    (!review||(receipt.digest===review.digest&&receipt.review.reason===review.reason&&receipt.review.resource===review.resource&&
      receipt.review.campus===review.campus&&receipt.review.zone===review.zone&&equalWindow(receipt.review.old,review.old)&&
      equalWindow(receipt.review.proposed,review.proposed))));
}
async function api<T>(tenant:string,suffix:string,body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
  const result=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const payload=await result.json().catch(()=>null);
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reload before proceeding.');
  if(!result.ok)throw new MoveError(result.status,typeof payload?.error==='string'?payload.error:'Booking move not confirmed.');
  if(!payload)throw Error('Booking move response was incomplete.');
  return payload as T;
}
export function ChurchRescheduleSummary({receipt}:{receipt:RescheduleReceipt}){
  return <p>Booking move recorded. Original approval v{receipt.originalVersion} kept. Receipt {receipt.id}.<br/>
    {receipt.review.resource} · {receipt.review.proposed.setupDate} at {receipt.review.proposed.setupStart}
    {' through '}{receipt.review.proposed.resetDate} at {receipt.review.proposed.resetEnd} · {receipt.review.zone}.</p>;
}
export function ChurchRescheduleHistory({booking,tenantId,disabled}:{booking:IndustryRecord;tenantId:string;disabled:boolean}) {
  const [saved,setSaved]=useState<RescheduleReceipt|null>(null),[message,setMessage]=useState(''),[working,setWorking]=useState(false);
  async function read(){
    setMessage('');setSaved(null);setWorking(true);
    try{
      const {receipt}=await api<{receipt:RescheduleReceipt}>(tenantId,'/receipt/'+encodeURIComponent(booking.id));
      if(booking.status!=='cancelled'||!matchesReceipt(receipt,booking,booking.version-1))throw Error('No exact move receipt found.');
      setSaved(receipt);
    }
    catch(e){setSaved(null);setMessage(e instanceof Error?e.message:'No exact move receipt found.');}finally{setWorking(false);}
  }
  return <details><summary>Same-room or equipment move history</summary>
    <button type="button" disabled={disabled||working} onClick={()=>void read()}>Check recorded time move</button>
    {message&&<p role="status">{message}</p>}{saved&&<ChurchRescheduleSummary receipt={saved}/>}
  </details>;
}
export function ChurchReschedule({booking,tenantId,disabled,onMoved}:{booking:IndustryRecord;tenantId:string;disabled:boolean;
  onMoved:(receipt:RescheduleReceipt)=>void}) {
  const [proposal,setProposal]=useState<{draft:Draft;review:Review}|null>(null),[error,setError]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  async function run(work:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setError('');setWorking(true);
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Booking move not confirmed.');}
    finally{busy.current=false;setWorking(false);}
  }
  function check(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget);
    const draft={reservationId:booking.id,reservationVersion:booking.version,date:String(f.get('moveDate')),
      setupStart:String(f.get('moveStart')),reason:String(f.get('moveReason'))};
    void run(async()=>{
      setProposal(null);
      const {review}=await api<{review:Review}>(tenantId,'/review',draft);
      if(!matchesBooking(review,booking,draft.reservationVersion)||!digestOk(review.digest)||review.reason!==draft.reason||
        review.proposed.setupDate!==draft.date||review.proposed.setupStart!==draft.setupStart)throw Error('Review did not match this proposed booking time.');
      setProposal({draft,review});
    });
  }
  const confirm=()=>void run(async()=>{
    if(!proposal)return;
    const {draft,review}=proposal;
    let exact:RescheduleReceipt;
    try{
      const {receipt}=await api<{receipt:RescheduleReceipt}>(tenantId,'/confirm',{...draft,digest:review.digest,confirmed:true});
      if(!matchesReceipt(receipt,booking,draft.reservationVersion,review))throw Error('Unexpected booking move receipt.');
      exact=receipt;
    }catch(cause){
      if(getActiveTenantId()!==tenantId||(cause instanceof MoveError&&cause.status<500&&cause.status!==408))throw cause;
      setProposal(null);
      // A committed move may have lost its response. Read the original once; never repeat the move.
      const saved=await api<{receipt:RescheduleReceipt}>(tenantId,'/receipt/'+encodeURIComponent(draft.reservationId)).catch(()=>null);
      if(!matchesReceipt(saved?.receipt,booking,draft.reservationVersion,review))
        throw Error('Could not confirm this exact booking move. Refresh and check the original booking before trying again.');
      exact=saved.receipt;
    }
    setProposal(null);onMoved(exact);
  });
  return <details><summary>Move booking to another time</summary>
    <p>Keep this room or equipment and the same setup, use and reset durations. The original stays approved until the exact new booking succeeds. This does not move any service or event.</p>
    <form onSubmit={check} aria-label="Check a new booking time" onChange={()=>{setProposal(null);setError('');}}>
      <fieldset disabled={working||disabled}>
        <label>New setup date <input name="moveDate" type="date" required defaultValue={String(booking.data.date)}/></label>
        <label>New setup time <input name="moveStart" type="time" required defaultValue={String(booking.data.setupStart)}/></label>
        <label>Reason for moving <select name="moveReason" required defaultValue="">
          <option value="">Choose a reason</option><option value="service-time-changed">Service time changed</option>
          <option value="avoid-conflict">Resolve a schedule conflict</option><option value="operational-change">Operating adjustment</option>
        </select></label>
        <button type="submit">Check new room or equipment time</button>
      </fieldset>
    </form>
    {error&&<p role="alert">{error}</p>}
    {proposal&&<section aria-label="Confirm exact booking time move">
      <p>{proposal.review.resource} · {proposal.review.campus} · {proposal.review.zone}</p>
      <p>Original setup: {proposal.review.old.setupDate} {proposal.review.old.setupStart}. In use: {proposal.review.old.useDate} {proposal.review.old.useStart}
        {' to '}{proposal.review.old.useEndDate} {proposal.review.old.useEnd}. Reset due {proposal.review.old.resetDate} {proposal.review.old.resetEnd}.</p>
      <p>New setup: {proposal.review.proposed.setupDate} {proposal.review.proposed.setupStart}. In use: {proposal.review.proposed.useDate} {proposal.review.proposed.useStart}
        {' to '}{proposal.review.proposed.useEndDate} {proposal.review.proposed.useEnd}. Reset ends: {proposal.review.proposed.resetDate} {proposal.review.proposed.resetEnd}.</p>
      <button type="button" disabled={working||disabled} onClick={confirm}>Confirm booking time move</button>
      <button type="button" disabled={working} onClick={()=>setProposal(null)}>Keep original time</button>
    </section>}
  </details>;
}
