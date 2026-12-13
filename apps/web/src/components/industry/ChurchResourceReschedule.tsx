'use client';
import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/resource-reschedule';
type Window={setupDate:string;setupStart:string;useDate:string;useStart:string;useEndDate:string;useEnd:string;resetDate:string;resetEnd:string};
type Review={old:Window;proposed:Window;resource:string;campus:string;zone:string;digest:string};
export type RescheduleReceipt={id:string;originalId:string;originalVersion:number;replacementId:string;review:Review};
type Draft={reservationId:string;reservationVersion:number;date:string;setupStart:string;reason:string};
async function api<T>(tenant:string,suffix:string,body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
  const result=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const payload=await result.json();
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reload before proceeding.');
  if(!result.ok)throw Error(typeof payload.error==='string'?payload.error:'Booking move not confirmed.');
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
    setMessage('');setWorking(true);
    try{setSaved((await api<{receipt:RescheduleReceipt}>(tenantId,'/receipt/'+encodeURIComponent(booking.id))).receipt);}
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
    void run(async()=>{setProposal(null);const {review}=await api<{review:Review}>(tenantId,'/review',draft);setProposal({draft,review});});
  }
  const confirm=()=>void run(async()=>{
    if(!proposal)return;
    const {receipt}=await api<{receipt:RescheduleReceipt}>(tenantId,'/confirm',{...proposal.draft,digest:proposal.review.digest,confirmed:true});
    setProposal(null);onMoved(receipt);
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
      <p>Original setup: {proposal.review.old.setupDate} {proposal.review.old.setupStart}.</p>
      <p>New setup: {proposal.review.proposed.setupDate} {proposal.review.proposed.setupStart}. In use: {proposal.review.proposed.useDate} {proposal.review.proposed.useStart}
        {' to '}{proposal.review.proposed.useEndDate} {proposal.review.proposed.useEnd}. Reset ends: {proposal.review.proposed.resetDate} {proposal.review.proposed.resetEnd}.</p>
      <button type="button" disabled={working||disabled} onClick={confirm}>Confirm booking time move</button>
      <button type="button" disabled={working} onClick={()=>setProposal(null)}>Keep original time</button>
    </section>}
  </details>;
}
