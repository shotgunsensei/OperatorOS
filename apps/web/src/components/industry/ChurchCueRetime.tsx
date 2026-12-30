'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Basis={tenantId:string;serviceId:string;serviceVersion:number;sheetSha256:string;cueCount:number;canAdd:boolean};
type Row={id:string;fromVersion:number;version:number;fromTime:string;time:string;title:string};
type Command={requestId:string;serviceVersion:number;sheetSha256:string;confirmed:true;deltaMinutes:number;cues:Array<{id:string;version:number}>};
type Receipt={tenantId:string;serviceId:string;requestId:string;serviceVersion:number;sheetSha256:string;deltaMinutes:number;rows:Row[]};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const time=(v:unknown)=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
const shift=(t:string,d:number)=>{const n=Number(t.slice(0,2))*60+Number(t.slice(3,5))+d;return n>=0&&n<1440?String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0'):null;};
const action={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function ChurchCueRetime({service,records,disabled,onSaved}:{service:IndustryRecord;records:IndustryRecord[];disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),tenant=service.tenantId;
 const [ids,setIds]=useState<string[]>([]),[delta,setDelta]=useState('10'),[review,setReview]=useState<{basis:Basis;rows:Row[]}|null>(null);
 const [checked,setChecked]=useState(false),[pending,setPending]=useState<Command|null>(null),[requestId,setRequestId]=useState('');
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 const key=JSON.stringify([tenant,service.id,service.version,user?.id]),scope=useRef(key);scope.current=key;
 const cues=records.filter(r=>r.tenantId===tenant&&r.kind==='service_cue'&&r.data.serviceId===service.id&&r.status==='waiting'&&time(r.data.time)).sort((a,b)=>String(a.data.time).localeCompare(String(b.data.time)));
 const n=Number(delta),validDelta=Number.isInteger(n)&&n!==0&&Math.abs(n)<=180;
 const chosen=cues.filter(r=>ids.includes(r.id));
 const rows:Row[]=validDelta?chosen.flatMap(r=>{const original=String(r.data.time),next=shift(original,n);return next?[{id:r.id,fromVersion:r.version,version:r.version+1,fromTime:original,time:next,title:r.title}]:[]}):[];
 const exact=review&&JSON.stringify(review.rows)===JSON.stringify(rows);
 function reset(){setReview(null);setChecked(false);setMessage('');}
 useEffect(()=>{
  const clear=()=>{active.current?.abort();active.current=null;setReview(null);setChecked(false);setPending(null);setRequestId('');setIds([]);setMessage('');setBusy(false);};
  const suspend=()=>{active.current?.abort();active.current=null;setReview(null);setChecked(false);setBusy(false);};
  const hide=()=>{if(document.visibilityState!=='visible')suspend();};
  clear();window.addEventListener('offline',suspend);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('offline',suspend);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[key]);
 const base='/api/modules/church-ops/industry-operations/cue-batch/'+encodeURIComponent(service.id);
 async function api(path:string,signal:AbortSignal,body?:Command){
  const res=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},signal,...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok)throw Error(typeof data?.error==='string'?data.error:'Current run sheet or timing change could not be verified. Refresh the service.');
  return data;
 }
 async function guard(fn:(signal:AbortSignal,isCurrent:()=>boolean)=>Promise<void>){
  if(disabled||!user||active.current||!navigator.onLine||getActiveTenantId()!==tenant||document.visibilityState!=='visible')return;
  const c=new AbortController(),identity=captureIdentity(user);active.current=c;setBusy(true);setMessage('');
  const current=()=>identity()&&scope.current===key&&!c.signal.aborted&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  try{await fn(c.signal,current);}catch(e){if(current())setMessage(e instanceof Error?e.message:'Timing change could not be verified.');}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 async function preview(){
  if(!validDelta||chosen.length<2||chosen.length>12||chosen.length!==ids.length||rows.length!==chosen.length)return;
  setReview(null);setChecked(false);
  await guard(async(signal,current)=>{const b=await api('',signal) as Basis;
   if(!current())return;
   if(b.tenantId!==tenant||b.serviceId!==service.id||b.serviceVersion!==service.version||b.canAdd!==true||!hash(b.sheetSha256)||b.cueCount<rows.length)
    throw Error('This exact planned run sheet is not editable. Refresh it and release any producer reservation first.');
   setReview({basis:b,rows});
  });
 }
 function verify(v:Receipt,key:string,c?:Command){
  return v?.tenantId===tenant&&v.serviceId===service.id&&v.requestId===key&&hash(v.sheetSha256)&&Number.isInteger(v.deltaMinutes)&&v.deltaMinutes!==0&&Math.abs(v.deltaMinutes)<=180&&Array.isArray(v.rows)&&v.rows.length>=2&&v.rows.length<=12&&new Set(v.rows.map(x=>x.id)).size===v.rows.length&&
   v.rows.every(x=>uuid(x.id)&&Number.isInteger(x.fromVersion)&&x.fromVersion>0&&x.version===x.fromVersion+1&&time(x.fromTime)&&shift(x.fromTime,v.deltaMinutes)===x.time&&typeof x.title==='string')&&
   (!c||v.serviceVersion===c.serviceVersion&&v.sheetSha256===c.sheetSha256&&v.deltaMinutes===c.deltaMinutes&&v.rows.length===c.cues.length&&v.rows.every(x=>c.cues.some(y=>y.id===x.id&&y.version===x.fromVersion)));
 }
 function accepted(v:Receipt){setPending(null);setReview(null);setChecked(false);setIds([]);setRequestId(v.requestId);setMessage('Recorded '+v.rows.length+' waiting cue timing changes. No cue was started.');onSaved();}
 async function save(){
  if(!review||!exact||!checked||pending)return;
  const c:Command={requestId:crypto.randomUUID(),serviceVersion:review.basis.serviceVersion,sheetSha256:review.basis.sheetSha256,confirmed:true,deltaMinutes:n,cues:review.rows.map(r=>({id:r.id,version:r.fromVersion}))};
  await guard(async(signal,current)=>{setPending(c);setRequestId(c.requestId);try{const v=await api('/shift',signal,c) as Receipt;if(!current())return;if(!verify(v,c.requestId,c))throw Error();accepted(v);}
    catch{if(current())setMessage('Save was not confirmed. Use the original request ID to read its receipt before any new change.');}});
 }
 async function recover(){const k=pending?.requestId??requestId.trim();if(!uuid(k))return;
  await guard(async(signal,current)=>{const v=await api('/shift/receipts/'+encodeURIComponent(k),signal) as Receipt;if(!current())return;if(!verify(v,k,pending??undefined))throw Error('The receipt does not match the original timing change.');accepted(v);});
 }
 if(service.status!=='planned')return null;
 return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary style={{minHeight:44}}>Shift selected waiting cues together</summary>
  <section style={{display:'grid',gap:space.sm}} aria-label="Shift run-sheet cues">
   <p>Move 2–12 waiting cues by the same number of minutes. The current run sheet is checked atomically, and no cue starts or changes its lead, title or instructions.</p>
   {!pending&&<><label>Minutes earlier (negative) or later (positive)<input type="number" min={-180} max={180} value={delta} onChange={e=>{setDelta(e.target.value);reset();}} disabled={busy||disabled}/></label>
    {cues.map(c=><label key={c.id} style={{minHeight:44}}><input type="checkbox" checked={ids.includes(c.id)} disabled={busy||disabled||ids.length>=12&&!ids.includes(c.id)} onChange={e=>{setIds(p=>e.target.checked?[...p,c.id]:p.filter(x=>x!==c.id));reset();}}/>{String(c.data.time)} · {c.title}</label>)}
    <button type="button" style={action} disabled={disabled||busy||rows.length<2||rows.length!==ids.length} onClick={()=>void preview()}>Review exact cue timing adjustment</button></>}
   {review&&exact&&!pending&&<><ol>{review.rows.map(r=><li key={r.id}>{r.fromTime} → {r.time} · {r.title}</li>)}</ol>
    <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed these exact planned times.</label>
    <button type="button" style={action} disabled={disabled||busy||!checked} onClick={()=>void save()}>Save all reviewed timing changes</button></>}
   <label>Original timing request ID<input value={pending?.requestId??requestId} disabled={!!pending||busy} onChange={e=>setRequestId(e.target.value)}/></label>
   <button type="button" style={action} disabled={disabled||busy||!uuid(pending?.requestId??requestId)} onClick={()=>void recover()}>Check original timing receipt</button>
   {message&&<p role="status">{message}</p>}
  </section></details>;
}
