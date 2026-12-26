'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
import {ConstructionCrewDispatch,type CrewFocus} from './ConstructionCrewDispatch';
import type {DependencyMilestone} from './ConstructionCrewPredecessors';
import {clipCrewAppointment} from './permit-crew-window';

type Row={id:string;version:number;projectId:string;projectTitle:string;workTitle:string;kind:'crew'|'warranty_service';status:string;
  startsAt:string;endsAt:string;worker:{id:string|null;name:string|null};prerequisite:string;milestone:DependencyMilestone|null};
type Week={start:string;end:string;unverified:number;rows:Row[]};
const day=86_400_000;
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const stamp=(v:string)=>v.slice(0,16).replace('T',' ');
const instant=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const valid=(v:string)=>/^20\d{2}-\d{2}-\d{2}$/.test(v)&&instant(v+'T00:00:00.000Z');
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(v);
const labels:Record<string,string>={none_recorded:'No recorded predecessor',recorded_complete:'Recorded predecessor complete',
  recorded_incomplete:'Recorded predecessor incomplete',unverified:'Predecessor could not be verified',not_applicable:'Warranty context only'};
const statuses:Record<string,string>={scheduled:'Scheduled',acknowledged:'Acknowledged',field_blocked:'Field blocked',assigned:'Assigned',arrived:'Arrived',proof_submitted:'Proof submitted'};
function proven(value:unknown,date:string):value is Week{
  if(!value||typeof value!=='object')return false;
  const w=value as Week;
  if(w.start!==date+'T00:00:00.000Z'||w.end!==new Date(Date.parse(w.start)+7*day).toISOString()||
    !Array.isArray(w.rows)||!Number.isSafeInteger(w.unverified)||w.unverified<0||w.rows.length+w.unverified>200)return false;
  return new Set(w.rows.map(r=>r?.id)).size===w.rows.length&&w.rows.every(r=>r&&uuid(r.id)&&uuid(r.projectId)&&
    Number.isSafeInteger(r.version)&&r.version>0&&typeof r.projectTitle==='string'&&typeof r.workTitle==='string'&&
    Object.hasOwn(labels,r.prerequisite)&&Object.hasOwn(statuses,r.status)&&instant(r.startsAt)&&instant(r.endsAt)&&
    r.startsAt<r.endsAt&&r.startsAt<w.end&&r.endsAt>w.start&&r.worker&&
    (r.worker.id===null||uuid(r.worker.id))&&(r.worker.name===null||typeof r.worker.name==='string')&&
    (r.kind==='crew'?['scheduled','acknowledged','field_blocked'].includes(r.status)&&r.milestone&&uuid(r.milestone.id)&&
      Number.isSafeInteger(r.milestone.version)&&r.milestone.version>0&&typeof r.milestone.title==='string'&&
      typeof r.milestone.status==='string'&&r.milestone.data&&typeof r.milestone.data==='object':
      r.kind==='warranty_service'&&['assigned','arrived','proof_submitted'].includes(r.status)&&r.milestone===null));
}
async function readWeek(tenantId:string,date:string,signal:AbortSignal):Promise<Week>{
  if(getActiveTenantId()!==tenantId)throw new Error('Reselect your organization before reviewing crew planning.');
  const response=await fetch('/api/modules/permit-warranty/crew-week?'+new URLSearchParams({start:date}),{
    headers:{'X-Tenant-Id':tenantId},cache:'no-store',credentials:'same-origin',redirect:'error',signal});
  const result:unknown=await response.json().catch(()=>null);
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen crew planning.');
  if(!response.ok||!proven(result,date))throw new Error('The recorded crew week could not be verified. Check your access or use the daily agenda.');
  return result;
}
const fingerprint=(r:Row)=>JSON.stringify([r.id,r.version,r.projectId,r.startsAt,r.endsAt,r.status,r.worker.id,r.milestone?.id,r.milestone?.version,r.prerequisite]);
export function ConstructionCrewWeek({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
  const [date,setDate]=useState(()=>new Date().toISOString().slice(0,10)),[week,setWeek]=useState<Week>();
  const [worker,setWorker]=useState('all'),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [editor,setEditor]=useState<{row:Row;focus:CrewFocus}>();
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  async function load(row?:Row){
    if(active.current||editor||!valid(date))return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');
    if(!row)setWeek(undefined);
    try{
      const result=await readWeek(tenantId,date,controller.signal);
      if(controller.signal.aborted)return;
      setWeek(result);
      if(row){
        const current=result.rows.find(r=>r.id===row.id);
        if(!current||fingerprint(current)!==fingerprint(row)||!current.milestone||!current.worker.id||current.kind!=='crew')
          throw new Error('This exact appointment changed. Review the refreshed week before opening it.');
        setEditor({row:current,focus:{id:current.id,version:current.version,milestoneId:current.milestone.id,assigneeId:current.worker.id,
          startsAt:current.startsAt,endsAt:current.endsAt,status:current.status}});
      }
    }catch(e){if(!controller.signal.aborted){setWeek(undefined);setError(e instanceof Error?e.message:'The recorded week could not be verified.');}}
    finally{if(active.current===controller){active.current=null;setBusy(false);}}
  }
  const rows=week?.rows??[],people=new Map(rows.flatMap(r=>r.worker.id&&r.worker.name?[[r.worker.id,r.worker.name] as const]:[]));
  const filtered=rows.filter(r=>worker==='all'||(worker==='unknown'?!r.worker.id:r.worker.id===worker));
  const overlap=(r:Row)=>r.status!=='field_blocked'&&r.worker.id&&rows.some(other=>other.id!==r.id&&other.worker.id===r.worker.id&&
    other.status!=='field_blocked'&&other.startsAt<r.endsAt&&other.endsAt>r.startsAt);
  function close(){setEditor(undefined);setWeek(undefined);setError('');}
  return <section aria-label="Weekly crew planning" style={panel}>
    <h3>Weekly crew planning</h3>
    <p>Seven UTC days of recorded internal assignments and warranty visits. These are not staff availability, reservations or authority bookings.</p>
    <form onSubmit={e=>{e.preventDefault();void load();}} style={{display:'grid',gap:space.xs,justifyItems:'start',minWidth:0}}>
      <label>Week starts (UTC) <input type="date" min="2000-01-01" max="2099-12-31" value={date} required disabled={busy||!!editor}
        onChange={e=>{setDate(e.currentTarget.value);setWeek(undefined);setWorker('all');setError('');}}/></label>
      <button style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||!!editor||!valid(date)}>{busy?'Checking recorded work.':'Load UTC week'}</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {editor&&<div style={panel}>
      <strong>Editing {editor.row.projectTitle} / {editor.row.workTitle}</strong>
      <button style={{...buttonStyles.secondary,minHeight:44}} type="button" onClick={close}>Close appointment editor (discard unsaved changes)</button>
      <ConstructionCrewDispatch key={editor.row.projectId+':'+editor.row.id+':'+editor.row.version} tenantId={tenantId}
        projectId={editor.row.projectId} canManage canWrite={canWrite} milestones={[editor.row.milestone!]} focus={editor.focus}/>
      <small>After editing, close and reload the week to see the current recorded schedule.</small>
    </div>}
    {week&&<>
      <strong>{stamp(week.start)} to {stamp(week.end)} UTC (end exclusive)</strong>
      {week.unverified>0&&<p>{week.unverified} recorded {week.unverified===1?'assignment could':'assignments could'} not be verified. This is a partial view.</p>}
      <label style={{display:'grid',gap:space.xs}}>Recorded staff member
        <select value={worker} onChange={e=>setWorker(e.currentTarget.value)} disabled={busy||!!editor} style={{minHeight:44,minWidth:0,maxWidth:'100%'}}>
          <option value="all">All recorded staff</option><option value="unknown">Staff identity unverified</option>
          {Array.from(people).map(([id,name])=><option key={id} value={id}>{name} ({id.slice(-8)})</option>)}
        </select>
      </label>
      {!filtered.length&&<p>No verified recorded assignments match this selection. This does not establish availability.</p>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,240px),1fr))',gap:space.xs,minWidth:0}}>
        {Array.from({length:7},(_,index)=>{
          const from=Date.parse(week.start)+index*day,to=from+day;
          const dateLabel=new Date(from).toISOString().slice(0,10);
          const tick=(v:number)=>v===to?'24:00':new Date(v).toISOString().slice(11,16);
          const plotted=filtered.flatMap(row=>{const slice=clipCrewAppointment(row.startsAt,row.endsAt,from,to);return slice?[{row,slice}]:[];});
          return <article key={dateLabel} style={panel}><h4>{dateLabel} UTC</h4>
            {!plotted.length&&<small>No verified assignments plotted.</small>}
            {plotted.map(({row,slice})=><div key={row.id} style={{...panel,padding:space.xs}}>
              <strong>{row.projectTitle} / {row.workTitle}</strong>
              <span>{row.worker.name??'Staff identity unverified'} | {statuses[row.status]}</span>
              <span>{stamp(row.startsAt)} to {stamp(row.endsAt)} UTC</span>
              <div aria-hidden="true" style={{height:12,position:'relative',background:semantic.bgHover,border:'1px solid '+semantic.border,borderRadius:6,overflow:'hidden'}}>
                <span style={{position:'absolute',height:'100%',left:slice.offsetPercent+'%',width:slice.widthPercent+'%',
                  background:overlap(row)||row.status==='field_blocked'?semantic.accentWarning:row.kind==='warranty_service'?semantic.accentSuccess:semantic.accent}}/>
              </div>
              <small>In this day: {tick(slice.from)}-{tick(slice.to)} UTC</small>
              {overlap(row)&&<strong style={{color:semantic.accentWarning}}>Recorded internal overlap</strong>}
              <small>{labels[row.prerequisite]}</small>
              {row.kind==='crew'&&row.worker.id&&row.milestone&&from===Math.max(Date.parse(week.start),Date.parse(row.startsAt.slice(0,10)+'T00:00:00.000Z'))&&
                <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={busy||!!editor}
                  onClick={()=>void load(row)}>Open exact dispatch: {row.workTitle}</button>}
            </div>)}
          </article>;
        })}
      </div>
    </>}
  </section>;
}
