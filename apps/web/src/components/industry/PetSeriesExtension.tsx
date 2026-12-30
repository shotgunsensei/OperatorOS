'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/series-extension';
const box={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',maxWidth:'100%',minHeight:44,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Pin={seriesId:string;seriesVersion:number;startsOn:string;sessions:number;workerQualificationId:string;workerQualificationVersion:number;roomId:string;roomVersion:number};
type DateRow={date:string;startsAtUtc:string};
type Preview=Pin&{tenantId:string;petId:string;petLabel:string;householdLabel:string;serviceType:string;label:string;workerLabel:string;roomLabel:string;startTime:string;duration:number;timeZone:string;preserved:number;lastCurrentDate:string;dates:DateRow[];reviewDigest:string};
type Receipt=Pin&{commandId:string;reviewDigest:string;receiptId:string;extensionId:string;extensionVersion:number;petId:string;serviceType:string;workerLabel:string;roomLabel:string;startTime:string;timeZone:string;preserved:number;recordedAt:string;
 visits:{id:string;originalDate:string;startsAtUtc:string;version:number;currentStatus:string;currentVersion:number;currentDate:string}[]};
function suggested(plan:string[]){const last=[...plan].sort().at(-1);return last&&Number.isFinite(Date.parse(last))?new Date(Date.parse(last)+7*86400000).toISOString().slice(0,10):'';}
export function PetSeriesExtension({row,dates,records,ready,reload}:{row:IndustryRecord;dates:string[];records:IndustryRecord[];ready:boolean;reload:()=>void}){
 const tenantId=row.tenantId,{user,loading,captureIdentity}=useAuth(),[start,setStart]=useState(suggested(dates)),[count,setCount]=useState('4'),[worker,setWorker]=useState(''),[room,setRoom]=useState('');
 const [draft,setDraft]=useState<{source:Pin;preview:Preview;id:string}|null>(null),[confirmed,setConfirmed]=useState(false),[command,setCommand]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,row.id,row.version]),latest=useRef(scope);latest.current=scope;
 const qualified=records.filter(r=>r.tenantId===tenantId&&r.kind==='worker_qualification'&&r.status==='qualified'),rooms=records.filter(r=>r.tenantId===tenantId&&r.kind==='pet_room'&&r.status==='available');
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const defaultWorker=qualified.find(r=>r.id===row.data.workerQualificationId),defaultRoom=rooms.find(r=>r.id===row.data.roomId);
 const resetDraft=()=>{setDraft(null);setConfirmed(false);setReceipt(null);setMessage('');};
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setDraft(null);setConfirmed(false);setReceipt(null);setCommand('');setMessage('');setWorker('');setRoom('');setCount('4');};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Organization changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const raw=await r.json() as {error?:unknown};if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=500?raw.error:'Exact extension unavailable. Reopen before retrying.');return raw;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Extension unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 const selectedWorker=worker?qualified.find(r=>r.id+':'+r.version===worker):defaultWorker,selectedRoom=room?rooms.find(r=>r.id+':'+r.version===room):defaultRoom;
 function unambiguousWorker(r:IndustryRecord){return qualified.some(x=>x.id!==r.id&&x.title===r.title)?r.title+' | '+String(r.data.workerId??r.id).slice(-8):r.title;}
 function preview(){
  if(!ready||row.data.packageId!==null||!selectedWorker||!selectedRoom||!start||!Number.isInteger(Number(count))||Number(count)<2||Number(count)>12)return;
  const source={seriesId:row.id,seriesVersion:row.version,startsOn:start,sessions:Number(count),workerQualificationId:selectedWorker.id,workerQualificationVersion:selectedWorker.version,roomId:selectedRoom.id,roomVersion:selectedRoom.version};
  resetDraft();void run(async(call,live)=>{const p=await call('/preview',source) as unknown as Preview;
   if(!p||p.tenantId!==tenantId||!hex(p.reviewDigest)||p.petId!==row.data.petId||p.serviceType!==row.data.serviceType||p.timeZone!==row.data.timeZone||p.startTime!==row.data.startTime||p.duration!==row.data.duration||
    Object.keys(source).some(k=>source[k as keyof Pin]!==p[k as keyof Pin])||!Array.isArray(p.dates)||p.dates.length!==source.sessions||
    p.dates[0]?.date!==source.startsOn||new Set(p.dates.map(d=>d.date)).size!==p.dates.length||p.dates.some(d=>!Number.isFinite(Date.parse(d.startsAtUtc))))throw Error('Exact reviewed extension differs from the source or selected schedule.');
   if(live()){setDraft({source,preview:p,id:crypto.randomUUID()});setMessage('All proposed dates passed current native booking checks. Confirm only this exact plan.');}});
 }
 function verify(raw:unknown,id:string,exact?:Preview){
  const packet=raw as {tenantId:string;receipt:Receipt},r=packet?.receipt;
  if(packet?.tenantId!==tenantId||!r||r.commandId!==id||r.seriesId!==row.id||r.petId!==row.data.petId||!uuid(r.receiptId)||!uuid(r.extensionId)||!hex(r.reviewDigest)||r.extensionVersion!==2||
   !Array.isArray(r.visits)||r.visits.length!==r.sessions||new Set(r.visits.map(v=>v.id)).size!==r.visits.length||r.visits.some(v=>!uuid(v.id)||v.version!==1||!Number.isFinite(Date.parse(v.startsAtUtc)))||
   exact&&(r.reviewDigest!==exact.reviewDigest||r.seriesVersion!==exact.seriesVersion||r.startsOn!==exact.startsOn||r.sessions!==exact.sessions||r.workerQualificationId!==exact.workerQualificationId||
   r.roomId!==exact.roomId||r.visits.some((v,i)=>v.originalDate!==exact.dates[i].date||v.startsAtUtc!==exact.dates[i].startsAtUtc)))throw Error('Exact extension receipt could not be verified.');return r;
 }
 function commit(){
  if(!draft||!confirmed||!ready)return;const exact=draft;setCommand(exact.id);setDraft(null);setConfirmed(false);
  void run(async(call,live)=>{let r:Receipt;try{r=verify(await call('/commit',{...exact.source,commandId:exact.id,reviewDigest:exact.preview.reviewDigest,confirmed:true}),exact.id,exact.preview);}
   catch{if(!live())return;try{r=verify(await call('/receipt?commandId='+exact.id),exact.id,exact.preview);}catch{if(live())setMessage('Extension outcome unconfirmed. Keep command ID and reopen before another write.');return;}}
   if(live()){setReceipt(r);setMessage('Exact new weekly series published; original bookings preserved. No package credits used.');}});
 }
 if(!visible)return null;
 return <details style={box} aria-label="Extend published private series"><summary>Extend recurring private visits</summary>
  <p>Create a new native weekly series for the same pet/service/time/duration and time zone, without changing original appointments. Select a current qualified staff account and managed room. First date must follow all original or moved live dates on the original weekday.</p>
  {row.data.packageId!==null?<p>Package-backed series require individual credit review; extension unavailable.</p>:<>
   <label>First extension date<input style={field} type="date" value={start} disabled={busy} onChange={e=>{setStart(e.target.value);resetDraft();}}/></label>
   <label>Additional weekly visits<input style={field} type="number" min={2} max={12} value={count} disabled={busy} onChange={e=>{setCount(e.target.value);resetDraft();}}/></label>
   <label>Extension qualified worker<select style={field} disabled={busy} value={selectedWorker?selectedWorker.id+':'+selectedWorker.version:''} onChange={e=>{setWorker(e.target.value);resetDraft();}}>
    <option value="">Choose a current qualified worker</option>{qualified.map(r=><option key={r.id} value={r.id+':'+r.version}>{unambiguousWorker(r)}</option>)}</select></label>
   <label>Extension managed room<select style={field} disabled={busy} value={selectedRoom?selectedRoom.id+':'+selectedRoom.version:''} onChange={e=>{setRoom(e.target.value);resetDraft();}}>
    <option value="">Choose an available room</option>{rooms.map(r=><option key={r.id} value={r.id+':'+r.version}>{r.title}</option>)}</select></label>
   <button type="button" style={button} disabled={!ready||busy||!start||!selectedWorker||!selectedRoom} onClick={preview}>Review exact extension availability</button></>}
  {message&&<p role="status">{message}</p>}
  {draft&&<section aria-label="Exact private series extension plan" style={box}><p>Command ID: <code>{draft.id}</code></p><strong>{draft.preview.petLabel} | {draft.preview.householdLabel}</strong>
   <p>{draft.preview.workerLabel} | {draft.preview.roomLabel} | {draft.preview.startTime}, {draft.preview.duration} min | {draft.preview.timeZone}</p><p>{draft.preview.preserved} original appointments preserved.</p>
   <ol>{draft.preview.dates.map(d=><li key={d.date}>{d.date} | {d.startsAtUtc}</li>)}</ol>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirm these exact additional visits together; no credits, no cancellation.</label>
   <button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={commit}>Publish reviewed extension visits</button></section>}
  <label>Extension command ID<input style={field} value={command} disabled={busy} onChange={e=>{setCommand(e.target.value);setReceipt(null);}}/></label>
  <button type="button" style={button} disabled={busy||!uuid(command)} onClick={()=>{setDraft(null);setReceipt(null);setConfirmed(false);void run(async(call,live)=>{const r=verify(await call('/receipt?commandId='+command),command);if(live()){setReceipt(r);setMessage('Historical extension receipt reopened; current occurrence status shown separately.');}});}}>Reopen extension receipt</button>
  {receipt&&<section aria-label="Recorded extension receipt" style={box}><strong>{receipt.sessions} additional native visits published</strong><p>New series <code>{receipt.extensionId}</code> | Receipt <code>{receipt.receiptId}</code></p><p>{receipt.preserved} original appointments preserved at creation.</p>
   <ol>{receipt.visits.map(v=><li key={v.id}>{v.originalDate} | <code>{v.id}</code><br/>Current {v.currentStatus} | {v.currentDate}</li>)}</ol>
   <button type="button" style={button} disabled={!ready||busy} onClick={reload}>Refresh native series and visits</button></section>}
 </details>;
}
