'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:12},
  field:{display:'grid',gap:4,fontSize:13,fontWeight:650},
  fields:{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 145px), 1fr))',gap:8},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'},
  input:{boxSizing:'border-box',width:'100%',minHeight:38,padding:'7px 9px',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7},
  quiet:{color:semantic.textMuted,margin:0,overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();

export function PetTrainingGoals({store,pet,canWrite,ready}:{store:Store;pet:Row;canWrite:boolean;ready:boolean}) {
  const [adding,setAdding]=useState(false);
  const goals=store.records.filter(row=>row.kind==='training_goal'&&row.data.petId===pet.id);
  const measured=store.records.filter(row=>row.kind==='service_booking'&&row.status==='completed'&&row.data.petId===pet.id);
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget),goalLabel=text(f,'goalLabel');
    try {
      await store.create({kind:'training_goal',title:goalLabel,status:'working',data:{petId:pet.id,goalLabel,
        targetPercent:Number(text(f,'targetPercent')),minimumTrials:Number(text(f,'minimumTrials'))}});
      setAdding(false);
    } catch { /* Preserve the draft if the save is not confirmed. */ }
  }
  return <details>
    <summary>Training goals &amp; progress</summary>
    <div style={css.panel}>
      <p style={css.quiet}>Record successes and attempts at visit completion. Only measurements explicitly selected for sharing appear on an owner report.</p>
      {store.canManage&&canWrite&&<div><button type="button" style={buttonStyles.secondary} disabled={!ready}
        aria-expanded={adding} onClick={()=>setAdding(!adding)}>Add training goal</button></div>}
      {store.canManage&&canWrite&&adding&&<form aria-label="Set training goal" onSubmit={event=>void create(event)} style={css.fields}>
        <label style={css.field}>Owner-friendly goal name<input name="goalLabel" required minLength={2} maxLength={100} style={css.input}/></label>
        <label style={css.field}>Target success percent<input name="targetPercent" type="number" min={1} max={100} required defaultValue={80} style={css.input}/></label>
        <label style={css.field}>Minimum observed attempts<input name="minimumTrials" type="number" min={1} max={100} required defaultValue={5} style={css.input}/></label>
        <div><button disabled={!ready} style={buttonStyles.primary}>Save goal</button></div>
      </form>}
      {!goals.length&&<p style={css.quiet}>No training goals recorded.</p>}
      {goals.map(goal=>{
        const observations=measured.filter(row=>row.data.trainingGoalId===goal.id)
          .sort((a,b)=>String(b.data.date).localeCompare(String(a.data.date)));
        const reached=observations.some(row=>Number(row.data.observedAttempts)>=Number(goal.data.minimumTrials)
          && Number(row.data.observedSuccesses)*100>=Number(goal.data.targetPercent)*Number(row.data.observedAttempts));
        return <article key={goal.id} aria-label={String(goal.data.goalLabel)} style={css.panel}>
          <div style={css.row}><strong>{goal.data.goalLabel}</strong><span>{goal.status==='working'?'In progress':goal.status==='achieved'?'Achieved':'Retired'}</span></div>
          <p style={css.quiet}>Target: {goal.data.targetPercent}% successful with at least {goal.data.minimumTrials} attempts in a visit.</p>
          {!observations.length&&<p style={css.quiet}>No visible measurements yet.</p>}
          {observations.length>0&&<ul style={{margin:0,paddingInlineStart:20}}>{observations.map(row=><li key={row.id}>
            {row.data.date} · {row.data.observedSuccesses}/{row.data.observedAttempts} successful · {row.data.shareProgress===true?'Included in owner report':'Staff only'}
          </li>)}</ul>}
          {store.canManage&&canWrite&&goal.status==='working'&&<div style={css.row}>
            <button type="button" disabled={!ready||!reached} style={buttonStyles.primary}
              onClick={()=>void store.update(goal,{status:'achieved'}).catch(()=>{})}>Mark goal achieved</button>
            <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{
              if(window.confirm('Retire this goal without deleting measurements?'))void store.update(goal,{status:'retired'}).catch(()=>{});
            }}>Retire goal</button>
          </div>}
        </article>;
      })}
    </div>
  </details>;
}
