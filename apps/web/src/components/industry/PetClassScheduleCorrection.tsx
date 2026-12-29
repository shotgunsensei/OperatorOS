'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-schedule-correction';
type Terms={date:string;startTime:string;duration:number;capacity:number};
type Command={classId:string;classVersion:number;commandId:string;terms:Terms;action?:'cancel';confirmed:true};
const same=(a:Terms,b:Terms)=>a.date===b.date&&a.startTime===b.startTime&&a.duration===b.duration&&a.capacity===b.capacity;
const field={display:'grid',gap:4,width:'100%',minWidth:0} as const,button={...buttonStyles.secondary,minHeight:44} as const;
export function PetClassScheduleCorrection({tenantId,session,ready,reload}:{tenantId:string;session:IndustryRecord;ready:boolean;reload:()=>unknown}){
 const {user,captureIdentity}=useAuth(),[original,setOriginal]=useState<Terms|null>(null),[draft,setDraft]=useState<Terms|null>(null),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const ctl=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,session.id,session.version]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{const clear=()=>{ctl.current?.abort();ctl.current=null;setOriginal(null);setDraft(null);setConfirmed(false);setPending(null);setBusy(false);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{ctl.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const pin={classId:session.id,classVersion:session.version},valid=!!draft&&!!original&&!same(draft,original)&&/^\d{4}-\d{2}-\d{2}$/.test(draft.date)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.startTime)&&Number.isInteger(draft.duration)&&draft.duration>=5&&draft.duration<=480&&Number.isInteger(draft.capacity)&&draft.capacity>=1&&draft.capacity<=20;
 function change(part:Partial<Terms>){setDraft(d=>d?{...d,...part}:null);setConfirmed(false);setNotice('');}
 async function run(action:'check'|'save'|'cancel'|'receipt'){
  if(!user||!ready||ctl.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible'||action==='check'&&!!pending||action==='save'&&(!valid||!confirmed||!!pending)||action==='cancel'&&(!original||!draft||!same(original,draft)||!confirmed||!!pending)||action==='receipt'&&!pending)return;
  const c=new AbortController(),id=captureIdentity(user),live=()=>!c.signal.aborted&&id()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';ctl.current=c;setBusy(true);setNotice('');setConfirmed(false);
  async function api(path:string,body?:object){const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!live()||!response.headers.get('cache-control')?.includes('no-store'))throw Error();if(!response.ok){const e=await response.json().catch(()=>null);throw Error(typeof e?.error==='string'?e.error:'Class correction unavailable.');}return response.json();}
  try{
   if(action==='check'){const data=await api('?'+new URLSearchParams({classId:pin.classId,classVersion:String(pin.classVersion)}));const current={date:String(session.data.date),startTime:String(session.data.startTime),duration:Number(session.data.duration),capacity:Number(session.data.capacity)};if(data.tenantId!==tenantId||data.classId!==pin.classId||data.classVersion!==pin.classVersion||data.timeZone!==session.data.timeZone||!same(data.terms,current))throw Error('Exact class schedule not confirmed.');if(live()){setOriginal(current);setDraft(current);}return;}
   const cmd=action==='receipt'?pending!:{...pin,commandId:crypto.randomUUID(),terms:draft!,...(action==='cancel'?{action:'cancel' as const}:{}),confirmed:true as const};setPending(cmd);
   if(action==='save'||action==='cancel')try{await api('',cmd);}catch{/* Read only after an uncertain write. */}
   const data=await api('/receipt?commandId='+encodeURIComponent(cmd.commandId)),r=data.receipt;
   if(data.tenantId!==tenantId||!r||r.classId!==cmd.classId||r.classVersion!==cmd.classVersion||r.savedVersion!==cmd.classVersion+1||r.commandId!==cmd.commandId||(r.action??'correct')!==(cmd.action??'correct')||!same(r.next,cmd.terms)||!original||!same(r.prior,original)||typeof r.id!=='string')throw Error('Exact saved class change not confirmed.');
   if(live()){setNotice(cmd.action==='cancel'?'Exact standalone class cancelled. Original terms retained. No notices sent.':'Exact schedule and capacity corrected. No seats or messages created.');setPending(null);setDraft(null);setOriginal(null);void reload();}
  }catch(e){if(live())setNotice(action==='check'?(e instanceof Error?e.message:'Current class unavailable.'):'Class change not confirmed. Recheck this exact receipt; do not send another correction.');}finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId||session.status!=='open'||session.data.seriesId||!session.data.timeZone||!session.data.startsAtUtc)return null;
 const locked=busy||!!pending||!ready;
 return <details aria-label="Correct unused standalone class" style={{...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}><summary>Correct or cancel standalone class</summary><p>Change date, local time, duration or capacity before this exact standalone class has any roster, waitlist, staffing or linked history. Its time zone and prerequisites remain unchanged.</p>
 <button type="button" style={button} disabled={locked||!!draft} onClick={()=>void run('check')}>Check class for schedule correction</button>
 {original&&draft&&<><p><strong>Original:</strong> {original.date} {original.startTime} ({session.data.timeZone}), {original.duration} minutes, {original.capacity} places.</p>
 <label style={field}>Corrected local date<input type="date" value={draft.date} disabled={locked} onChange={e=>change({date:e.target.value})}/></label>
 <label style={field}>Corrected local time<input type="time" value={draft.startTime} disabled={locked} onChange={e=>change({startTime:e.target.value})}/></label>
 <label style={field}>Corrected duration (minutes)<input type="number" min={5} max={480} value={draft.duration} disabled={locked} onChange={e=>change({duration:Number(e.target.value)})}/></label>
 <label style={field}>Corrected capacity<input type="number" min={1} max={20} value={draft.capacity} disabled={locked} onChange={e=>change({capacity:Number(e.target.value)})}/></label>
 {valid&&<p><strong>Proposed:</strong> {draft.date} {draft.startTime} ({session.data.timeZone}), {draft.duration} minutes, {draft.capacity} places.</p>}
 <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> {valid?'Confirm the exact replacement schedule and capacity.':'Confirm cancellation of this exact class without changing its terms.'}</label>
 <button type="button" style={buttonStyles.primary} disabled={locked||!confirmed||!same(original,draft)} onClick={()=>void run('cancel')}>Cancel exact unused standalone class</button>
 <button type="button" style={buttonStyles.primary} disabled={locked||!confirmed||!valid} onClick={()=>void run('save')}>Save exact standalone class correction</button><button type="button" style={button} disabled={locked} onClick={()=>{setDraft(null);setOriginal(null);setConfirmed(false);}}>Cancel unsaved correction</button></>}
 {pending&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('receipt')}>Recheck exact class correction</button>}{notice&&<p role="status">{notice}</p>}
 </details>;
}
