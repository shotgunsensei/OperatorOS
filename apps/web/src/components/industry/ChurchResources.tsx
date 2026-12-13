'use client';

import { useState, type FormEvent } from 'react';
import { buttonStyles, cardStyle, space } from '@/lib/design-tokens';
import type { IndustryCreate, IndustryPatch } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const grid={display:'grid',gap:space.sm};
const pane={...cardStyle,padding:space.lg,overflowWrap:'anywhere' as const};
const row={display:'flex',flexWrap:'wrap' as const,gap:space.sm,alignItems:'center'};
const statusLabel:Record<string,string>={requested:'Requested; not held',approved:'Approved; held',rejected:'Rejected',
  cancelled:'Cancelled',completed:'Completed; released'};
const val=(record:IndustryRecord,key:string)=>String(record.data[key]??'');
const optionName=(record:IndustryRecord)=>record.title+' · '+val(record,'code');
type Props={
  records:readonly IndustryRecord[]; today:string; canWrite:boolean; canManage:boolean; disabled:boolean;
  create:(draft:IndustryCreate)=>Promise<unknown>;
  update:(record:IndustryRecord,change:IndustryPatch)=>Promise<unknown>;
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<void>;
};
type Decision={id:string;status:'retired'|'cancelled'|'completed'};

export default function ChurchResources({records,today,canWrite,canManage,disabled,create,update,run}:Props) {
  const [date,setDate]=useState(today);
  const [filter,setFilter]=useState('');
  const [showResourceForm,setShowResourceForm]=useState(false);
  const [decision,setDecision]=useState<Decision|null>(null);
  const resources=records.filter(record=>record.kind==='church_resource').sort((a,b)=>a.title.localeCompare(b.title));
  const available=resources.filter(record=>record.status==='active');
  const reservations=records.filter(record=>record.kind==='resource_reservation'&&val(record,'date')===date&&
    (!filter||record.data.resourceId===filter)).sort((a,b)=>val(a,'setupStart').localeCompare(val(b,'setupStart'))||a.id.localeCompare(b.id));
  function addResource(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget, fields=new FormData(form);
    void run(()=>create({kind:'church_resource',status:'active',title:String(fields.get('title')),
      data:{code:String(fields.get('code')).trim().toUpperCase(),category:String(fields.get('category')),
        location:String(fields.get('location'))}}),()=>{form.reset();setShowResourceForm(false);});
  }
  function propose(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget, fields=new FormData(form);
    void run(()=>create({kind:'resource_reservation',status:'requested',title:String(fields.get('title')),
      data:{resourceId:String(fields.get('resourceId')),date,setupStart:String(fields.get('setupStart')),
        useStart:String(fields.get('useStart')),useEnd:String(fields.get('useEnd')),resetEnd:String(fields.get('resetEnd'))}}),()=>form.reset());
  }
  function release(record:IndustryRecord,status:Decision['status'],label:string) {
    const asks=decision?.id===record.id&&decision.status===status;
    return asks ? <div style={row}>
      <strong>{status==='retired'?'Retire this resource?':'Release this reservation?'}</strong>
      <button type="button" style={buttonStyles.primary} disabled={disabled}
        onClick={()=>void run(()=>update(record,{status}),()=>setDecision(null))}>Confirm {label.toLowerCase()}</button>
      <button type="button" style={buttonStyles.secondary} onClick={()=>setDecision(null)}>Keep unchanged</button>
    </div> : <button type="button" style={buttonStyles.secondary} disabled={disabled}
      onClick={()=>setDecision({id:record.id,status})}>{label}</button>;
  }

  return <section aria-label="Rooms and equipment" style={grid}>
    <section aria-label="Resource schedule" style={pane}>
      <h3>Room and equipment reservations</h3>
      <p>Only approved reservations hold a resource, from setup start through reset end. Use venue-local times on one date. Overnight booking and external calendar sync are not supported.</p>
      <div style={row}>
        <label>Reservation date <input type="date" value={date} onChange={event=>setDate(event.target.value)} /></label>
        <label>Resource filter <select value={filter} onChange={event=>setFilter(event.target.value)}>
          <option value="">All resources</option>
          {resources.map(record=><option key={record.id} value={record.id}>{optionName(record)}</option>)}
        </select></label>
      </div>
      {reservations.length===0 ? <p>No reservations for this date and resource filter.</p> : <ul>
        {reservations.map(record=>{
          const resource=resources.find(item=>item.id===record.data.resourceId);
          return <li key={record.id} style={{marginBlock:space.md}}>
            <strong>{record.title}</strong> · {resource?optionName(resource):'Resource no longer listed'} · {statusLabel[record.status]??record.status}
            <p>Booking window: {val(record,'setupStart')} to {val(record,'resetEnd')} · In use: {val(record,'useStart')} to {val(record,'useEnd')}</p>
            {canWrite&&canManage&&<div style={row}>
              {record.status==='requested'&&<>
                <button type="button" style={buttonStyles.primary} disabled={disabled||resource?.status!=='active'}
                  onClick={()=>void run(()=>update(record,{status:'approved'}))}>Approve {record.title}</button>
                <button type="button" style={buttonStyles.secondary} disabled={disabled}
                  onClick={()=>void run(()=>update(record,{status:'rejected'}))}>Reject {record.title}</button>
              </>}
              {record.status==='approved'&&release(record,'completed','Complete '+record.title)}
              {['requested','approved'].includes(record.status)&&release(record,'cancelled','Cancel '+record.title)}
            </div>}
          </li>;
        })}
      </ul>}
    </section>
    {canWrite&&available.length>0&&<form aria-label="Request a resource" style={{...pane,...grid}} onSubmit={propose}>
      <h3>Request a resource</h3>
      <p>Requesting does not book it. A manager must approve the selected date and times.</p>
      <label>Booking title <input name="title" required minLength={2} maxLength={160} /></label>
      <label>Room or equipment <select name="resourceId" required defaultValue="">
        <option value="">Choose active resource</option>
        {available.map(record=><option key={record.id} value={record.id}>{optionName(record)}</option>)}
      </select></label>
      <p>Date: {date||'Choose a reservation date above'}</p>
      <div style={row}>
        <label>Setup starts <input type="time" name="setupStart" required /></label>
        <label>Use starts <input type="time" name="useStart" required /></label>
        <label>Use ends <input type="time" name="useEnd" required /></label>
        <label>Reset ends <input type="time" name="resetEnd" required /></label>
      </div>
      <button type="submit" style={buttonStyles.primary} disabled={disabled||!date}>Send reservation for review</button>
    </form>}
    <section aria-label="Resource inventory" style={pane}>
      <h3>Resource inventory</h3>
      {resources.length===0&&<p>No rooms or equipment have been added.</p>}
      {resources.length>0&&<ul>{resources.map(record=><li key={record.id} style={{marginBlock:space.sm}}>
        <strong>{optionName(record)}</strong> · {val(record,'category')} · {val(record,'location')} · {record.status}
        {canWrite&&canManage&&record.status==='active'&&release(record,'retired','Retire '+record.title)}
      </li>)}</ul>}
      {canWrite&&canManage&&<>
        <button type="button" style={buttonStyles.secondary} aria-expanded={showResourceForm}
          disabled={disabled} onClick={()=>setShowResourceForm(before=>!before)}>{showResourceForm?'Close resource form':'Add room or equipment'}</button>
        {showResourceForm&&<form aria-label="Resource details" style={{...grid,marginBlock:space.md}} onSubmit={addResource}>
          <label>Resource name <input name="title" required minLength={2} maxLength={160} /></label>
          <label>Permanent resource code <input name="code" required minLength={2} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{1,31}" placeholder="ROOM-01" /></label>
          <label>Resource category <select name="category" required><option value="room">Room</option><option value="equipment">Equipment</option></select></label>
          <label>Location <input name="location" required maxLength={120} /></label>
          <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save resource</button>
        </form>}
      </>}
    </section>
  </section>;
}
