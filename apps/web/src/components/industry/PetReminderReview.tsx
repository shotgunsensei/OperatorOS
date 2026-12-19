'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryData,useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const style={
  desk:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  grid:{display:'grid',gap:8},
  label:{display:'grid',gap:4},
  input:{minHeight:40,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;
const get=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const labels:Record<string,string>={reviewed_no_send:'Reviewed only · nothing sent',excluded_not_booked:'Excluded · visit is no longer booked',
  excluded_opt_out:'Excluded · household declined this channel',excluded_no_preference:'Excluded · channel permission not confirmed'};
const channels:Record<string,string>={email:'Email',sms:'Text message'};
const choices:Record<string,string>={allowed:'Allowed (recorded separately)',declined:'Declined',unknown:'Not confirmed'};

export function PetReminderReview({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [templateChannel,setTemplateChannel]=useState('email');
  const [preference,setPreference]=useState('');
  if(!store.canManage)return null;
  const writeReady=canWrite&&ready&&!store.refreshRequired&&!store.error;
  const templates=store.records.filter(row=>row.kind==='reminder_template').sort((a,b)=>Number(b.data.revision)-Number(a.data.revision));
  const current=Object.keys(channels).map(channel=>templates.find(row=>row.data.channel===channel)).filter((v):v is Row=>Boolean(v));
  const edition=current.find(row=>row.data.channel===templateChannel);
  const households=store.records.filter(row=>row.kind==='household');
  const prefs=store.records.filter(row=>row.kind==='reminder_preference').sort((a,b)=>Number(b.data.preferenceRevision)-Number(a.data.preferenceRevision));
  const visits=store.records.filter(row=>row.kind==='service_booking');
  const reviews=store.records.filter(row=>row.kind==='reminder_review');
  async function submit(event:FormEvent<HTMLFormElement>,kind:'reminder_template'|'reminder_preference'|'reminder_review'){
    event.preventDefault();
    if(!writeReady||store.working)return;
    const node=event.currentTarget,f=new FormData(node);
    const data:IndustryData=kind==='reminder_template'?{channel:templateChannel,revision:Number(edition?.data.revision??0)+1,body:get(f,'body')}:
      kind==='reminder_preference'?{householdId:get(f,'household'),channel:get(f,'channel'),preference,
        source:preference==='unknown'?'not_confirmed':get(f,'source')}:
      {visitId:get(f,'visit'),templateId:get(f,'template')};
    try{
      const input={kind,title:kind==='reminder_template'?'Reminder wording':kind==='reminder_preference'?'Contact preference':'No-send reminder review',data};
      if(kind==='reminder_review'){
        const visit=visits.find(row=>row.id===data.visitId);
        const wording=current.find(row=>row.id===data.templateId);
        if(!visit||!wording||visit.tenantId!==wording.tenantId)return;
        await store.create(input,saved=>{
          const result=saved.data,decision=String(result.decision),channel=wording.data.channel;
          return saved.kind==='reminder_review'&&saved.status==='recorded'&&saved.tenantId===visit.tenantId&&
            result.visitId===visit.id&&result.visitVersion===visit.version&&result.visitDate===visit.data.date&&result.visitTime===visit.data.startTime&&
            result.templateId===wording.id&&result.templateRevision===wording.data.revision&&(channel==='email'||channel==='sms')&&result.channel===channel&&
            Object.hasOwn(labels,decision)&&(visit.status==='booked'?decision!=='excluded_not_booked':decision==='excluded_not_booked')&&
            typeof result.preview==='string'&&(decision==='reviewed_no_send'?result.preview.trim().length>0&&result.preview.length<=(channel==='sms'?320:1500):result.preview==='');
        });
      }else if(kind==='reminder_preference'){
        const house=households.find(row=>row.id===data.householdId);
        if(!house||!Object.hasOwn(choices,preference)||!Object.hasOwn(channels,String(data.channel)))return;
        await store.create(input,saved=>saved.kind==='reminder_preference'&&saved.status==='recorded'&&saved.tenantId===house.tenantId&&
          saved.data?.householdId===house.id&&saved.data?.channel===data.channel&&saved.data?.preference===preference&&
          saved.data?.source===data.source&&typeof saved.data?.preferenceRevision==='number'&&
          Number.isSafeInteger(saved.data.preferenceRevision)&&saved.data.preferenceRevision>0);
        setPreference('');
      }else await store.create(input);
      node.reset();
    }catch{}
  }
  return <details aria-label="Private reminder review" style={style.desk}>
    <summary>Private reminder review</summary>
    <p>Review appointment wording and channel preferences. This desk never queues or sends messages and does not collect contact addresses or phone numbers.</p>
    {canWrite&&<details><summary>Manage reminder wording</summary>
      <form aria-label="Approve reminder wording" style={style.grid} onSubmit={event=>void submit(event,'reminder_template')}>
        <label style={style.label}>Wording channel<select style={style.input} value={templateChannel} onChange={event=>setTemplateChannel(event.target.value)}>
          {Object.entries(channels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={style.label}>Reminder wording<textarea key={edition?.id??templateChannel} name="body" style={style.input} required
          maxLength={templateChannel==='sms'?320:1000} defaultValue={String(edition?.data.body??'')}/></label>
        <p>Allowed placeholders: <code>{'{{pet}}'}</code>, <code>{'{{date}}'}</code>, <code>{'{{time}}'}</code> (local appointment time). Keep wording safe for the customer.</p>
        <button style={buttonStyles.secondary} disabled={!writeReady}>Approve wording edition {Number(edition?.data.revision??0)+1}</button>
      </form>
    </details>}
    {canWrite&&households.length>0&&<details><summary>Record household preference</summary>
      <form aria-label="Record contact preference" style={style.grid} onSubmit={event=>void submit(event,'reminder_preference')}>
        <label style={style.label}>Preference household<select name="household" style={style.input} required defaultValue="" disabled={store.working} onChange={()=>setPreference('')}>
          <option value="">Choose a household</option>{households.map(house=><option key={house.id} value={house.id}>{house.title}</option>)}</select></label>
        <label style={style.label}>Contact channel<select name="channel" style={style.input} disabled={store.working} onChange={()=>setPreference('')}>
          {Object.entries(channels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={style.label}>Recorded preference<select style={style.input} value={preference} required disabled={store.working} onChange={event=>setPreference(event.target.value)}>
          <option value="">Choose the recorded preference</option>
          {Object.entries(choices).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        {preference&&preference!=='unknown'&&<label style={style.label}>Preference source<select key={preference} name="source" style={style.input} required defaultValue="" disabled={store.working}>
          <option value="">Choose the observed source</option><option value="in_person">In person</option><option value="written_record">Written record</option>
        </select></label>}
        <button style={buttonStyles.secondary} disabled={!writeReady||store.working||!preference}>Record preference</button>
      </form>
      {prefs.length>0&&<details><summary>Preference history</summary><ul>{prefs.map(item=><li key={item.id}>
        {households.find(row=>row.id===item.data.householdId)?.title??'Household'} · {channels[String(item.data.channel)]} · {choices[String(item.data.preference)]} · version {item.data.preferenceRevision}</li>)}</ul></details>}
    </details>}
    {canWrite&&current.length>0&&visits.length>0&&<form aria-label="Review an appointment reminder" style={style.grid} onSubmit={event=>void submit(event,'reminder_review')}>
      <label style={style.label}>Reminder visit<select name="visit" style={style.input} required defaultValue="">
        <option value="">Choose a visit</option>{visits.map(visit=><option key={visit.id} value={visit.id}>
          {visit.data.date} · {visit.data.startTime} · {visit.title} ({visit.status.replaceAll('_',' ')})</option>)}
      </select></label>
      <label style={style.label}>Approved wording<select name="template" style={style.input} required defaultValue="">
        <option value="">Choose a wording edition</option>{current.map(item=><option key={item.id} value={item.id}>
          {channels[String(item.data.channel)]} · edition {item.data.revision}</option>)}
      </select></label>
      <button style={buttonStyles.primary} disabled={!writeReady}>Record no-send review</button>
    </form>}
    {reviews.map(item=><article key={item.id} aria-label={'Reminder '+item.data.visitDate+' '+item.data.visitTime} style={style.desk}>
      <strong>{labels[String(item.data.decision)]}</strong>
      <p>{item.data.visitDate} at {item.data.visitTime} · {channels[String(item.data.channel)]} · wording edition {item.data.templateRevision} · appointment version {item.data.visitVersion}</p>
      {item.data.preview&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.data.preview}</p>}
    </article>)}
  </details>;
}
