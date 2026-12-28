'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {ChurchBlockerTarget} from './ChurchReadinessQueue';
const base='/api/modules/church-ops/industry-operations/blocker-work/mine';
const pane={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
type Pin=Omit<ChurchBlockerTarget,'tenantId'>;
type Choice=Pin&{taskId:string;taskVersion:number;digest:string};
type Task=Pin&{taskId:string;taskVersion:number;status:string;sourceCurrent:boolean;serviceTitle:string|null;blockerTitle:string|null;team:string|null;due:string|null;location:string|null;digest:string|null};
type Entry=Pin&{taskId:string;priorTaskVersion:number;taskVersion:number;receiptId:string;serviceTitle:string;blockerTitle:string;team:string;due:string};
type Receipt={id:string;requestId:string;actorId:string;recordedAt:string;entries:Entry[]};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const pos=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
const pinKey=(v:Pin)=>[v.serviceId,v.serviceVersion,v.blockerId,v.blockerVersion].join(':');
const taskKey=(v:Choice)=>[pinKey(v),v.taskId,v.taskVersion,v.digest].join(':');
function validTask(t:Task){return uuid(t.taskId)&&uuid(t.serviceId)&&uuid(t.blockerId)&&pos(t.taskVersion)&&pos(t.serviceVersion)&&pos(t.blockerVersion)&&['assigned','acknowledged','submitted'].includes(t.status)&&typeof t.sourceCurrent==='boolean'&&(t.digest===null||digest(t.digest));}
function validReceipt(r:Receipt,userId:string){return !!r&&uuid(r.id)&&uuid(r.requestId)&&r.actorId===userId&&Array.isArray(r.entries)&&r.entries.length>0&&r.entries.length<=12&&r.entries.every(e=>uuid(e.taskId)&&uuid(e.receiptId)&&uuid(e.serviceId)&&uuid(e.blockerId)&&e.taskVersion===e.priorTaskVersion+1);}
function matches(r:Receipt,cmd:{requestId:string;choices:Choice[]},userId:string){return validReceipt(r,userId)&&r.requestId===cmd.requestId&&r.entries.length===cmd.choices.length&&r.entries.every(e=>cmd.choices.some(c=>c.taskId===e.taskId&&c.taskVersion===e.priorTaskVersion&&pinKey(c)===pinKey(e)));}
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
export default function ChurchMyReadinessTasks({tenantId,disabled,reload,onOpen}:{tenantId:string;disabled:boolean;reload?:()=>void;onOpen:(target:ChurchBlockerTarget)=>void}){
 const {user,captureIdentity}=useAuth(),scope=tenantId+':'+(user?.id??''),latest=useRef(scope);latest.current=scope;
 const [data,setData]=useState<{scope:string;entries:Task[];truncated:boolean}|null>(null),[chosen,setChosen]=useState<Choice[]>([]),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{requestId:string;choices:Choice[]}|null>(null),[history,setHistory]=useState<{scope:string;receipts:Receipt[]}|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const inflight=useRef<AbortController|null>(null);
 const tasks=data?.scope===scope?data.entries:[],receipts=history?.scope===scope?history.receipts:[];
 function clean(){setChosen([]);setConfirmed(false);setNotice('');}
 useEffect(()=>{const wipe=()=>{inflight.current?.abort();inflight.current=null;setBusy(false);setData(null);setHistory(null);setChosen([]);setConfirmed(false);setNotice('');};wipe();setPending(null);const hide=()=>{if(document.visibilityState!=='visible')wipe();};window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);return()=>{inflight.current?.abort();window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(task:(api:<T>(suffix:string,body?:unknown)=>Promise<T>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||inflight.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const c=new AbortController(),identity=captureIdentity(user);inflight.current=c;setBusy(true);setNotice('');
  const current=()=>identity()&&latest.current===scope&&!c.signal.aborted&&navigator.onLine&&document.visibilityState==='visible'&&getActiveTenantId()===tenantId;
  async function api<T>(suffix:string,body?:unknown):Promise<T>{if(!current())throw Error('Organization or account changed.');const r=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error('The signed personal task response could not be verified.');const v=await r.json();if(!r.ok)throw new Refusal(r.status,typeof v.error==='string'?v.error:'Could not verify personal task action.');return v;}
  try{await task(api,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Personal task action could not be verified.');}finally{if(inflight.current===c){inflight.current=null;setBusy(false);}}
 }
 function load(){setData(null);clean();void run(async(api,current)=>{const v=await api<{tenantId:string;entries:Task[];truncated:boolean}>('');if(v.tenantId!==tenantId||!Array.isArray(v.entries)||v.entries.some(t=>!validTask(t)))throw Error('Personal task list could not be verified.');if(current())setData({scope,entries:v.entries,truncated:v.truncated});});}
 function save(receiptOnly=false){const cmd=pending??(confirmed&&chosen.length?{requestId:crypto.randomUUID(),choices:chosen}:null);if(!cmd||!user)return;const userId=user.id;setPending(cmd);void run(async(api,current)=>{let receipt:Receipt|undefined;
  try{if(!receiptOnly)receipt=(await api<{receipt:Receipt}>('/acknowledge',{...cmd,confirmed:true})).receipt;}catch(e){if(e instanceof Refusal&&e.status===409&&current()){setPending(null);setData(null);clean();setNotice(e.message);return;}}
  if(!receipt||!matches(receipt,cmd,userId))try{receipt=(await api<{receipt:Receipt}>('/receipt/'+cmd.requestId)).receipt;}catch{/* unconfirmed */}
  if(!receipt||!matches(receipt,cmd,userId)){if(current())setNotice('Original acknowledgement batch unconfirmed. Check its receipt before another action.');return;}
  if(current()){setPending(null);clean();setData(null);setHistory(prev=>({scope,receipts:[receipt!,...(prev?.scope===scope?prev.receipts:[]).filter(r=>r.id!==receipt!.id)]}));setNotice(`${receipt.entries.length} assigned tasks acknowledged. Work remains incomplete until separately submitted and reviewed.`);reload?.();}
 });}
 function reopen(){if(!user)return;const userId=user.id;void run(async(api,current)=>{const v=await api<{receipts:Receipt[];truncated:boolean}>('/history');if(!Array.isArray(v.receipts)||v.receipts.some(r=>!validReceipt(r,userId)))throw Error('Personal receipt history could not be verified.');if(current()){setHistory({scope,receipts:v.receipts});if(v.truncated)setNotice('Showing newest 20 personal acknowledgment batches.');if(pending&&v.receipts.some(r=>matches(r,pending,userId))){setPending(null);setData(null);clean();setNotice('Original acknowledgement receipt recovered.');reload?.();}}});}
 if(!user)return null;const blocked=disabled||busy,ready=chosen.length>0&&chosen.every(c=>tasks.some(t=>t.sourceCurrent&&t.status==='assigned'&&t.digest&&taskKey({...t,digest:t.digest})===taskKey(c)));
 return <details><summary>My readiness tasks</summary><section aria-label="My assigned readiness work" style={pane}><p>Only your currently assigned operational work is shown. Acknowledge selected tasks to take responsibility; no task is completed and no blocker is resolved. Open each exact task to submit completion separately.</p>
 {!pending&&<button type="button" style={button} disabled={blocked} onClick={load}>Load my exact readiness tasks</button>}
 {!pending&&data?.scope===scope&&<>{data.truncated&&<p>Showing up to 100 current task records. Review additional tasks separately.</p>}{!tasks.length&&<p>No active personal readiness tasks.</p>}
 {tasks.map(t=><article key={t.taskId} style={pane}>{!t.sourceCurrent?<p>Assigned task source changed. Ask the coordinator to review its exact assignment.</p>:<><strong>{t.blockerTitle} - {t.serviceTitle}</strong><p>{t.team||'Team not recorded'} - due {t.due||'not recorded'} - {t.location} - {t.status}</p>
 {t.status==='assigned'&&t.digest&&<label><input type="checkbox" checked={chosen.some(c=>c.taskId===t.taskId)} disabled={blocked||!chosen.some(c=>c.taskId===t.taskId)&&chosen.length>=12} onChange={e=>{setConfirmed(false);setChosen(prev=>e.target.checked?[...prev,{taskId:t.taskId,taskVersion:t.taskVersion,serviceId:t.serviceId,serviceVersion:t.serviceVersion,blockerId:t.blockerId,blockerVersion:t.blockerVersion,digest:t.digest!}]:prev.filter(c=>c.taskId!==t.taskId));}}/> Acknowledge {t.blockerTitle}</label>}
 <button type="button" style={button} disabled={blocked} onClick={()=>onOpen({tenantId,serviceId:t.serviceId,serviceVersion:t.serviceVersion,blockerId:t.blockerId,blockerVersion:t.blockerVersion})}>Open {t.blockerTitle}</button></>}</article>)}
 <label><input type="checkbox" checked={confirmed} disabled={blocked||!ready} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed {chosen.length} selected assigned tasks and acknowledge responsibility only.</label><button type="button" style={buttonStyles.primary} disabled={blocked||!confirmed||!ready} onClick={()=>save()}>Acknowledge selected readiness tasks</button></>}
 {pending&&<><p>Original acknowledgement batch awaits verification: {pending.requestId}</p><button type="button" style={button} disabled={blocked} onClick={()=>save(true)}>Check original acknowledgement receipt</button></>}
 <button type="button" style={button} disabled={blocked} onClick={reopen}>Open my saved acknowledgement batches</button>{notice&&<p role="status">{notice}</p>}
 {receipts.map(r=><article key={r.id} style={pane}><strong>Recorded acknowledgement {r.id}</strong>{r.entries.map(e=><p key={e.receiptId}>{e.blockerTitle} - {e.serviceTitle}, due {e.due||'not recorded'} - acknowledged at task revision {e.taskVersion}. Not a current completion report.</p>)}</article>)}
 </section></details>;
}
