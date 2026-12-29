'use client';

import { useRef,useState, type FormEvent } from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

const templates=[
  {id:'service-reminder',title:'Upcoming service reminder',message:'Reminder: our next service is [date and local time] at [location]. Please review your assigned role and confirm availability through the volunteer workspace.'},
  {id:'staff-preparation',title:'Volunteer preparation',message:'Please review your current service role instructions and any assigned checklist before [date and time]. Let the coordinator know through the internal workspace if an instruction is missing.'},
  {id:'schedule-change',title:'Schedule change',message:'The service plan for [date] has changed to [new local time and location]. Please check your current assignment details in the volunteer workspace.'},
  {id:'follow-up',title:'Operational follow-up',message:'Please review your internal follow-up tasks from [service date] and record progress or blockers in the assigned work area.'},
] as const;
type DraftFields={title:string;team:string;channel:string;message:string};
type ServiceSource={serviceId:string;serviceVersion:string};
const plannedService=(row:IndustryRecord)=>row.kind==='service'&&row.status==='planned'&&
  Number.isSafeInteger(row.version)&&row.version>0&&/^\d{4}-\d{2}-\d{2}$/.test(String(row.data.date))&&
  /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(row.data.time))&&typeof row.data.location==='string'&&!!row.data.location.trim();
function fillServiceTemplate(message:string,service:IndustryRecord){
  const date=String(service.data.date),time=String(service.data.time),location=String(service.data.location);
  const local=date+' '+time+' local time';
  return message.replaceAll('[date and local time]',local).replaceAll('[date and time]',local)
    .replaceAll('[location]',location).replaceAll('[date]',date).replaceAll('[service date]',date)
    .replaceAll('[new local time and location]',local+' at '+location);
}
const emptyDraft:DraftFields={title:'',team:'',channel:'email',message:''};
const unresolved=(message:string)=>/\[(?:date and local time|location|date and time|date|new local time and location|service date)\]/i.test(message);
type Workflow=ReturnType<typeof useIndustryRecords>;
type Props={records:IndustryRecord[];disabled:boolean;create:Workflow['create'];update:Workflow['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>};
async function audienceDigest(ids:string[]) {
  const bytes=new TextEncoder().encode(JSON.stringify([...ids].sort()));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
}
export default function ChurchCommunicationDrafts({records,disabled,create,update,run}:Props) {
  const [review,setReview]=useState<{draftId:string;draftVersion:number;ids:string[]}|null>(null);
  const [fields,setFields]=useState<DraftFields>(emptyDraft),[template,setTemplate]=useState(''),[source,setSource]=useState('');
  const [editing,setEditing]=useState<{id:string;version:number;tenantId:string}|null>(null),[issue,setIssue]=useState('');
  const editor=useRef<HTMLFormElement>(null);
  const [serviceChoice,setServiceChoice]=useState(''),[linkedService,setLinkedService]=useState<ServiceSource|null>(null);
  const tenant=getActiveTenantId();
  const services=records.filter(row=>row.tenantId===tenant&&plannedService(row)).sort((a,b)=>String(a.data.date).localeCompare(String(b.data.date))||String(a.data.time).localeCompare(String(b.data.time)));
  const serviceTemplate=template==='service-reminder'||template==='staff-preparation';
  const selectedService=services.find(row=>row.id===serviceChoice);
  const currentSource=linkedService&&services.find(row=>row.id===linkedService.serviceId&&String(row.version)===linkedService.serviceVersion);
  function applyService(){
    const chosen=templates.find(t=>t.id===template);
    if(disabled||!serviceTemplate||!selectedService||!chosen||getActiveTenantId()!==selectedService.tenantId)return;
    setFields(f=>({...f,title:chosen.title+' · '+String(selectedService.data.date),message:fillServiceTemplate(chosen.message,selectedService)}));
    setLinkedService({serviceId:selectedService.id,serviceVersion:String(selectedService.version)});
    setIssue('');setReview(null);
  }

  const roster=records.filter(row=>row.kind==='volunteer');
  const active=roster.filter(row=>row.status==='active');
  const consents=records.filter(row=>row.kind==='volunteer_consent'&&row.status==='opted_in');
  const drafts=records.filter(row=>row.kind==='communication_draft');
  const teams=[...new Set(active.map(row=>String(row.data.team)))].sort();
  const currentEdit=editing&&drafts.find(row=>row.id===editing.id&&row.version===editing.version&&row.tenantId===editing.tenantId&&row.status==='draft');
  const teamMembers=active.filter(row=>row.data.team===fields.team);
  const eligibleIds=consents.filter(row=>row.data.channel===fields.channel&&teamMembers.some(person=>person.id===row.data.volunteerId)).map(row=>row.id);
  function prepare(row:IndustryRecord,mode:'copy'|'edit'){
    if(disabled||getActiveTenantId()!==row.tenantId||mode==='edit'&&row.status!=='draft')return;
    setReview(null);setIssue('');setTemplate('');setSource(mode==='copy'?row.title:'');
    setEditing(mode==='edit'?{id:row.id,version:row.version,tenantId:row.tenantId}:null);
    const savedSource=mode==='edit'&&typeof row.data.serviceId==='string'&&typeof row.data.serviceVersion==='string'?
      {serviceId:row.data.serviceId,serviceVersion:row.data.serviceVersion}:null;
    setLinkedService(savedSource);setServiceChoice(savedSource?.serviceId??'');
    setFields({title:row.title,team:String(row.data.team),channel:String(row.data.channel),message:String(row.data.message)});
    editor.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
  }
  function resetDraft(){setFields(emptyDraft);setEditing(null);setSource('');setTemplate('');setIssue('');setLinkedService(null);setServiceChoice('');}

  function grant(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(disabled)return;
    const form=event.currentTarget,values=new FormData(form);
    if(values.get('explicit')!=='on')return;
    void run(()=>create({kind:'volunteer_consent',status:'opted_in',title:'Explicit channel opt-in',
      data:{volunteerId:String(values.get('volunteerId')),channel:String(values.get('channel')),attestation:'explicit'}}),()=>form.reset());
  }
  function draft(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(disabled)return;
    setIssue('');
    const title=fields.title.trim(),message=fields.message.trim();
    if(!title||!message||!teams.includes(fields.team)||!['email','sms'].includes(fields.channel)||unresolved(message)){
      setIssue('Complete the draft title, current team, channel and message. Replace all bracketed template placeholders.');return;
    }
    if(editing&&!currentEdit){setIssue('This draft changed. Reload and open the current version before editing.');return;}
    if(linkedService&&!currentSource){setIssue('The linked service changed. Choose its current version and refill the template before saving.');return;}
    const next={team:fields.team,channel:fields.channel,message,audienceDigest:'',audienceCount:'',...(linkedService??{})};
    const tenant=getActiveTenantId();
    if(!tenant||currentEdit&&currentEdit.tenantId!==tenant)return;
    const verify=(saved:IndustryRecord)=>saved.tenantId===tenant&&saved.kind==='communication_draft'&&saved.status==='draft'&&saved.title===title&&
      Object.entries(next).every(([k,v])=>saved.data[k]===v)&&
      (currentEdit?saved.id===currentEdit.id&&saved.version===currentEdit.version+1:!drafts.some(r=>r.id===saved.id)&&saved.version===1);
    void run(()=>currentEdit?update(currentEdit,{title,data:next},verify):create({kind:'communication_draft',status:'draft',title,data:next},verify),
      ()=>{setReview(null);resetDraft();});
  }
  return <details>
    <summary>Consent and communication drafts</summary>
    <p>Internal review only. This does not send or queue messages. Do not enter addresses, phone numbers, or sensitive information.</p>
    <h3>Record explicit channel opt-in</h3>
    <form aria-label="Record explicit opt-in" onSubmit={grant}>
      <label>Volunteer <select name="volunteerId" required defaultValue=""><option value="">Choose an active volunteer</option>
        {active.map(row=><option key={row.id} value={row.id}>{row.title} · {String(row.data.team)} · {row.id.slice(0,8)}</option>)}</select></label>
      <label>Consent channel <select name="channel"><option value="email">Email</option><option value="sms">SMS</option></select></label>
      <label><input type="checkbox" name="explicit" required/> I verified that this volunteer explicitly opted in to this channel.</label>
      <button type="submit" disabled={disabled}>Record opt-in</button>
    </form>
    <ul aria-label="Active consent records">{consents.map(row=><li key={row.id}>
      {roster.find(person=>person.id===row.data.volunteerId)?.title??'Roster entry'} · {String(row.data.channel).toUpperCase()}
      <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'withdrawn'}),()=>setReview(null))}>Withdraw opt-in</button>
    </li>)}</ul>
    <h3>{editing?'Edit private draft':'Start an internal draft'}</h3>
    <form ref={editor} aria-label="Prepare communication draft" onSubmit={draft} style={{display:'grid',gap:8,minWidth:0}}>
      <label>Operational message template <select value={template} disabled={disabled} onChange={e=>{
        setTemplate(e.target.value);setSource('');const chosen=templates.find(t=>t.id===e.target.value);
        if(chosen)setFields(f=>({...f,title:chosen.title,message:chosen.message}));setIssue('');
      }}><option value="">Start from your own text</option>{templates.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
      {serviceTemplate&&services.length>0&&<section aria-label="Link to planned service" style={{display:'grid',gap:8}}>
        <label>Exact planned service <select value={serviceChoice} disabled={disabled} onChange={e=>setServiceChoice(e.target.value)}>
          <option value="">Choose the service plan</option>{services.map(row=><option key={row.id} value={row.id}>{String(row.data.date)} · {String(row.data.time)} · {row.title} · {String(row.data.location)}</option>)}
        </select></label>
        <button type="button" style={{minHeight:44}} disabled={disabled||!selectedService} onClick={applyService}>Fill template from selected service</button>
        <small>Fills current loaded plan fields into editable draft text. No message is scheduled or sent.</small>
      </section>}
      {linkedService&&<p role="status">{currentSource?'Linked to '+currentSource.title+' · '+String(currentSource.data.date)+' · plan v'+linkedService.serviceVersion:'Linked plan changed or is unavailable. Refill from its current version before saving.'}</p>}
      {source&&<p>Based on "{source}". This is a new editable draft; no prior consent review or recipients are copied.</p>}
      <label>Draft title <input name="title" aria-label="Draft title" required maxLength={160} value={fields.title} disabled={disabled} onChange={e=>setFields(f=>({...f,title:e.target.value}))}/></label>
      <label>Volunteer team <select name="team" required value={fields.team} disabled={disabled} onChange={e=>setFields(f=>({...f,team:e.target.value}))}><option value="">Choose a roster team</option>
        {fields.team&&!teams.includes(fields.team)&&<option value={fields.team} disabled>Previous team unavailable - choose another</option>}
        {teams.map(name=><option key={name} value={name}>{name}</option>)}</select></label>
      <label>Draft channel <select name="channel" value={fields.channel} disabled={disabled} onChange={e=>setFields(f=>({...f,channel:e.target.value}))}><option value="email">Email</option><option value="sms">SMS</option></select></label>
      <label>Draft text <textarea name="message" aria-label="Draft text" required maxLength={1200} value={fields.message} disabled={disabled} onChange={e=>setFields(f=>({...f,message:e.target.value}))}/></label>
      {unresolved(fields.message)&&<p role="status">Replace every bracketed template placeholder with the exact operational detail before saving.</p>}
      {fields.team&&<p>{eligibleIds.length} active opt-ins out of {teamMembers.length} active roster entries for this channel. The saved draft still requires fresh audience review.</p>}
      {issue&&<p role="alert">{issue}</p>}
      <button type="submit" disabled={disabled||!!editing&&!currentEdit||!!linkedService&&!currentSource||unresolved(fields.message)}>{editing?'Save revised internal draft':'Save internal draft'}</button>
      {(editing||source||template)&&<button type="button" disabled={disabled} onClick={resetDraft}>Clear draft editor</button>}
    </form>
    {drafts.map(row=>{
      const ids=consents.filter(consent=>consent.data.channel===row.data.channel&&active.some(person=>
        person.id===consent.data.volunteerId&&person.data.team===row.data.team)).map(consent=>consent.id).sort();
      const draftSource=typeof row.data.serviceId==='string'&&row.data.serviceId;
      const validSource=!draftSource||services.some(service=>service.id===draftSource&&String(service.version)===row.data.serviceVersion);
      const preview=review?.draftId===row.id?review:null;
      const current=preview&&validSource&&preview.draftVersion===row.version&&preview.ids.join(',')===ids.join(',');
      return <article key={row.id} aria-label={row.title}>
        <h4>{row.title}</h4>
        <p>{String(row.data.team)} · {String(row.data.channel).toUpperCase()} · {row.status==='reviewed'?'Reviewed, not sent':row.status}</p>
        <p style={{whiteSpace:'pre-wrap'}}>{String(row.data.message)}</p>
        {draftSource&&<p>{validSource?'Service plan version '+String(row.data.serviceVersion):'Linked service has changed; this historical draft is not current.'}</p>}
        {row.status==='reviewed'&&<p>Locked audience count at review: {String(row.data.audienceCount)}. This is not a current send list.</p>}
        {row.status==='reviewed'&&<button type="button" disabled={disabled} onClick={()=>prepare(row,'copy')}>Reuse text as a new internal draft</button>}
        {row.status==='draft'&&<>
          <p>{ids.length} currently opted-in active volunteers for this team and channel.</p>
          <button type="button" disabled={disabled} onClick={()=>prepare(row,'edit')}>Edit private draft</button>
          <button type="button" disabled={disabled||editing?.id===row.id||!validSource||unresolved(String(row.data.message))||!ids.length||ids.length>200} onClick={()=>setReview({draftId:row.id,draftVersion:row.version,ids})}>Preview consent audience</button>
          <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'cancelled'}),()=>setReview(null))}>Cancel draft</button>
          {preview&&<section aria-label="Internal audience review">
            <p>{current?'Review this internal draft with '+preview.ids.length+' eligible volunteers. Nothing will be sent.':'This preview changed. Preview the current audience again.'}</p>
            <button type="button" disabled={disabled||editing?.id===row.id||!validSource||unresolved(String(row.data.message))||!current} onClick={()=>void run(async()=>{
              const digest=await audienceDigest(preview.ids);
              const count=String(preview.ids.length);
              await update(row,{status:'reviewed',data:{audienceDigest:digest,audienceCount:count}},saved=>
                saved.id===row.id&&saved.tenantId===row.tenantId&&saved.kind==='communication_draft'&&
                saved.status==='reviewed'&&saved.version===row.version+1&&saved.title===row.title&&
                saved.data?.team===row.data.team&&saved.data?.channel===row.data.channel&&saved.data?.message===row.data.message&&
                saved.data?.audienceDigest===digest&&saved.data?.audienceCount===count&&
                saved.data?.serviceId===row.data.serviceId&&saved.data?.serviceVersion===row.data.serviceVersion);
            },()=>setReview(null))}>Lock audience review</button>
          </section>}
        </>}
      </article>;
    })}
  </details>;
}
