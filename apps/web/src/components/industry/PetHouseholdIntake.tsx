'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {PetProspectIntake} from './PetProspectIntake';
import {PetIntakeCorrection} from './PetIntakeCorrection';
import {PetWaiverRelease} from './PetOwnerWaiver';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const css={
  panel:{...cardStyle,display:'grid',gap:12,padding:'clamp(12px, 3vw, 20px)'},
  form:{display:'grid',gap:9,marginBlock:8},
  label:{display:'grid',gap:5},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',border:'1px solid '+semantic.border,borderRadius:7,
    color:semantic.text,background:semantic.bg,padding:8},
  terms:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const get=(form:FormData,name:string)=>String(form.get(name)??'').trim();
const serviceNames:Record<string,string>={training:'Private training',classes:'Group classes',in_home:'In-home visits'};
const intakeHistoryLabel=(status:string)=>status==='acknowledged'?'Acknowledgement previously recorded':
  status==='voided'?'Voided intake retained for history':status==='pending'?'Pending intake record':'Intake history retained';

function exactIntakePets(value:unknown,cohort:Row[]){
  if(typeof value!=='string')return null;
  try{
    const ids:unknown=JSON.parse(value);
    if(!Array.isArray(ids)||ids.length<1||ids.length>12||
      ids.some(id=>typeof id!=='string'||!id.trim()||id.trim()!==id)||new Set(ids).size!==ids.length)return null;
    const matched=cohort.filter(pet=>ids.includes(pet.id));
    return matched.length===ids.length&&new Set(matched.map(pet=>pet.id)).size===ids.length?matched:null;
  }catch{return null;}
}

export function PetHouseholdIntake({store,households,pets,ready,canWrite}:{
  store:Store;households:Row[];pets:Row[];ready:boolean;canWrite:boolean;
}){
  const [selected,setSelected]=useState('');
  const [invalid,setInvalid]=useState(false);
  const [replacement,setReplacement]=useState<{id:string;version:number;tenantId:string;edition:string}|null>(null);
  const contactInput=useRef<HTMLInputElement|null>(null);
  useEffect(()=>{if(replacement)contactInput.current?.focus();},[replacement]);
  const [showEditionForm,setShowEditionForm]=useState(false);
  if(!store.canManage)return null;
  const household=households.find(row=>row.id===selected);
  const editions=store.records.filter(row=>row.kind==='waiver_edition').sort((a,b)=>Number(b.data.revision)-Number(a.data.revision));
  const current=editions[0];
  const cohort=pets.filter(row=>row.data.householdId===selected);
  const intake=store.records.filter(row=>row.kind==='household_intake'&&row.data.householdId===selected);
  const source=replacement&&current?.id===replacement.edition&&intake.find(row=>row.id===replacement.id&&
    row.tenantId===replacement.tenantId&&row.version===replacement.version&&row.data.waiverId!==current.id&&
    ['pending','acknowledged'].includes(row.status));
  const pinned=source?exactIntakePets(source.data.petIds,cohort.filter(pet=>pet.status==='active'&&pet.tenantId===source.tenantId)):null;
  const needsReload=!!replacement&&(!source||!pinned);
  async function publish(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const revision=Number(current?.data.revision??0)+1;
    try{
      await store.create({kind:'waiver_edition',title:'Waiver edition '+revision,status:'published',data:{revision,terms:get(form,'terms')}});
      setShowEditionForm(false);
    }catch{}
  }
  async function record(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!current||!household||!ready||store.refreshRequired||needsReload)return;
    const html=event.currentTarget,form=new FormData(html),petIds=form.getAll('pet');
    if(!petIds.length||petIds.length>12){setInvalid(true);return;}
    setInvalid(false);
    try{
      await store.create({kind:'household_intake',title:'Household intake',status:'pending',data:{householdId:household.id,
        waiverId:current.id,petIds:JSON.stringify(petIds),service:get(form,'service'),contactName:get(form,'contactName'),
        contactPhone:get(form,'contactPhone'),privateNote:get(form,'privateNote'),
        ...(source?{supersedesIntakeId:source.id,supersedesIntakeVersion:source.version}:{})}});
      setReplacement(null);html.reset();
    }catch{}
  }
  async function confirm(event:FormEvent<HTMLFormElement>,row:Row){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    if(form.get('checked')!=='on'||row.data.waiverId!==current?.id)return;
    await store.update(row,{status:'acknowledged',data:{acknowledger:get(form,'acknowledger'),ackSource:get(form,'ackSource'),
      ackReference:get(form,'ackReference')}}).catch(()=>{});
  }
  return <details aria-label="Private household intake" style={css.panel}>
    <summary>Household intake and waiver</summary>
    <p>Managers only. Record acknowledgement evidence received in person or in writing. This is not electronic signing.</p>
    <p>Publishing makes this edition mandatory for pets already in intake. Until renewed, affected pets can’t be booked or checked in. It does not clear a separate eligibility hold.</p>
    {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>setShowEditionForm(!showEditionForm)}
      aria-expanded={showEditionForm}>{showEditionForm?'Close waiver editor':'Prepare waiver edition'}</button>}
    {canWrite&&showEditionForm&&<form aria-label="Publish waiver edition" style={css.form} onSubmit={event=>void publish(event)}>
      <label style={css.label}>Waiver terms<textarea name="terms" style={css.input} rows={6} required maxLength={6000}/></label>
      <label><input type="checkbox" required/> I understand this replaces the current edition for pets in intake.</label>
      <div><button style={buttonStyles.primary} disabled={!ready}>Publish edition {Number(current?.data.revision??0)+1}</button></div>
    </form>}
    {!current&&<p>Publish the first waiver edition before starting intake.</p>}
    {editions.map((waiver,index)=><details key={waiver.id}><summary>Edition {waiver.data.revision}{index===0?' (current)':''}</summary>
      <p style={css.terms}>{waiver.data.terms}</p></details>)}
    {current&&canWrite&&<PetProspectIntake waiver={current} households={households} ready={ready&&!store.refreshRequired} reload={store.reload} onOpen={id=>{setSelected(id);setReplacement(null);setInvalid(false);}}/>}
    {current&&<label style={css.label}>Intake household<select style={css.input} value={selected} onChange={event=>{setSelected(event.target.value);setInvalid(false);setReplacement(null);}}>
      <option value="">Choose a household</option>{households.map(row=><option value={row.id} key={row.id}>{row.title}</option>)}
    </select></label>}
    {household&&cohort.length===0&&<p>Add a pet profile to this household before recording intake.</p>}
    {replacement&&<div>
      {needsReload?<p role="status">The selected intake or edition changed. Reopen the original review.</p>:
        <p role="status">Preparing a pending replacement with the same pets and service. Enter current contact details. No acknowledgement is copied.</p>}
      <button type="button" style={buttonStyles.secondary} onClick={()=>setReplacement(null)}>Cancel replacement preparation</button>
    </div>}
    {canWrite&&current&&household&&cohort.length>0&&!needsReload&&<form key={household.id+':'+current.id+':'+(replacement?.id??'new')} aria-label="Record multi-pet intake" style={css.form}
      onSubmit={event=>void record(event)}>
      <fieldset><legend>Pets on this intake</legend>{pinned?pinned.map(pet=><div key={pet.id}>
        {pet.title}<input type="hidden" name="pet" value={pet.id}/></div>):
        cohort.filter(pet=>pet.status==='active').map(pet=><label key={pet.id} style={{display:'block'}}>
          <input type="checkbox" name="pet" value={pet.id}/> {pet.title}</label>)}</fieldset>
      {invalid&&<p role="alert">Select between 1 and 12 pets for this intake.</p>}
      {source?<p>Service: {serviceNames[String(source.data.service)]}<input type="hidden" name="service" value={String(source.data.service)}/></p>:
        <label style={css.label}>Service<select name="service" style={css.input} required>{Object.entries(serviceNames).map(([value,label])=>
          <option value={value} key={value}>{label}</option>)}</select></label>}
      <label style={css.label}>Emergency contact name<input ref={contactInput} name="contactName" style={css.input} required maxLength={100}/></label>
      <label style={css.label}>Emergency contact phone<input name="contactPhone" type="tel" style={css.input} required maxLength={32}/></label>
      <label style={css.label}>Private intake note<textarea name="privateNote" style={css.input} maxLength={500}/></label>
      <div><button style={buttonStyles.primary} disabled={!ready}>Record intake for edition {current.data.revision}</button></div>
    </form>}
    {intake.map(row=>{
      const waiverMatches=editions.filter(edition=>edition.id===row.data.waiverId&&edition.tenantId===row.tenantId);
      const waiver=waiverMatches.length===1?waiverMatches[0]:null;
      const matches=household?.tenantId===row.tenantId?exactIntakePets(row.data.petIds,cohort.filter(pet=>pet.tenantId===row.tenantId)):null;
      if(!waiver||!matches)return <article key={row.id} style={css.panel} aria-label="Intake history with incomplete evidence">
        <strong>{intakeHistoryLabel(row.status)}</strong>
        <p>The exact pets or waiver edition could not be verified in the loaded records. No acknowledgement can be recorded here.</p>
      </article>;
      const latest=waiver.id===current?.id;
      return <article key={row.id} style={css.panel} aria-label={matches.map(pet=>pet.title).join(', ')+' intake'}>
        <strong>{matches.map(pet=>pet.title).join(', ')} · {serviceNames[String(row.data.service)]} · edition {waiver?.data.revision}</strong>
        <p>{row.status==='acknowledged'?'Acknowledgement recorded':row.status==='voided'?'Voided intake (retained for history)':latest?'Pending acknowledgement':'Superseded before acknowledgement'}</p>
        <details><summary>Private intake record</summary><p>{row.data.contactName} · {row.data.contactPhone}</p><p>{row.data.privateNote}</p>
          {row.status==='acknowledged'&&<p>{row.data.acknowledger} · {row.data.ackSource==='in_person'?'In person':'Written record'} · {row.data.ackReference} · {row.data.ackAt}</p>}
        </details>
        {canWrite&&household&&<PetWaiverRelease key={row.id+':'+row.version+':'+waiver.id} household={household} intake={row} waiver={waiver} ready={ready&&!store.refreshRequired}/>}
        {canWrite&&<PetIntakeCorrection intake={row} waiver={waiver} current={latest} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
        {canWrite&&row.status==='pending'&&<div><button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>{
          if(window.confirm('Void this pending intake? The original record will be retained.'))
            void store.update(row,{status:'voided'}).catch(()=>{});
        }}>Void pending intake</button></div>}
        {canWrite&&current&&!latest&&household?.status==='active'&&matches.every(pet=>pet.status==='active')&&
          ['pending','acknowledged'].includes(row.status)&&!intake.some(existing=>existing.status!=='voided'&&
            existing.data.waiverId===current.id&&existing.data.petIds===row.data.petIds&&existing.data.service===row.data.service)&&
          <button type="button" style={buttonStyles.secondary} disabled={!ready||store.refreshRequired}
          onClick={()=>setReplacement({id:row.id,version:row.version,tenantId:row.tenantId,edition:current.id})}>Prepare current-edition replacement</button>}
        {canWrite&&latest&&household?.status==='active'&&matches.every(pet=>pet.status==='active')&&row.status==='pending'&&<form aria-label="Record received acknowledgement" style={css.form} onSubmit={event=>void confirm(event,row)}>
          {waiver&&<details><summary>Review these exact terms</summary><p style={css.terms}>{waiver.data.terms}</p></details>}
          <label style={css.label}>Person who acknowledged<input name="acknowledger" required maxLength={100} style={css.input}/></label>
          <label style={css.label}>Evidence source<select name="ackSource" style={css.input}><option value="in_person">In person</option>
            <option value="written_record">Written record</option></select></label>
          <label style={css.label}>Evidence reference<input name="ackReference" required maxLength={240} style={css.input}/></label>
          <label><input type="checkbox" name="checked" required/> I reviewed the edition above and received acknowledgement for these pets.</label>
          <div><button style={buttonStyles.primary} disabled={!ready}>Record acknowledgement</button></div>
        </form>}
      </article>;
    })}
  </details>;
}
