'use client';
import {useRef,useState,useEffect} from 'react';
import {CalendarClock} from 'lucide-react';
import {getActiveTenantId,type TradeFlowKitJob} from '@/lib/auth';
import TradeFlowKitDispatchDesk from './TradeFlowKitDispatchDesk';
type Row=TradeFlowKitJob&{customerName:string;assigneeName:string|null;assignedToUserId:string|null};
type Board={from:string;through:string;scheduled:Row[];unscheduled:Row[];scheduledTruncated:boolean;unscheduledTruncated:boolean};
const dateString=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
export function dispatchDayInterval(day:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
 const [year,month,date]=day.split('-').map(Number),start=new Date(year,month-1,date),end=new Date(year,month-1,date+1);
 if(!Number.isFinite(+start)||dateString(start)!==day)return null;return {from:start.toISOString(),through:end.toISOString()};
}
function conflict(a:Row,b:Row){if(a.id===b.id||!a.assignedToUserId||a.assignedToUserId!==b.assignedToUserId||!a.scheduledStart||!b.scheduledStart)return false;const startA=Date.parse(a.scheduledStart),startB=Date.parse(b.scheduledStart),endA=a.scheduledEnd?Date.parse(a.scheduledEnd):Infinity,endB=b.scheduledEnd?Date.parse(b.scheduledEnd):Infinity;return endA>startA&&endB>startB&&startA<endB&&startB<endA;}
const panel={display:'grid',gap:10,border:'1px solid var(--tfk-border,#8795a8)',borderRadius:10,padding:12,minWidth:0,overflowWrap:'anywhere' as const};
export default function TradeFlowKitDispatchDay({tenantKey,canWrite,routePrefix,onSaved}:{tenantKey:string;canWrite:boolean;routePrefix:string;onSaved:()=>void}){
 const [open,setOpen]=useState(false),[day,setDay]=useState(()=>dateString(new Date())),[board,setBoard]=useState<Board|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState<Row|null>(null);
 const mounted=useRef(true),sequence=useRef(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sequence.current++;};},[]);
 const active=()=>mounted.current&&getActiveTenantId()===tenantKey,zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 async function read(value:string){const interval=dispatchDayInterval(value);if(!active())return;if(!interval){sequence.current++;setBoard(null);setSelected(null);setBusy(false);setError('Choose a valid schedule day.');return;}const seq=++sequence.current;setBusy(true);setBoard(null);setSelected(null);setError('');
  try{const res=await fetch('/api/modules/tradeflowkit/dispatch-day?from='+encodeURIComponent(interval.from)+'&through='+encodeURIComponent(interval.through),{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey}}),r=await res.json();if(!active()||seq!==sequence.current)return;
   if(!res.ok||r.from!==interval.from||r.through!==interval.through||!Array.isArray(r.scheduled)||r.scheduled.length>100||!Array.isArray(r.unscheduled)||r.unscheduled.length>50||typeof r.scheduledTruncated!=='boolean'||typeof r.unscheduledTruncated!=='boolean')throw Error('Current day schedule could not be confirmed.');
   const rows=[...r.scheduled,...r.unscheduled] as Row[];
   if(new Set(rows.map(x=>x.id)).size!==rows.length||rows.some(x=>typeof x.id!=='string'||typeof x.customerId!=='string'||typeof x.title!=='string'||!Number.isSafeInteger(x.version)||!['quoted','scheduled','in_progress'].includes(x.status)))throw Error('Current day schedule contains conflicting job records.');
   setBoard(r);
  }catch(e){if(active()&&seq===sequence.current)setError(e instanceof Error?e.message:'Could not load current day schedule.');}finally{if(active()&&seq===sequence.current)setBusy(false);}
 }
 function navigate(offset:number){const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+offset);const next=dateString(d);setDay(next);void read(next);}
 function appointment(row:Row){return row.scheduledStart?new Date(row.scheduledStart).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+(row.scheduledEnd?' – '+new Date(row.scheduledEnd).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):' · end not recorded'):'No start recorded';}
 function choose(row:Row){if(!canWrite||busy||!active())return;setSelected(row);}
 function card(row:Row){const overlaps=board?.scheduled.some(b=>conflict(row,b));return <article key={row.id} style={panel}><strong>{row.number?'#'+row.number+' · ':''}{row.title}</strong><span>{row.customerName} · {row.status.replaceAll('_',' ')}</span><span>{appointment(row)} · {row.assigneeName??(row.assignedToUserId?'Assignee unavailable':'Unassigned')}</span>{row.scheduledStart&&(!row.scheduledEnd||Date.parse(row.scheduledEnd)<=Date.parse(row.scheduledStart))&&<small role="status">Incomplete appointment window; review before dispatch.</small>}{overlaps&&<small role="status">Recorded overlapping appointment for this assignee in the loaded day.</small>}<div style={{display:'flex',flexWrap:'wrap',gap:8}}><a href={routePrefix+'/jobs/'+encodeURIComponent(row.id)}>Open exact job</a>{canWrite&&<button type="button" disabled={busy} onClick={()=>choose(row)}>Review dispatch</button>}</div></article>;}
 return <section aria-label="Dispatch day board" style={panel}><button type="button" aria-expanded={open} onClick={()=>{setOpen(v=>!v);if(!open&&!board)void read(day);}}><CalendarClock size={16} aria-hidden="true"/> Dispatch schedule and unassigned work</button>{open&&<>
  <h3 style={{margin:0}}>Day schedule</h3><p>Review active appointments in this local workday ({zone}), including carry-in and open-ended windows. Dispatch uses existing exact assignment and overlap checks. No customer messages or payments.</p>
  <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" disabled={busy||!dispatchDayInterval(day)} onClick={()=>navigate(-1)}>Previous day</button><label>Schedule day<input type="date" value={day} disabled={busy} onChange={e=>{setDay(e.target.value);void read(e.target.value);}}/></label><button type="button" disabled={busy||!dispatchDayInterval(day)} onClick={()=>navigate(1)}>Next day</button><button type="button" disabled={busy||!dispatchDayInterval(day)} onClick={()=>void read(day)}>Refresh day</button></div>
  {busy&&<p role="status">Loading selected workday…</p>}{error&&<p role="alert">{error}</p>}
  {selected&&<section aria-label="Selected dispatch job" style={panel}><strong>{selected.title} · {selected.customerName}</strong><TradeFlowKitDispatchDesk key={selected.id+':'+selected.version} tenantKey={tenantKey} job={selected} canWrite={canWrite} pending={busy} onSaved={()=>{void read(day);onSaved();}}/><button type="button" onClick={()=>setSelected(null)}>Close selected dispatch</button></section>}
  {board&&<><section aria-label="Scheduled day appointments" style={panel}><h4>Scheduled appointments ({board.scheduled.length}{board.scheduledTruncated?'+':''})</h4>{board.scheduledTruncated&&<p role="status">More appointments may exist; this is a bounded view, not confirmation that all conflicts are visible.</p>}{!board.scheduled.length&&<p>No active recorded appointments in this day.</p>}{board.scheduled.map(card)}</section>
  <section aria-label="Open unscheduled jobs" style={panel}><h4>Open jobs without a start ({board.unscheduled.length}{board.unscheduledTruncated?'+':''})</h4><p>This backlog is across current open jobs, not limited to the selected day.</p>{board.unscheduledTruncated&&<p role="status">Showing at most 50 current unscheduled jobs.</p>}{!board.unscheduled.length&&<p>No matching unscheduled open jobs.</p>}{board.unscheduled.map(card)}</section></>}
 </>}</section>;
}
