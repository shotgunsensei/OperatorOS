'use client';

import { useState,type FormEvent } from 'react';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';
type W=ReturnType<typeof useIndustryRecords>;
type Props={service:IndustryRecord;coverage:IndustryRecord;records:IndustryRecord[];disabled:boolean;open:boolean;onOpenChange:(open:boolean)=>void;
  create:W['create'];update:W['update'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;reload:()=>void};
type Decision={id:string;tenant:string;caseVersion:number}&(
  {status:'dismissed'}|{status:'backup-assigned';serviceId:string;serviceVersion:number;coverageId:string;coverageVersion:number;
    candidateId:string;candidateVersion:number;candidateTitle:string});
const val=(row:IndustryRecord,key:string)=>String(row.data[key]??'');
const statusLabels:Record<string,string>={reported:'Reported; backup review pending','backup-assigned':'Backup assigned; awaiting confirmation',dismissed:'Dismissed'};

export default function ChurchNoShowReview({service,coverage,records,disabled,open,onOpenChange,create,update,run,reload}:Props){
  const [confirm,setConfirm]=useState<Decision|null>(null);
  const [picker,setPicker]=useState<{key:string;choice:string;search:string}|null>(null);
  const cases=records.filter(row=>row.kind==='church_no_show_case'&&row.tenantId===coverage.tenantId&&
    row.data.serviceId===service.id&&row.data.coverageId===coverage.id);
  const exists=cases.some(row=>row.status==='reported'&&val(row,'coverageVersion')===String(coverage.version));
  const roster=records.filter(row=>row.kind==='volunteer'&&row.tenantId===coverage.tenantId);
  const rosterIdCounts=new Map<string,number>();
  for(const person of roster)rosterIdCounts.set(person.id,(rosterIdCounts.get(person.id)??0)+1);
  const ready=service.status==='planned'&&['assigned','confirmed'].includes(coverage.status)&&!!coverage.data.volunteerId;
  const arrived=records.some(row=>row.tenantId===coverage.tenantId&&row.kind==='volunteer_attendance'&&row.status==='checked_in'&&
    row.data.serviceId===service.id&&row.data.serviceDate===service.data.date&&val(row,'serviceVersion')===String(service.version)&&
    row.data.coverageId===coverage.id&&val(row,'coverageVersion')===String(coverage.version)&&row.data.volunteerId===coverage.data.volunteerId);
  function report(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(disabled||!ready||exists)return;
    const form=event.currentTarget,fields=new FormData(form);
    void run(()=>create({kind:'church_no_show_case',status:'reported',title:'Private staffed no-show review',
      data:{serviceId:service.id,serviceVersion:String(service.version),coverageId:coverage.id,coverageVersion:String(coverage.version),
        absentVolunteerId:val(coverage,'volunteerId'),reason:String(fields.get('reason')),backupVolunteerId:''},
    }),()=>form.reset());
  }
  if(!ready&&!cases.length)return null;
  return <details open={open}>
    <summary onClick={event=>{event.preventDefault();onOpenChange(!open);}}>Private no-show and backup review</summary>
    <p>Coordinator-only. Report an adult volunteer’s availability issue without changing their assignment or notifying anyone.</p>
    {arrived&&<p role="status">A verified arrival exists for this exact role. Dismiss any no-arrival case; use unavailable to serve only if separately observed.</p>}
    {ready&&!exists&&<form key={String(arrived)} aria-label="Report exact no-show" onSubmit={report}>
      <label>Observed category <select name="reason" required defaultValue={arrived?'unable-to-serve':'not-arrived'}>
        {!arrived&&<option value="not-arrived">Has not arrived</option>}
        <option value="unable-to-serve">Unavailable to serve</option></select></label>
      <button type="submit" disabled={disabled}>Record no-show case</button>
    </form>}
    {cases.map(row=>{
      const matching=ready&&val(row,'serviceVersion')===String(service.version)&&val(row,'coverageVersion')===String(coverage.version)&&
        row.data.absentVolunteerId===coverage.data.volunteerId;
      const contradictsArrival=arrived&&matching&&row.data.reason==='not-arrived';
      const candidates=roster.filter(person=>person.id===row.data.backupVolunteerId);
      const candidate=candidates.length===1?candidates[0]:undefined;
      const pickerKey=JSON.stringify([row.tenantId,row.id,row.version]);
      const currentPicker=picker?.key===pickerKey?picker:null;
      const savedChoice=val(row,'backupVolunteerId');
      const choice=currentPicker?.choice??savedChoice;
      const search=currentPicker?.search??'';
      const terms=search.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
      const eligible=roster.filter(person=>person.status==='active'&&person.id!==row.data.absentVolunteerId&&
        rosterIdCounts.get(person.id)===1);
      const visible=eligible.filter(person=>{
        const key=[person.title,val(person,'team'),person.id.slice(0,8)].join(' ').toLocaleLowerCase();
        return terms.every(term=>key.includes(term));
      });
      const hiddenChoice=Boolean(choice)&&!visible.some(person=>person.id===choice);
      const pendingChoice=choice!==savedChoice||hiddenChoice;
      const requested=confirm?.id===row.id?confirm:null;
      const activeDecision=requested&&requested.tenant===row.tenantId&&requested.caseVersion===row.version&&(
        requested.status==='dismissed'||(matching&&!contradictsArrival&&!pendingChoice&&candidate?.status==='active'&&
          requested.serviceId===service.id&&requested.serviceVersion===service.version&&requested.coverageId===coverage.id&&
          requested.coverageVersion===coverage.version&&requested.candidateId===candidate.id&&
          requested.candidateVersion===candidate.version&&requested.candidateTitle===candidate.title))?requested:null;
      return <article key={row.id} aria-label={'No-show case '+row.id}>
        <p>{statusLabels[row.status]??row.status} · source service v{val(row,'serviceVersion')} · assignment v{val(row,'coverageVersion')} · case v{row.version}</p>
        <p>{row.data.reason==='not-arrived'?'Has not arrived':'Unavailable to serve'} · original roster entry {roster.find(person=>person.id===row.data.absentVolunteerId)?.title??'Unavailable'}</p>
        {row.status==='reported'&&<>
          {!matching?<p>The original service or assignment changed. Dismiss this case before opening a new review.</p>:
            contradictsArrival?<p>Dismiss this no-arrival case; its exact adult role now has verified arrival evidence.</p>:<>
            <form aria-label="Review backup candidate" key={row.id+'-'+row.version} onSubmit={e=>{
              e.preventDefault();
              if(disabled||hiddenChoice||!matching||contradictsArrival)return;
              void run(()=>update(row,{data:{backupVolunteerId:choice}}));
            }}>
              <label style={{display:'grid',gap:4}}>Filter active backup adults
                <input type="search" value={search} maxLength={80} autoComplete="off" disabled={disabled}
                  placeholder="Name, team, or roster ID prefix" style={{width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box'}}
                  onChange={event=>setPicker({key:pickerKey,choice,search:event.currentTarget.value})}
                  onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}}/>
              </label>
              {!visible.length&&<p role="status">No matching active adults in the current roster.</p>}
              <label>Exact backup adult roster entry <select name="backup" value={hiddenChoice?'':choice} disabled={disabled}
                onChange={event=>setPicker({key:pickerKey,choice:event.currentTarget.value,search})}>
                <option value="">No backup selected</option>
                {visible.map(person=>
                  <option key={person.id} value={person.id}>{person.title} · {val(person,'team')} · {person.id.slice(0,8)}</option>)}
              </select></label>
              {hiddenChoice&&<p role="status">The selected backup is not in these results. Change the filter or choose an adult shown here.</p>}
              {!hiddenChoice&&choice!==savedChoice&&<p role="status">Save the new backup choice before reviewing the assignment.</p>}
              <button type="submit" disabled={disabled||hiddenChoice}>Check and save exact backup</button>
            </form>
            {candidate&&<p>Reviewed candidate: {candidate.title}. Eligibility and original versions are checked again at approval.</p>}
            <button type="button" disabled={disabled||pendingChoice||!candidate||candidate.status!=='active'} onClick={()=>{
              if(disabled||pendingChoice||!candidate||candidate.status!=='active')return;
              setConfirm({id:row.id,tenant:row.tenantId,caseVersion:row.version,status:'backup-assigned',
                serviceId:service.id,serviceVersion:service.version,coverageId:coverage.id,coverageVersion:coverage.version,
                candidateId:candidate.id,candidateVersion:candidate.version,candidateTitle:candidate.title});
            }}>Review assigning backup</button>
          </>}
          <button type="button" disabled={disabled} onClick={()=>setConfirm({id:row.id,tenant:row.tenantId,caseVersion:row.version,status:'dismissed'})}>Review dismissal</button>
          {requested&&!activeDecision&&<p role="status">{requested.status==='backup-assigned'?
            'The reviewed backup or source changed. Open a new confirmation.':'The report changed. Review the dismissal again.'}</p>}
          {activeDecision&&<section aria-label="Confirm no-show decision">
            <p>{activeDecision.status==='backup-assigned'?<>Assign <strong>{activeDecision.candidateTitle}</strong> to this role.
              They must still confirm. The prior receipt and original report stay unchanged.</>:'Close this report without changing coverage.'}</p>
            <button type="button" disabled={disabled} onClick={()=>{
              if(disabled)return;
              const decisionStatus=activeDecision.status;
              void run(()=>update(row,{status:decisionStatus},saved=>
                saved.kind==='church_no_show_case'&&saved.id===row.id&&saved.tenantId===row.tenantId&&
                saved.version===row.version+1&&saved.status===decisionStatus&&
                ['serviceId','serviceVersion','coverageId','coverageVersion','absentVolunteerId','reason','backupVolunteerId']
                  .every(key=>saved.data[key]===row.data[key])
              ),()=>{setConfirm(null);reload();});
            }}>
              {activeDecision.status==='backup-assigned'?'Confirm backup assignment':'Confirm dismissal'}</button>
            <button type="button" onClick={()=>setConfirm(null)}>Go back</button>
          </section>}
        </>}
      </article>;
    })}
  </details>;
}
