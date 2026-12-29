'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/day-move';
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,field={width:'100%',minHeight:44,boxSizing:'border-box'} as const,button={...buttonStyles.secondary,minHeight:44};
type Input={from:string;to:string;timeZone:string;sourceQualificationId:string;replacementQualificationId:string;replacementQualificationVersion:number};
type Entry={visitId:string;visitVersion:number;reviewDigest:string;pet:string;worker:string;replacementWorker:string;originalQualificationId:string;replacementQualificationId:string;sourceDate:string;targetDate:string;startTime:string;duration:number;room:string|null};
type Review=Input&{tenantId:string;entries:Entry[];excluded:number};
type Intent=Input&{commandId:string;selected:{visitId:string;visitVersion:number;reviewDigest:string}[]};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const exact=(v:Review,p:Input)=>Object.keys(p).every(k=>v[k as keyof Input]===p[k as keyof Input]);
export function PetWorkerReassignment({tenantId,defaultDay,records,ready,reload}:{tenantId:string;defaultDay:string;records:IndustryRecord[];ready:boolean;reload:()=>void}){
 const {user,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id]),current=useRef(scope);current.current=scope;
 const [date,setDate]=useState(defaultDay),[zone,setZone]=useState(''),[from,setFrom]=useState(''),[target,setTarget]=useState(''),[alternative,setAlternative]=useState(''),[comparisons,setComparisons]=useState<Review[]>([]),[review,setReview]=useState<Review|null>(null),[selected,setSelected]=useState<string[]>([]),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const pending=useRef<AbortController|null>(null),intent=useRef<Intent|null>(null);
 const workers=records.filter(r=>r.tenantId===tenantId&&r.kind==='worker_qualification'&&['qualified','revoked'].includes(r.status));
 const source=workers.find(r=>r.id===from),replacement=workers.find(r=>r.id+':'+r.version===target&&r.status==='qualified'&&r.data.workerId!==source?.data.workerId);
 const alternate=workers.find(r=>r.id+':'+r.version===alternative&&r.status==='qualified'&&r.data.workerId!==source?.data.workerId&&r.data.workerId!==replacement?.data.workerId);
 const currentReplacement=review&&workers.find(r=>r.id===review.replacementQualificationId&&r.version===review.replacementQualificationVersion&&r.status==='qualified'&&r.data.workerId!==source?.data.workerId);
 const reviewCurrent=!!(review&&source&&currentReplacement&&review.sourceQualificationId===source.id&&review.from===date&&review.to===date&&review.timeZone===zone.trim());
 function reset(){setComparisons([]);setReview(null);setSelected([]);setConfirm(false);}
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;intent.current=null;reset();setBusy(false);setMessage('');setFrom('');setTarget('');setAlternative('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&current.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=ctl;setBusy(true);setMessage('');reset();
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Current account changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const x=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(x.error||'Exact current coverage unavailable.');return x;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Coverage unavailable.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 function open(e:FormEvent){e.preventDefault();if(!source||!replacement||intent.current||!date||!zone.trim())return;
  if(alternative&&!alternate)return;
  const candidates=alternate?[replacement,alternate]:[replacement];
  void run(async(call,live)=>{
   const results:Review[]=[];
   for(const candidate of candidates){
    const p:Input={from:date,to:date,timeZone:zone.trim(),sourceQualificationId:source.id,replacementQualificationId:candidate.id,replacementQualificationVersion:candidate.version};
    const v=await call('?'+new URLSearchParams(Object.entries(p).map(([k,x])=>[k,String(x)]))) as Review;
    if(v.tenantId!==tenantId||!exact(v,p)||!Number.isInteger(v.excluded)||v.excluded<0||!Array.isArray(v.entries)||v.entries.length>80||new Set(v.entries.map(x=>x.visitId)).size!==v.entries.length||v.entries.some(x=>!uuid(x.visitId)||x.visitVersion!==1||!/^[a-f0-9]{64}$/.test(x.reviewDigest)||x.originalQualificationId!==source.id||x.replacementQualificationId!==candidate.id||x.worker!==source.title||x.replacementWorker!==candidate.title||x.sourceDate!==date||x.targetDate!==date||!/^([01]\d|2[0-3]):[0-5]\d$/.test(x.startTime)))throw Error('Exact coverage review changed.');
    results.push(v);
   }
   if(live()){
    if(results.length===1)setReview(results[0]);
    else setComparisons(results);
   }
  });
 }
 function choose(v:Review){if(busy||!ready||intent.current||!comparisons.includes(v)||v.tenantId!==tenantId||v.from!==date||v.timeZone!==zone.trim()||v.sourceQualificationId!==source?.id||!workers.some(w=>w.id===v.replacementQualificationId&&w.version===v.replacementQualificationVersion&&w.status==='qualified'&&w.data.workerId!==source?.data.workerId))return;setReview(v);setSelected([]);setConfirm(false);}
 function submit(){if(!review||!confirm||!selected.length||intent.current||!reviewCurrent)return;const p={from:review.from,to:review.to,timeZone:review.timeZone,sourceQualificationId:review.sourceQualificationId,replacementQualificationId:review.replacementQualificationId,replacementQualificationVersion:review.replacementQualificationVersion};
  intent.current={...p,commandId:crypto.randomUUID(),selected:review.entries.filter(x=>selected.includes(x.visitId)).map(({visitId,visitVersion,reviewDigest})=>({visitId,visitVersion,reviewDigest}))};void recover(true);}
 async function recover(write=false){const p=intent.current;if(!p)return;await run(async(call,live)=>{if(write)try{await call('',{...p,confirmed:true});}catch{/* Read back original command. */}
  const v=await call('/receipt?commandId='+p.commandId) as {tenantId:string;receipt:(Input&{commandId:string;receiptId:string;entries:(Entry&{movedVersion:number;currentVersion:number;currentStatus:string})[]})|null},r=v.receipt;
  if(v.tenantId===tenantId&&!r){if(live()){intent.current=null;setMessage('No coverage change confirmed. Refresh the current schedule before another review.');}return;}
  if(v.tenantId!==tenantId||!r||r.commandId!==p.commandId||!uuid(r.receiptId)||!exact(r as unknown as Review,{from:p.from,to:p.to,timeZone:p.timeZone,sourceQualificationId:p.sourceQualificationId,replacementQualificationId:p.replacementQualificationId,replacementQualificationVersion:p.replacementQualificationVersion})||!Array.isArray(r.entries)||r.entries.length!==p.selected.length||r.entries.some((x,i)=>x.visitId!==p.selected[i].visitId||x.visitVersion!==p.selected[i].visitVersion||x.reviewDigest!==p.selected[i].reviewDigest||x.originalQualificationId!==p.sourceQualificationId||x.replacementQualificationId!==p.replacementQualificationId||x.movedVersion!==x.visitVersion+1||x.currentVersion<x.movedVersion))throw Error('Exact replacement unconfirmed; recover the original command.');
  if(live()){intent.current=null;setMessage(r.entries.length+' appointments reassigned to a different qualified worker. Times, pets and rooms retained. No credit or customer notice changed.');reload();}});}
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details style={panel} aria-label="Replace worker for selected appointments"><summary>Replace worker for selected appointments</summary><p>Review a same-day coverage change for booked uncredited standalone visits. Current appointment time, room and pet remain unchanged. Existing linked or package-backed appointments need individual review.</p>
 <form style={panel} onSubmit={open}><label>Coverage service date<input style={field} type="date" value={date} required onChange={e=>{setDate(e.target.value);reset();}}/></label><label>Appointment calendar IANA time zone<input style={field} required placeholder="America/New_York" value={zone} onChange={e=>{setZone(e.target.value);reset();}}/></label><button type="button" style={button} onClick={()=>{setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);reset();}}>Use device time zone</button>
 <label>Original worker qualification<select style={field} value={from} onChange={e=>{setFrom(e.target.value);setTarget('');setAlternative('');reset();}}><option value="">Choose original worker</option>{workers.map(x=><option key={x.id} value={x.id}>{x.title} · {x.status} · {x.id.slice(-6)}</option>)}</select></label>
 <label>Replacement worker qualification<select style={field} value={target} onChange={e=>{setTarget(e.target.value);setAlternative('');reset();}}><option value="">Choose qualified replacement</option>{workers.filter(x=>x.status==='qualified'&&x.data.workerId!==source?.data.workerId).map(x=><option key={x.id} value={x.id+':'+x.version}>{x.title} · {x.id.slice(-6)}</option>)}</select></label>
 <label>Optional second replacement to compare<select style={field} value={alternative} disabled={!replacement||busy||!!intent.current} onChange={e=>{setAlternative(e.target.value);reset();}}><option value="">No second candidate</option>{workers.filter(x=>x.status==='qualified'&&x.data.workerId!==source?.data.workerId&&x.data.workerId!==replacement?.data.workerId).map(x=><option key={x.id} value={x.id+':'+x.version}>{x.title} ({x.id.slice(-6)})</option>)}</select></label>
 <button type="submit" style={button} disabled={!ready||busy||!source||!replacement||!!intent.current||!!alternative&&!alternate}>Review replacement coverage</button></form>
 {comparisons.length>1&&<section style={panel} aria-label="Compare replacement workers"><h3>Compare replacement workers</h3><p>Individually reviewed against the same appointment day. No capacity has been reserved. Choose one worker to review and reassign; current conflicts are checked on save.</p>
 {comparisons.map(v=>{const member=workers.find(w=>w.id===v.replacementQualificationId&&w.version===v.replacementQualificationVersion&&w.status==='qualified');return <article key={v.replacementQualificationId} style={panel}><strong>{member?.title??'Qualification changed'} ({v.replacementQualificationId.slice(-6)})</strong><p>{v.entries.length} available; {v.excluded} excluded</p><ul style={{margin:0,paddingInlineStart:20}}>{v.entries.map(x=><li key={x.visitId}>{x.startTime} - {x.pet}</li>)}</ul><button type="button" style={button} disabled={!ready||busy||!member||!v.entries.length||!!intent.current} onClick={()=>choose(v)}>{review===v?'Selected replacement':'Choose '+member?.title+' for reassignment'}</button></article>;})}</section>}
 {review&&reviewCurrent&&<section style={panel} aria-label="Reviewed coverage candidates"><p>{review.entries.length} individually available visits; combined conflicts are checked atomically when saving. {review.excluded} excluded.</p>
 {review.entries.map(x=><label key={x.visitId}><input type="checkbox" checked={selected.includes(x.visitId)} disabled={selected.length>=12&&!selected.includes(x.visitId)} onChange={e=>{setSelected(old=>e.target.checked?[...old,x.visitId]:old.filter(i=>i!==x.visitId));setConfirm(false);}}/> {x.startTime} · {x.pet} · {x.worker} to {x.replacementWorker}</label>)}
 <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm exact selected reassignment, preserving appointment times and rooms.</label><button type="button" style={button} disabled={!ready||busy||!confirm||!selected.length||!reviewCurrent} onClick={submit}>Reassign selected appointments</button></section>}
 {intent.current&&!busy&&<button type="button" style={button} onClick={()=>void recover()}>Recover original coverage change</button>}{message&&<p role="status">{message}</p>}</details>;
}
