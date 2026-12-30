'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
type Command={requestId:string;expectedActorId:string;serviceVersion:number;firstDate:string;count:number;crewLead:string;brief:string;confirmed:true};
type Source={id:string;title:string;date:string;startTime:string;location:string};
type Saved={tenant:string;source:Source;command:Command};
type Receipt={tenantId:string;serviceId:string;actorId:string;requestId:string;serviceVersion:number;recordedAt:string;entries:{id:string;version:1;status:'planned';title:string;date:string;startTime:string;location:string;lead:string;brief:string}[]};
const dates=(first:string,count:number)=>Array.from({length:count},(_,i)=>new Date(Date.parse(first+'T00:00:00Z')+i*7*86400000).toISOString().slice(0,10));
function valid(m:Saved,tenant:string,actor:string){
 const c=m?.command,s=m?.source;return m?.tenant===tenant&&!!s&&uuid(s.id)&&typeof s.title==='string'&&s.title.length>0&&date(s.date)&&typeof s.startTime==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s.startTime)&&typeof s.location==='string'&&!!s.location&&!!c&&uuid(c.requestId)&&c.expectedActorId===actor&&Number.isSafeInteger(c.serviceVersion)&&c.serviceVersion>=1&&date(c.firstDate)&&c.firstDate>s.date&&Number.isInteger(c.count)&&c.count>=2&&c.count<=12&&dates(c.firstDate,c.count).every(date)&&typeof c.crewLead==='string'&&c.crewLead.trim()===c.crewLead&&c.crewLead.length>=1&&c.crewLead.length<=100&&typeof c.brief==='string'&&c.brief.trim()===c.brief&&c.brief.length<=700&&c.confirmed===true;
}
export default function FoodTruckStopSeries({tenant,stop,disabled,onSaved}:{tenant:string;stop:IndustryRecord|undefined;disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),actor=user?.id,storage='food-stop-weekly-series-v1:'+tenant;
 const [first,setFirst]=useState(''),[count,setCount]=useState('4'),[lead,setLead]=useState(''),[brief,setBrief]=useState(''),[reviewed,setReviewed]=useState(false),[pending,setPending]=useState<Saved|null>(null),[saved,setSaved]=useState<Receipt|null>(null),[blocked,setBlocked]=useState(false),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const request=useRef<AbortController|null>(null),details=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{setLoaded(false);setPending(null);setBlocked(false);setSaved(null);try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Saved;if(!actor||!valid(m,tenant,actor))throw Error();setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}finally{setLoaded(true);}return()=>{request.current?.abort();request.current=null;};},[storage,actor,tenant]);
 useEffect(()=>{setFirst('');setLead('');setBrief('');setReviewed(false);},[stop?.id,stop?.version]);
 const source=stop&&stop.status!=='cancelled'?{id:stop.id,title:stop.title,date:String(stop.data.date),startTime:String(stop.data.startTime),location:String(stop.data.location)}:null;
 const n=/^\d{1,2}$/.test(count)?Number(count):0;
 const proposed=source&&date(first)&&first>source.date&&n>=2&&n<=12?dates(first,n):[];
 const canDraft=!!source&&proposed.length>=2&&proposed.every(date)&&lead.trim().length>0&&lead.trim().length<=100&&brief.trim().length<=700;
 const unavailable=disabled||busy||blocked||!loaded||!actor;
 async function run(m:Saved,readOnly:boolean){
  if(unavailable||request.current||!user||!valid(m,tenant,user.id)||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
  const ctrl=new AbortController(),identity=captureIdentity(user);request.current=ctrl;setBusy(true);setNotice('');
  try{
   if(sessionStorage.getItem(storage)!==JSON.stringify(m))throw Error('The original stop series changed.');
   const base='/api/modules/food-truck-ops/industry-operations/service-stop-series/'+encodeURIComponent(m.source.id);
   const r=await fetch(base+(readOnly?'/receipts/'+encodeURIComponent(m.command.requestId):''),{method:readOnly?'GET':'POST',cache:'no-store',redirect:'error',credentials:'same-origin',signal:ctrl.signal,headers:{'X-Tenant-Id':tenant,...(readOnly?{}:{'Content-Type':'application/json'})},...(readOnly?{}:{body:JSON.stringify(m.command)})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact stop series not confirmed. Check or retry only the original reference; no new series should be created.');
   const v=await r.json() as Receipt;
   if(ctrl.signal.aborted||!identity()||getActiveTenantId()!==tenant)return;
   if(v.tenantId!==tenant||v.actorId!==actor||v.serviceId!==m.source.id||v.requestId!==m.command.requestId||v.serviceVersion!==m.command.serviceVersion||!Number.isFinite(Date.parse(v.recordedAt))||
     !Array.isArray(v.entries)||v.entries.length!==m.command.count||new Set(v.entries.map(e=>e.id)).size!==v.entries.length||v.entries.some((e,i)=>!uuid(e.id)||e.version!==1||e.status!=='planned'||e.title!==m.source.title||e.date!==dates(m.command.firstDate,m.command.count)[i]||e.startTime!==m.source.startTime||e.location!==m.source.location||e.lead!==m.command.crewLead||e.brief!==m.command.brief)||sessionStorage.getItem(storage)!==JSON.stringify(m))throw Error('Original series receipt could not be verified.');
   sessionStorage.removeItem(storage);setPending(null);setSaved(v);setReviewed(false);setNotice('Exact weekly return stops created as planned. No menu, prep, pickup allocation, staff account or payment copied.');
  }catch(e){if(!ctrl.signal.aborted)setNotice(e instanceof Error?e.message:'Original series is unconfirmed.');}
  finally{if(request.current===ctrl){request.current=null;setBusy(false);}}
 }
 function start(){
  if(unavailable||!actor||!source||!stop||!canDraft||!reviewed||pending)return;
  const m:Saved={tenant,source,command:{requestId:crypto.randomUUID(),expectedActorId:actor,serviceVersion:stop.version,firstDate:first,count:n,crewLead:lead.trim(),brief:brief.trim(),confirmed:true}};
  if(!valid(m,tenant,actor))return;
  try{if(sessionStorage.getItem(storage)!==null)throw Error();sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);setSaved(null);void run(m,false);}catch{setBlocked(true);}
 }
 return <details ref={details}><summary>Plan weekly return stop series</summary><section aria-label="Plan weekly return stop series" style={{...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Plan 2–12 weekly return visits to the selected original venue at the same local start time. Provide a new crew lead and optional note. Each stop is a native planned record; no booking, readiness, stock, menus, pickup window or prior actuals are reused.</p>
  {notice&&<p role="status">{notice}</p>}{blocked&&<p role="alert">Original series reference unreadable or belongs to another manager. Do not repeat.</p>}
  {pending?<><p>Original series {pending.command.requestId} from {pending.source.title}</p><button type="button" style={button} disabled={unavailable} onClick={()=>void run(pending,true)}>Check original weekly stop series</button><button type="button" style={button} disabled={unavailable} onClick={()=>void run(pending,false)}>Retry exact weekly stop series</button></>:source&&<>
   <strong>Source: {source.title} · {source.location} · {source.startTime} local</strong>
   <label>First new service date<input type="date" value={first} disabled={unavailable} onChange={e=>{setFirst(e.target.value);setReviewed(false);}}/></label>
   <label>Number of weekly return stops<select value={count} disabled={unavailable} onChange={e=>{setCount(e.target.value);setReviewed(false);}}>{Array.from({length:11},(_,i)=>i+2).map(n=><option key={n} value={n}>{n}</option>)}</select></label>
   <label>New crew lead<input value={lead} maxLength={100} disabled={unavailable} onChange={e=>{setLead(e.target.value);setReviewed(false);}}/></label>
   <label>New series planning note<textarea value={brief} maxLength={700} disabled={unavailable} onChange={e=>{setBrief(e.target.value);setReviewed(false);}}/></label>
   {proposed.length>0&&<ol>{proposed.map(d=><li key={d}>{d} · {source.startTime} local</li>)}</ol>}
   <label><input type="checkbox" checked={reviewed} disabled={unavailable||!canDraft} onChange={e=>setReviewed(e.target.checked)}/> I reviewed every return date, venue, start time and new crew lead.</label>
   <button type="button" style={button} disabled={unavailable||!canDraft||!reviewed} onClick={start}>Create reviewed weekly stop series</button>
  </>}
  {saved&&<section aria-label="Original weekly stop series receipt"><strong>{saved.entries.length} planned return stops created</strong><ol>{saved.entries.map(e=><li key={e.id}>{e.date} · {e.title} · ref {e.id.slice(-6)}</li>)}</ol><button type="button" style={button} onClick={onSaved}>Refresh native stop schedule</button></section>}
 </section></details>;
}
