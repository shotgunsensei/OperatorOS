'use client';

import { useState } from 'react';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type Props={service:IndustryRecord;records:IndustryRecord[];disabled:boolean;
  create:ReturnType<typeof useIndustryRecords>['create'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>};
export default function ChurchAdultAttendance({service,records,disabled,create,run}:Props) {
  const [selected,setSelected]=useState('');
  const [search,setSearch]=useState('');
  const serviceRows=records.filter(row=>row.data.serviceId===service.id);
  const receipts=serviceRows.filter(row=>row.kind==='volunteer_attendance');
  const eligible=serviceRows.filter(row=>row.kind==='coverage'&&row.status==='confirmed'&&
    records.some(person=>person.kind==='volunteer'&&person.id===row.data.volunteerId&&person.status==='active')&&
    !receipts.some(receipt=>receipt.data.coverageId===row.id&&receipt.data.volunteerId===row.data.volunteerId));
  const terms=search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown=eligible.filter(row=>{
    const text=(String(row.data.assignment??'')+' '+row.title).toLowerCase();
    return terms.every(term=>text.includes(term));
  });
  const slot=shown.find(row=>row.id===selected);
  return <details>
    <summary>Staffed adult check-in ({receipts.length})</summary>
    <p>For adult volunteers already confirmed on this service. Record an arrival only after verifying the person in front of you. This is not a child or family check-in station.</p>
    {service.status==='planned'&&<>
      <label>Find confirmed adult by name or role <input type="search" value={search} maxLength={120}
        disabled={disabled} style={{minHeight:44,maxWidth:'100%'}}
        onChange={event=>{setSearch(event.target.value);setSelected('');}}/></label>
      {!shown.length&&<p>{terms.length?'No confirmed adult roles match.':'No confirmed adult roles are waiting for check-in.'}</p>}
      <form onSubmit={event=>{
      event.preventDefault();
      if(disabled||!slot)return;
      void run(()=>create({kind:'volunteer_attendance',status:'checked_in',title:slot.title,data:{
        serviceId:service.id,serviceDate:String(service.data.date),serviceVersion:String(service.version),coverageId:slot.id,
        coverageVersion:String(slot.version),volunteerId:String(slot.data.volunteerId),
      }}),()=>{setSelected('');setSearch('');});
    }}>
      <label>Confirmed adult volunteer and role <select required value={slot?.id??''} disabled={disabled||!shown.length} style={{minHeight:44,maxWidth:'100%'}} onChange={event=>setSelected(event.target.value)}>
        <option value="">Choose the person and role</option>
        {shown.map(row=><option key={row.id} value={row.id}>{String(row.data.assignment)} · {row.title}</option>)}
      </select></label>
      <button type="submit" disabled={disabled||!slot}>Record verified arrival</button>
    </form></>}
    {receipts.length>0&&<ul aria-label="Locked attendance receipts">{receipts.map(receipt=><li key={receipt.id}>
      <strong>{receipt.title}</strong> · Service {String(receipt.data.serviceDate)} · Checked in · <time dateTime={receipt.updatedAt}>{new Date(receipt.updatedAt).toLocaleString()}</time> · Receipt {receipt.id}
    </li>)}</ul>}
  </details>;
}
