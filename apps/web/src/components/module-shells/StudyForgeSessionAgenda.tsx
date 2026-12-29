'use client';
import {useState,type CSSProperties} from 'react';
import {ArrowRight,BookOpen,CalendarDays,CheckCircle2,Clock3} from 'lucide-react';
type Item=Record<string,any>;
type Filter='due'|'upcoming'|'undated'|'completed';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const validDay=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const localDay=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');};
const filters:Record<Filter,string>={due:'Due or overdue',upcoming:'Later scheduled',undated:'No date set',completed:'Recorded completion'};
const panel:CSSProperties={background:'#171d35',border:'1px solid #58608b',padding:12,borderRadius:10,minWidth:0,overflowWrap:'anywhere',display:'grid',gap:8,color:'#f6f4ff'};
const button:CSSProperties={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:7,minHeight:44,padding:'8px 12px',border:'1px solid #9b8fde',borderRadius:8,background:'#242d4a',color:'#f6f4ff',fontWeight:800,maxWidth:'100%',whiteSpace:'normal'};
type Entry={id:string;version:number;title:string;focus:string;minutes:number;date:string|null;completedAt:string|null;planId:string;planTitle:string};
export function currentPublishedStudySessions(plans:Item[],sessions:Item[]):Entry[]{
 const seenPlans=new Map<string,number>(),seenSessions=new Map<string,number>();
 for(const p of plans)if(uuid(p.id))seenPlans.set(p.id,(seenPlans.get(p.id)??0)+1);
 for(const s of sessions)if(uuid(s.id))seenSessions.set(s.id,(seenSessions.get(s.id)??0)+1);
 const current=new Map(plans.filter(p=>uuid(p.id)&&seenPlans.get(p.id)===1&&p.status==='published'&&typeof p.title==='string'&&p.title.trim()).map(p=>[p.id,p]));
 return sessions.flatMap(s=>{
  const plan=current.get(s.planId);
  if(!plan||!uuid(s.id)||seenSessions.get(s.id)!==1||!Number.isSafeInteger(s.version)||s.version<1||typeof s.title!=='string'||!s.title.trim()||
      s.focus!==null&&typeof s.focus!=='string'||!Number.isSafeInteger(s.estimatedMinutes)||s.estimatedMinutes<5||s.estimatedMinutes>480||
      s.scheduledFor!==null&&!validDay(s.scheduledFor)||s.completedAt!==null&&!(typeof s.completedAt==='string'&&Number.isFinite(Date.parse(s.completedAt))))return [];
  if(plan.tenantId!==undefined&&s.tenantId!==plan.tenantId)return [];
  return [{id:s.id,version:s.version,title:s.title,focus:s.focus??'No focus recorded',minutes:s.estimatedMinutes,date:s.scheduledFor,completedAt:s.completedAt,planId:plan.id,planTitle:plan.title}];
 }).sort((a,b)=>(a.date??'9999-99-99').localeCompare(b.date??'9999-99-99')||a.planTitle.localeCompare(b.planTitle)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
}
export function openExactStudySession(plans:Item[],sessions:Item[],id:string,version:number,planId:string):boolean{
 if(!currentPublishedStudySessions(plans,sessions).some(r=>r.id===id&&r.version===version&&r.planId===planId))return false;
 const target=document.querySelector<HTMLElement>('[data-testid="session-studyforge-'+id+'"]');
 if(!target||target.dataset.sessionVersion!==String(version))return false;
 target.scrollIntoView({behavior:'auto',block:'center'});target.focus({preventScroll:true});return true;
}
export default function StudyForgeSessionAgenda({plans,sessions,busy,canWrite,onOpen}:{plans:Item[];sessions:Item[];busy:boolean;canWrite:boolean;onOpen:(id:string,version:number,planId:string)=>boolean}){
 const [day,setDay]=useState(localDay),[filter,setFilter]=useState<Filter>('due'),[message,setMessage]=useState('');
 const rows=currentPublishedStudySessions(plans,sessions),group=(r:Entry):Filter=>r.completedAt?'completed':r.date===null?'undated':r.date<=day?'due':'upcoming';
 const matching=validDay(day)?rows.filter(r=>group(r)===filter):[],next=validDay(day)?rows.find(r=>group(r)==='due'):undefined;
 function open(row:Entry){setMessage(onOpen(row.id,row.version,row.planId)?'Opened the exact saved session. '+(canWrite?'Record completion only after you actually finish it.':'Review only; completion changes require edit access.'):'The exact session is no longer current. Refresh your study plans.');}
 return <article aria-label="Current study session agenda" style={{...panel,padding:0,overflow:'hidden',marginBottom:16}}>
  <header style={{background:'linear-gradient(100deg,#101328fa,#101328b8 70%,#10132870),url("/app-brand/studyforge-ai-hero.webp") center/cover #101328',padding:'clamp(16px,4vw,30px)',borderBottom:'1px solid #7d6cb3'}}>
   <div style={{display:'flex',alignItems:'center',gap:8,color:'#c4b5fd',fontWeight:850}}><CalendarDays size={22} aria-hidden="true"/> YOUR NEXT STUDY SESSION</div>
   <h3 style={{fontSize:'clamp(22px,4vw,32px)',margin:'10px 0'}}>{next?next.title:'Review your published study plan'}</h3>
   <p style={{margin:'0 0 12px',color:'#ddd6fe'}}>{next?next.planTitle+' | '+next.date+' | '+next.minutes+' planned minutes':'Only saved sessions in currently published plans appear here. Draft and archived plans remain in the full plan list.'}</p>
   {next&&<button type="button" style={{...button,background:'#b8a7f7',color:'#14122b'}} disabled={busy} onClick={()=>open(next)}><BookOpen size={18} aria-hidden="true"/> {canWrite?'Continue next due session':'Review next due session'} <ArrowRight size={16} aria-hidden="true"/></button>}
  </header>
  <div style={{padding:12,display:'grid',gap:12}}>
   <label>Review calendar date<input aria-label="Review calendar date" type="date" value={day} onChange={e=>{setDay(e.target.value);setMessage('');}} style={{...panel,display:'block',width:'100%',boxSizing:'border-box',minHeight:44}}/></label>
   <button type="button" style={button} onClick={()=>{setDay(localDay());setMessage('');}}>Use today's local calendar date</button>
   <div role="group" aria-label="Study session filters" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,132px),1fr))',gap:8}}>{(Object.keys(filters) as Filter[]).map(key=><button key={key} type="button" aria-pressed={key===filter} style={{...button,display:'grid',background:key===filter?'#51438c':'#242d4a'}} onClick={()=>{setFilter(key);setMessage('');}}><strong>{validDay(day)?rows.filter(r=>group(r)===key).length:0}</strong><span>{filters[key]}</span></button>)}</div>
   <p style={{margin:0,color:'#c7c9e4'}}>{matching.length} matching saved sessions; {matching.reduce((sum,r)=>sum+r.minutes,0)} planned minutes (not measured study time).</p>
   {!matching.length&&<p>No current published sessions match this view.</p>}
   {matching.slice(0,30).map(r=><section key={r.id} style={panel} aria-label={'Study session '+r.title}><div style={{display:'flex',alignItems:'center',gap:8,color:'#c4b5fd'}}>{r.completedAt?<CheckCircle2 size={20} aria-hidden="true"/>:<Clock3 size={20} aria-hidden="true"/>}<strong>{r.title}</strong></div><small>{r.planTitle} | {r.date??'Unscheduled'} | {r.minutes} planned min</small><p style={{margin:0}}>{r.focus}</p>{r.completedAt&&<small>Recorded completed {new Date(r.completedAt).toLocaleDateString()}</small>}<button type="button" disabled={busy} style={button} onClick={()=>open(r)}>Open exact saved session <ArrowRight size={16} aria-hidden="true"/></button></section>)}
   {matching.length>30&&<p>First 30 matching sessions shown. Open individual plans for the remaining sessions.</p>}
   {message&&<p role="status" style={{margin:0}}>{message}</p>}
  </div>
 </article>;
}
