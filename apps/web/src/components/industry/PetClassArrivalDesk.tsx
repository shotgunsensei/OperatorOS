'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-staffing/check-in';
type Entry={reservationId:string;reservationVersion:number;pet:string;verdict:'checks_passed'|'blocked'|'unknown';arrival:{id:string;recordedAt:string}|null;canRecord:boolean};
type Cohort={classId:string;classVersion:number;staffingId:string;commandId:string;selection:{reservationId:string;reservationVersion:number}[];confirmed:true};
type View={commandId?:string;tenantId:string;classId:string;classVersion:number;staffingId:string;withinCheckInWindow:boolean;trainerAcknowledged:boolean;entries:Entry[]};
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12} as const,button={...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'} as const;
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export function PetClassArrivalDesk({tenantId,session,records,ready,expectedStaffingId}:{tenantId:string;session:Pick<IndustryRecord,'id'|'version'>;records:IndustryRecord[];ready:boolean;expectedStaffingId?:string}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[selected,setSelected]=useState(''),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const [cohortSelected,setCohortSelected]=useState<string[]>([]),[cohortConfirmed,setCohortConfirmed]=useState(false),[cohortIntent,setCohortIntent]=useState<Cohort|null>(null);
 const scope=JSON.stringify([tenantId,user?.id,session.id,session.version,expectedStaffingId,ready,records.filter(r=>r.kind==='class_enrollment'&&r.tenantId===tenantId&&r.data.classId===session.id).map(r=>[r.id,r.version,r.status])]),latest=useRef(scope);latest.current=scope;
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setSelected('');setConfirmed(false);setCohortSelected([]);setCohortConfirmed(false);setCohortIntent(null);setMessage('');setBusy(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(write=false){
  const entry=view?.entries.find(x=>x.reservationId===selected&&x.canRecord);
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||cohortIntent||write&&(!confirmed||!entry||!view))return;
  const key={classId:session.id,classVersion:session.version},command=write?{...key,staffingId:view!.staffingId,reservationId:entry!.reservationId,reservationVersion:entry!.reservationVersion,confirmed:true}:undefined;
  const ctl=new AbortController(),id=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&id()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=ctl;setBusy(true);setView(null);setSelected('');setConfirmed(false);setCohortSelected([]);setCohortConfirmed(false);setMessage('');
  async function call(body?:object){if(!live())throw Error();const r=await fetch(endpoint+(body?'':'?'+new URLSearchParams({classId:key.classId,classVersion:String(key.classVersion)})),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;}
  try{if(command)try{await call(command);}catch{/* Recover via exact signed read, never auto-repeat a write. */}
   const v=await call();if(v.tenantId!==tenantId||v.classId!==key.classId||v.classVersion!==key.classVersion||!uuid(v.staffingId)||expectedStaffingId!==undefined&&v.staffingId!==expectedStaffingId||typeof v.withinCheckInWindow!=='boolean'||typeof v.trainerAcknowledged!=='boolean'||!Array.isArray(v.entries)||v.entries.length>20||new Set(v.entries.map(x=>x.reservationId)).size!==v.entries.length||
      v.entries.some(e=>!uuid(e.reservationId)||!Number.isSafeInteger(e.reservationVersion)||typeof e.pet!=='string'||!['checks_passed','blocked','unknown'].includes(e.verdict)||typeof e.canRecord!=='boolean'||e.arrival&&(!uuid(e.arrival.id)||!Number.isFinite(Date.parse(e.arrival.recordedAt)))||e.canRecord&&(!!e.arrival||e.verdict!=='checks_passed'||!v.withinCheckInWindow||!v.trainerAcknowledged)))throw Error();
   if(live()){setView(v);if(command)setMessage(v.staffingId===command.staffingId&&v.entries.some(e=>e.reservationId===command.reservationId&&e.reservationVersion===command.reservationVersion&&e.arrival)?'Exact physical arrival recorded. Seat and attendance remain unchanged.':'Arrival not confirmed; reopen this exact class before retrying.');}
  }catch{if(live())setMessage('Current assigned class arrival desk unavailable. Verify staffing and current occurrence first.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 async function recordCohort(command?:Cohort,recover=false){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||(!command&&(!view||!cohortConfirmed||cohortSelected.length<2||cohortSelected.length>12)))return;
  const selectedRows=view?.entries.filter(e=>cohortSelected.includes(e.reservationId)&&e.canRecord)??[];
  if(!command&&selectedRows.length!==cohortSelected.length)return;
  const input:Cohort=command??{classId:session.id,classVersion:session.version,staffingId:view!.staffingId,commandId:crypto.randomUUID(),selection:selectedRows.map(e=>({reservationId:e.reservationId,reservationVersion:e.reservationVersion})),confirmed:true};
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setMessage('');setCohortIntent(input);setView(null);setSelected('');setConfirmed(false);setCohortSelected([]);setCohortConfirmed(false);
  const base=endpoint.replace(/check-in$/,'check-in-cohort');
  async function call(readOnly:boolean){
   if(!live())throw Error();const r=await fetch(base+(readOnly?'/recover':''),{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(input)});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;
  }
  try{
   if(!recover)try{await call(false);}catch{/* Exact cohort readback; never automatically repeat a write. */}
   const v=await call(true);
   if(v.commandId!==input.commandId||v.tenantId!==tenantId||v.classId!==input.classId||v.classVersion!==input.classVersion||v.staffingId!==input.staffingId||expectedStaffingId!==undefined&&v.staffingId!==expectedStaffingId||
    typeof v.withinCheckInWindow!=='boolean'||typeof v.trainerAcknowledged!=='boolean'||!Array.isArray(v.entries)||v.entries.length>20||new Set(v.entries.map(x=>x.reservationId)).size!==v.entries.length||
    v.entries.some(e=>!uuid(e.reservationId)||!Number.isSafeInteger(e.reservationVersion)||typeof e.pet!=='string'||!['checks_passed','blocked','unknown'].includes(e.verdict)||typeof e.canRecord!=='boolean'||e.arrival&&(!uuid(e.arrival.id)||!Number.isFinite(Date.parse(e.arrival.recordedAt)))||e.canRecord&&(!!e.arrival||e.verdict!=='checks_passed'||!v.withinCheckInWindow||!v.trainerAcknowledged))||
    !input.selection.every(s=>v.entries.filter(e=>e.reservationId===s.reservationId&&e.reservationVersion===s.reservationVersion&&!!e.arrival).length===1))throw Error();
   if(live()){setView(v);setCohortIntent(null);setMessage('Exact physical arrivals recorded for '+input.selection.length+' pets. Seats and attendance remain unchanged.');}
  }catch{if(live())setMessage('Exact cohort arrivals not confirmed; check the original cohort before any further arrival action.');}
  finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 const household=(e:Entry)=>{const seat=records.find(x=>x.tenantId===tenantId&&x.kind==='class_enrollment'&&x.id===e.reservationId&&x.version===e.reservationVersion),pet=records.find(x=>x.tenantId===tenantId&&x.kind==='pet_profile'&&x.id===seat?.data.petId),h=records.find(x=>x.tenantId===tenantId&&x.kind==='household'&&x.id===pet?.data.householdId);return h?.title;};
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details aria-label="Class arrival desk" style={panel}><summary>Class arrival desk</summary><p>Record the pet physically arriving for its exact reserved seat. An arrival is not completed attendance and does not issue, release or charge a seat. Only the currently assigned acknowledged trainer can record it, from 30 minutes before class until its end.</p>
  <button type="button" style={button} disabled={!ready||busy||!!cohortIntent} onClick={()=>void run()}>Review current class arrivals</button>
  {view&&<><p>{view.entries.filter(e=>!!e.arrival).length} recorded arrivals among {view.entries.length} currently reserved seats.</p>{!view.withinCheckInWindow&&<p>Outside the current class arrival window.</p>}{!view.trainerAcknowledged&&<p>Assigned trainer acknowledgement not verified.</p>}
   {view.entries.map(e=><article key={e.reservationId} style={panel}><strong>{e.pet} {view.entries.filter(x=>x.pet.toLowerCase()===e.pet.toLowerCase()).length>1?' · '+(household(e)??'Reservation '+e.reservationId.slice(-6)):''}</strong><span>{e.arrival?'Arrival recorded at '+new Date(e.arrival.recordedAt).toLocaleTimeString():e.verdict==='checks_passed'?'Current reservation checks passed, arrival not recorded':'Readiness requires review; no arrival action'}</span>
   {e.canRecord&&<label><input type="radio" name={'arrival-'+session.id} checked={selected===e.reservationId} onChange={()=>{setSelected(e.reservationId);setConfirmed(false);setCohortSelected([]);setCohortConfirmed(false);}}/> Select this exact arriving pet</label>}
   {e.canRecord&&view.entries.filter(x=>x.canRecord).length>=2&&<label><input type="checkbox" checked={cohortSelected.includes(e.reservationId)} disabled={busy||(!cohortSelected.includes(e.reservationId)&&cohortSelected.length>=12)} onChange={event=>{const checked=event.currentTarget.checked;setCohortSelected(old=>checked?[...old,e.reservationId]:old.filter(id=>id!==e.reservationId));setCohortConfirmed(false);setSelected('');setConfirmed(false);}}/> Include this physically arriving pet in the class arrival cohort</label>}</article>)}
   {selected&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I personally observed the selected pet arrive for this class.</label><button type="button" style={button} disabled={!ready||busy||!confirmed} onClick={()=>void run(true)}>Record exact class arrival</button></>}
   {cohortSelected.length>0&&<section aria-label="Reviewed arriving class pets" style={panel}><strong>{cohortSelected.length} selected, physically observed arrivals</strong><p>Each exact reserved pet must pass readiness; a changed or already-recorded arrival withholds the entire new cohort. No attendance, seat issuance or charge.</p>
    <label><input type="checkbox" checked={cohortConfirmed} disabled={busy} onChange={e=>setCohortConfirmed(e.target.checked)}/> I personally observed every selected pet arrive for this class.</label>
    <button type="button" style={button} disabled={!ready||busy||!cohortConfirmed||cohortSelected.length<2} onClick={()=>void recordCohort()}>Record selected physical arrivals together</button></section>}
  </>}{cohortIntent&&<section aria-label="Unconfirmed class arrival cohort" style={panel}><button type="button" style={button} disabled={!ready||busy} onClick={()=>void recordCohort(cohortIntent,true)}>Check original arrival cohort without writing</button><button type="button" style={button} disabled={busy} onClick={()=>{setCohortIntent(null);setMessage('Reload the exact class before another arrival action.');}}>Discard recovery and reopen current class</button></section>}{message&&<p role="status">{message}</p>}</details>;
}
