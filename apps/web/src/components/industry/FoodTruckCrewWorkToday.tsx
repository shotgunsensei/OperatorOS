'use client';
import {useMemo,useState,type FormEvent} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
type Task={row:IndustryRecord;parent:IndustryRecord};
type Outcome='ready'|'blocked'|'pending';
type Review={id:string;version:number;parentId:string;parentVersion:number;status:string};
export default function FoodTruckCrewWorkToday({tenant,today,records,store,disabled}:{tenant:string;today:string;records:IndustryRecord[];store:ReturnType<typeof useIndustryRecords>;disabled:boolean}){
 const [owner,setOwner]=useState(''),[review,setReview]=useState<Review|null>(null),[outcome,setOutcome]=useState<Outcome>('ready'),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[notice,setNotice]=useState('');
 const tasks=useMemo(()=>{
  const parents=new Map(records.filter(r=>r.kind==='service_event'&&['planned','prepping'].includes(r.status)&&String(r.data.date)<=today).map(r=>[r.id,r]));
  return records.filter(r=>r.kind==='prep_item'&&['pending','blocked'].includes(r.status)&&parents.has(String(r.data.eventId)))
   .map(row=>({row,parent:parents.get(String(row.data.eventId))!})).sort((a,b)=>(String(a.parent.data.date)+String(a.parent.data.startTime)).localeCompare(String(b.parent.data.date)+String(b.parent.data.startTime))||a.row.title.localeCompare(b.row.title));
 },[records,today]);
 const owners=[...new Set(tasks.map(t=>String(t.row.data.assignedTo)))].sort();
 const visible=tasks.filter(t=>!owner||String(t.row.data.assignedTo)===owner),selected=review?tasks.find(t=>t.row.id===review.id):null;
 const exact=!!selected&&!!review&&selected.row.version===review.version&&selected.row.status===review.status&&selected.parent.id===review.parentId&&selected.parent.version===review.parentVersion;
 const valid=exact&&confirmed&&(outcome==='ready'||note.trim().length>=3)&&(!selected||outcome==='ready'||(outcome==='blocked'?selected.row.status==='pending':selected.row.status==='blocked'));
 const handoff=selected?String(selected.row.data.handoff??''):'';
 const revisedHandoff=outcome==='ready'?handoff:(handoff?handoff+'\n':'')+(outcome==='blocked'?'Blocker: ':'Resolution: ')+note.trim();
 function start(t:Task){
  setReview({id:t.row.id,version:t.row.version,parentId:t.parent.id,parentVersion:t.parent.version,status:t.row.status});setOutcome(t.row.status==='blocked'?'pending':'ready');setNote('');setConfirmed(false);setNotice('');
 }
 async function submit(e:FormEvent){
  e.preventDefault();if(disabled||!valid||!selected||revisedHandoff.length>700||store.refreshRequired||getActiveTenantId()!==tenant)return;
  const {row,parent}=selected;
  if(!['planned','prepping'].includes(parent.status)||row.data.eventId!==parent.id)return;
  const next={...row.data,handoff:revisedHandoff};setNotice('');
  try{await store.update(row,{status:outcome,data:next},saved=>saved.id===row.id&&saved.kind==='prep_item'&&saved.version===row.version+1&&saved.title===row.title&&saved.status===outcome&&Object.entries(next).every(([k,v])=>saved.data[k]===v));
   setNotice(row.title+' — original task updated: '+(outcome==='ready'?'physically ready':outcome==='blocked'?'blocker recorded':'returned to prep')+'.');setReview(null);setConfirmed(false);setNote('');
  }catch{setNotice('The original outcome was not confirmed. Refresh records before deciding whether another action is needed; do not repeat physical prep.');}
 }
 return <details><summary>Today's crew prep work</summary><section aria-label="Today's crew prep work" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10}}>
  <p>Outstanding native prep tasks for today's and overdue planned/preparing stops, in service order. Choose the exact task, physically verify the outcome, and update its original record without switching between stops. No new stock or payments are recorded.</p>
  <label>Crew owner<select value={owner} disabled={disabled||!!review} onChange={e=>setOwner(e.target.value)}><option value="">All crew owners</option>{owners.map(v=><option key={v} value={v}>{v}</option>)}</select></label>
  {notice&&<p role="status">{notice}</p>}{visible.length===0&&<p>No outstanding prep tasks for this crew scope.</p>}
  {visible.map(t=><article key={t.row.id} style={{...cardStyle,padding:8}}><strong>{t.row.title} · {String(t.row.data.quantity)} {String(t.row.data.unit)}</strong><p>{t.parent.title} · {String(t.parent.data.date)} {String(t.parent.data.startTime)} local · {String(t.row.data.assignedTo)}</p><p>{t.row.status==='blocked'?'Blocked':'To prep'}{t.row.data.handoff?' · '+String(t.row.data.handoff):''}</p>
   <button type="button" style={button} disabled={disabled||!!review} onClick={()=>start(t)}>Review {t.row.title} for {t.parent.title}</button></article>)}
  {review&&<section aria-label="Exact crew prep task outcome" style={{...cardStyle,padding:10}}>
    {!exact||!selected?<p role="alert">The original task or stop changed. Refresh and review current evidence before trying again.</p>:<form onSubmit={e=>void submit(e)} style={{display:'grid',gap:8}}>
     <strong>{selected.row.title} · {selected.parent.title}</strong>
     <label>Actual prep outcome<select value={outcome} disabled={disabled} onChange={e=>{setOutcome(e.target.value as Outcome);setConfirmed(false);setNote('');}}>
      <option value="ready">Physically packed and ready</option>{selected.row.status==='pending'?<option value="blocked">Report actual blocker</option>:<option value="pending">Blocker resolved; return to prep</option>}</select></label>
     {outcome!=='ready'&&<><label>{outcome==='blocked'?'Actual blocker note':'Actual resolution note'}<textarea value={note} maxLength={700} disabled={disabled} onChange={e=>{setNote(e.target.value);setConfirmed(false);}}/></label>{revisedHandoff.length>700&&<p role="alert">Existing handoff plus note is too long. Open the original stop and review the full handoff instead.</p>}</>}
     <label><input type="checkbox" checked={confirmed} disabled={disabled} onChange={e=>setConfirmed(e.target.checked)}/> I checked this exact task and the actual prep outcome.</label>
     <button style={button} disabled={!valid||disabled||revisedHandoff.length>700}>Record exact prep task outcome</button>
    </form>}
    <button type="button" style={button} disabled={disabled&&store.working} onClick={()=>{setReview(null);setNote('');setConfirmed(false);}}>Return to crew work</button>
  </section>}
 </section></details>;
}
