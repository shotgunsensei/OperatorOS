'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {CalendarClock} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type Session={id:string;tenantId?:string;planId:string;title:string;focus:string;position:number;scheduledFor?:string|null;estimatedMinutes:number;completedAt?:string|null;completedByUserId?:string|null;activityCountedAt?:string|null;version:number};
type Entry={sessionId:string;expectedVersion:number;originalDate:string;nextDate:string};
type Draft={entry:Entry;original:Session};
const box:CSSProperties={display:'grid',gap:8,minWidth:0,maxWidth:'100%',overflowWrap:'anywhere',padding:12,border:'1px solid #8277b8',borderRadius:10,background:'#171426',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,width:'100%',whiteSpace:'normal',padding:8,border:'1px solid #b9a9f0',borderRadius:7,background:'#382c64',color:'#fff'};
const dateOf=(row:Session)=>row.scheduledFor?String(row.scheduledFor).slice(0,10):'';
function shiftDay(day:string,days:number){const d=new Date(day+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)return '';d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export default function StudyForgePlanReschedule({tenantId,setId,planId,sessions,disabled,onChanged}:{tenantId:string;setId:string;planId:string;sessions:Session[];disabled:boolean;onChanged:(rows:Session[])=>void}){
 const [selected,setSelected]=useState<Session[]>([]),[shift,setShift]=useState(7),[confirm,setConfirm]=useState(false),[pending,setPending]=useState<Draft[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const usable=sessions.filter(row=>!row.completedAt&&!row.activityCountedAt&&dateOf(row));
 const validShift=Number.isSafeInteger(shift)&&shift!==0&&Math.abs(shift)<=90;
 const stale=selected.some(row=>!usable.some(now=>now.id===row.id&&now.version===row.version&&dateOf(now)===dateOf(row)));
 const drafts=validShift?selected.map(row=>({original:row,entry:{sessionId:row.id,expectedVersion:row.version,originalDate:dateOf(row),nextDate:shiftDay(dateOf(row),shift)}})):[];
 const valid=drafts.length>=2&&!stale&&drafts.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.entry.nextDate));
 async function save(command:Draft[],verify:boolean){
  if(active.current||disabled)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNote('');if(!verify)setPending(command);
  try{
   if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
   const r=await fetch('/api/modules/studyforge-ai/study-sets/'+encodeURIComponent(setId)+'/plan-sessions/reschedule-batch'+(verify?'/verify':''),{method:verify?'POST':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({confirmed:true,entries:command.map(d=>d.entry)})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw Error('Unconfirmed');
   const data=await r.json() as {studySetId:string;sessions:Session[];verifiedCurrentDates:boolean};
   if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(data.studySetId!==setId||data.verifiedCurrentDates!==verify||!Array.isArray(data.sessions)||data.sessions.length!==command.length||command.some((d,i)=>{
    const s=data.sessions[i],original=d.original,e=d.entry;return s.id!==e.sessionId||s.tenantId!==tenantId||s.planId!==planId||s.version!==e.expectedVersion+1||dateOf(s)!==e.nextDate||s.completedAt||s.activityCountedAt||s.title!==original.title||s.focus!==original.focus||s.position!==original.position||s.estimatedMinutes!==original.estimatedMinutes;
   }))throw Error('Unconfirmed');
   setPending(null);setSelected([]);setConfirm(false);setNote(verify?'Exact current itinerary confirmed without another write.':'Selected remaining practice dates rescheduled together; learning history and study material remain unchanged.');onChanged(data.sessions);
  }catch{if(!c.signal.aborted)setError('The exact itinerary was not confirmed. Check original current dates or reload before another change.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 return <section style={box} aria-label="Replan scheduled practice"><h4><CalendarClock size={18}/> Move a disrupted study schedule</h4><p>Move only selected, dated, unperformed practice sessions by a common calendar-day offset. The original sequence, content, estimated minutes and activity history stay intact.</p>
 {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
 {pending?<><button type="button" style={button} disabled={disabled||busy} onClick={()=>void save(pending,true)}>Check exact current itinerary</button><button type="button" style={button} disabled={busy} onClick={()=>{setPending(null);setSelected([]);setConfirm(false);setNote('Previous action remains unconfirmed; review current native sessions.');}}>Discard unconfirmed selection</button></>:<>
 <label>Shift by calendar days (-90 to 90)<input type="number" min="-90" max="90" step="1" value={shift} disabled={busy||disabled} onChange={e=>{setShift(+e.target.value);setConfirm(false);}} style={{display:'block',width:'100%',minHeight:44}}/></label>
 <div style={box}>{usable.map(row=><label key={row.id}><input type="checkbox" disabled={disabled||busy||selected.length>=20&&!selected.some(s=>s.id===row.id)} checked={selected.some(s=>s.id===row.id)} onChange={()=>{setSelected(current=>current.some(s=>s.id===row.id)?current.filter(s=>s.id!==row.id):[...current,row]);setConfirm(false);}}/> {row.title} / {dateOf(row)}</label>)}</div>
 {stale&&<p role="alert">Selection changed. Clear the selection and review the current native steps.</p>}
 <p>{selected.length} of 20 selected.</p>{valid&&<ul>{drafts.map(d=><li key={d.entry.sessionId}>{d.original.title}: {d.entry.originalDate} → {d.entry.nextDate}</li>)}</ul>}
 <label><input type="checkbox" checked={confirm} disabled={!valid||busy||disabled} onChange={e=>setConfirm(e.target.checked)}/> Move all reviewed practice dates together.</label>
 <button type="button" style={button} disabled={!valid||!confirm||busy||disabled} onClick={()=>void save(drafts,false)}>Reschedule selected practice</button><button type="button" style={button} disabled={busy||disabled||!selected.length} onClick={()=>{setSelected([]);setConfirm(false);}}>Clear selected practice</button>
 </>}
 </section>;
}
