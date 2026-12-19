'use client';
import { useState,type FormEvent } from 'react';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
const entry=(row:IndustryRecord,key:string)=>String(row.data[key]??'');

export default function ChurchVolunteerQualifications({records,disabled,create,update,run}:{
  records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
}){
  const [decision,setDecision]=useState<{tenantId:string;id:string;version:number}|null>(null);
  const roster=records.filter(row=>row.kind==='volunteer');
  const proofs=records.filter(row=>row.kind==='volunteer_qualification');
  function verify(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled)return;
    const form=event.currentTarget,fields=new FormData(form);
    if(fields.get('adult')!=='on')return;
    void run(()=>create({kind:'volunteer_qualification',status:'verified',title:'Verified operational role qualification',
      data:{volunteerId:String(fields.get('volunteerId')),code:String(fields.get('code')).trim().toUpperCase(),
        proofRef:String(fields.get('proofRef')).trim().toUpperCase(),from:String(fields.get('from')),through:String(fields.get('through')),
        adultAttestation:'verified'}}),()=>form.reset());
  }
  return <details>
    <summary>Adult operational role qualifications</summary>
    <p>Record only an operational role code and opaque QF- proof reference that you reviewed. No certificates, personal information or safeguarding records are stored here.</p>
    <form aria-label="Verify adult role qualification" onSubmit={verify}>
      <label>Exact active roster entry <select name="volunteerId" required defaultValue=""><option value="">Choose adult volunteer</option>
        {roster.filter(row=>row.status==='active').map(row=><option key={row.id} value={row.id}>{row.title} · {entry(row,'team')} · {row.id.slice(0,8)}</option>)}
      </select></label>
      <label>Role qualification code <input name="code" required maxLength={32} placeholder="AUDIO-DESK"/></label>
      <label>Opaque reviewed proof reference <input name="proofRef" required maxLength={28} placeholder="QF-8D3PKQ"/></label>
      <label>Valid from <input name="from" type="date" required/></label>
      <label>Valid through <input name="through" type="date" required/></label>
      <label><input name="adult" type="checkbox" required/> I verified the exact adult roster entry and reviewed the operational proof.</label>
      <button type="submit" disabled={disabled}>Record verified role qualification</button>
    </form>
    {proofs.length>0&&<ul aria-label="Verified qualification history">{proofs.map(row=><li key={row.id}>
      {roster.find(person=>person.id===row.data.volunteerId)?.title??'Roster entry'} · {entry(row,'code')} · {entry(row,'from')} to {entry(row,'through')} · {entry(row,'proofRef')} · {row.status}
      {row.status==='verified'&&<button type="button" disabled={disabled}
        onClick={()=>setDecision({tenantId:row.tenantId,id:row.id,version:row.version})}>Review revocation</button>}
      {row.status==='verified'&&decision?.tenantId===row.tenantId&&decision.id===row.id&&decision.version===row.version&&
        <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'revoked'},saved=>
          saved.tenantId===row.tenantId&&saved.id===row.id&&saved.kind===row.kind&&saved.status==='revoked'&&
          saved.version===row.version+1&&['volunteerId','code','from','through','proofRef','adultAttestation']
            .every(key=>saved.data?.[key]===row.data[key])),()=>setDecision(null))}>Revoke exact proof</button>}
    </li>)}</ul>}
  </details>;
}
