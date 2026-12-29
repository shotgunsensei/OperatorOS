'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Source={workId:string;unitId:string;workVersion:number;unitVersion:number;taskId:string;taskVersion:number};
type Work=Source&{title:string;unit:string;scheduledDate:string};
type Entry=Source&{requestId:string;resolution?:string};
type Receipt=Source&{id:string;requestId:string;action:string;taskStatus:string;nativeWorkVersion:number;nativeStatus:string};
function matches(r:Receipt,e:Entry,acknowledge:boolean){return r&&uuid(r.id)&&r.requestId===e.requestId&&r.workId===e.workId&&r.unitId===e.unitId&&r.unitVersion===e.unitVersion&&r.workVersion===e.workVersion&&r.taskId===e.taskId&&r.taskVersion===e.taskVersion+1&&r.action===(acknowledge?'acknowledge':'submit')&&r.taskStatus===(acknowledge?'acknowledged':'submitted')&&r.nativeStatus===(acknowledge?'scheduled':'awaiting_acceptance')&&r.nativeWorkVersion===e.workVersion+(acknowledge?0:1);}
export default function PropertyInternalMaintenanceStaffBatch({tenantId,disabled,onChanged,acknowledge=false}:{tenantId:string;disabled:boolean;onChanged:()=>void;acknowledge?:boolean}){
 const {user,captureIdentity}=useAuth();const active=useRef<AbortController|null>(null);
 const [ready,setReady]=useState<Work[]>([]),[loaded,setLoaded]=useState(false),[more,setMore]=useState(false),[selected,setSelected]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Entry[]|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setReady([]);setLoaded(false);setMore(false);setSelected({});setConfirmed(false);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{active.current?.abort();active.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||active.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';active.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Error();return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact current work or original submission could not be verified. Do not repeat work; check the retained receipts or refresh the agenda.');}finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 function load(){if(pending)return;setReady([]);setSelected({});setConfirmed(false);setLoaded(false);void run(async(api,current)=>{const r=await api(acknowledge?'/my-bound-work':'/my-ready-work');if(r.tenantId!==tenantId||typeof r.more!=='boolean'||!Array.isArray(r.ready)||r.ready.length>50||!r.ready.every((w:Work)=>uuid(w.workId)&&uuid(w.unitId)&&uuid(w.taskId)&&[w.workVersion,w.unitVersion,w.taskVersion].every(n=>Number.isInteger(n)&&n>0)&&[w.title,w.unit,w.scheduledDate].every(s=>typeof s==='string'))||new Set(r.ready.map((w:Work)=>w.workId)).size!==r.ready.length)throw Error();if(current()){setReady(r.ready);setMore(r.more);setLoaded(true);}});}
 const chosen=ready.filter(w=>Object.prototype.hasOwnProperty.call(selected,w.workId));
 const valid=chosen.length>=2&&chosen.length<=10&&(acknowledge||chosen.every(w=>selected[w.workId].trim().length>=8));
 function submit(write:boolean){
  const entries=write?chosen.map(({workId,unitId,unitVersion,workVersion,taskId,taskVersion})=>({workId,unitId,unitVersion,workVersion,taskId,taskVersion,requestId:crypto.randomUUID(),...(acknowledge?{}:{resolution:selected[workId].trim()})})):pending;
  if(!entries||write&&(!valid||!confirmed||pending))return;
  void run(async(api,current)=>{
   if(write){setPending(entries);try{await api(acknowledge?'/acknowledge-staff-batch':'/submit-staff-batch',acknowledge?{entries,reviewedScheduleConfirmed:true}:{entries,performedWorkConfirmed:true});}catch{/* read the exact ordinary action receipts; never resend */}}
   for(const e of entries){const {receipt}=await api('/'+e.workId+'/receipt/'+e.requestId);if(!matches(receipt,e,acknowledge))throw Error();}
   if(current()){setPending(null);setReady([]);setLoaded(false);setSelected({});setConfirmed(false);setMessage(acknowledge?'Acknowledged '+entries.length+' exact scheduled work assignments. No work is completed or accepted.':'Submitted '+entries.length+' exact performed work orders for independent manager acceptance. Work is not yet accepted.');onChanged();}
  });
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>{acknowledge?'Acknowledge my scheduled internal work together':'Submit my completed internal work together'}</summary><section aria-label={acknowledge?'Assigned staff acknowledgment group':'Assigned staff completion group'} style={pane}>
 <p>{acknowledge?'Review each exact scheduled assignment and acknowledge the work dates together. No completion or schedule change.':'Load your current acknowledged work assignments only. Enter actual separate completion notes; nothing is accepted or dispatched by this submission.'}</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={load}>{acknowledge?'Load my scheduled assignments':'Load my ready internal work'}</button>
 {loaded&&!ready.length&&<p>{acknowledge?'No current assignments awaiting acknowledgment.':'No current acknowledged assignments ready for submission.'}</p>}{more&&<p>Only the first 50 current assignments are shown.</p>}
 {ready.map(w=>{const checked=Object.prototype.hasOwnProperty.call(selected,w.workId);return <div style={pane} key={w.workId}><label><input type="checkbox" checked={checked} disabled={disabled||busy||!!pending||(!checked&&chosen.length>=10)} onChange={e=>{setConfirmed(false);setSelected(prior=>{const next={...prior};if(e.target.checked)next[w.workId]='';else delete next[w.workId];return next;});}}/> {acknowledge?'Acknowledge':'Include completed'} {w.title} ({w.unit})</label>{checked&&<><p>Scheduled {w.scheduledDate}; exact work version {w.workVersion}</p>{!acknowledge&&<label>Actual completion for {w.title}<textarea value={selected[w.workId]} minLength={8} maxLength={1500} rows={3} style={{width:'100%',boxSizing:'border-box'}} disabled={disabled||busy||!!pending} onChange={e=>{setConfirmed(false);setSelected(prior=>({...prior,[w.workId]:e.target.value}));}}/></label>}</>}</div>;})}
 {chosen.length>=2&&!pending&&<><label><input type="checkbox" checked={confirmed} disabled={!valid||busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> {acknowledge?'I reviewed each selected scheduled assignment and acknowledge its current work date.':'I performed each selected task and recorded its actual completion independently.'}</label><button type="button" style={button} disabled={!confirmed||!valid||busy||disabled} onClick={()=>submit(true)}>{acknowledge?'Acknowledge selected schedules':'Submit selected completed work for review'}</button></>}
 {pending&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>submit(false)}>{acknowledge?'Check original acknowledgment receipts':'Check original staff submission receipts'}</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
