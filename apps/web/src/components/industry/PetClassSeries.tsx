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
type Occurrence={date:string;startsAtUtc:string};
function preview(raw:unknown):Occurrence[] {
  if(typeof raw!=='string')return [];
  try {
    const entries:unknown=JSON.parse(raw);
    return Array.isArray(entries)&&entries.length<=12&&entries.every(row=>typeof row?.date==='string'&&typeof row?.startsAtUtc==='string')?entries:[];
  } catch { return []; }
}

export function PetClassSeries({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}) {
  const [adding,setAdding]=useState(false);
  const [selected,setSelected]=useState('');
  const [trainer,setTrainer]=useState('');
  const [zone,setZone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC');
  if(!store.canManage)return null;
  const qualifications=store.records.filter(row=>row.kind==='worker_qualification'&&row.status==='qualified');
  const series=store.records.filter(row=>row.kind==='class_series');
  const prerequisites=store.records.filter(row=>row.kind==='group_class'&&row.status==='completed');
  async function draft(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget),classLabel=text(f,'classLabel');
    try {
      const saved=await store.create({kind:'class_series',title:classLabel,status:'draft',data:{
        ...(text(f,'prerequisite')?{prerequisiteId:text(f,'prerequisite')}:{}),
        classLabel,startsOn:text(f,'startsOn'),startTime:text(f,'startTime'),duration:Number(text(f,'duration')),
        capacity:Number(text(f,'capacity')),sessions:Number(text(f,'sessions')),timeZone:text(f,'timeZone'),
      }});
      setSelected(saved.id);setAdding(false);
    } catch { /* Keep a failed draft entry editable. */ }
  }
  async function publish(row:Row,staffed=false){
    const selectedTrainer=staffed?qualifications.find(item=>item.id===trainer&&item.tenantId===row.tenantId):undefined;
    if(staffed&&!selectedTrainer)return;
    try {
      await store.update(row,{status:'published',...(selectedTrainer?{data:{trainerQualificationId:selectedTrainer.id,
        trainerQualificationVersion:selectedTrainer.version}}:{})});
      setTrainer('');store.reload();
    }
    catch { /* The server left the draft untouched or refresh is required. */ }
  }
  return <section aria-label="Weekly class series" style={css.panel}>
    <div style={css.row}><h2 style={{margin:0,flex:1}}>Weekly class series</h2>
      {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={!ready} aria-expanded={adding}
        onClick={()=>setAdding(!adding)}>Preview a series</button>}
    </div>
    <p style={css.quiet}>Preview 2–12 dates in one business time zone. Publish with a trainer to verify coverage for every occurrence and open all rosters together. No seats or rooms are booked by publishing.</p>
    {canWrite&&adding&&<form aria-label="Preview weekly class series" onSubmit={event=>void draft(event)} style={css.panel}>
      <div style={css.fields}>
        <label style={css.field}>Series name<input name="classLabel" minLength={2} maxLength={100} required style={css.input}/></label>
        <label style={css.field}>First class date<input name="startsOn" type="date" required style={css.input}/></label>
        <label style={css.field}>Weekly local start<input name="startTime" type="time" required style={css.input}/></label>
        <label style={css.field}>Number of sessions<input name="sessions" type="number" min={2} max={12} defaultValue={4} required style={css.input}/></label>
        <label style={css.field}>Minutes per class<input name="duration" type="number" min={5} max={480} defaultValue={45} required style={css.input}/></label>
        <label style={css.field}>Seats per class<input name="capacity" type="number" min={1} max={20} defaultValue={6} required style={css.input}/></label>
        <label style={css.field}>Series prerequisite<select name="prerequisite" style={css.input} defaultValue="">
          <option value="">No prerequisite</option>{prerequisites.map(row=><option key={row.id} value={row.id}>{row.data.classLabel} · {row.data.date}</option>)}
        </select></label>
        <label style={css.field}>Business time zone<input name="timeZone" value={zone} onChange={event=>setZone(event.target.value)} placeholder="America/New_York" maxLength={100} required style={css.input}/></label>
      </div>
      <div><button style={buttonStyles.primary} disabled={!ready}>Save schedule preview</button></div>
    </form>}
    {!series.length&&<p style={css.quiet}>No series or drafts yet.</p>}
    {series.map(row=>{
      const plan=preview(row.data.preview);
      const prior=prerequisites.find(item=>item.id===row.data.prerequisiteId);
      return <article key={row.id} aria-label={String(row.data.classLabel)+' series'} style={css.panel}>
        <div style={css.row}><strong>{row.data.classLabel}</strong><span>{row.status==='draft'?'Draft':row.status==='published'?'Published':'Cancelled'}</span></div>
        <p style={css.quiet}>{row.data.startTime} · {row.data.timeZone} · {row.data.sessions} session(s)</p>
        {row.status==='published'&&<p style={css.quiet}>{row.data.initialStaffingCount===row.data.sessions&&Number(row.data.sessions)>0
          ?'All '+row.data.sessions+' sessions had a trainer confirmed at publication. Check individual rosters for later staffing changes.'
          :'Published without whole-series trainer confirmation.'}</p>}
        {row.data.prerequisiteId&&<p style={css.quiet}>All sessions require attendance in {prior?.data.classLabel??'the selected earlier class'}.</p>}
        <div><button type="button" style={buttonStyles.secondary} aria-expanded={selected===row.id}
          onClick={()=>{setSelected(selected===row.id?'':row.id);setTrainer('');}}>{selected===row.id?'Hide schedule':'Review schedule'}</button></div>
        {selected===row.id&&<>
          {plan.length>0?<ol style={{margin:0}}>{plan.map(entry=><li key={entry.date}>
            <time dateTime={entry.startsAtUtc}>{entry.date} at {row.data.startTime}</time>
          </li>)}</ol>:<p style={css.quiet}>No verified schedule preview available.</p>}
          {canWrite&&row.status==='draft'&&qualifications.length>0&&<form aria-label="Publish staffed class series"
            onSubmit={event=>{event.preventDefault();void publish(row,true);}} style={css.fields}>
            <label style={css.field}>Trainer for all occurrences<select style={css.input} value={trainer} required
              onChange={event=>setTrainer(event.target.value)}>
              <option value="">Choose one dated qualification</option>
              {qualifications.map(item=><option key={item.id} value={item.id}>{item.title} · {item.data.effectiveFrom} through {item.data.validThrough}</option>)}
            </select></label>
            <button type="submit" style={buttonStyles.primary}
              disabled={!ready||store.refreshRequired||!trainer||plan.length!==row.data.sessions}>Publish with trainer</button>
          </form>}
          {canWrite&&row.status==='draft'&&<div style={css.row}>
            <p style={css.quiet}>Publishing without a trainer keeps this series unconfirmed until individual sessions are staffed.</p>
            <button type="button" style={buttonStyles.primary} disabled={!ready||!!trainer||plan.length!==row.data.sessions}
              onClick={()=>void publish(row)}>Publish all sessions</button>
            <button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>{
              if(window.confirm('Cancel this draft? No class rosters have been created.'))void store.update(row,{status:'cancelled'}).catch(()=>{});
            }}>Cancel series draft</button>
          </div>}
        </>}
      </article>;
    })}
  </section>;
}
