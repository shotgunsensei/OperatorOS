'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
type Source={id:string;version:number;requestedDigest:string;requestedRevision:number;title:string;preparationTarget?:{sequence:number;dueOn:string}};
type Command={entries:{requestId:string;eventId:string;expectedVersion:number;documentDigest:string;expectedSequence:number}[];dueOn:string;reason:string;eachInternalTargetConfirmed:true};
type Pending={batchId:string;body:Command};
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const root='/api/modules/hoa-property-management/policy-records/preparation-target-batches/';
export default function PropertyPolicyPreparationTargetBatch({tenantId,requests,disabled,onChanged}:{tenantId:string;requests:Source[];disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [chosen,setChosen]=useState<string[]>([]),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setChosen([]);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 const selected=requests.filter(r=>chosen.includes(r.id)),valid=selected.length===chosen.length&&selected.length>=2&&selected.length<=8;
 function save(cmd:Pending,write:boolean){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,method:'PUT'|'POST')=>{if(!current())throw Error();const r=await fetch(root+cmd.batchId+path,{method,signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(cmd.body)});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  void(async()=>{try{
   if(write){setPending(cmd);try{await api('','PUT');}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setChosen([]);}throw e;}}}
   const r=await api('/recover','POST'),b=cmd.body;
   if(r.batchId!==cmd.batchId||!Array.isArray(r.receipts)||r.receipts.length!==b.entries.length||!b.entries.every(e=>r.receipts.filter((x:any)=>x.requestId===e.requestId&&x.eventId===e.eventId&&x.requestVersion===e.expectedVersion&&x.documentDigest===e.documentDigest&&x.sequence===e.expectedSequence+1&&x.dueOn===b.dueOn&&x.reason===b.reason&&Number.isFinite(Date.parse(x.recordedAt))).length===1))throw Error();
   if(current()){setPending(null);setChosen([]);setMessage('Recorded '+b.entries.length+' exact internal preparation targets. No release, legal deadline or notice.');onChanged();}
  }catch{if(current())setMessage('Exact preparation targets could not be verified. Check original receipt or refresh current requests.');}finally{if(running.current===c){running.current=null;setBusy(false);}}})();
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!valid||pending||busy||disabled)return;const f=new FormData(e.currentTarget);if(f.get('confirmed')!=='on')return;
 const dueOn=String(f.get('due')),reason=String(f.get('reason')).trim();if(selected.some(r=>r.preparationTarget?.dueOn===dueOn))return;
 save({batchId:crypto.randomUUID(),body:{entries:selected.map(r=>({requestId:r.id,eventId:crypto.randomUUID(),expectedVersion:r.version,documentDigest:r.requestedDigest,expectedSequence:r.preparationTarget?.sequence??0})),dueOn,reason,eachInternalTargetConfirmed:true}},true);}
 if(!user||requests.length<2&&!pending)return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Set a shared internal target for several preparations</summary><section aria-label="Internal preparation target cohort" style={pane}>
 <p>Choose 2–8 exact active requests you originated. Set or revise a shared work target, retaining each prior target and assigned officer. This is not a legal deadline or release.</p>
 <form style={pane} onSubmit={submit}><fieldset disabled={disabled||busy||!!pending} style={pane}>
 {requests.map(r=><label key={r.id}><input type="checkbox" checked={chosen.includes(r.id)} disabled={!chosen.includes(r.id)&&chosen.length>=8} onChange={e=>setChosen(prior=>e.target.checked?[...prior,r.id]:prior.filter(id=>id!==r.id))}/> {r.title} · frozen version {r.requestedRevision} · {r.preparationTarget?'current target '+r.preparationTarget.dueOn:'no target'}</label>)}
 <label>Shared operational target date<input name="due" type="date" min={new Date().toISOString().slice(0,10)} max="2099-12-31" required/></label>
 <label>Shared operational reason<textarea name="reason" minLength={8} maxLength={300} rows={3} required style={{width:'100%',boxSizing:'border-box'}}/></label>
 <label><input name="confirmed" type="checkbox" required/> I reviewed every selected exact preparation and confirm this internal target.</label></fieldset>
 {!pending&&<button style={button} disabled={disabled||busy||!valid}>Save separately reviewed targets</button>}</form>
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(pending,false)}>Check original preparation target receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
