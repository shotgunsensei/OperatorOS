'use client';
import {useRef,useState} from 'react';
import {cardStyle,semantic,space} from '@/lib/design-tokens';
import {CheckCircle2,Clock,Flag,AlertTriangle} from 'lucide-react';
type Row=Record<string,any>;
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const btn={padding:'10px 14px',minHeight:44,border:'1px solid '+semantic.border,borderRadius:8,background:semantic.bg,color:semantic.text,cursor:'pointer',fontWeight:650};
const primary={...btn,background:'#173b2c',border:'1px solid #579b75',color:'#d7fbe1'};
const statusTone=(status:string)=>status==='blocked'?'#fbbf24':status==='in_progress'?'#8ed3bf':semantic.textMuted;
export default function DeployOpsActionDesk({launch,tasks,canWrite,busy,onAction,onLocate}:{launch:Row;tasks:Row[];canWrite:boolean;busy:boolean;onAction:(task:Row,status:string)=>Promise<boolean>;onLocate:(taskId:string)=>void}){
 const [pin,setPin]=useState<{id:string;version:number;status:string}|null>(null),[next,setNext]=useState(''),[reviewed,setReviewed]=useState(false),[notice,setNotice]=useState('');
 const outcomeRef=useRef<HTMLElement>(null);
 const rows=tasks.filter(t=>t.launchId===launch.id&&typeof t.id==='string'&&Number.isSafeInteger(t.version)&&['pending','in_progress','blocked','complete'].includes(t.status));
 const dep=(t:Row)=>t.dependsOnTaskId?rows.find(x=>x.id===t.dependsOnTaskId):null;
 const ready=(t:Row)=>!t.dependsOnTaskId||dep(t)?.status==='complete';
 const open=rows.filter(t=>t.status!=='complete').sort((a,b)=>Number(b.required===true)-Number(a.required===true)||Number(ready(b))-Number(ready(a))||String(a.dueDate??'9999').localeCompare(String(b.dueDate??'9999'))||String(a.id).localeCompare(String(b.id)));
 const task=pin?rows.find(t=>t.id===pin.id&&t.version===pin.version&&t.status===pin.status):null;
 const eligible=task&&['in_progress','blocked','complete'].includes(next)&&task.status!==next&&(next!=='complete'||ready(task));
 const editable=canWrite&&!busy&&!['launched','archived'].includes(launch.status);
 async function act(){if(!editable||!task||!eligible||!reviewed)return;const ok=await onAction(task,next);if(ok){setPin(null);setReviewed(false);setNext('');setNotice('Exact task status confirmed in the current launch.');}else{setNotice('Task outcome was not confirmed. Refresh the work before retrying.');setReviewed(false);}}
 const actionable=open.filter(t=>ready(t)&&t.status!=='blocked').length;
 const blocked=open.filter(t=>t.status==='blocked'||!ready(t)).length;
 return <details style={{...panel,borderColor:'#406b55',marginBottom:space.md}}><summary style={{padding:'12px 2px',cursor:'pointer',fontWeight:750}}>Campaign workday · {open.filter(t=>t.required===true).length} required tasks open</summary><div style={{display:'grid',gap:space.md,minWidth:0}}><p style={{margin:0,color:semantic.textMuted}}>Review actual launch work in priority order. Complete only work actually performed, and keep blocked tasks visible; no launch or publication happens from this desk.</p>
 <div aria-label="Current campaign task status" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,120px),1fr))',gap:8}}>{[["Ready to work",actionable,'#8ed3bf'],["Blocked or waiting",blocked,'#fbbf24'],["Completed",rows.filter(t=>t.status==='complete').length,'#a8f58d']].map(([label,value,color])=><div key={label} style={{...panel,background:semantic.bg}}><strong style={{fontSize:24,color:String(color)}}>{value}</strong><small>{label}</small></div>)}</div>
 {notice&&<p role="status" style={{...panel,borderColor:'#579b75'}}>{notice}</p>}
 {pin&&!task&&<p role="alert">Original task changed. Select the current task again.</p>}
 {task&&<section ref={outcomeRef} tabIndex={-1} style={{...panel,borderColor:'#579b75',background:'#101f19'}} aria-label="Selected launch task action"><small style={{color:'#8ed3bf',fontWeight:700}}>REVIEW EXACT TASK</small><strong>{task.title}</strong><span>{task.description??'Review the exact existing native checklist item.'}</span><small style={{color:statusTone(task.status)}}>Current status: {task.status.replaceAll('_',' ')}</small><label style={{display:'grid',gap:6}}>Actual task outcome<select style={{...btn,width:'100%'}} disabled={!editable} value={next} onChange={e=>{setNext(e.target.value);setReviewed(false);}}><option value="">Select outcome</option><option value="in_progress" disabled={task.status==='in_progress'}>Work started</option><option value="blocked" disabled={task.status==='blocked'}>Blocked, needs attention</option><option value="complete" disabled={!ready(task)}>Work completed and reviewed</option></select></label><label style={{display:'flex',alignItems:'center',gap:10,minHeight:44}}><input type="checkbox" checked={reviewed} disabled={!editable||!eligible} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the actual current task and selected the truthful outcome.</label><button type="button" style={{...primary,opacity:!editable||!eligible||!reviewed?0.6:1}} disabled={!editable||!eligible||!reviewed} onClick={()=>void act()}><CheckCircle2 size={16}/> Save reviewed task outcome</button></section>}
 {open.length===0&&<p>No matching open native tasks.</p>}
 {open.slice(0,25).map(t=><article key={t.id} style={{...panel,borderLeft:'3px solid '+(t.status==='blocked'||!ready(t)?'#fbbf24':t.required?'#8ed3bf':semantic.border)}}><strong style={{display:'flex',alignItems:'center',gap:8}}>{t.status==='blocked'?<AlertTriangle size={16}/>:t.required?<Flag size={16}/>:<Clock size={16}/>} {t.title}</strong><small style={{color:statusTone(t.status)}}>{t.required?'Required':'Optional'} · {t.status.replaceAll('_',' ')}{t.dueDate?' · due '+String(t.dueDate).slice(0,10):''}</small>{!ready(t)&&<small>Waiting for {dep(t)?.title??'required dependency not present'}.</small>}
 <div style={{display:'flex',flexWrap:'wrap',gap:8}}>{editable&&<button type="button" style={primary} onClick={()=>{setPin({id:t.id,version:t.version,status:t.status});setNext('');setReviewed(false);setNotice('');requestAnimationFrame(()=>{outcomeRef.current?.focus();outcomeRef.current?.scrollIntoView({block:'center'});});}}>Review action for {t.title}</button>}<button type="button" style={btn} onClick={()=>onLocate(t.id)}>Locate exact checklist task</button></div></article>)}
 {open.length>25&&<small>Showing first 25 current open tasks. Full launch plan remains below.</small>}
 </div></details>;
}
