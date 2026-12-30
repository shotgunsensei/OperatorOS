'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

type Fact={id:string;version:number;title:string;quantity:number;unit:string;assignedTo:string;handoff:string};
type Marker={actor:string;stopVersion:number;requestId:string;tasks:Fact[]};
type Receipt={id:string;tenantId:string;serviceId:string;serviceVersion:number;requestId:string;actorId:string;recordedAt:string;tasks:(Fact&{status:'ready'})[]};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const valid=(v:Fact)=>!!v&&uuid(v.id)&&Number.isSafeInteger(v.version)&&v.version>=1&&v.version<2147483647&&typeof v.title==='string'&&v.title.length>=2&&v.title.length<=160&&Number.isSafeInteger(v.quantity)&&v.quantity>=1&&v.quantity<=1000000&&typeof v.unit==='string'&&v.unit.length>0&&v.unit.length<=32&&typeof v.assignedTo==='string'&&v.assignedTo.length>0&&v.assignedTo.length<=100&&typeof v.handoff==='string'&&v.handoff.length<=700;
const fact=(r:IndustryRecord):Fact=>({id:r.id,version:r.version,title:r.title,quantity:Number(r.data.quantity),unit:String(r.data.unit??''),assignedTo:String(r.data.assignedTo??''),handoff:String(r.data.handoff??'')});
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal' as const};
export default function FoodTruckStopPrepReadyBatch({stop,rows,disabled,onSaved}:{stop:IndustryRecord;rows:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),actor=user?.id,tenant=stop.tenantId,stopId=stop.id;
 const key='operatoros-food-stop-ready-batch:'+JSON.stringify([tenant,stopId]),path='/api/modules/food-truck-ops/industry-operations/prep-item-batch/'+encodeURIComponent(stopId)+'/ready';
 const [choices,setChoices]=useState<Fact[]>([]),[confirmed,setConfirmed]=useState(false),[marker,setMarker]=useState<Marker|null>(null),[loaded,setLoaded]=useState(false),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null);
 const active=useRef<AbortController|null>(null);
 function readMarker(){
  const raw=sessionStorage.getItem(key);if(raw===null)return null;
  const m=JSON.parse(raw) as Marker;
  if(!m||m.actor!==actor||!uuid(m.requestId)||!Number.isSafeInteger(m.stopVersion)||m.stopVersion<1||!Array.isArray(m.tasks)||m.tasks.length<2||m.tasks.length>12||!m.tasks.every(valid)||new Set(m.tasks.map(t=>t.id)).size!==m.tasks.length)throw Error('Saved task batch belongs to another operator or is unreadable.');
  return m;
 }
 useEffect(()=>{setLoaded(false);setMarker(null);setChoices([]);setConfirmed(false);setBlocked(false);setNotice('');setReceipt(null);
  try{setMarker(readMarker());}catch{setBlocked(true);}finally{setLoaded(true);}return()=>{active.current?.abort();active.current=null;};},[key,actor,stop.version]);
 const pending=rows.filter(r=>r.tenantId===tenant&&r.kind==='prep_item'&&r.data.eventId===stopId&&r.status==='pending').map(fact).filter(valid);
 const stale=choices.some(c=>!pending.some(p=>JSON.stringify(p)===JSON.stringify(c)));
 const locked=disabled||busy||blocked||!loaded||!actor;
 async function execute(m:Marker,readOnly:boolean){
  if(locked||active.current||!user||getActiveTenantId()!==tenant||!navigator.onLine)return;
  const ctrl=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!ctrl.signal.aborted&&getActiveTenantId()===tenant;
  active.current=ctrl;setBusy(true);setNotice('');
  try{
   if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('The exact saved prep batch could not be verified.');
   const response=await fetch(path+(readOnly?'/receipts/'+encodeURIComponent(m.requestId):''),{method:readOnly?'GET':'POST',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctrl.signal,
    headers:{'X-Tenant-Id':tenant,...(readOnly?{}:{'Content-Type':'application/json'})},...(readOnly?{}:{body:JSON.stringify({requestId:m.requestId,serviceVersion:m.stopVersion,expectedActorId:m.actor,confirmedPhysicalReady:true,tasks:m.tasks.map(t=>({id:t.id,version:t.version}))})})});
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error('Original prep completion not confirmed. Keep the exact reference and reconcile before another batch.');
   const r=await response.json() as Receipt;
   if(!current()||!uuid(r.id)||r.tenantId!==tenant||r.serviceId!==stopId||r.serviceVersion!==m.stopVersion||r.actorId!==m.actor||r.requestId!==m.requestId||!Number.isFinite(Date.parse(r.recordedAt))||!Array.isArray(r.tasks)||r.tasks.length!==m.tasks.length||
    !m.tasks.every((t,i)=>{const v=r.tasks[i];return !!v&&v.id===t.id&&v.version===t.version+1&&v.status==='ready'&&v.title===t.title&&v.quantity===t.quantity&&v.unit===t.unit&&v.assignedTo===t.assignedTo&&v.handoff===t.handoff;}))
    throw Error('Could not confirm the exact native packed-task receipt.');
   if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('Original saved reference changed.');
   sessionStorage.removeItem(key);setMarker(null);setChoices([]);setConfirmed(false);setReceipt(r);setNotice('All selected physically packed tasks were recorded ready together. Refresh before opening this stop.');
  }catch(e){if(current())setNotice(e instanceof Error?e.message:'Could not verify original prep completion.');}
  finally{if(active.current===ctrl){active.current=null;setBusy(false);}}
 }
 function submit(){if(locked||marker||!confirmed||stale||choices.length<2||choices.length>12||!actor||active.current||!['planned','prepping'].includes(stop.status))return;
  const m={actor,stopVersion:stop.version,requestId:crypto.randomUUID(),tasks:choices};
  try{if(readMarker())throw Error();sessionStorage.setItem(key,JSON.stringify(m));if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error();setMarker(m);void execute(m,false);}
  catch{setBlocked(true);setNotice('Original task batch could not be retained. No request was sent.');}
 }
 if(!marker&&!blocked&&!receipt&&pending.length<2)return null;
 return <details open={marker?true:undefined}><summary>Mark physically packed prep tasks together</summary><section aria-label="Mark multiple physically packed stop prep tasks" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Choose only the pending tasks whose full quantities are physically packed and ready. Blocked tasks remain blocked. No scheduled service opens, no ingredient quantity is deducted, and no cash is recorded.</p>{notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Original batch recovery is unavailable. Ask a manager to reconcile the saved reference.</p>}
  {marker?<><p>Original batch {marker.requestId} — do not count the tasks again.</p>{marker.tasks.map(t=><p key={t.id}>{t.title}: {t.quantity} {t.unit}</p>)}<button type="button" style={button} disabled={locked} onClick={()=>void execute(marker,true)}>Check original packed prep batch</button><button type="button" style={button} disabled={locked} onClick={()=>void execute(marker,false)}>Retry exact packed prep batch</button></>:
   !receipt&&['planned','prepping'].includes(stop.status)&&<>{pending.map(t=><label key={t.id} style={{display:'block',minHeight:44}}><input type="checkbox" checked={choices.some(c=>c.id===t.id)} disabled={locked||(!choices.some(c=>c.id===t.id)&&choices.length>=12)} onChange={e=>{const yes=e.target.checked;setChoices(old=>yes?[...old,t]:old.filter(c=>c.id!==t.id));setConfirmed(false);}}/> {t.title} · {t.quantity} {t.unit} · {t.assignedTo}</label>)}
   {stale&&<p role="alert">A selected task changed. Clear the selected tasks and review current quantities.</p>}
   <button type="button" style={button} disabled={locked||!choices.length} onClick={()=>{setChoices([]);setConfirmed(false);}}>Clear packed task selections</button>
   <label><input type="checkbox" checked={confirmed} disabled={locked||stale||choices.length<2} onChange={e=>setConfirmed(e.target.checked)}/> I physically checked the full quantity of every selected task.</label>
   <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={locked||stale||!confirmed||choices.length<2} onClick={submit}>Record selected packed tasks ready ({choices.length})</button></>}
  {receipt&&<section aria-label="Original packed prep receipt"><strong>{receipt.tasks.length} tasks recorded ready</strong>{receipt.tasks.map(t=><p key={t.id}>{t.title} · {t.quantity} {t.unit} · revision {t.version}</p>)}<button type="button" style={button} onClick={onSaved}>Refresh current stop prep outcomes</button></section>}
 </section></details>;
}
