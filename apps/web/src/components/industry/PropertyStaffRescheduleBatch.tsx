'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Source={workId:string;unitId:string;workVersion:number;unitVersion:number;taskId:string;taskVersion:number};

type Work=Source&{title:string;unit:string;property:string;ownerName:string;previousScheduledDate:string;dueDate:string};
type Entry=Source&{requestId:string;previousScheduledDate:string};
type Pending={entries:Entry[];newScheduledDate:string};
type Receipt=Source&{id:string;requestId:string;action:string;taskStatus:string;nativeWorkVersion:number;nativeStatus:string;previousScheduledDate:string;newScheduledDate:string};
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v);
export default function PropertyStaffRescheduleBatch({tenantId,disabled,onChanged}:{tenantId:string;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const active=useRef<AbortController|null>(null);
 const [ready,setReady]=useState<Work[]>([]),[loaded,setLoaded]=useState(false),[more,setMore]=useState(false),[chosen,setChosen]=useState<string[]>([]),[day,setDay]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setReady([]);setLoaded(false);setMore(false);setChosen([]);setDay('');setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{active.current?.abort();active.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||active.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact schedule or original receipt could not be verified. Refresh before another schedule change.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function load(){if(pending)return;setReady([]);setChosen([]);setConfirmed(false);setLoaded(false);void run(async(api,current)=>{const r=await api('/reschedulable-staff-work');if(r.tenantId!==tenantId||typeof r.more!=='boolean'||!Array.isArray(r.ready)||r.ready.length>50||!r.ready.every((w:Work)=>uuid(w.workId)&&uuid(w.unitId)&&uuid(w.taskId)&&[w.workVersion,w.unitVersion,w.taskVersion].every(n=>Number.isInteger(n)&&n>0)&&[w.title,w.unit,w.property,w.ownerName].every(s=>typeof s==='string')&&date(w.previousScheduledDate)&&date(w.dueDate))||new Set(r.ready.map((w:Work)=>w.workId)).size!==r.ready.length)throw Error();if(current()){setReady(r.ready);setMore(r.more);setLoaded(true);}});}
 const selected=ready.filter(w=>chosen.includes(w.workId));
 const valid=selected.length>=2&&selected.length<=10&&date(day)&&day>=new Date().toISOString().slice(0,10)&&selected.every(w=>w.previousScheduledDate!==day);
 function submit(write:boolean){
  const cmd=write?{entries:selected.map(({workId,unitId,unitVersion,workVersion,taskId,taskVersion,previousScheduledDate})=>({workId,unitId,unitVersion,workVersion,taskId,taskVersion,previousScheduledDate,requestId:crypto.randomUUID()})),newScheduledDate:day}:pending;
  if(!cmd||write&&(!valid||!confirmed||pending))return;
  void run(async(api,current)=>{
   if(write){setPending(cmd);try{await api('/reschedule-staff-batch',{...cmd,reviewedSchedulesConfirmed:true});}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setConfirmed(false);setReady([]);setChosen([]);setLoaded(false);}throw e;}}}
   for(const e of cmd.entries){const {receipt:r}=await api('/'+e.workId+'/receipt/'+e.requestId) as {receipt:Receipt};
    if(!r||!uuid(r.id)||r.requestId!==e.requestId||r.workId!==e.workId||r.unitId!==e.unitId||r.unitVersion!==e.unitVersion||r.workVersion!==e.workVersion||r.taskId!==e.taskId||r.taskVersion!==e.taskVersion+1||r.action!=='reschedule'||r.taskStatus!=='bound'||r.nativeStatus!=='scheduled'||r.nativeWorkVersion!==e.workVersion+1||r.previousScheduledDate!==e.previousScheduledDate||r.newScheduledDate!==cmd.newScheduledDate)throw Error();}
   if(current()){setPending(null);setReady([]);setLoaded(false);setChosen([]);setConfirmed(false);setDay('');setMessage('Rescheduled '+cmd.entries.length+' exact staff visits. Fresh acknowledgment required; existing deadlines and staff remain unchanged.');onChanged();}
  });
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Move scheduled internal staff visits together</summary><section aria-label="Internal staff schedule change group" style={pane}>
 <p>Review the current worker, date and deadline for each scheduled visit. Move selected visits to one new date, retaining staff and deadlines. Fresh acknowledgment required. No external notice.</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={load}>Load current staff visits</button>
 {loaded&&!ready.length&&<p>No current verified staff visits available.</p>}{more&&<p>Only the first 50 current assignments are shown.</p>}
 <fieldset disabled={disabled||busy||!!pending} style={pane}><label>New shared visit date<input type="date" min={new Date().toISOString().slice(0,10)} max="2099-12-31" value={day} onChange={e=>{setDay(e.target.value);setConfirmed(false);}} style={{width:'100%'}}/></label>
 {ready.map(w=><label key={w.workId}><input type="checkbox" checked={chosen.includes(w.workId)} disabled={!chosen.includes(w.workId)&&chosen.length>=10} onChange={e=>{setConfirmed(false);setChosen(prior=>e.target.checked?[...prior,w.workId]:prior.filter(id=>id!==w.workId));}}/> {w.title} · {w.property} / {w.unit} · {w.ownerName} · visit {w.previousScheduledDate} · deadline {w.dueDate}</label>)}
 {selected.length>=2&&<label><input type="checkbox" checked={confirmed} disabled={!valid} onChange={e=>setConfirmed(e.target.checked)}/> Move these {selected.length} reviewed visits to {day||'the new date'}, retaining staff and deadline; fresh acknowledgment required.</label>}</fieldset>
 {!pending&&<button type="button" style={button} disabled={!valid||!confirmed||busy||disabled} onClick={()=>submit(true)}>Move selected staff visits</button>}
 {pending&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>submit(false)}>Check original schedule receipts</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
