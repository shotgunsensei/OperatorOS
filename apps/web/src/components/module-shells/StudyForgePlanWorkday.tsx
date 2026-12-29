'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import StudyForgePlanPlanner from './StudyForgePlanPlanner';
import StudyForgePlanReschedule from './StudyForgePlanReschedule';
import {CalendarClock,CheckCircle2,BookOpen} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type Session={id:string;tenantId?:string;planId:string;title:string;focus:string;position:number;scheduledFor?:string|null;estimatedMinutes:number;completedAt?:string|null;completedByUserId?:string|null;activityCountedAt?:string|null;version:number};
type Decision={id:string;version:number;completed:boolean};
const root='/api/modules/studyforge-ai/study-sets/';
const panel:CSSProperties={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:12,minWidth:0,overflowWrap:'anywhere',padding:14,border:'1px solid #635abe',borderRadius:10,background:'#15142c',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box',padding:'8px 14px',border:'1px solid #a5b4fc',background:'#201d46',borderRadius:8,color:'#e0e7ff',fontWeight:800,cursor:'pointer',whiteSpace:'normal'};
class Refused extends Error{}
export default function StudyForgePlanWorkday({setId,planId,title,sessions,tenantId,userId,canWrite,disabled,onSaved}:{setId:string;planId:string;title:string;sessions:Session[];tenantId:string;userId:string;canWrite:boolean;disabled:boolean;onSaved:()=>void}){
 const key='studyforge:plan-decision:v1:'+JSON.stringify([tenantId,userId,setId,planId]);
 const [current,setCurrent]=useState<Session[]>(sessions),[selected,setSelected]=useState<string|null>(null),[pending,setPending]=useState<Decision|null>(null),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 const ordered=[...current].sort((a,b)=>a.position-b.position),done=ordered.filter(s=>!!s.completedAt),remaining=ordered.filter(s=>!s.completedAt),focus=ordered.find(s=>s.id===selected)??remaining[0]??ordered[0];
 function retain(d:Decision|null){setPending(d);try{if(d)window.localStorage.setItem(key,JSON.stringify(d));else window.localStorage.removeItem(key);}catch{/* same-tab decision retained */}}
 useEffect(()=>{setCurrent(sessions);},[sessions]);
 useEffect(()=>{try{const saved=JSON.parse(window.localStorage.getItem(key)??'null');if(canWrite&&saved&&typeof saved.id==='string'&&Number.isSafeInteger(saved.version)&&saved.version>0&&typeof saved.completed==='boolean'&&sessions.some(s=>s.id===saved.id)){setPending(saved);setSelected(saved.id);}}catch{/* private browser continuity unavailable */}return()=>active.current?.abort();},[key]);
 function matches(s:Session,d:Decision){return s?.tenantId===tenantId&&s.planId===planId&&s.id===d.id&&Number.isSafeInteger(s.version);}
 function decisionSaved(s:Session,d:Decision){return matches(s,d)&&s.version===d.version+1&&Boolean(s.completedAt)===d.completed&&(d.completed?s.completedByUserId===userId&&Number.isFinite(Date.parse(s.completedAt!)):s.completedByUserId===null);}
 function update(s:Session){setCurrent(prev=>prev.map(row=>row.id===s.id?s:row));}
 async function request(d:Decision,signal:AbortSignal,write=false){
  if(getActiveTenantId()!==tenantId)throw new Refused();
  const response=await fetch(root+encodeURIComponent(setId)+'/plan-sessions/'+encodeURIComponent(d.id)+(write?'/complete':''),{method:write?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(write?{'Content-Type':'application/json'}:{})},...(write?{body:JSON.stringify({completed:d.completed,expectedVersion:d.version})}:{})});
  if(getActiveTenantId()!==tenantId||[401,403,404].includes(response.status))throw new Refused();
  if(!response.ok)throw Error('Unconfirmed plan decision');
  const body=await response.json();
  if(getActiveTenantId()!==tenantId||(!write&&body.studySetId!==setId)||!matches(write?body:body.session,d))throw new Refused();
  return (write?body:body.session) as Session;
 }
 function operate(d:Decision,write:boolean){
  if(active.current||disabled||!canWrite&&write)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');setSelected(d.id);retain(d);
  void(async()=>{
   let row=await request(d,c.signal);
   if(decisionSaved(row,d)){update(row);retain(null);setReviewed(false);setNotice('Exact native plan decision confirmed without another write.');onSaved();return;}
   if(row.version!==d.version||Boolean(row.completedAt)===d.completed){update(row);retain(null);setReviewed(false);setError('The saved session changed. Review its current state before making another decision.');return;}
   if(!write){setError('No saved change was found. Retry the exact reviewed decision if still intended.');return;}
   const saved=await request(d,c.signal,true);if(!decisionSaved(saved,d))throw Error('Unconfirmed plan decision');
   row=await request(d,c.signal);if(!decisionSaved(row,d))throw Error('Unconfirmed plan decision');
   if(c.signal.aborted)return;update(row);retain(null);setReviewed(false);setNotice(d.completed?'Study session completed.':'Study session reopened.');onSaved();
  })().catch(e=>{if(!c.signal.aborted){if(e instanceof Refused){setCurrent([]);setSelected(null);retain(null);setError('Current session access is unavailable.');}else setError('Plan decision is not confirmed. Check the original saved state before retrying.');}}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 const planned=remaining.reduce((sum,s)=>sum+(Number.isFinite(s.estimatedMinutes)?s.estimatedMinutes:0),0);
 return <section aria-label="Native study plan workday" style={panel}>
  <header style={{...panel,padding:'clamp(14px,4vw,24px)',background:'linear-gradient(100deg,#0a1028f5,#10163cb5),url(/app-brand/studyforge-ai-hero.webp) center/cover #0a1028',borderBottom:'3px solid #a5b4fc'}}><small style={{letterSpacing:'.13em',fontWeight:900,color:'#c7d2fe'}}>STUDYFORGE AI / PERSONAL STUDY PLAN</small><h3 style={{margin:0,fontSize:'clamp(24px,4vw,36px)'}}>{title}</h3><p>{done.length} of {ordered.length} sessions complete / {planned} estimated minutes remaining.</p><progress value={done.length} max={Math.max(ordered.length,1)} aria-label="Plan completion" style={{width:'100%'}}/></header>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{busy&&<p role="status">Checking the exact current study session.</p>}
  {pending&&<section style={panel}><p>Original reviewed decision retained. Check native state without writing again.</p><button style={button} disabled={busy||disabled} onClick={()=>operate(pending,false)}>Check original plan decision</button><button style={button} disabled={busy||disabled||!canWrite} onClick={()=>operate(pending,true)}>Retry exact plan decision</button></section>}
  {focus&&<article aria-label={'Study session '+focus.title} style={panel}><small><BookOpen size={18}/> CURRENT SESSION</small><h4 style={{margin:0,fontSize:22}}>{focus.title}</h4><p>{focus.focus}</p><p><CalendarClock size={18}/> {focus.scheduledFor?String(focus.scheduledFor).slice(0,10):'Flexible'} / {focus.estimatedMinutes} planned minutes (not measured time).</p>
   {focus.completedAt?<p><CheckCircle2 size={18}/> Recorded completion: {String(focus.completedAt).slice(0,10)}</p>:<p>Work through this exact focus before recording completion.</p>}
   {canWrite&&!pending&&<><label><input type="checkbox" checked={reviewed} disabled={busy||disabled} onChange={e=>setReviewed(e.currentTarget.checked)}/> {focus.completedAt?'I want to reopen this exact session for further study.':'I completed the work described in this exact session.'}</label><button style={button} disabled={busy||disabled||!reviewed} onClick={()=>operate({id:focus.id,version:focus.version,completed:!focus.completedAt},true)}>{focus.completedAt?'Reopen':'Complete'}</button></>}
  </article>}
  {canWrite&&<StudyForgePlanPlanner tenantId={tenantId} setId={setId} planId={planId} sessions={current} disabled={busy||disabled||!!pending} canWrite={canWrite} onChanged={row=>{setCurrent(previous=>previous.some(s=>s.id===row.id)?previous.map(s=>s.id===row.id?row:s):[...previous,row]);setSelected(row.id);setReviewed(false);onSaved();}}/>}
  {canWrite&&<StudyForgePlanReschedule key={tenantId+':'+setId+':'+planId} tenantId={tenantId} setId={setId} planId={planId} sessions={current} disabled={busy||disabled||!!pending} onChanged={rows=>{setCurrent(previous=>previous.map(s=>rows.find(row=>row.id===s.id)??s));setReviewed(false);onSaved();}}/>}
  <nav aria-label="Saved study sessions" style={panel}><strong>Plan itinerary</strong>{ordered.map(s=><button key={s.id} style={{...button,textAlign:'left',borderColor:focus?.id===s.id?'#f5f3ff':'#635abe'}} aria-pressed={focus?.id===s.id} disabled={busy||!!pending} onClick={()=>{setSelected(s.id);setReviewed(false);setNotice('');}}>{s.completedAt?'✓':'○'} {s.position+1}. {s.title} / {s.estimatedMinutes} min</button>)}</nav>
 </section>;
}
