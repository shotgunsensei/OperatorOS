'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {olderPetHomeworkEditions} from './pet-homework-edition-history';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const styles={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:9},
  field:{display:'grid',gap:4},
  input:{width:'100%',padding:8,minHeight:40,boxSizing:'border-box',color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  wrapped:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const str=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const searchText=(value:unknown)=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
type LibraryStatus='all'|'current'|'retired';
export function currentPetHomework(rows:Row[]){
  const newest=new Map<string,Row>();
  for(const row of rows){
    if(row.kind!=='homework_edition')continue;
    const topic=String(row.data.topic),prior=newest.get(topic);
    if(!prior||Number(row.data.revision)>Number(prior.data.revision))newest.set(topic,row);
  }
  return [...newest.values()].sort((a,b)=>String(a.data.label).localeCompare(String(b.data.label)));
}

export function PetHomeworkLibrary({store,canWrite,ready}:{store:Store;canWrite:boolean;ready:boolean}){
  const [topic,setTopic]=useState('');
  const [query,setQuery]=useState('');
  const [status,setStatus]=useState<LibraryStatus>('all');
  if(!store.canManage)return null;
  const current=currentPetHomework(store.records);
  const edited=current.find(row=>row.data.topic===topic);
  const needle=searchText(query);
  const visible=current.filter(row=>(status==='all'||row.status===(status==='current'?'approved':'retired'))&&
    (!needle||[row.data.label,row.data.topic].some(value=>searchText(value).includes(needle))));
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget),key=topic||str(form,'newTopic').toLowerCase(),label=str(form,'label');
    await store.create({kind:'homework_edition',title:label,status:'approved',data:{topic:key,label,
      revision:Number(edited?.data.revision??0)+1,instructions:str(form,'instructions'),video:str(form,'video')}}).catch(()=>{});
  }
  return <details aria-label="Approved practice library" style={styles.panel}>
    <summary>Approved practice library</summary>
    <p>Publish reusable, owner-safe instructions for trainers. Visits keep the exact edition shared. Links are shown as text; this app doesn’t load or send them.</p>
    {canWrite&&<form aria-label="Publish practice edition" style={styles.fields} onSubmit={event=>void create(event)}>
      <label style={styles.field}>Practice topic<select style={styles.input} value={topic} onChange={event=>setTopic(event.target.value)}>
        <option value="">Start a new topic</option>{current.map(row=><option key={row.id} value={String(row.data.topic)}>{row.data.label}</option>)}
      </select></label>
      <div key={edited?.id??'new-topic'} style={styles.fields}>
        {!edited&&<label style={styles.field}>New topic key<input name="newTopic" required maxLength={50} pattern="[a-z0-9]+(-[a-z0-9]+)*" style={styles.input} placeholder="loose-lead"/></label>}
        <label style={styles.field}>Practice title<input name="label" required maxLength={100} style={styles.input} defaultValue={String(edited?.data.label??'')}/></label>
        <label style={styles.field}>Owner-safe practice instructions<textarea name="instructions" required maxLength={2000} style={styles.input} defaultValue={String(edited?.data.instructions??'')}/></label>
        <label style={styles.field}>Public YouTube watch or Vimeo clip URL (optional)<input name="video" type="url" maxLength={100}
          style={styles.input} placeholder="https://www.youtube.com/watch?v=…" defaultValue={String(edited?.data.video??'')}/></label>
      </div>
      <div><button disabled={!ready} style={buttonStyles.primary}>Approve edition {Number(edited?.data.revision??0)+1}</button></div>
    </form>}
    {current.length>0&&<div role="group" aria-label="Find approved or retired practice" style={styles.fields}>
      <label style={styles.field}>Find a practice by title or topic<input type="search" style={styles.input} maxLength={100}
        value={query} onChange={event=>setQuery(event.currentTarget.value)}/></label>
      <label style={styles.field}>Practice list status<select style={styles.input} value={status}
        onChange={event=>setStatus(event.currentTarget.value as LibraryStatus)}>
        <option value="all">All topics</option><option value="current">Current topics</option>
        <option value="retired">Retired topics</option>
      </select></label>
      {(query||status!=='all')&&<div><button type="button" style={buttonStyles.secondary} onClick={()=>{setQuery('');setStatus('all');}}>Clear practice filters</button></div>}
      <p role="status">{visible.length>0?`Showing ${visible.length} of ${current.length} topics (latest edition only).`:'No practices match these filters.'}</p>
    </div>}
    {visible.map(entry=>{const history=olderPetHomeworkEditions(entry,store.records);return <article key={entry.id} style={styles.panel} aria-label={String(entry.data.label)}>
      <strong>{entry.data.label} · edition {entry.data.revision} · {entry.status==='approved'?'Current':'Retired'}</strong>
      <p style={styles.wrapped}>{entry.data.instructions}</p>
      {entry.data.video&&<p style={styles.wrapped}>{entry.data.video}</p>}
      {history.length>0&&<details>
        <summary>Earlier editions ({history.length})</summary>
        <p>Read-only history from loaded records. Only the current approved edition can be selected for a new report.</p>
        {history.map(prior=><div key={prior.id} style={styles.panel}>
          <strong>{String(prior.data.label)} · Earlier edition {String(prior.data.revision)}</strong>
          <p style={styles.wrapped}>{String(prior.data.instructions??'')}</p>
          {prior.data.video&&<p style={styles.wrapped}>{String(prior.data.video)}</p>}
        </div>)}
      </details>}
      {canWrite&&entry.status==='approved'&&<button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>{
        if(window.confirm('Retire this practice topic for new reports? Previously shared reports will not change.'))
          void store.update(entry,{status:'retired'}).catch(()=>{});
      }}>Retire practice topic</button>}
    </article>;})}
  </details>;
}
