'use client';

import {useState,type FormEvent,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Evidence={date:string;state:string};
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:8},
  field:{display:'grid',gap:4},
  input:{width:'100%',minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
} satisfies Record<string,CSSProperties>;
const attendance:Record<string,string>={attended:'Attended and class completed',no_attendance:'No qualifying attendance',
  open:'Class not yet closed',cancelled:'Class cancelled',missing_roster:'Issued roster not verified'};
function rows(value:unknown):Evidence[]{
  try{
    const parsed:unknown=JSON.parse(String(value));
    return Array.isArray(parsed)&&parsed.length<=12&&parsed.every(row=>typeof row?.date==='string'&&typeof row?.state==='string')?parsed:[];
  }catch{return [];}
}
const str=(form:FormData,name:string)=>String(form.get(name)??'').trim();
type RecordRow=Store['records'][number];
const sameDecision=(review:RecordRow,saved:RecordRow,status:'approved'|'voided')=>
  saved.id===review.id&&saved.tenantId===review.tenantId&&saved.kind==='class_graduation'&&
  saved.status===status&&saved.version===review.version+1&&
  Object.entries(review.data).every(([key,value])=>key==='approvedAt'||key==='approvedBy'||saved.data[key]===value)&&
  (status==='voided'||(saved.data.metRequirements===true&&typeof saved.data.approvedAt==='string'&&
    Number.isFinite(Date.parse(saved.data.approvedAt))&&typeof saved.data.approvedBy==='string'&&!!saved.data.approvedBy.trim()));

export function PetClassGraduationDesk({store,ready,canWrite}:{store:Store;ready:boolean;canWrite:boolean}){
  const [pet,setPet]=useState('');
  const [opened,setOpened]=useState(false);
  const [approval,setApproval]=useState<Store['records'][number]|null>(null);
  if(!store.canManage)return null;
  const series=store.records.filter(row=>row.kind==='class_series'&&row.status==='published');
  const pets=store.records.filter(row=>row.kind==='pet_profile');
  const goals=store.records.filter(row=>row.kind==='training_goal'&&row.data.petId===pet&&row.status!=='retired');
  const reviews=store.records.filter(row=>row.kind==='class_graduation');
  async function plan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    try{
      await store.create({kind:'class_graduation',title:'Internal graduation review',status:'draft',
        data:{petId:pet,seriesId:str(form,'series'),goalId:str(form,'goal')}});
      setPet('');
    }catch{}
  }
  return <details aria-label="Private class graduation review" style={css.panel} open={opened} onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary>Class graduation review</summary>
    <p>Review completion of every issued session and one separately approved measurable goal for the same pet. A missed or cancelled session does not count. This is an internal record, not a customer certificate or message.</p>
    {store.refreshRequired&&<div style={css.fields}>
      <p role="status">Refresh graduation evidence before recording another decision. Refreshing does not repeat the save.</p>
      <div><button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={store.reload}>Refresh graduation evidence</button></div>
    </div>}
    {canWrite&&series.length>0&&pets.length>0&&<form aria-label="Review class graduation" style={css.fields} onSubmit={event=>void plan(event)}>
      <label style={css.field}>Graduation pet<select value={pet} onChange={event=>setPet(event.target.value)} required style={css.input}>
        <option value="">Choose a pet</option>{pets.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label style={css.field}>Published series<select name="series" required defaultValue="" style={css.input}>
        <option value="">Choose a series</option>{series.map(item=><option key={item.id} value={item.id}>{item.data.classLabel} · {item.data.startsOn}</option>)}</select></label>
      <label style={css.field}>Measurable goal<select name="goal" key={pet} required defaultValue="" style={css.input}>
        <option value="">Choose that pet’s goal</option>{goals.map(item=><option key={item.id} value={item.id}>
          {item.data.goalLabel} · {item.status==='achieved'?'Approved goal':'Awaiting approval'}</option>)}</select></label>
      <div><button style={buttonStyles.primary} disabled={!ready||goals.length===0}>Review graduation evidence</button></div>
    </form>}
    {reviews.map(review=>{
      const canApprove=canWrite&&ready&&!store.error&&!store.refreshRequired&&review.status==='draft'&&review.data.metRequirements===true;
      // A refreshed record no longer carries the exact evidence instance selected here.
      const confirming=approval===review&&canApprove;
      return <article key={review.id} aria-label={String(review.data.petLabel)+' graduation'} style={css.panel}>
      <strong>{review.data.petLabel} · {review.data.seriesLabel} · {review.status==='approved'?'Graduation approved':
        review.status==='voided'?'Voided review':review.data.metRequirements?'Ready for manager approval':'Incomplete evidence'}</strong>
      <p>{review.data.attendedCount} of {review.data.requiredCount} sessions closed with attendance.</p>
      <ul>{rows(review.data.attendance).map(slot=><li key={slot.date}>{slot.date} · {attendance[slot.state]??'Evidence unavailable'}</li>)}</ul>
      <p>{review.data.goalLabel} · Target {review.data.targetPercent}% with at least {review.data.minimumTrials} attempts · {
        review.data.goalVisitId?review.data.observedSuccesses+' of '+review.data.observedAttempts+' successful in a qualifying completed visit':
          'No separately approved qualifying measurement'}</p>
      {review.status==='approved'&&<p>Approved {review.data.approvedAt} (UTC). Review is locked.</p>}
      {canWrite&&review.status==='draft'&&<div>
        {confirming?<section aria-label="Confirm this graduation" style={css.fields}>
          <strong>{review.data.petLabel} · {review.data.seriesLabel}</strong>
          <p>This locks the attendance and measured goal shown above. Nothing is sent to the household.</p>
          <button type="button" style={buttonStyles.primary} onClick={()=>{
            if(!canApprove||approval!==review)return;
            setApproval(null);
            void store.update(review,{status:'approved'},saved=>sameDecision(review,saved,'approved')).catch(()=>{});
          }}>Confirm graduation approval</button>
          <button type="button" style={buttonStyles.secondary} onClick={()=>setApproval(null)}>Cancel approval</button>
        </section>:<>
          <button type="button" style={buttonStyles.primary} disabled={!canApprove} onClick={()=>setApproval(review)}>
            Approve graduation</button>{' '}
          <button type="button" style={buttonStyles.secondary} disabled={!ready||!!store.error||store.refreshRequired}
            onClick={()=>{setApproval(null);void store.update(review,{status:'voided'},saved=>sameDecision(review,saved,'voided')).catch(()=>{});}}>Void graduation review</button>
        </>}
      </div>}
    </article>;})}
  </details>;
}
