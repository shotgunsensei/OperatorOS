'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
const labels={
  intake_pending:'Current intake acknowledgement missing',
  not_tracked:'No explicit eligibility review recorded',
  not_effective:'Review is not yet effective on the visit date',
  on_hold:'On hold for this visit',
  service_hold:'Service-specific hold or unverified service scope for this visit',
  expired_on_visit:'Review expires before the visit',
  expiring_after_visit:'Review expires on the visit date or within seven days after it',
};
type Entry={visitId:string;visitVersion:number;pet:string;date:string;localTime:string;code:keyof typeof labels;
  validThrough:string|null;proof:string;renewalEligible?:boolean;reviewed:{disposition:string;recordedAt:string}|null};
type RequestScope={id:string;version:number};
export type PetEligibilityTarget={id:string;version:number;date:string;request?:RequestScope};
export function petRequestEligibilityTarget(records:Store['records'],tenantId:string,requestScope:RequestScope):PetEligibilityTarget|undefined{
  const exact=(kind:string,id:unknown)=>records.find(row=>row.tenantId===tenantId&&row.kind===kind&&row.id===id);
  const request=exact('staff_request_intake',requestScope.id);
  if(!request||request.version!==requestScope.version||request.status!=='pending'||request.data.requestType!=='previsit_safety_review')return;
  const {data}=request;
  const visit=exact('service_booking',data.visitId),pet=exact('pet_profile',data.petId),household=exact('household',data.householdId);
  if(!visit||visit.status!=='booked'||visit.version!==data.visitVersion||!pet||!household||pet.status!=='active'||household.status!=='active'||
    visit.data.petId!==pet.id||pet.data.householdId!==household.id||visit.data.startTime!==data.originalTime)return;
  const date=visit.data.date;
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date!==data.originalDate)return;
  return {id:visit.id,version:visit.version,date,request:requestScope};
}
type Queue={start:string;through:string;complete:boolean;items:Entry[]};
const eligibilityDeskUrl='/api/modules/pet-service-manager/industry-operations/eligibility-desk?';
const reviewLabels={monitor_expiry:'Monitor expiry',follow_up_required:'Follow-up required'} as const;
function calendarDate(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const utc=new Date(value+'T00:00:00Z');
  return Number.isFinite(utc.getTime())&&utc.toISOString().slice(0,10)===value;
}
function exactQueue(data:Queue|null|undefined,start:string,days:string):data is Queue{
  if(!calendarDate(start)||!['1','7','30'].includes(days))return false;
  const through=new Date(Date.parse(start+'T00:00:00Z')+(Number(days)-1)*86400000).toISOString().slice(0,10);
  if(data?.start!==start||data.through!==through||typeof data.complete!=='boolean'||!Array.isArray(data.items))return false;
  if(!data.complete)return data.items.length===0;
  const seen=new Set<string>();
  if(data.items.length>80)return false;
  for(const item of data.items){
    if(!item||typeof item.visitId!=='string'||!item.visitId||seen.has(item.visitId)||
      !Number.isSafeInteger(item.visitVersion)||item.visitVersion<1||!calendarDate(item.date)||item.date<start||item.date>through||
      typeof item.pet!=='string'||typeof item.localTime!=='string'||!Object.hasOwn(labels,item.code)||
      typeof item.proof!=='string'||!(/^[a-f0-9]{64}$/).test(item.proof))return false;
    seen.add(item.visitId);
  }
  return true;
}
type Attempt=Pick<Entry,'visitId'|'visitVersion'|'date'|'proof'>&{disposition:keyof typeof reviewLabels};
function confirmsReview(queue:Queue,attempt:Attempt){
  if(!queue.complete)return false;
  const row=queue.items.find(item=>item.visitId===attempt.visitId);
  return row?.visitVersion===attempt.visitVersion&&row.date===attempt.date&&row.proof===attempt.proof&&
    row.reviewed?.disposition===attempt.disposition;
}
const layout={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'end'},
  field:{display:'grid',gap:4,fontSize:14},
  input:{minHeight:40,border:'1px solid '+semantic.border,borderRadius:7,color:semantic.text,background:semantic.bg,padding:'5px 8px'},
  quiet:{color:semantic.textMuted,margin:0},
} satisfies Record<string,CSSProperties>;

export function PetEligibilityDesk({store,tenantId,defaultDay,canWrite,ready,target,onClearTarget}:{
  store:Store;tenantId:string;defaultDay:string;canWrite:boolean;ready:boolean;target?:PetEligibilityTarget;onClearTarget?:()=>void;
}){
  const [day,setDay]=useState(target?.date??defaultDay),[days,setDays]=useState(target?'1':'7');
  const [result,setResult]=useState<Queue|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [renewing,setRenewing]=useState<string|null>(null),[renewalNotice,setRenewalNotice]=useState('');
  const [attempt,setAttempt]=useState<Attempt|null>(null);
  const [recovery,setRecovery]=useState<'unconfirmed'|'not_verified'|'verified'>('unconfirmed');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>{
    setResult(null);setAttempt(null);
    return ()=>pending.current?.abort();
  },[tenantId,store.canManage]);
  if(!store.canManage)return null;
  const selectedRequest=target?.request?petRequestEligibilityTarget(store.records,tenantId,target.request):undefined;
  const targetCurrent=!target||(target.request?
    selectedRequest?.id===target.id&&selectedRequest.version===target.version&&selectedRequest.date===target.date:
    store.records.some(item=>item.tenantId===tenantId&&item.kind==='service_booking'&&
      item.id===target.id&&item.version===target.version&&item.status==='booked'&&item.data.date===target.date));
  const exactItems=result?.items.filter(item=>!target||
    (item.visitId===target.id&&item.visitVersion===target.version&&item.date===target.date))??[];
  const visibleItems=target&&(!targetCurrent||exactItems.length!==1)?[]:exactItems;
  function reset(){pending.current?.abort();setResult(null);setError('');setBusy(false);setRenewing(null);setRenewalNotice('');}
  async function readQueue(start:string,windowDays:string,signal:AbortSignal){
    const query=new URLSearchParams({start,days:windowDays});
    const res=await fetch(eligibilityDeskUrl+query,{
      headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal});
    if(!res.ok)throw new Error('Could not load the private eligibility queue. Check access and reload.');
    const data=await res.json() as Queue;
    if(!exactQueue(data,start,windowDays))
      throw new Error('Could not verify results for the selected dates. Scan again before recording a review.');
    return data;
  }
  async function load(){
    if(getActiveTenantId()!==tenantId||!targetCurrent){reset();return;}
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setResult(null);setError('');setBusy(true);
    try {
      const data=await readQueue(day,days,controller.signal);
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setResult(data);
    } catch(err) {
      if(!controller.signal.aborted)setError(err instanceof Error?err.message:'Could not load the review queue.');
    } finally {if(!controller.signal.aborted)setBusy(false);}
  }
  async function checkAttempt(){
    if(!attempt||busy||!targetCurrent||getActiveTenantId()!==tenantId)return;
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;setBusy(true);
    try{
      const data=await readQueue(attempt.date,'1',controller.signal);
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)
        setRecovery(confirmsReview(data,attempt)?'verified':'not_verified');
    }catch{
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setRecovery('not_verified');
    }finally{if(!controller.signal.aborted)setBusy(false);}
  }
  async function record(event:FormEvent<HTMLFormElement>,row:Entry){
    event.preventDefault();
    const disposition=String(new FormData(event.currentTarget).get('disposition')??'');
    if(!canWrite||!ready||busy||attempt||!targetCurrent||
      (disposition!=='monitor_expiry'&&disposition!=='follow_up_required')||getActiveTenantId()!==tenantId)return;
    pending.current?.abort();
    const controller=new AbortController();pending.current=controller;
    const submitted:Attempt={visitId:row.visitId,visitVersion:row.visitVersion,date:row.date,proof:row.proof,disposition};
    const active=()=>!controller.signal.aborted&&getActiveTenantId()===tenantId;
    setBusy(true);setError('');
    try{
      await store.create({kind:'eligibility_desk_receipt',title:'Eligibility queue review',status:'recorded',
        data:{visitId:row.visitId,visitVersion:row.visitVersion,proof:row.proof,disposition}});
      if(!active())return;
      const data=await readQueue(day,days,controller.signal);
      if(!active())return;
      if(!confirmsReview(data,submitted))throw new Error('Exact review receipt not confirmed');
      setResult(data);
    }catch {
      if(!active())return;
      setResult(null);setRecovery('unconfirmed');setAttempt(submitted);
    }finally{if(!controller.signal.aborted)setBusy(false);}
  }
  async function renew(event:FormEvent<HTMLFormElement>,row:Entry){
    event.preventDefault();
    if(!ready||busy||!targetCurrent||!row.renewalEligible||!canWrite||getActiveTenantId()!==tenantId)return;
    const form=new FormData(event.currentTarget);
    const validThrough=String(form.get('through')??''),source=String(form.get('source')??'');
    if(!form.has('verified')||!validThrough||!source)return;
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setBusy(true);setError('');setRenewalNotice('');
    try{
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/eligibility-renewal',{
        method:'POST',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',
        signal:controller.signal,body:JSON.stringify({visitId:row.visitId,visitVersion:row.visitVersion,proof:row.proof,
          validThrough,source,managerVerified:true,...(target?.request?{requestScope:target.request}:{})})});
      if(!res.ok)throw new Error('Could not confirm this renewal. Check the current queue and any scheduled decisions before retrying.');
      const response=await res.json() as {state?:string;effectiveFrom?:string;validThrough?:string};
      if(response.state!=='recorded'||response.effectiveFrom!==row.date||response.validThrough!==validThrough)
        throw new Error('Could not verify the recorded renewal dates.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId){
        setRenewing(null);
        setRenewalNotice('Eligibility renewal recorded from '+row.date+' through '+validThrough+'. No booking moved and no message was sent.');
        store.reload();
        await load();
      }
    }catch(err){
      if(!controller.signal.aborted){setResult(null);setRenewing(null);setError(err instanceof Error?err.message:'Could not confirm the renewal.');}
    }finally{if(!controller.signal.aborted)setBusy(false);}
  }
  return <section id="pet-eligibility-queue" tabIndex={-1} aria-label="Private service eligibility queue" style={layout.panel}>
    <h2 style={{margin:0}}>Service eligibility queue</h2>
    <p style={layout.quiet}>Review booked visits against recorded eligibility and intake. Recording a decision does not clear a pet, move a booking, or send a message.</p>
    {target&&<p style={layout.quiet}>Reviewing one selected appointment on {target.date}. Other visits are not shown.</p>}
    {target&&!targetCurrent&&<p role="status">The selected appointment or request changed. Reopen it from the original list.</p>}
    {attempt&&<section aria-label="Eligibility review recovery" style={layout.panel}>
      <p role="status">{!targetCurrent?'This selected visit or request changed. The prior review cannot be confirmed here.':
        recovery==='verified'?'Current evidence confirms '+reviewLabels[attempt.disposition]+' was recorded for this exact visit.':
        recovery==='not_verified'?'No matching current receipt could be verified. Do not assume the review failed or was saved.':
        'The review response was not confirmed. Check the exact saved review before deciding whether to retry.'}</p>
      <div style={layout.row}>
        <button type="button" style={buttonStyles.secondary} disabled={busy||!targetCurrent}
          onClick={()=>void checkAttempt()}>Check exact saved review</button>
        <button type="button" style={buttonStyles.secondary} disabled={busy}
          onClick={()=>{setAttempt(null);reset();}}>Return to eligibility scan</button>
      </div>
    </section>}
    {!attempt&&<form style={layout.row} onSubmit={event=>{event.preventDefault();void load();}}>
      <label style={layout.field}>Review from<input aria-label="Review from" type="date" required value={day} disabled={busy||Boolean(target)} style={layout.input} onChange={e=>{reset();setDay(e.target.value);}}/></label>
      <label style={layout.field}>Review window<select style={layout.input} value={days} disabled={busy||Boolean(target)} onChange={e=>{reset();setDays(e.target.value);}}>
        <option value="1">One day</option><option value="7">Seven days</option><option value="30">Thirty days</option>
      </select></label>
      <button type="submit" disabled={busy||(Boolean(target)&&(!ready||!targetCurrent))} style={buttonStyles.secondary}>{target?'Check selected appointment':'Scan booked visits'}</button>
      {target&&<button type="button" onClick={onClearTarget} style={buttonStyles.secondary}>Return to date range</button>}
    </form>}
    {error&&<p role="alert">{error}</p>}
    {renewalNotice&&<p role="status">{renewalNotice}</p>}
    {result&&!result.complete&&<p role="status">More than 80 visits in this window. Select a shorter window; no partial results are shown.</p>}
    {result?.complete&&!target&&<p style={layout.quiet}>Showing flags from {result.start} through {result.through}.</p>}
    {result?.complete&&!target&&!visibleItems.length&&<p role="status">No eligibility issues flagged in this date range.</p>}
    {result?.complete&&target&&targetCurrent&&!visibleItems.length&&<p role="status">No current exception matched this exact appointment version. This is not a clearance; reopen the appointment if it changed.</p>}
    {result?.complete&&visibleItems.map(row=><article key={row.visitId} style={layout.panel} aria-label={row.pet+' eligibility'}>
      <strong>{row.pet} · {row.date} {row.localTime}</strong>
      <p style={layout.quiet}>{labels[row.code]}{row.validThrough?' · valid through '+row.validThrough:''}</p>
      {row.reviewed?<p role="status">Review recorded · {row.reviewed.disposition==='monitor_expiry'?'Monitor expiry':'Follow-up required'}. The evidence above is unchanged.</p>:
        canWrite&&<form aria-label={'Review '+row.pet+' eligibility'} style={layout.row} onSubmit={event=>void record(event,row)}>
          <label style={layout.field}>Manager disposition<select name="disposition" required defaultValue="" style={layout.input}>
            <option value="" disabled>Choose a decision</option><option value="follow_up_required">Follow-up required</option>
            {row.code==='expiring_after_visit'&&<option value="monitor_expiry">Monitor expiry</option>}
          </select></label>
          <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Record review</button>
        </form>}
      {row.renewalEligible===true&&canWrite&&<>
        <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} aria-expanded={renewing===row.visitId}
          onClick={()=>setRenewing(renewing===row.visitId?null:row.visitId)}>Review dated renewal</button>
        {renewing===row.visitId&&<form aria-label="Dated eligibility renewal" style={layout.row}
          onSubmit={event=>void renew(event,row)}>
          <p style={layout.quiet}>Adds a new clearance starting {row.date}, the booked service date. The original review remains in history. Existing holds and missing intake require their own review.</p>
          <label style={layout.field}>New valid-through date<input style={layout.input} name="through" type="date" min={row.date} required disabled={busy}/></label>
          <label style={layout.field}>Evidence reviewed<select name="source" style={layout.input} required defaultValue="" disabled={busy}>
            <option value="" disabled>Select the source reviewed</option>
            <option value="written_record_reviewed">Existing written record</option>
            <option value="in_person_reviewed">In-person verification</option>
          </select></label>
          <label><input name="verified" type="checkbox" disabled={busy} required/> I reviewed the eligibility evidence and verified the new expiry.</label>
          <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Record dated renewal</button>
        </form>}
      </>}
    </article>)}
  </section>;
}
