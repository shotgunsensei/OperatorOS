'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const states={work_started:'Work started',parts_needed:'Parts needed',site_access_blocked:'Site access blocked',verification_pending:'Verification pending'} as const;
type Source={workId:string;unitId:string;unitVersion:number;workVersion:number;taskId:string;taskVersion:number};
type Work=Source&{title:string;property:string;unit:string;ownerName:string;scheduledDate:string;checkpoint:{receiptId:string;state:keyof typeof states;note:string;recordedAt:string}};
type Command=Omit<Source,'workId'>&{action:'direction';requestId:string;confirmed:true;checkpointReceiptId:string;directionNote:string};
type Pending={workId:string;command:Command};
export default function PropertyStaffCheckpointDesk({tenantId,disabled,onChanged}:{tenantId:string;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const active=useRef<AbortController|null>(null);
 const [ready,setReady]=useState<Work[]>([]),[loaded,setLoaded]=useState(false),[more,setMore]=useState(false),[selected,setSelected]=useState<string|null>(null),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setReady([]);setLoaded(false);setMore(false);setSelected(null);setNote('');setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{active.current?.abort();active.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||active.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact current checkpoint or original response is unavailable. Refresh before making another response.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 async function read(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean){
  const r=await api('/staff-checkpoints-awaiting-response');
  if(r.tenantId!==tenantId||typeof r.more!=='boolean'||!Array.isArray(r.ready)||r.ready.length>50||!r.ready.every((w:Work)=>uuid(w.workId)&&uuid(w.unitId)&&uuid(w.taskId)&&[w.workVersion,w.unitVersion,w.taskVersion].every(n=>Number.isInteger(n)&&n>0)&&[w.title,w.unit,w.property,w.ownerName,w.scheduledDate].every(s=>typeof s==='string')&&w.checkpoint&&uuid(w.checkpoint.receiptId)&&Object.prototype.hasOwnProperty.call(states,w.checkpoint.state)&&typeof w.checkpoint.note==='string'&&Number.isFinite(Date.parse(w.checkpoint.recordedAt)))||new Set(r.ready.map((w:Work)=>w.workId)).size!==r.ready.length)throw Error();
  if(current()){setReady(r.ready);setMore(r.more);setLoaded(true);}
 }
 const work=ready.find(w=>w.workId===selected);
 function submit(write:boolean){
  const cmd:Pending|null=write&&work?{workId:work.workId,command:{unitId:work.unitId,unitVersion:work.unitVersion,workVersion:work.workVersion,taskId:work.taskId,taskVersion:work.taskVersion,action:'direction',requestId:crypto.randomUUID(),confirmed:true,checkpointReceiptId:work.checkpoint.receiptId,directionNote:note.trim()}}:pending;
  if(!cmd||write&&(!confirmed||note.trim().length<8||pending))return;
  void run(async(api,current)=>{
   if(write){setPending(cmd);try{await api('/'+cmd.workId,cmd.command);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setReady([]);setLoaded(false);setSelected(null);setConfirmed(false);}throw e;}}}
   const {receipt:r}=await api('/'+cmd.workId+'/receipt/'+cmd.command.requestId);
   const e=cmd.command;if(!r||!uuid(r.id)||r.requestId!==e.requestId||r.workId!==cmd.workId||r.unitId!==e.unitId||r.unitVersion!==e.unitVersion||r.workVersion!==e.workVersion||r.taskId!==e.taskId||r.taskVersion!==e.taskVersion+1||r.action!=='direction'||r.taskStatus!=='acknowledged'||r.nativeStatus!=='scheduled'||r.nativeWorkVersion!==e.workVersion||r.checkpointReceiptId!==e.checkpointReceiptId||r.directionNote!==e.directionNote)throw Error();
   if(current()){setPending(null);setReady(prior=>prior.filter(w=>w.workId!==cmd.workId));setSelected(null);setNote('');setConfirmed(false);setMessage('Exact internal response recorded for assigned staff. No schedule change or external notice.');onChanged();}
  });
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Respond to staff work checkpoints</summary><section aria-label="Staff checkpoint response workdesk" style={pane}>
 <p>Review actual unanswered employee observations on current scheduled work and enter the operational next step in place. No external notice or purchase.</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>{setReady([]);setLoaded(false);setSelected(null);setNote('');setConfirmed(false);void run(read);}}>Load unanswered staff checkpoints</button>
 {loaded&&!ready.length&&<p>No current unanswered staff checkpoints found.</p>}{more&&<p>Only the first 50 matching work assignments are shown.</p>}
 {ready.map(w=><article style={{...pane,border:'1px solid currentColor',padding:8,borderRadius:6}} key={w.workId}><strong>{w.title} · {w.property} / {w.unit}</strong><span>{w.ownerName} · {w.scheduledDate}</span><p>{states[w.checkpoint.state]} · {w.checkpoint.note}</p>
 <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>{setSelected(w.workId);setNote('');setConfirmed(false);}}>Respond to {w.title}</button>
 {selected===w.workId&&<><label>Operational response<textarea value={note} rows={3} maxLength={600} disabled={busy||!!pending} onChange={e=>{setNote(e.target.value);setConfirmed(false);}} style={{width:'100%',boxSizing:'border-box'}}/></label>
 {!pending&&<><label><input type="checkbox" checked={confirmed} disabled={note.trim().length<8||busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact employee observation and confirm this internal next step.</label>
 <button type="button" style={button} disabled={disabled||busy||!confirmed||note.trim().length<8} onClick={()=>submit(true)}>Record response to current checkpoint</button></>}</>}
 </article>)}
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>submit(false)}>Check original checkpoint response receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
