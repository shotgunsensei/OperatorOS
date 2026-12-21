'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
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
type Conflict={date:string;time:string;title:string;kind?:'class'};
function exactDay(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
}
function reviewedSchedule(data:Store['records'][number]['data']):{count:number;rows:Conflict[]}|null{
  const {from,through,fromTime,throughTime,reviewCount,reviewVisits,workerId}=data;
  if(!exactDay(from)||!exactDay(through)||from>through||!workerId||typeof workerId!=='string'||
    (fromTime!==undefined||throughTime!==undefined)&&
      (from!==through||!Number.isFinite(minutes(fromTime))||!Number.isFinite(minutes(throughTime))||minutes(fromTime)>=minutes(throughTime))||
    typeof reviewCount!=='number'||!Number.isInteger(reviewCount)||reviewCount<0||reviewCount>26||
    typeof reviewVisits!=='string'||reviewVisits.length>16000)return null;
  try{
    const rows:unknown=JSON.parse(reviewVisits);
    if(!Array.isArray(rows)||rows.length>Math.min(25,reviewCount)||(!rows.length&&reviewCount>0))return null;
    for(const row of rows){
      if(!row||typeof row!=='object'||!exactDay(row.date)||row.date<from||row.date>through||
        (row.time!=='Unverified time'&&!Number.isFinite(minutes(row.time)))||typeof row.title!=='string'||!row.title.trim()||
        (row.kind!==undefined&&row.kind!=='class'))return null;
    }
    return {count:reviewCount,rows};
  }catch{return null;}
}


export function PetWorkerTimeOff({store,ready,canWrite}:{store:Store;ready:boolean;canWrite:boolean}){
  const [partial,setPartial]=useState(false);
  const [firstDay,setFirstDay]=useState(''),[lastDay,setLastDay]=useState(''),[dateError,setDateError]=useState('');
  const [reviewing,setReviewing]=useState(false);
  const [workerFilter,setWorkerFilter]=useState(''),[stateFilter,setStateFilter]=useState('');
  const [appointmentDay,setAppointmentDay]=useState('');
  const dayInput=useRef<HTMLInputElement>(null);
  if(!store.canManage)return null;
  const roster=store.records.filter(row=>row.kind==='worker_qualification');
  const qualifying=roster.filter(row=>row.status==='qualified');
  const candidateLabels=new Map<string,number>();
  for(const row of qualifying){
    const label=row.title.trim().toLocaleLowerCase();
    candidateLabels.set(label,(candidateLabels.get(label)??0)+1);
  }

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
  const visible=periods.filter(row=>(!workerFilter||row.data.workerId===workerFilter)&&(!stateFilter||row.status===stateFilter)&&
    (!appointmentDay||exactDay(appointmentDay)&&exactDay(row.data.from)&&exactDay(row.data.through)&&
      row.data.from<=appointmentDay&&appointmentDay<=row.data.through));
  const assignments=store.records.filter(row=>row.kind==='service_booking'&&['booked','arrived'].includes(row.status));
  async function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(reviewing||!ready||store.refreshRequired)return;
    const form=event.currentTarget,f=new FormData(form);
    const from=get(f,'from'),through=partial?from:get(f,'through'),fromTime=get(f,'fromTime'),throughTime=get(f,'throughTime');
    if(!exactDay(from)||!exactDay(through)||through<from){
      setDateError('Last day off must be on or after the first day.');return;
    }
    if(partial&&(!Number.isFinite(minutes(fromTime))||!Number.isFinite(minutes(throughTime))||minutes(throughTime)<=minutes(fromTime))){
      setDateError('Available-again time must be after the unavailable start on the same day.');return;
    }
    const worker=qualifying.find(row=>row.id===get(f,'qualification'));
    if(!worker||typeof worker.data.workerId!=='string'||!worker.data.workerId){
      setDateError('Choose a current qualified worker before reviewing.');return;
    }
    const intent={qualificationId:worker.id,from,through,privateReason:get(f,'reason'),
      ...(partial?{fromTime,throughTime}:{})};
    setDateError('');setReviewing(true);
    try{
      await store.create({kind:'worker_time_off',title:'Worker time off',status:'draft',data:intent},saved=>
        saved.kind==='worker_time_off'&&saved.status==='draft'&&saved.version===1&&saved.tenantId===worker.tenantId&&
        !!saved.id&&!store.records.some(row=>row.id===saved.id)&&saved.data?.workerId===worker.data.workerId&&
        saved.data.qualificationId===intent.qualificationId&&saved.data.from===from&&saved.data.through===through&&
        saved.data.fromTime===intent.fromTime&&saved.data.throughTime===intent.throughTime&&saved.data.privateReason===intent.privateReason&&
        !!reviewedSchedule(saved.data));
      setPartial(false);setFirstDay('');setLastDay('');
      form.reset();
    }catch{}finally{setReviewing(false);}
  }
  return <details aria-label="Worker time off" style={css.panel}>
    <summary>Worker time off</summary>
    <p>Record all-day dates or a one-day time window against the worker’s account. Times follow the local appointment calendar. Preview includes assigned bookings and confirmed classes. Resolve booked visits or use class staffing to replace or release overlapping class assignments before activating. This does not apply to visits booked only with a typed staff name.</p>
    {canWrite&&qualifying.length>0&&<form aria-label="Review worker time off" style={css.fields} onSubmit={event=>void preview(event)}>
      <label style={css.label}>Qualified worker<select name="qualification" style={css.input} required defaultValue="" disabled={reviewing}>
        <option value="">Choose a worker</option>{qualifying.map(row=><option key={row.id} value={row.id}>{row.title}{(candidateLabels.get(row.title.trim().toLocaleLowerCase())??0)>1?
          ' · account ending '+String(row.data.workerId??'').slice(-8):''}</option>)}
      </select></label>
      <label style={css.label}>First day off<input type="date" name="from" style={css.input} required value={firstDay} disabled={reviewing}
        onChange={event=>{setFirstDay(event.currentTarget.value);setDateError('');}}/></label>
      <label><input type="checkbox" checked={partial} disabled={reviewing}
        onChange={event=>{setPartial(event.target.checked);setDateError('');}}/> Block part of one day</label>
      {partial?<>
        <label style={css.label}>Unavailable from local time<input type="time" name="fromTime" style={css.input} required disabled={reviewing} onChange={()=>setDateError('')}/></label>
        <label style={css.label}>Available again at local time<input type="time" name="throughTime" style={css.input} required disabled={reviewing} onChange={()=>setDateError('')}/></label>
      </>:<>
        <label style={css.label}>Last day off<input type="date" name="through" style={css.input} required value={lastDay} disabled={reviewing}
          onChange={event=>{setLastDay(event.currentTarget.value);setDateError('');}}/></label>
        <div><button type="button" style={buttonStyles.secondary} disabled={reviewing||!exactDay(firstDay)}
          onClick={()=>{setLastDay(firstDay);setDateError('');}}>Use first day as last day</button></div>
      </>}
      <label style={css.label}>Private scheduling note<textarea name="reason" style={css.input} maxLength={300} required disabled={reviewing}/></label>
      {dateError&&<p role="alert">{dateError}</p>}
      <div><button style={buttonStyles.primary} disabled={!ready||store.refreshRequired||reviewing}>Review assigned visits</button></div>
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
      <label style={css.label}>Filter time off by appointment day
        <input ref={dayInput} type="date" style={{...css.input,minHeight:44}} value={appointmentDay}
          onChange={event=>setAppointmentDay(event.currentTarget.value)}/>
      </label>
      {appointmentDay&&<div><button type="button" style={{...buttonStyles.secondary,minHeight:44}}
        onClick={()=>{setAppointmentDay('');dayInput.current?.focus();}}>Clear time-off day</button></div>}
      {appointmentDay&&<small>Shows records that touch this local calendar day. A partial-day record does not block the entire day.</small>}
      {(workerFilter||stateFilter||appointmentDay)&&<p>Showing {visible.length} of {periods.length} time-off records.</p>}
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
      const reviewed=reviewedSchedule(period.data);
      const previewList=reviewed?.rows??[];
      return <article key={period.id} aria-label={String(period.data.workerLabel)+' time off'} style={css.panel}>
        <strong>{period.data.workerLabel} · {period.data.from}
          {period.data.fromTime?' · '+period.data.fromTime+'–'+period.data.throughTime+' local':' to '+period.data.through}
          {' · '}{statuses[period.status]}</strong>
        {!reviewed&&<p role="alert">Could not verify the original scheduling evidence. {period.status==='draft'?
          'Keep this period inactive and review a new one if needed.':'The recorded status is unchanged.'}</p>}
        <details><summary>Private note and original review ({reviewed?(reviewed.count>25?'25+':reviewed.count):'unverified'})</summary>
          <p>{period.data.privateReason}</p>
          {reviewed&&previewList.length<reviewed.count&&<p>Showing the first {previewList.length} conflicts from the original review.</p>}
          {previewList.length>0&&<ul>{previewList.map((entry,index)=><li key={index}>{entry.date} · {entry.time} · {entry.kind==='class'?'Confirmed class: ':''}{entry.title}</li>)}</ul>}
        </details>
        {period.status==='draft'&&reviewed&&<div aria-label="Current assigned visit conflicts">
          {activeAssignment.length?<ul>{activeAssignment.map(visit=><li key={visit.id}>{visit.data.date} · {visit.data.startTime} · {visit.title}</li>)}</ul>
            :<p>No assigned visit conflicts in the loaded agenda. This does not check current class staffing.</p>}
          {previewList.some(entry=>entry.kind==='class')&&<p>The original review found confirmed class staffing. Check for a replacement or release in Class staffing before activating.</p>}
          <small>The server rechecks assigned visits and confirmed class staffing before blocking assignments.</small>
        </div>}
        {canWrite&&<div style={css.buttons}>
          {period.status==='draft'&&<button type="button" style={buttonStyles.primary} disabled={!ready||store.refreshRequired||!reviewed||activeAssignment.length>0}
            onClick={()=>void store.update(period,{status:'active'}).catch(()=>{})}>Activate time off</button>}
          {period.status!=='withdrawn'&&<button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired}
            onClick={()=>void store.update(period,{status:'withdrawn'}).catch(()=>{})}>Withdraw time off</button>}
        </div>}
      </article>;
    })}
  </details>;
}
