'use client';
import {useRef,useState,useEffect} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const choices={site_access:'Site access unavailable',customer_unavailable:'Customer unavailable',unsafe_site:'Unsafe site',equipment_or_material:'Equipment or material unavailable',other:'Other verified blocker'} as const;
type Category=keyof typeof choices;
type Basis={jobId:string;version:number;customerId:string;actorId:string;scheduledStart:string;scheduledEnd:string};
type Command={requestId:string;jobVersion:number;customerId:string;scheduledStart:string;scheduledEnd:string;category:Category;observation:string;nextAction:string;reviewed:true};
export type BlockerReceipt={receiptId:string;jobId:string;newVersion:number;category:Category;recordedAt:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const panel={display:'grid',gap:8,minWidth:0,border:'1px solid var(--tfk-border,#8795a8)',borderRadius:8,padding:12,overflowWrap:'anywhere' as const};
export default function TradeFlowKitFieldBlocker({tenantKey,basis,disabled,onLock,onSaved}:{tenantKey:string;basis:Basis;disabled:boolean;onLock:(v:boolean)=>void;onSaved:(receipt:BlockerReceipt)=>void}){
 const [open,setOpen]=useState(false),[category,setCategory]=useState<Category|''>(''),[observation,setObservation]=useState(''),[next,setNext]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null),[error,setError]=useState(''),[changed,setChanged]=useState(false);
 const running=useRef(false),mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);const active=()=>mounted.current&&getActiveTenantId()===tenantKey;
 const ready=active()&&!disabled&&!busy&&!pending&&!changed&&!!category&&observation.trim().length>=10&&next.trim().length>=5&&ack;
 const path='/api/modules/tradeflowkit/jobs/'+encodeURIComponent(basis.jobId)+'/field-blocker';
 async function save(recover=false){
  if(running.current||!active()||(recover?!pending:!ready))return;
  const c:Command=pending??{requestId:crypto.randomUUID(),jobVersion:basis.version,customerId:basis.customerId,scheduledStart:basis.scheduledStart,scheduledEnd:basis.scheduledEnd,category:category as Category,observation:observation.trim(),nextAction:next.trim(),reviewed:true};
  running.current=true;setBusy(true);setPending(c);setError('');
  try{const headers={'X-Tenant-Id':tenantKey,'Content-Type':'application/json'};if(!recover){const r=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers,body:JSON.stringify(c)}).catch(()=>null);if(r&&[400,409].includes(r.status)){if(active()){setPending(null);setChanged(true);setAck(false);setError('Original appointment or evidence changed. Close this review and refresh the job before another attempt.');}return;}}
   const r=await fetch(path+'?requestId='+encodeURIComponent(c.requestId),{credentials:'same-origin',cache:'no-store',headers}),d=await r.json(),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([tenantKey,basis.actorId,basis.jobId,c])))),b=>b.toString(16).padStart(2,'0')).join('');
   if(!active())return;if(!r.ok||!uuid.test(d.receiptId)||d.requestId!==c.requestId||d.actorId!==basis.actorId||d.jobId!==basis.jobId||d.customerId!==c.customerId||d.priorVersion!==c.jobVersion||d.newVersion!==c.jobVersion+1||d.status!=='scheduled'||d.scheduledStart!==c.scheduledStart||d.scheduledEnd!==c.scheduledEnd||d.category!==c.category||!Number.isFinite(Date.parse(d.recordedAt))||d.digest!==digest)throw Error();
   setPending(null);setChanged(true);onSaved({receiptId:d.receiptId,jobId:d.jobId,newVersion:d.newVersion,category:d.category,recordedAt:d.recordedAt});
  }catch{if(active())setError('Original field blocker not confirmed. Check the exact original receipt before another action.');}finally{running.current=false;if(active())setBusy(false);}
 }
 function close(){if(busy||pending)return;setOpen(false);setCategory('');setObservation('');setNext('');setAck(false);setError('');onLock(false);}
 return <section aria-label="Record actual appointment blocker" style={panel}>{!open?<button type="button" style={{minHeight:44}} disabled={disabled||changed} onClick={()=>{setOpen(true);onLock(true);}}>Could not start this appointment</button>:<>
  <strong>Record why actual work could not begin</strong><p>Retain what you actually observed and the next internal action for dispatch. The appointment remains scheduled; no task starts, no customer message or invoice is created. Do not enter passwords or sensitive customer information.</p>
  <div role="group" aria-label="Observed appointment blocker" style={{display:'flex',flexWrap:'wrap',gap:6}}>{Object.entries(choices).map(([k,label])=><button type="button" key={k} style={{minHeight:44}} aria-pressed={category===k} disabled={busy||!!pending||changed} onClick={()=>{setCategory(k as Category);setAck(false);}}>{label}</button>)}</div>
  <label>Actual blocker observation<textarea style={{width:'100%',boxSizing:'border-box'}} value={observation} rows={3} maxLength={400} disabled={busy||!!pending||changed} onChange={e=>{setObservation(e.target.value.replace(/[\x00-\x1f\x7f]+/g,' '));setAck(false);}}/></label><label>Next internal dispatcher action<textarea style={{width:'100%',boxSizing:'border-box'}} value={next} rows={2} maxLength={300} disabled={busy||!!pending||changed} onChange={e=>{setNext(e.target.value.replace(/[\x00-\x1f\x7f]+/g,' '));setAck(false);}}/></label>
  <label><input type="checkbox" checked={ack} disabled={busy||!!pending||changed} onChange={e=>setAck(e.target.checked)}/> I witnessed this actual blocker and reviewed the next internal action.</label>
  <button type="button" style={{minHeight:44}} disabled={!ready} onClick={()=>void save()}>Record actual appointment blocker</button>{pending?<button type="button" disabled={busy} onClick={()=>void save(true)}>Recover original appointment blocker</button>:<button type="button" disabled={busy} onClick={close}>Close blocker review</button>}</>}{error&&<p role="alert">{error}</p>}</section>;
}