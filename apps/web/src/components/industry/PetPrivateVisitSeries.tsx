'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {petVisitServices} from './PetPackageWallet';
import {PetSeriesCancellation} from './PetSeriesCancellation';
import {PetSeriesExtension} from './PetSeriesExtension';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=IndustryRecord;
type Slot={date:string;startsAtUtc:string};
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,155px),1fr))'},
  field:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;
const formValue=(f:FormData,name:string)=>String(f.get(name)??'').trim();
function scheduled(value:unknown):Slot[]{
  try{
    const data:unknown=JSON.parse(String(value));
    return Array.isArray(data)&&data.every(row=>typeof row?.date==='string'&&typeof row?.startsAtUtc==='string')?data:[];
  }catch{return [];}
}

export function PetPrivateVisitSeries({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [pet,setPet]=useState('');
  const [expanded,setExpanded]=useState(false);
  const [review,setReview]=useState('');
  const [service,setService]=useState('training');
  const [notice,setNotice]=useState<{tenantId:string;seriesId:string;receiptId:string;count:number}|null>(null);
  if(!store.canManage)return null;
  const all=store.records;
  const pets=all.filter(row=>row.kind==='pet_profile'),people=all.filter(row=>row.kind==='worker_qualification'&&row.status==='qualified');
  const rooms=all.filter(row=>row.kind==='pet_room'&&row.status==='available');
  const series=all.filter(row=>row.kind==='private_visit_series');
  const packages=all.filter(row=>row.kind==='visit_package'&&row.data.petId===pet&&(!row.data.serviceType||row.data.serviceType===service));
  const existingZone=all.find(row=>['private_visit_series','class_series'].includes(row.kind)&&['draft','published'].includes(row.status))?.data.timeZone;
  const canDraft=canWrite&&pets.length>0&&people.length>0&&rooms.length>0;
  async function plan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget);
    try{
      const issued=await store.create({kind:'private_visit_series',title:formValue(f,'label'),status:'draft',data:{
        label:formValue(f,'label'),petId:pet,workerQualificationId:formValue(f,'worker'),roomId:formValue(f,'room'),
        packageId:formValue(f,'package')||null,serviceType:service,startsOn:formValue(f,'date'),startTime:formValue(f,'time'),
        duration:Number(formValue(f,'duration')),sessions:Number(formValue(f,'sessions')),timeZone:formValue(f,'timeZone'),
      }});
      setReview(issued.id);setExpanded(false);
    }catch{}
  }
  async function confirm(row:Row){
    try{await store.update(row,{status:'published'});store.reload();}catch{}
  }
  return <section aria-label="Weekly private visit planner" style={css.panel}>
    <h2>Weekly private visits</h2>
    {notice&&series.some(r=>r.tenantId===notice.tenantId&&r.id===notice.seriesId)&&<p role="status">{notice.count} exact future visits cancelled. Receipt: {notice.receiptId}</p>}
    <p>Review 2–12 fixed local dates with one qualified worker and a managed room. Review does not reserve anything. Confirmation checks every slot, buffer and optional package credit together. Edit a booked occurrence from the agenda without changing the others.</p>
    {!canDraft&&canWrite&&<p>Add a pet, a qualified worker and an active room to start a private series.</p>}
    {canDraft&&<button type="button" style={buttonStyles.secondary} disabled={!ready}
      aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>Plan weekly private visits</button>}
    {canDraft&&expanded&&<form aria-label="Preview a private visit series" style={css.panel} onSubmit={event=>void plan(event)}>
      <div style={css.fields}>
        <label style={css.field}>Series label<input name="label" style={css.input} required maxLength={120}/></label>
        <label style={css.field}>Series pet<select value={pet} onChange={event=>setPet(event.target.value)} required style={css.input}>
          <option value="">Choose a pet</option>{pets.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label style={css.field}>Series qualified worker<select name="worker" required defaultValue="" style={css.input}>
          <option value="">Choose a worker</option>{people.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label style={css.field}>Series room<select name="room" required defaultValue="" style={css.input}>
          <option value="">Choose a room</option>{rooms.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label style={css.field}>Series service<select value={service} onChange={event=>setService(event.target.value)} style={css.input}>
          {Object.entries(petVisitServices).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label style={css.field}>Optional series credits<select key={pet+':'+service} name="package" defaultValue="" style={css.input}>
          <option value="">No package credits</option>{packages.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label style={css.field}>First private visit date<input name="date" type="date" required style={css.input}/></label>
        <label style={css.field}>Weekly visit time<input name="time" type="time" required style={css.input}/></label>
        <label style={css.field}>Minutes per visit<input name="duration" type="number" min={5} max={480} defaultValue={45} required style={css.input}/></label>
        <label style={css.field}>Total private visits<input name="sessions" type="number" min={2} max={12} defaultValue={4} required style={css.input}/></label>
        <label style={css.field}>Series time zone<input name="timeZone" style={css.input} maxLength={100} required
          readOnly={Boolean(existingZone)} defaultValue={String(existingZone??Intl.DateTimeFormat().resolvedOptions().timeZone??'UTC')}/></label>
      </div>
      <div><button style={buttonStyles.primary} disabled={!ready}>Preview private dates</button></div>
    </form>}
    {series.map(row=>{
      const plan=scheduled(row.data.preview);
      return <article key={row.id} aria-label={String(row.data.label)+' private series'} style={css.panel}>
        <strong>{row.data.label} · {row.data.workerLabel} · {row.data.roomLabel} · {row.status==='draft'?'Draft':row.status==='published'?'Published':'Voided'}</strong>
        <p>{row.data.sessions} visits · {row.data.timeZone} · {row.data.packageId?'One package credit per visit':'No package credits'}</p>
        <button type="button" style={buttonStyles.secondary} aria-expanded={review===row.id} onClick={()=>setReview(review===row.id?'':row.id)}>
          {review===row.id?'Hide dates':'Review private dates'}</button>
        {review===row.id&&<>
          <ol>{plan.map(item=><li key={item.date}><time dateTime={item.startsAtUtc}>{item.date} at {row.data.startTime}</time></li>)}</ol>
          {canWrite&&row.status==='published'&&<PetSeriesExtension key={row.tenantId+':extension:'+row.id+':'+row.version} row={row} dates={plan.map(item=>item.date)} records={store.records} ready={ready&&!store.refreshRequired&&!store.working} reload={store.reload}/>}
          {canWrite&&row.status==='published'&&<PetSeriesCancellation key={row.tenantId+':'+row.id+':'+row.version} row={row}
           dates={plan.map(item=>item.date)} ready={ready&&!store.refreshRequired&&!store.working} onRecorded={receipt=>{
            setNotice({tenantId:row.tenantId,seriesId:row.id,receiptId:receipt.id,count:receipt.visits.length});store.reload();
           }}/>}
          {canWrite&&row.status==='draft'&&<div>
            <button type="button" style={buttonStyles.primary} disabled={!ready||plan.length!==row.data.sessions}
              onClick={()=>void confirm(row)}>Confirm all private visits</button>{' '}
            <button type="button" style={buttonStyles.secondary} disabled={!ready}
              onClick={()=>void store.update(row,{status:'voided'}).catch(()=>{})}>Void private series draft</button>
          </div>}
        </>}
      </article>;
    })}
  </section>;
}
