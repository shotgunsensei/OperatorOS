'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket,type PulseDeskServiceTicketDetail} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
type WorkType='remote'|'onsite'|'vendor'|'administrative';
const workTypes:WorkType[]=['remote','onsite','vendor','administrative'];
type Command={key:string;minutes:number;workType:WorkType;description:string|null;expectedVersion:number};
type Entry={id:string;tenantId:string;ticketId:string;userId:string;idempotencyKey:string;minutes:number;workType:WorkType;description:string|null;createdAt:string};
export function PulseDeskWorkTime({tenantKey,ticket,entries,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;entries:PulseDeskServiceTicketDetail['timeEntries'];busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[minutes,setMinutes]=useState(''),[workType,setWorkType]=useState<WorkType>('remote'),[description,setDescription]=useState(''),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[started,setStarted]=useState<number|null>(null),[elapsed,setElapsed]=useState(0),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setMinutes('');setDescription('');setConfirmed(false);setRunning(false);setStarted(null);setElapsed(0);setAttempt(null);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 useEffect(()=>{if(started===null)return;const update=()=>setElapsed(Math.max(0,Math.floor((performance.now()-started)/1000)));update();const handle=window.setInterval(update,1000);return()=>window.clearInterval(handle);},[started]);
 const validMinutes=Number.isInteger(Number(minutes))&&Number(minutes)>=1&&Number(minutes)<=1440;
 const normalized=description.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n')||null;
 async function save(recover=false){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||recover&&!attempt||!recover&&(!!attempt||started!==null||!validMinutes||!confirmed))return;
  const command=recover?attempt!:{key:'pulsedesk:time:'+crypto.randomUUID(),minutes:Number(minutes),workType,description:normalized,expectedVersion:ticket.version};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setAttempt(command);setRunning(true);setNotice('');setConfirmed(false);
  const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/time-entries';
  try{
   if(!recover)try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json','Idempotency-Key':command.key},body:JSON.stringify({minutes:command.minutes,workType:command.workType,description:command.description,expectedVersion:command.expectedVersion,phiAcknowledged:true})});}catch{/* Exact readback only, never automatic second POST. */}
   if(!live())return;
   const res=await fetch(path+'/by-key?'+new URLSearchParams({key:command.key}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
   const out=await res.json() as {tenantId:string;ticketId:string;timeEntry:Entry},e=out.timeEntry;
   if(out.tenantId!==tenantKey||out.ticketId!==ticket.id||!e||e.tenantId!==tenantKey||e.ticketId!==ticket.id||e.userId!==user.id||e.idempotencyKey!==command.key||typeof e.id!=='string'||e.minutes!==command.minutes||e.workType!==command.workType||e.description!==command.description||!Number.isFinite(Date.parse(e.createdAt)))throw Error();
   if(live()){setAttempt(null);setMinutes('');setDescription('');setNotice('Exact actual work time recorded. No billing or message created.');onSaved();}
  }catch{if(live())setNotice('Time entry not confirmed. Recheck this exact saved entry; do not submit a new timer or duplicate time.');}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 const rows=Array.isArray(entries)?entries.filter(e=>typeof e.id==='string'&&Number.isInteger(e.minutes)&&e.minutes>0&&workTypes.includes(e.workType as WorkType)&&Number.isFinite(Date.parse(e.createdAt))):[];
 if(!user||getActiveTenantId()!==tenantKey||ticket.archivedAt)return null;
 const lock=busy||running||!!attempt;
 return <section className="pds-card pds-form" aria-label="Actual internal ticket work time"><h4>Actual internal work time</h4><p>Record time actually worked on this ticket. The timer is a local draft aid only; confirm actual minutes. No billing, payroll, or requester message is generated.</p>
 {started!==null?<><strong>Elapsed {Math.floor(elapsed/60)}m {elapsed%60}s (not saved)</strong><button type="button" className="pds-secondary" disabled={lock} onClick={()=>{const total=Math.floor(Math.max(0,performance.now()-started)/60000);setMinutes(total?String(Math.min(1440,total)):'');setStarted(null);setConfirmed(false);}}>Stop timer and review minutes</button></>:<button type="button" className="pds-secondary" disabled={lock} onClick={()=>{setStarted(performance.now());setElapsed(0);setConfirmed(false);}}>Start local work timer</button>}
 <div className="pds-inline" role="group" aria-label="Quick actual minutes">{[5,15,30,60].map(n=><button key={n} type="button" className="pds-secondary" disabled={lock||started!==null} onClick={()=>{setMinutes(String(n));setConfirmed(false);}}>{n} min</button>)}</div>
 <label>Actual minutes worked<input aria-label="Actual minutes worked" type="number" min={1} max={1440} value={minutes} disabled={lock||started!==null} onChange={e=>{setMinutes(e.target.value);setConfirmed(false);}}/></label>
 <label>Actual work type<select aria-label="Actual work type" value={workType} disabled={lock} onChange={e=>{setWorkType(e.target.value as WorkType);setConfirmed(false);}}>{workTypes.map(t=><option key={t}>{t}</option>)}</select></label>
 <label>Operational work summary (optional)<textarea aria-label="Actual operational work summary" maxLength={2000} value={description} disabled={lock} onChange={e=>{setDescription(e.target.value);setConfirmed(false);}}/></label>
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={lock||started!==null||!validMinutes} onChange={e=>setConfirmed(e.target.checked)}/> I confirm these are actual minutes worked, with no clinical or patient information.</label>
 <button type="button" disabled={lock||started!==null||!validMinutes||!confirmed} onClick={()=>void save()}>Record actual work minutes</button>
 {attempt&&<button className="pds-secondary" type="button" disabled={busy||running} onClick={()=>void save(true)}>Recheck exact time entry</button>}{notice&&<p role="status">{notice}</p>}
 <section aria-label="Recorded internal work history"><h4>{rows.reduce((sum,e)=>sum+e.minutes,0)} recorded minutes across {rows.length} entries</h4>
 {rows.slice(-12).reverse().map(e=><div className="pds-row" key={e.id}><strong>{e.minutes} min | {e.workType}</strong><small>{e.userId===user.id?'Your entry':'Team entry'} | {new Date(e.createdAt).toLocaleString()}</small>{e.description&&<p>{e.description}</p>}</div>)}{rows.length>12&&<small>Latest 12 entries displayed; total uses loaded native entries.</small>}</section>
 </section>;
}
