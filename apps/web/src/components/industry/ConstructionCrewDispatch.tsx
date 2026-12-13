'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Fields=Record<string,string|number|boolean|null>;
type Milestone={id:string;title:string;status:string;data:Fields};
type Appointment={id:string;title:string;status:string;version:number;data:Fields;canAcknowledge:boolean;canChange:boolean};
type Team={id:string;name:string};
const stack={display:'grid',gap:space.sm,maxWidth:'38rem'};
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
const field=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const stamp=(s:unknown)=>new Date(String(s)).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function exactTime(value:string){
  const d=new Date(value);
  const z=(n:number)=>String(n).padStart(2,'0');
  const roundTrip=d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate())+'T'+z(d.getHours())+':'+z(d.getMinutes());
  if(!Number.isFinite(d.getTime())||roundTrip!==value)throw new Error('Choose a valid local date and time.');
  return d.toISOString();
}

export function ConstructionCrewDispatch({tenantId,projectId,canManage,canWrite,milestones}:{
  tenantId:string;projectId:string;canManage:boolean;canWrite:boolean;milestones:Milestone[];
}){
  const [appointments,setAppointments]=useState<Appointment[]>();
  const [team,setTeam]=useState<Team[]>([]);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const ctrl=useRef<AbortController>();
  const busy=useRef(false);
  const lastRequest=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  function assertTenant(){if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');}
  async function api<T>(suffix:string,init:RequestInit={}) {
    assertTenant();
    const response=await fetch(base+suffix,{...init,cache:'no-store',credentials:'include',
      headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
    const data=await response.json();
    assertTenant();
    if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not confirm the crew request.');
    return data as T;
  }
  useEffect(()=>{
    const abort=new AbortController();ctrl.current=abort;busy.current=false;lastRequest.current=undefined;
    setAppointments(undefined);setTeam([]);setError('');setNotice('');setWorking(false);
    async function load(){
      async function get<T>(path:string):Promise<T>{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');
        const response=await fetch(base+path,{signal:abort.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
        const data=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the project.');
        if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Could not load crew dispatch.');
        return data as T;
      }
      try{
        const index=await get<{appointments:Appointment[]}>('/crew-dispatch');
        if(!abort.signal.aborted)setAppointments(index.appointments);
        if(canManage&&canWrite){
          const roster=await get<{team:Team[]}>('/inspection-corrections/team');
          if(!abort.signal.aborted)setTeam(roster.team);
        }
      }catch(e){if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Could not load crew dispatch.');}
    }
    void load();return()=>abort.abort();
  },[base,tenantId,canManage,canWrite]);
  async function write(suffix:string,method:'POST'|'PATCH',data:()=>Record<string,string|number>,message:string,reset?:HTMLFormElement){
    if(busy.current||!ctrl.current)return;
    const {signal}=ctrl.current;busy.current=true;setWorking(true);setError('');setNotice('');
    const refresh=async()=>{const current=await api<{appointments:Appointment[]}>('/crew-dispatch',{signal});
      if(!signal.aborted)setAppointments(current.appointments);};
    try{
      let payload=data();
      if(method==='POST'){
        const key=suffix+JSON.stringify(payload);
        if(lastRequest.current?.key!==key)lastRequest.current={key,id:crypto.randomUUID()};
        payload={...payload,requestId:lastRequest.current.id};
      }
      await api('/crew-dispatch'+suffix,{signal,method,body:JSON.stringify(payload)});
      if(signal.aborted)return;
      lastRequest.current=undefined;reset?.reset();setNotice(message);await refresh();
    }catch(e){
      if(!signal.aborted){setError(e instanceof Error?e.message:'Could not confirm the crew update.');try{await refresh();}catch{/* Keep last confirmed state. */}}
    }finally{if(!signal.aborted){busy.current=false;setWorking(false);}}
  }
  function schedule(e:FormEvent<HTMLFormElement>,prior?:Appointment){
    e.preventDefault();
    const target=e.currentTarget,f=new FormData(target);
    void write(prior?'/'+prior.id+'/replace':'','POST',()=>({
      milestoneId:prior?String(prior.data.milestoneId):field(f,'milestone'),assigneeId:field(f,'assignee'),
      startsAt:exactTime(field(f,'start')),endsAt:exactTime(field(f,'end')),assignmentNote:field(f,'note'),
      ...(prior?{expectedVersion:prior.version,reason:field(f,'reason')}:{}),
    }),prior?'Appointment replaced; prior assignment kept in history.':'Crew appointment scheduled. No notifications sent.',target);
  }
  function cancel(e:FormEvent<HTMLFormElement>,r:Appointment){
    e.preventDefault();
    const target=e.currentTarget,why=field(new FormData(target),'reason');
    void write('/'+r.id,'PATCH',()=>({action:'cancel',expectedVersion:r.version,reason:why}),'Crew appointment cancelled.',target);
  }
  const scheduled=new Set(appointments?.filter(r=>r.canChange).map(r=>r.data.milestoneId));
  const available=milestones.filter(row=>['scheduled','in_progress'].includes(row.status)&&!scheduled.has(row.id));
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  function slot(prior?:Appointment){
    return <form style={stack} onSubmit={e=>schedule(e,prior)}>
      {!prior&&<label>Open crew milestone <select name="milestone" required defaultValue=""><option value="" disabled>Choose a milestone</option>
        {available.map(x=><option key={x.id} value={x.id}>{x.title} · {String(x.data.workArea)}</option>)}</select></label>}
      <label>Assigned worker <select name="assignee" defaultValue={String(prior?.data.assigneeId??'')} required>
        <option value="" disabled>Choose a worker</option>{team.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <label>{prior?'New local start time':'Local start time'} <input type="datetime-local" name="start" required/></label>
      <label>{prior?'New local end time':'Local end time'} <input type="datetime-local" name="end" required/></label>
      <label>Assignment note <textarea name="note" defaultValue={String(prior?.data.assignmentNote??'')} maxLength={750}/></label>
      {prior&&<label>Reason for rescheduling <textarea name="reason" required maxLength={750}/></label>}
      <button type="submit" disabled={working} style={buttonStyles.secondary}>{prior?'Replace appointment':'Schedule crew appointment'}</button>
    </form>;
  }
  if(!canManage&&appointments?.length===0&&!error)return null;
  return <section aria-label="Crew dispatch board" style={panel}>
    <h3>Crew dispatch board</h3>
    <p>Time and date are shown in your device’s local time zone ({zone}). This schedules internal work only; no appointment messages are sent.</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {appointments?.length===0&&<p>No crew appointments for this job yet.</p>}
    {canManage&&canWrite&&!!appointments&&team.length>0&&(available.length?
      <details><summary>Schedule a crew appointment</summary>{slot()}</details>:
      <p>Add an open crew milestone or reschedule an active appointment below.</p>)}
    {appointments?.map(r=>{
      const member=team.find(person=>person.id===r.data.assigneeId);
      return <article key={r.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
        <h4>{r.title} · {r.status.charAt(0).toUpperCase()+r.status.slice(1)}</h4>
        <p>{stamp(r.data.startsAt)} to {stamp(r.data.endsAt)}</p>
        <p>{String(r.data.crew)} · {String(r.data.workArea)}{member?' · '+member.name:''}</p>
        {r.data.assignmentNote&&<small>{String(r.data.assignmentNote)}</small>}
        {r.data.cancellationReason&&<small>Cancelled: {String(r.data.cancellationReason)}</small>}
        {r.data.replacementReason&&<small>Replaced: {String(r.data.replacementReason)}</small>}
        {canWrite&&r.canAcknowledge&&<button type="button" disabled={working} style={buttonStyles.secondary}
          onClick={()=>void write('/'+r.id,'PATCH',()=>({action:'acknowledge',expectedVersion:r.version}),'Appointment acknowledged.')}>Acknowledge crew appointment</button>}
        {canWrite&&r.canChange&&<>
          <details><summary>Reschedule appointment</summary>{slot(r)}</details>
          <details><summary>Cancel appointment</summary><form style={stack} onSubmit={e=>cancel(e,r)}>
            <label>Reason for cancellation <textarea name="reason" required maxLength={750}/></label>
            <button type="submit" disabled={working} style={buttonStyles.secondary}>Confirm cancellation</button>
          </form></details>
        </>}
      </article>;
    })}
  </section>;
}
