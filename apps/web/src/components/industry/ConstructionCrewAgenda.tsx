'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
import {ConstructionCrewBatchDispatch} from './ConstructionCrewBatchDispatch';
import {ConstructionCrewWeek} from './ConstructionCrewWeek';
import {clipCrewAppointment,crewHandoffTiming} from './permit-crew-window';
import {crewAssigneeKey,crewAssigneeMatches,crewAssigneeOptions} from './permit-crew-assignee-filter';

const status={scheduled:'Scheduled',acknowledged:'Acknowledged',field_blocked:'Field blocked'} as const;
type Row={project:string;milestone:string;worker:string|null;status:keyof typeof status;startsAt:string;endsAt:string};
type Agenda={date:string;appointments:Row[];unverified:number};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const instant=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const stamp=(value:string)=>value.slice(0,16).replace('T',' ');
const validDate=(value:string)=>/^(20[0-9]{2})-[0-9]{2}-[0-9]{2}$/.test(value)&&instant(value+'T00:00:00.000Z');
function adjacentDate(value:string,offset:-1|1){
  if(!validDate(value))return '';
  const result=new Date(Date.parse(value+'T00:00:00.000Z')+offset*86_400_000).toISOString().slice(0,10);
  return validDate(result)?result:'';
}
const searchText=(value:string)=>value.normalize('NFKC').toLowerCase().trim();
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

// Compare only the authorized agenda fields, independently of JSON key order.
const fingerprint=(agenda:Agenda)=>JSON.stringify([agenda.date,agenda.unverified,
  agenda.appointments.map(row=>[row.project,row.milestone,row.worker,row.status,row.startsAt,row.endsAt])]);
const line=(value:string)=>value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu,' ').trim();

async function readAgenda(tenantId:string,date:string,signal:AbortSignal):Promise<Agenda>{
  if(getActiveTenantId()!==tenantId)throw new Error('Reselect your organization before opening the crew agenda.');
  const response=await fetch('/api/modules/permit-warranty/crew-agenda?'+new URLSearchParams({date}),{
    headers:{'X-Tenant-Id':tenantId},cache:'no-store',credentials:'same-origin',redirect:'error',signal,
  });
  const result:unknown=await response.json().catch(()=>null);
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the crew agenda.');
  if(!response.ok)throw new Error('Could not verify the crew agenda. Check your access and load it again.');
  if(!provenAgenda(result,date))throw new Error('This agenda does not match the selected day. Load it again.');
  return result;
}

export function ConstructionCrewAgenda({tenantId,canWrite=false}:{tenantId:string;canWrite?:boolean}){
  return <CrewAgenda key={tenantId} tenantId={tenantId} canWrite={canWrite}/>;
}
function CrewAgenda({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
  const [showWeek,setShowWeek]=useState(false);
  const [date,setDate]=useState(()=>new Date().toISOString().slice(0,10)),[agenda,setAgenda]=useState<Agenda>();
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const [reviewOnly,setReviewOnly]=useState(false);
  const [query,setQuery]=useState('');
  const [assignee,setAssignee]=useState('all');
  const searchInput=useRef<HTMLInputElement>(null);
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
  const assigneeOptions=crewAssigneeOptions(appointments.map(row=>row.worker));
  const assigneeActive=assignee!=='all';
  // An unverified assignee is a review signal, not proof that a job has no crew.
  const needsReview=appointments.filter(row=>row.status==='field_blocked'||crewAssigneeKey(row.worker)==='unverified');
  const reviewed=reviewOnly?needsReview:appointments;
  const terms=searchText(query).split(/\s+/).filter(Boolean);
  const dayStart=Date.parse(date+'T00:00:00.000Z'),dayEnd=dayStart+86_400_000;
  const windowStart=shiftActive?shiftFrom:dayStart,windowEnd=shiftActive?shiftTo:dayEnd;
  const tick=(value:number)=>value===dayEnd?'24:00':new Date(value).toISOString().slice(11,16);
  const plotted=shiftError?[]:reviewed.flatMap(row=>{
    const names=searchText(row.project+' '+row.milestone);
    if(!terms.every(term=>names.includes(term))||!crewAssigneeMatches(row.worker,assignee))return [];
    const slice=clipCrewAppointment(row.startsAt,row.endsAt,windowStart,windowEnd);
    return slice?[{row,slice}]:[];
  });
  const visible=plotted.map(({row})=>row);
  const active=useRef<AbortController|null>(null);
  const [exporting,setExporting]=useState(false);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  function selectDate(next:string){
    setDate(next);setAgenda(undefined);setError('');setReviewOnly(false);setQuery('');setAssignee('all');clearShift();
  }
  async function load(next:string){
    if(active.current||!validDate(next))return;
    if(next!==date)selectDate(next);
    const controller=new AbortController();
    active.current=controller;setWorking(true);setError('');setAgenda(undefined);
    try{
      const result=await readAgenda(tenantId,next,controller.signal);
      if(!controller.signal.aborted)setAgenda(result);
    }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:'Could not load the crew agenda.');}
    finally{if(active.current===controller){active.current=null;setWorking(false);}}
  }
  async function downloadHandoff(){
    if(!agenda||agenda.date!==date||!visible.length||shiftError||active.current)return;
    const controller=new AbortController();
    active.current=controller;setExporting(true);setError('');
    try{
      const fresh=await readAgenda(tenantId,date,controller.signal);
      if(controller.signal.aborted)return;
      if(fingerprint(fresh)!==fingerprint(agenda))throw new Error('Crew agenda changed. Load the date again before downloading.');
      const window=shiftActive?stamp(new Date(shiftFrom).toISOString())+' to '+stamp(new Date(shiftTo).toISOString())+' UTC':'Entire UTC day';
      const lines=['Internal crew handoff · '+date+' UTC','Window: '+window,'Review only: '+(reviewOnly?'yes':'no'),'Recorded assignee filter applied: '+(assigneeActive?'yes':'no'),
        'Listed verified appointments: '+visible.length,'Unverified on the whole day: '+fresh.unverified,
        'Staff names omitted. Not a confirmation of availability.','',
        ...plotted.flatMap(({row,slice})=>[line(row.project)+' · '+line(row.milestone),status[row.status]+
          ' · '+(crewAssigneeKey(row.worker)==='unverified'?'Assignee not verified':'Assignee verified'),
          ...crewHandoffTiming(row.startsAt,row.endsAt,slice),''])];
      const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/plain;charset=utf-8'}));
      try{
        const link=document.createElement('a');link.href=url;link.download='crew-handoff-'+date+'-utc.txt';link.click();
      }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    }catch(err){
      if(!controller.signal.aborted){setAgenda(undefined);setError(err instanceof Error?err.message:'Could not verify the crew handoff.');}
    }finally{if(active.current===controller){active.current=null;setExporting(false);}}
  }
  const previous=adjacentDate(date,-1),next=adjacentDate(date,1);
  return <section aria-label="Crew across jobs" style={panel}>
    <h3>Crew across jobs</h3>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={()=>setShowWeek(true)}>Weekly crew planning</button>
    {canWrite&&<ConstructionCrewBatchDispatch key={'crew-batch:'+tenantId} tenantId={tenantId}/>}
    {showWeek&&<ConstructionCrewWeek key={tenantId} tenantId={tenantId} canWrite={canWrite}/>}
    <p>Review saved crew appointments for one UTC day, including shifts that started the day before. Blocked work stays visible; this does not confirm availability or change an appointment.</p>
    <form onSubmit={event=>{event.preventDefault();void load(date);}} style={{display:'grid',gap:space.sm,justifyItems:'start'}}>
      <label>Crew date (UTC) <input type="date" min="2000-01-01" max="2099-12-31" value={date} required disabled={working||exporting}
        onChange={event=>selectDate(event.currentTarget.value)}/></label>
      <button type="submit" style={buttonStyles.secondary} disabled={working||exporting||!date}>{working?'Loading crew agenda…':'Load crew agenda'}</button>
      <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||exporting||!previous}
          onClick={()=>void load(previous)}>Load previous UTC day</button>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||exporting||!next}
          onClick={()=>void load(next)}>Load next UTC day</button>
      </div>
    </form>
    {error&&<p role="alert">{error}</p>}
    {agenda&&<div aria-live="polite">
      <h4>{agenda.date} UTC</h4>
      {agenda.unverified>0&&<p>{agenda.unverified} saved {agenda.unverified===1?'appointment':'appointments'} could not be verified.</p>}
      {(appointments.length>0||assigneeActive)&&<div style={{display:'grid',gap:space.xs,minWidth:0,marginBlockEnd:space.sm}}>
        <label style={{display:'grid',gap:space.xs}}>Recorded assignee label
          <select value={assignee} disabled={exporting} style={{minHeight:44,minWidth:0,maxWidth:'100%'}} onChange={event=>setAssignee(event.currentTarget.value)}>
            <option value="all">All recorded assignees</option><option value="unverified">Assignee not verified</option>
            {assigneeActive&&assignee!=='unverified'&&!assigneeOptions.some(option=>option.key===assignee)&&<option value={assignee} disabled>Previously selected label not on this day</option>}
            {assigneeOptions.map(option=><option key={option.key} value={option.key}>{option.label}</option>)}
          </select>
        </label>
        <small>Matches the saved label, not an account identity or staffing availability. Similar names may represent different people.</small>
        <label style={{display:'grid',gap:space.xs}}>Find a project or milestone
          <input type="search" ref={searchInput} value={query} maxLength={120} autoComplete="off" spellCheck={false}
            style={{minHeight:44,minWidth:0,boxSizing:'border-box'}} disabled={exporting} onChange={e=>setQuery(e.currentTarget.value)}/>
        </label>
        {query&&<button type="button" style={{...buttonStyles.secondary,justifySelf:'start',minHeight:44}} disabled={exporting}
          onClick={()=>{setQuery('');searchInput.current?.focus();}}>Clear project or milestone search</button>}
        <label style={{minHeight:44,display:'flex',alignItems:'center',gap:space.xs,width:'fit-content'}}>
          <input type="checkbox" disabled={exporting} checked={reviewOnly} onChange={event=>setReviewOnly(event.currentTarget.checked)}/>
          Show only appointments needing review
        </label>
        <small>Includes work marked field blocked or whose assignee cannot be verified.</small>
        {reviewOnly&&<p>{needsReview.length} of {appointments.length} verified appointments need review.</p>}
      </div>}
      {appointments.length>0&&<fieldset disabled={exporting} aria-label="Filter agenda by UTC shift" style={{display:'grid',gap:space.xs,minWidth:0}}>
        <legend>Filter agenda by UTC shift</legend>
        <p>Shows appointments overlapping this time window, including work carried over from the prior day.</p>
        <label>Shift start (UTC) <input type="time" value={shiftStart} onChange={e=>setShiftStart(e.currentTarget.value)}/></label>
        <label>Shift end (UTC) <input type="time" value={shiftEnd} disabled={throughMidnight}
          onChange={e=>setShiftEnd(e.currentTarget.value)}/></label>
        <label><input type="checkbox" checked={throughMidnight} onChange={e=>setThroughMidnight(e.currentTarget.checked)}/>
          End at midnight after this date</label>
        <button type="button" style={buttonStyles.secondary} disabled={!shiftActive} onClick={clearShift}>Clear shift times</button>
        {shiftError&&<p>{shiftError}</p>}
      </fieldset>}
      {!shiftError&&(shiftActive||terms.length>0||assigneeActive)&&<p>{visible.length} of {appointments.length} verified appointments match these filters.</p>}
      {visible.length>0&&<div style={{display:'grid',gap:space.xs,justifyItems:'start'}}>
        <button type="button" style={buttonStyles.secondary} disabled={exporting} onClick={()=>void downloadHandoff()}>
          {exporting?'Rechecking crew handoff…':'Download verified crew handoff'}</button>
        <small>Internal use only. Includes this filtered view and omits staff names.</small>
      </div>}
      {appointments.length===0?<p>No verified crew appointments overlap this day.</p>:shiftError?null:visible.length===0?
        <p>{shiftActive||terms.length>0||assigneeActive?'No verified appointments match these filters.':'No verified appointments match this review filter.'}</p>:<>
      <p style={{color:semantic.textMuted}}>Timeline window: {tick(windowStart)}–{tick(windowEnd)} UTC. Bars show recorded appointment time only, not staffing coverage or availability.</p>
      <ul style={{paddingInlineStart:space.lg}}>
        {plotted.map(({row,slice},i)=><li key={i} style={{marginBlockEnd:space.md}}>
          <strong>{row.project} · {row.milestone}</strong><br/>
          {status[row.status]} · {crewAssigneeKey(row.worker)==='unverified'?'Assignee no longer verified':row.worker}<br/>
          {stamp(row.startsAt)} to {stamp(row.endsAt)} UTC
          <div aria-hidden="true" style={{height:12,borderRadius:6,position:'relative',overflow:'hidden',marginBlock:4,
            border:'1px solid '+semantic.border,background:semantic.bgHover}}>
            <span style={{height:'100%',position:'absolute',left:slice.offsetPercent+'%',width:slice.widthPercent+'%',
              background:row.status==='field_blocked'?semantic.accentWarning:row.status==='acknowledged'?semantic.accentSuccess:semantic.accent}}/>
          </div>
          {(slice.before||slice.after)&&<small style={{color:semantic.textMuted}}>In this window: {tick(slice.from)}–{tick(slice.to)} UTC
            {slice.before?' · Starts before window':''}{slice.after?' · Continues after window':''}</small>}
        </li>)}
      </ul></>}
    </div>}
  </section>;
}
