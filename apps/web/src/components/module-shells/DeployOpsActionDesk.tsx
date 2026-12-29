'use client';
import {useState} from 'react';
import {cardStyle,semantic,space} from '@/lib/design-tokens';
import {CheckCircle2,Clock,Flag,AlertTriangle} from 'lucide-react';
type Row=Record<string,any>;
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const btn={padding:'9px 12px',minHeight:40,border:'1px solid '+semantic.border,borderRadius:8,background:semantic.bg,color:semantic.text,cursor:'pointer'};
export default function DeployOpsActionDesk({launch,tasks,canWrite,busy,onAction,onLocate}:{launch:Row;tasks:Row[];canWrite:boolean;busy:boolean;onAction:(task:Row,status:string)=>Promise<boolean>;onLocate:(taskId:string)=>void}){
 const [pin,setPin]=useState<{id:string;version:number;status:string}|null>(null),[next,setNext]=useState(''),[reviewed,setReviewed]=useState(false),[notice,setNotice]=useState('');
 const rows=tasks.filter(t=>t.launchId===launch.id&&typeof t.id==='string'&&Number.isSafeInteger(t.version)&&['pending','in_progress','blocked','complete'].includes(t.status));
 const dep=(t:Row)=>t.dependsOnTaskId?rows.find(x=>x.id===t.dependsOnTaskId):null;
 const ready=(t:Row)=>!t.dependsOnTaskId||dep(t)?.status==='complete';
 const open=rows.filter(t=>t.status!=='complete').sort((a,b)=>Number(b.required===true)-Number(a.required===true)||Number(ready(b))-Number(ready(a))||String(a.dueDate??'9999').localeCompare(String(b.dueDate??'9999'))||String(a.id).localeCompare(String(b.id)));
 const task=pin?rows.find(t=>t.id===pin.id&&t.version===pin.version&&t.status===pin.status):null;
 const eligible=task&&['in_progress','blocked','complete'].includes(next)&&task.status!==next&&(next!=='complete'||ready(task));
 const editable=canWrite&&!busy&&!['launched','archived'].includes(launch.status);
 async function act(){if(!editable||!task||!eligible||!reviewed)return;const ok=await onAction(task,next);if(ok){setPin(null);setReviewed(false);setNext('');setNotice('Exact task status confirmed in the current launch.');}else{setNotice('Task outcome was not confirmed. Refresh the work before retrying.');setReviewed(false);}}
 return <details style={panel}><summary>Campaign workday · {open.filter(t=>t.required===true).length} required tasks open</summary><div style={{display:'grid',gap:space.sm,minWidth:0}}><p>Review actual launch work in priority order. Complete only work actually performed, and keep blocked tasks visible; no launch or publication happens from this desk.</p>
 {open.length===0&&<p>No matching open native tasks.</p>}
 {open.slice(0,25).map(t=><article key={t.id} style={panel}><strong style={{display:'flex',alignItems:'center',gap:8}}>{t.status==='blocked'?<AlertTriangle size={16}/>:t.required?<Flag size={16}/>:<Clock size={16}/>} {t.title}</strong><small>{t.required?'Required':'Optional'} · {t.status.replaceAll('_',' ')}{t.dueDate?' · due '+String(t.dueDate).slice(0,10):''}</small>{!ready(t)&&<small>Waiting for {dep(t)?.title??'required dependency not present'}.</small>}
 <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" style={btn} onClick={()=>onLocate(t.id)}>Locate exact checklist task</button>{editable&&<button type="button" style={btn} onClick={()=>{setPin({id:t.id,version:t.version,status:t.status});setNext('');setReviewed(false);setNotice('');}}>Review action for {t.title}</button>}</div></article>)}
 {open.length>25&&<small>Showing first 25 current open tasks. Full launch plan remains below.</small>}
 {pin&&!task&&<p role="alert">Original task changed. Select the current task again.</p>}
 {task&&<section style={panel} aria-label="Selected launch task action"><strong>{task.title}</strong><span>{task.description??'Review the exact existing native checklist item.'}</span><label>Actual task outcome<select disabled={!editable} value={next} onChange={e=>{setNext(e.target.value);setReviewed(false);}}><option value="">Select outcome</option><option value="in_progress" disabled={task.status==='in_progress'}>Work started</option><option value="blocked" disabled={task.status==='blocked'}>Blocked, needs attention</option><option value="complete" disabled={!ready(task)}>Work completed and reviewed</option></select></label><label><input type="checkbox" checked={reviewed} disabled={!editable||!eligible} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the actual current task and selected the truthful outcome.</label><button type="button" style={btn} disabled={!editable||!eligible||!reviewed} onClick={()=>void act()}><CheckCircle2 size={16}/> Save reviewed task outcome</button></section>}
 {notice&&<p role="status">{notice}</p>}</div></details>;
}
