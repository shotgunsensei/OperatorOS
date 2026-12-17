'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:9},
  label:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  buttons:{display:'flex',flexWrap:'wrap',gap:8},
} satisfies Record<string,CSSProperties>;
const get=(form:FormData,key:string)=>String(form.get(key)??'').trim();
function minutes(value:unknown){
  if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return NaN;
  const [hour,min]=value.split(':').map(Number);
  return hour*60+min;
}
const statuses:Record<string,string>={draft:'Review required',active:'Blocked for assignments',withdrawn:'Withdrawn'};

export function PetWorkerTimeOff({store,ready,canWrite}:{store:Store;ready:boolean;canWrite:boolean}){
  const [partial,setPartial]=useState(false);
  const [workerFilter,setWorkerFilter]=useState(''),[stateFilter,setStateFilter]=useState('');
  if(!store.canManage)return null;
  const roster=store.records.filter(row=>row.kind==='worker_qualification');
  const qualifying=roster.filter(row=>row.status==='qualified');
  const periods=store.records.filter(row=>row.kind==='worker_time_off');
  const workerLabels=new Map<string,string>();
  for(const {data} of periods){
    if(typeof data.workerId==='string'&&data.workerId&&typeof data.workerLabel==='string'&&data.workerLabel)
      workerLabels.set(data.workerId,data.workerLabel);
  }
  const workers=Array.from(workerLabels).sort(([leftId,left],[rightId,right])=>left.localeCompare(right)||leftId.localeCompare(rightId));
  const duplicates=new Set<string>(),labels=new Set<string>();
  for(const [,label] of workers){
    const key=label.trim().toLocaleLowerCase();if(labels.has(key))duplicates.add(key);labels.add(key);
  }
  const visible=periods.filter(row=>(!workerFilter||row.data.workerId===workerFilter)&&(!stateFilter||row.status===stateFilter));
  const assignments=store.records.filter(row=>row.kind==='service_booking'&&['booked','arrived'].includes(row.status));
  async function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget,f=new FormData(form);
    try{
      await store.create({kind:'worker_time_off',title:'Worker time off',status:'draft',data:{qualificationId:get(f,'qualification'),
        from:get(f,'from'),through:partial?get(f,'from'):get(f,'through'),privateReason:get(f,'reason'),
        ...(partial?{fromTime:get(f,'fromTime'),throughTime:get(f,'throughTime')}:{})}});
      setPartial(false);
      form.reset();
    }catch{}
  }
  return <details aria-label="Worker time off" style={css.panel}>
    <summary>Worker time off</summary>
    <p>Record all-day dates or a one-day time window against the worker’s account. Times follow the local appointment calendar. Preview includes assigned bookings and confirmed classes. Resolve booked visits or use class staffing to replace or release overlapping class assignments before activating. This does not apply to visits booked only with a typed staff name.</p>
    {canWrite&&qualifying.length>0&&<form aria-label="Review worker time off" style={css.fields} onSubmit={event=>void preview(event)}>
      <label style={css.label}>Qualified worker<select name="qualification" style={css.input} required defaultValue="">
        <option value="">Choose a worker</option>{qualifying.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
      <label style={css.label}>First day off<input type="date" name="from" style={css.input} required/></label>
      <label><input type="checkbox" checked={partial} onChange={event=>setPartial(event.target.checked)}/> Block part of one day</label>
      {partial?<>
        <label style={css.label}>Unavailable from local time<input type="time" name="fromTime" style={css.input} required/></label>
        <label style={css.label}>Available again at local time<input type="time" name="throughTime" style={css.input} required/></label>
      </>:<label style={css.label}>Last day off<input type="date" name="through" style={css.input} required/></label>}
      <label style={css.label}>Private scheduling note<textarea name="reason" style={css.input} maxLength={300} required/></label>
      <div><button style={buttonStyles.primary} disabled={!ready}>Review assigned visits</button></div>
    </form>}
    {!qualifying.length&&<p>Qualify a worker before reviewing their time off.</p>}
    {periods.length>0&&<div role="group" aria-label="Filter recorded time off" style={css.fields}>
      <label style={css.label}>Filter time off by worker<select style={css.input} value={workerFilter}
        onChange={event=>setWorkerFilter(event.currentTarget.value)}>
        <option value="">All workers</option>
        {workers.map(([id,label])=><option value={id} key={id}>{label}{duplicates.has(label.trim().toLocaleLowerCase())?' · account ending '+id.slice(-8):''}</option>)}
        {workerFilter&&!workerLabels.has(workerFilter)&&<option value={workerFilter}>Previously selected worker</option>}
      </select></label>
      <label style={css.label}>Filter time off by status<select style={css.input} value={stateFilter}
        onChange={event=>setStateFilter(event.currentTarget.value)}>
        <option value="">All statuses</option>{Object.entries(statuses).map(([value,label])=><option value={value} key={value}>{label}</option>)}
      </select></label>
      {(workerFilter||stateFilter)&&<p>Showing {visible.length} of {periods.length} time-off records.</p>}
      {!visible.length&&<p>No time-off records match these filters.</p>}
    </div>}
    {visible.map(period=>{
      const activeAssignment=assignments.filter(visit=>{
        const day=String(visit.data.date);
        if(day<String(period.data.from)||day>String(period.data.through)||
          roster.find(pass=>pass.id===visit.data.workerQualificationId)?.data.workerId!==period.data.workerId)return false;
        if(!period.data.fromTime)return true;
        const start=minutes(visit.data.startTime),end=start+Number(visit.data.duration);
        return !Number.isFinite(start)||!Number.isFinite(end)||
          start<minutes(period.data.throughTime)&&end>minutes(period.data.fromTime);
      });
      const previewList=JSON.parse(String(period.data.reviewVisits)) as {date:string;time:string;title:string;kind?:'class'}[];
      return <article key={period.id} aria-label={String(period.data.workerLabel)+' time off'} style={css.panel}>
        <strong>{period.data.workerLabel} · {period.data.from}
          {period.data.fromTime?' · '+period.data.fromTime+'–'+period.data.throughTime+' local':' to '+period.data.through}
          {' · '}{statuses[period.status]}</strong>
        <details><summary>Private note and original review ({Number(period.data.reviewCount)>25?'25+':period.data.reviewCount})</summary>
          <p>{period.data.privateReason}</p>
          {previewList.length<Number(period.data.reviewCount)&&<p>Showing the first {previewList.length} conflicts from the original review.</p>}
          {previewList.length>0&&<ul>{previewList.map((entry,index)=><li key={index}>{entry.date} · {entry.time} · {entry.kind==='class'?'Confirmed class: ':''}{entry.title}</li>)}</ul>}
        </details>
        {period.status==='draft'&&<div aria-label="Current assigned visit conflicts">
          {activeAssignment.length?<ul>{activeAssignment.map(visit=><li key={visit.id}>{visit.data.date} · {visit.data.startTime} · {visit.title}</li>)}</ul>
            :<p>No open conflicts in the currently loaded agenda. The server rechecks visits and confirmed class staffing before activation.</p>}
        </div>}
        {canWrite&&<div style={css.buttons}>
          {period.status==='draft'&&<button type="button" style={buttonStyles.primary} disabled={!ready||activeAssignment.length>0}
            onClick={()=>void store.update(period,{status:'active'}).catch(()=>{})}>Activate time off</button>}
          {period.status!=='withdrawn'&&<button type="button" style={buttonStyles.secondary} disabled={!ready}
            onClick={()=>void store.update(period,{status:'withdrawn'}).catch(()=>{})}>Withdraw time off</button>}
        </div>}
      </article>;
    })}
  </details>;
}
