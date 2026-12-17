'use client';

import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

const status={scheduled:'Scheduled',acknowledged:'Acknowledged',field_blocked:'Field blocked'} as const;
type Row={project:string;milestone:string;worker:string|null;status:keyof typeof status;startsAt:string;endsAt:string};
type Agenda={date:string;appointments:Row[];unverified:number};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const instant=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const stamp=(value:string)=>value.slice(0,16).replace('T',' ');
function provenAgenda(value:unknown,date:string):value is Agenda{
  if(!value||typeof value!=='object')return false;
  const {date:actual,appointments,unverified}=value as Agenda;
  const startsAt=date+'T00:00:00.000Z';
  const day=Date.parse(startsAt);
  if(actual!==date||!Number.isFinite(day)||!Array.isArray(appointments)||appointments.length>200||
    !Number.isSafeInteger(unverified)||unverified<0||appointments.length+unverified>200)return false;
  const endsAt=new Date(day+86_400_000).toISOString();
  return appointments.every(row=>row&&typeof row.project==='string'&&!!row.project.trim()&&
    typeof row.milestone==='string'&&!!row.milestone.trim()&&
    (row.worker===null||typeof row.worker==='string')&&Object.hasOwn(status,row.status)&&
    instant(row.startsAt)&&instant(row.endsAt)&&row.startsAt<row.endsAt&&row.startsAt<endsAt&&row.endsAt>startsAt);
}

export function ConstructionCrewAgenda({tenantId}:{tenantId:string}){
  const [date,setDate]=useState(()=>new Date().toISOString().slice(0,10)),[agenda,setAgenda]=useState<Agenda>();
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const [reviewOnly,setReviewOnly]=useState(false);
  const [shiftStart,setShiftStart]=useState(''),[shiftEnd,setShiftEnd]=useState('');
  const [throughMidnight,setThroughMidnight]=useState(false);
  const clearShift=()=>{setShiftStart('');setShiftEnd('');setThroughMidnight(false);};
  const shiftActive=Boolean(shiftStart||shiftEnd||throughMidnight);
  const shiftFrom=shiftStart?Date.parse(date+'T'+shiftStart+':00.000Z'):NaN;
  const shiftTo=throughMidnight?Date.parse(date+'T00:00:00.000Z')+86_400_000:
    shiftEnd?Date.parse(date+'T'+shiftEnd+':00.000Z'):NaN;
  const shiftError=!shiftActive?'':!Number.isFinite(shiftFrom)||!Number.isFinite(shiftTo)?'Enter both shift times.':
    shiftTo<=shiftFrom?'Shift end must be after shift start on this UTC date.':'';

  const appointments=agenda?.appointments??[];
  // An unverified assignee is a review signal, not proof that a job has no crew.
  const needsReview=appointments.filter(row=>row.status==='field_blocked'||row.worker===null);
  const reviewed=reviewOnly?needsReview:appointments;
  const visible=shiftError?[]:shiftActive?reviewed.filter(row=>
    Date.parse(row.startsAt)<shiftTo&&Date.parse(row.endsAt)>shiftFrom):reviewed;
  const inFlight=useRef(false);
  async function load(event:FormEvent){
    event.preventDefault();
    if(inFlight.current)return;
    inFlight.current=true;setWorking(true);setError('');setAgenda(undefined);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect your organization before opening the crew agenda.');
      const response=await fetch('/api/modules/permit-warranty/crew-agenda?'+new URLSearchParams({date}),{
        headers:{'X-Tenant-Id':tenantId},cache:'no-store',credentials:'same-origin',redirect:'error',
      });
      const result=await response.json();
      if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the crew agenda.');
      if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'Could not load the crew agenda.');
      if(!provenAgenda(result,date))throw new Error('This agenda does not match the selected day. Load it again.');
      setAgenda(result);
    }catch(err){setError(err instanceof Error?err.message:'Could not load the crew agenda.');}
    finally{inFlight.current=false;setWorking(false);}
  }
  return <section aria-label="Crew across jobs" style={panel}>
    <h3>Crew across jobs</h3>
    <p>Review saved crew appointments for one UTC day, including shifts that started the day before. Blocked work stays visible; this does not confirm availability or change an appointment.</p>
    <form onSubmit={load} style={{display:'grid',gap:space.sm,justifyItems:'start'}}>
      <label>Crew date (UTC) <input type="date" min="2000-01-01" max="2099-12-31" value={date} required disabled={working}
        onChange={event=>{setDate(event.currentTarget.value);setAgenda(undefined);setError('');setReviewOnly(false);clearShift();}}/></label>
      <button type="submit" style={buttonStyles.secondary} disabled={working||!date}>{working?'Loading crew agenda…':'Load crew agenda'}</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {agenda&&<div aria-live="polite">
      <h4>{agenda.date} UTC</h4>
      {agenda.unverified>0&&<p>{agenda.unverified} saved {agenda.unverified===1?'appointment':'appointments'} could not be verified.</p>}
      {appointments.length>0&&<div>
        <label style={{minHeight:44,display:'flex',alignItems:'center',gap:space.xs,width:'fit-content'}}>
          <input type="checkbox" checked={reviewOnly} onChange={event=>setReviewOnly(event.currentTarget.checked)}/>
          Show only appointments needing review
        </label>
        <small>Includes work marked field blocked or whose assignee cannot be verified.</small>
        {reviewOnly&&<p>{needsReview.length} of {appointments.length} verified appointments need review.</p>}
      </div>}
      {appointments.length>0&&<fieldset aria-label="Filter agenda by UTC shift" style={{display:'grid',gap:space.xs,minWidth:0}}>
        <legend>Filter agenda by UTC shift</legend>
        <p>Shows appointments overlapping this time window, including work carried over from the prior day.</p>
        <label>Shift start (UTC) <input type="time" value={shiftStart} onChange={e=>setShiftStart(e.currentTarget.value)}/></label>
        <label>Shift end (UTC) <input type="time" value={shiftEnd} disabled={throughMidnight}
          onChange={e=>setShiftEnd(e.currentTarget.value)}/></label>
        <label><input type="checkbox" checked={throughMidnight} onChange={e=>setThroughMidnight(e.currentTarget.checked)}/>
          End at midnight after this date</label>
        <button type="button" style={buttonStyles.secondary} disabled={!shiftActive} onClick={clearShift}>Clear shift times</button>
        {shiftError?<p>{shiftError}</p>:shiftActive&&<p>{visible.length} of {appointments.length} verified appointments match these filters.</p>}
      </fieldset>}
      {appointments.length===0?<p>No verified crew appointments overlap this day.</p>:shiftError?null:visible.length===0?
        <p>{shiftActive?'No verified appointments match these filters.':'No verified appointments match this review filter.'}</p>:<ul style={{paddingInlineStart:space.lg}}>
        {visible.map((row,i)=><li key={i} style={{marginBlockEnd:space.sm}}>
          <strong>{row.project} · {row.milestone}</strong><br/>
          {status[row.status]} · {row.worker??'Assignee no longer verified'}<br/>
          {stamp(row.startsAt)} to {stamp(row.endsAt)} UTC
        </li>)}
      </ul>}
    </div>}
  </section>;
}
