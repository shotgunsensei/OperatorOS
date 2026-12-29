'use client';
import {useRef,useEffect,useState,type CSSProperties} from 'react';
import {ClipboardList,CalendarDays} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type Row={id:string;tenant_id:string;campaign_id:string;title:string;description:string|null;priority:string;status:string;due_at:string|null;version:number};
const box:CSSProperties={minWidth:0,boxSizing:'border-box',display:'grid',gap:9,padding:12,border:'1px solid #8979a8',borderRadius:10,background:'#171427',color:'#f5f3ff',overflowWrap:'anywhere'};
const button:CSSProperties={minHeight:44,maxWidth:'100%',padding:8,border:'1px solid #bea4ff',borderRadius:7,background:'#342750',color:'#fff',whiteSpace:'normal',cursor:'pointer'};
const field:CSSProperties={width:'100%',minWidth:0,boxSizing:'border-box',padding:8,minHeight:44,border:'1px solid #9589b0',background:'#0b0a13',color:'#fff',borderRadius:6};
const statuses=[['todo','To do'],['in_progress','In progress'],['blocked','Blocked'],['done','Done']];
const priorities=['low','medium','high','urgent'];
const localTime=(value:string|null)=>{if(!value)return '';const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);};
type Draft={title:string;description:string;priority:string;status:string;due:string};
const draftOf=(r:Row):Draft=>({title:r.title,description:r.description??'',priority:r.priority,status:r.status,due:localTime(r.due_at)});
export default function BrandForgeTaskWorkday({tenantId,campaignId,tasks,canWrite,disabled,onSaved}:{tenantId:string;campaignId:string;tasks:Row[];canWrite:boolean;disabled:boolean;onSaved:(r:Row)=>void}){
 const [row,setRow]=useState<Row|null>(null),[draft,setDraft]=useState<Draft|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(id:string,signal:AbortSignal,patch?:unknown){
  if(getActiveTenantId()!==tenantId)throw Error('Workspace changed');
  const r=await fetch('/api/modules/brandforgeos/campaigns/'+encodeURIComponent(campaignId)+'/tasks/'+encodeURIComponent(id),{method:patch?'PATCH':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(patch?{'Content-Type':'application/json'}:{})},...(patch?{body:JSON.stringify(patch)}:{})});
  if(!r.ok)throw Error('Task changed or unavailable');
  const result=await r.json() as Row;
  if(getActiveTenantId()!==tenantId||result.id!==id||result.tenant_id!==tenantId||result.campaign_id!==campaignId||!Number.isSafeInteger(result.version))throw Error('Task scope changed');
  return result;
 }
 function run(action:(signal:AbortSignal)=>Promise<void>){if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setNotice('');setError('');void action(c.signal).catch(()=>{if(!c.signal.aborted){setError('Could not confirm the current task. Reload its native record before any further change.');setUncertain(true);}}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});}
 function load(id:string){if(id!==row?.id){setRow(null);setDraft(null);}run(async signal=>{const current=await request(id,signal);if(!signal.aborted){setRow(current);setDraft(draftOf(current));setUncertain(false);onSaved(current);}});}
 function save(){if(!row||!draft||!canWrite||uncertain)return;const previous=row,values=draft;run(async signal=>{const input={expectedVersion:previous.version,title:values.title.trim(),description:values.description.trim(),priority:values.priority,status:values.status,dueAt:values.due===localTime(previous.due_at)?previous.due_at:values.due?new Date(values.due).toISOString():null};const saved=await request(previous.id,signal,input);if(saved.version!==previous.version+1)throw Error('Unexpected version');if(!signal.aborted){setRow(saved);setDraft(draftOf(saved));setNotice('Native campaign task updated. No external action was taken.');onSaved(saved);}});}
 const available=tasks.filter(t=>t.tenant_id===tenantId&&t.campaign_id===campaignId);
 return <section aria-label="Campaign task workday" style={box}><header style={{...box,background:'linear-gradient(110deg,#161025ed,#2b1b459e),url(/app-brand/brandforgeos-hero.webp) center/cover #25183d'}}><small>BRANDFORGE / PRODUCTION</small><h4 style={{margin:0,fontSize:20}}><ClipboardList size={18}/> Campaign task workday</h4><p style={{margin:0}}>Open the actual saved task, set the next production action, deadline and priority, then record its progress.</p></header>
 {statuses.map(([status,label])=>{const group=available.filter(t=>t.status===status);return group.length?<section key={status} aria-label={label} style={{display:'grid',gap:6,minWidth:0}}><strong>{label} ({group.length})</strong>{group.map(t=><button key={t.id} type="button" style={{...button,textAlign:'left',display:'grid',gap:5,borderColor:t.priority==='urgent'?'#ffb47a':'#9589b0'}} disabled={busy||disabled} onClick={()=>load(t.id)}><strong>{t.title}</strong><span>{t.priority.toUpperCase()} · {t.due_at?'Due '+new Date(t.due_at).toLocaleString():'No due date'}</span></button>)}</section>:null;})}
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 {row&&draft&&<form style={box} onSubmit={e=>{e.preventDefault();save();}}><small>Native task version {row.version}</small><label>Task title<input style={field} required maxLength={240} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})} disabled={!canWrite||busy||uncertain}/></label><label>Next action / production brief<textarea style={field} rows={4} maxLength={8000} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})} disabled={!canWrite||busy||uncertain}/></label><label>Priority<select aria-label="Priority" style={field} value={draft.priority} onChange={e=>setDraft({...draft,priority:e.target.value})} disabled={!canWrite||busy||uncertain}>{priorities.map(p=><option key={p}>{p}</option>)}</select></label><label>Status<select aria-label="Status" style={field} value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value})} disabled={!canWrite||busy||uncertain}>{statuses.map(([s,l])=><option key={s} value={s}>{l}</option>)}</select></label><label><CalendarDays size={15}/> Due date (local time)<input type="datetime-local" style={field} value={draft.due} onChange={e=>setDraft({...draft,due:e.target.value})} disabled={!canWrite||busy||uncertain}/></label><button type="submit" style={button} disabled={!canWrite||busy||disabled||uncertain}>Save native task</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>load(row.id)}>Reload current saved task</button></form>}
 </section>;
}
