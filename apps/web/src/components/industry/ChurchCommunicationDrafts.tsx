'use client';

import { useState, type FormEvent } from 'react';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type Workflow=ReturnType<typeof useIndustryRecords>;
type Props={records:IndustryRecord[];disabled:boolean;create:Workflow['create'];update:Workflow['update'];
  run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>};
async function audienceDigest(ids:string[]) {
  const bytes=new TextEncoder().encode(JSON.stringify([...ids].sort()));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
}
export default function ChurchCommunicationDrafts({records,disabled,create,update,run}:Props) {
  const [review,setReview]=useState<{draftId:string;draftVersion:number;ids:string[]}|null>(null);
  const roster=records.filter(row=>row.kind==='volunteer');
  const active=roster.filter(row=>row.status==='active');
  const consents=records.filter(row=>row.kind==='volunteer_consent'&&row.status==='opted_in');
  const drafts=records.filter(row=>row.kind==='communication_draft');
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
    const form=event.currentTarget,values=new FormData(form);
    void run(()=>create({kind:'communication_draft',status:'draft',title:String(values.get('title')),
      data:{team:String(values.get('team')),channel:String(values.get('channel')),message:String(values.get('message')),
        audienceDigest:'',audienceCount:''}}),()=>form.reset());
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
    <h3>Start an internal draft</h3>
    <form aria-label="Prepare communication draft" onSubmit={draft}>
      <label>Draft title <input name="title" required maxLength={160}/></label>
      <label>Volunteer team <select name="team" required defaultValue=""><option value="">Choose a roster team</option>
        {[...new Set(active.map(row=>String(row.data.team)))].sort().map(name=><option key={name} value={name}>{name}</option>)}</select></label>
      <label>Draft channel <select name="channel"><option value="email">Email</option><option value="sms">SMS</option></select></label>
      <label>Draft text <textarea name="message" required maxLength={1200}/></label>
      <button type="submit" disabled={disabled}>Save internal draft</button>
    </form>
    {drafts.map(row=>{
      const ids=consents.filter(consent=>consent.data.channel===row.data.channel&&active.some(person=>
        person.id===consent.data.volunteerId&&person.data.team===row.data.team)).map(consent=>consent.id).sort();
      const preview=review?.draftId===row.id?review:null;
      const current=preview&&preview.draftVersion===row.version&&preview.ids.join(',')===ids.join(',');
      return <article key={row.id} aria-label={row.title}>
        <h4>{row.title}</h4>
        <p>{String(row.data.team)} · {String(row.data.channel).toUpperCase()} · {row.status==='reviewed'?'Reviewed, not sent':row.status}</p>
        <p style={{whiteSpace:'pre-wrap'}}>{String(row.data.message)}</p>
        {row.status==='reviewed'&&<p>Locked audience count at review: {String(row.data.audienceCount)}. This is not a current send list.</p>}
        {row.status==='draft'&&<>
          <p>{ids.length} currently opted-in active volunteers for this team and channel.</p>
          <button type="button" disabled={disabled||!ids.length||ids.length>200} onClick={()=>setReview({draftId:row.id,draftVersion:row.version,ids})}>Preview consent audience</button>
          <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'cancelled'}),()=>setReview(null))}>Cancel draft</button>
          {preview&&<section aria-label="Internal audience review">
            <p>{current?'Review this internal draft with '+preview.ids.length+' eligible volunteers. Nothing will be sent.':'This preview changed. Preview the current audience again.'}</p>
            <button type="button" disabled={disabled||!current} onClick={()=>void run(async()=>{
              const digest=await audienceDigest(preview.ids);
              const count=String(preview.ids.length);
              await update(row,{status:'reviewed',data:{audienceDigest:digest,audienceCount:count}},saved=>
                saved.id===row.id&&saved.tenantId===row.tenantId&&saved.kind==='communication_draft'&&
                saved.status==='reviewed'&&saved.version===row.version+1&&saved.title===row.title&&
                saved.data?.team===row.data.team&&saved.data?.channel===row.data.channel&&saved.data?.message===row.data.message&&
                saved.data?.audienceDigest===digest&&saved.data?.audienceCount===count);
            },()=>setReview(null))}>Lock audience review</button>
          </section>}
        </>}
      </article>;
    })}
  </details>;
}
