'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import {PetGoalSuccessor} from './PetGoalSuccessor';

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

function assessMeasurement(goal:Row,visit:Row){
  const target=Number(goal.data.targetPercent),minimum=Number(goal.data.minimumTrials);
  const {observedSuccesses:s,observedAttempts:n,targetPercentSnapshot,minimumTrialsSnapshot}=visit.data;
  if(!Number.isInteger(target)||target<1||target>100||!Number.isInteger(minimum)||minimum<1||minimum>100||
    typeof s!=='number'||typeof n!=='number'||!Number.isSafeInteger(s)||!Number.isSafeInteger(n)||n<1||n>100||s<0||s>n)
    return {eligible:false,label:'Measurement could not be verified'};
  if(targetPercentSnapshot!==target||minimumTrialsSnapshot!==minimum)
    return {eligible:false,label:'Recorded against different goal settings'};
  if(n<minimum)return {eligible:false,label:'Needs at least '+minimum+(minimum===1?' attempt':' attempts')};
  if(s*100<target*n)return {eligible:false,label:'Below the '+target+'% target'};
  return {eligible:true,label:'Meets the goal target'};
}

function ApproveGoal({store,goal,observations,ready}:{store:Store;goal:Row;observations:Row[];ready:boolean}){
  const [selected,setSelected]=useState('');
  const key=(row:Row)=>row.id+':'+row.version;
  const choices=observations.filter(row=>assessMeasurement(goal,row).eligible);
  const measure=choices.find(row=>key(row)===selected);
  return <form aria-label="Approve measured training outcome" style={css.fields} onSubmit={event=>{
    event.preventDefault();
    if(ready&&!store.refreshRequired&&store.canManage&&measure)
      void store.update(goal,{status:'achieved',data:{achievementVisitId:measure.id,achievementVisitVersion:measure.version}}).catch(()=>{});
  }}>
    <label style={css.field}>Reviewed completed measurement<select style={css.input} value={measure?selected:''}
      onChange={event=>setSelected(event.target.value)} required>
      <option value="">Choose exact visit evidence</option>
      {choices.map(row=><option key={row.id} value={key(row)}>{row.data.date} {row.data.startTime} · {row.data.observedSuccesses}/{row.data.observedAttempts}</option>)}
    </select></label>
    {selected&&!measure&&<p role="status">The selected measurement changed. Review and choose it again.</p>}
    <div><button type="submit" disabled={!ready||store.refreshRequired||!measure} style={buttonStyles.primary}>Mark goal achieved</button></div>
  </form>;
}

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
        return <article key={goal.id} aria-label={String(goal.data.goalLabel)} style={css.panel}>
          <div style={css.row}><strong>{goal.data.goalLabel}</strong><span>{goal.status==='working'?'In progress':goal.status==='achieved'?'Achieved':'Retired'}</span></div>
          <p style={css.quiet}>Target: {goal.data.targetPercent}% successful with at least {goal.data.minimumTrials} attempts in a visit.</p>
          {!observations.length&&<p style={css.quiet}>No visible measurements yet.</p>}
          {observations.length>0&&<ul style={{margin:0,paddingInlineStart:20}}>{observations.map(row=><li key={row.id}>
            <span>{row.data.date} · {row.data.observedSuccesses}/{row.data.observedAttempts} successful · {row.data.shareProgress===true?'Included in owner report':'Staff only'}</span>
            <small style={{...css.quiet,display:'block'}}>{assessMeasurement(goal,row).label}</small>
          </li>)}</ul>}
          {store.canManage&&canWrite&&goal.status==='working'&&<div style={css.row}>
            <ApproveGoal key={goal.id+':'+goal.version} store={store} goal={goal} observations={observations} ready={ready}/>
            <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{
              if(window.confirm('Retire this goal without deleting measurements?'))void store.update(goal,{status:'retired'}).catch(()=>{});
            }}>Retire goal</button>
          </div>}
          {store.canManage&&canWrite&&goal.status==='working'&&<PetGoalSuccessor key={goal.id+':'+goal.version} goal={goal} pet={pet} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
        </article>;
      })}
    </div>
  </details>;
}
