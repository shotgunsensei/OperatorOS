'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Source={unitId:string;unitVersion:number;assetId:string;assetVersion:number};
type Basis={tenantId:string;facts:Source&{assetTag:string;assetTitle:string;condition:string;observation:string;category:string};observationDigest:string};
type Command=Source&{requestId:string;observationDigest:string;priority:string;dueDate:string;reviewedRecordedCondition:true};
export default function PropertyAssetConditionFollowup({tenantId,asset,unit,disabled,onChanged}:{tenantId:string;asset:Row;unit:Row;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [basis,setBasis]=useState<Basis|null>(null),[priority,setPriority]=useState('standard'),[dueDate,setDueDate]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const source={unitId:unit.id,unitVersion:unit.version,assetId:asset.id,assetVersion:asset.version};
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setBasis(null);setConfirmed(false);setPending(null);setBusy(false);setMessage('');setDueDate('');setPriority('standard');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user,unit.id,unit.version,asset.id,asset.version]);
 async function run(op:(api:(path:string,body?:object)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact recorded condition is unavailable, already has open work, or changed. Review current records or check the original receipt.');}finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 function load(){setBasis(null);setConfirmed(false);void run(async(api,current)=>{const r=await api('/asset-condition-followup-review',source) as Basis;if(r.tenantId!==tenantId||!r.facts||r.facts.assetId!==asset.id||r.facts.assetVersion!==asset.version||r.facts.unitId!==unit.id||r.facts.unitVersion!==unit.version||r.facts.assetTag!==asset.data.assetTag||r.facts.assetTitle!==asset.title||r.facts.condition!==asset.data.condition||r.facts.observation!==asset.data.conditionNote||r.facts.category!==asset.data.category||!/^[a-f0-9]{64}$/.test(r.observationDigest))throw Error();if(current())setBasis(r);});}
 function save(write:boolean){
  const cmd:Command|null=write&&basis?{...source,requestId:crypto.randomUUID(),observationDigest:basis.observationDigest,priority,dueDate,reviewedRecordedCondition:true}:pending;
  if(!cmd||write&&(!confirmed||!dueDate||pending))return;
  void run(async(api,current)=>{
   if(write){setPending(cmd);try{await api('/asset-condition-followup',cmd);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setBasis(null);setConfirmed(false);}throw e;}}}
   const {receipt:r}=await api('/asset-condition-followup-receipts/'+cmd.requestId);
   if(!r||!uuid(r.id)||!uuid(r.workId)||r.workVersion!==1||r.requestId!==cmd.requestId||r.assetId!==cmd.assetId||r.assetVersion!==cmd.assetVersion||r.unitId!==cmd.unitId||r.unitVersion!==cmd.unitVersion||r.observationDigest!==cmd.observationDigest||r.priority!==cmd.priority||r.dueDate!==cmd.dueDate)throw Error();
   if(current()){setPending(null);setBasis(null);setConfirmed(false);setMessage('Created separate unassigned work from the exact existing condition. No new observation or schedule recorded. Receipt '+r.id);onChanged();}
  });
 }
 if(!user||asset.status!=='active'||!['attention','out_of_service'].includes(String(asset.data.condition))||typeof asset.data.conditionNote!=='string'||asset.data.conditionNote.trim().length<8)return null;
 return <section aria-label="Follow up recorded asset condition" style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}>
 <h4>Use recorded condition to start work</h4><p>Review the existing asset observation rather than typing it again. Creates separate ordinary unassigned work only; no new inspection, diagnosis or dispatch.</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={load}>Review recorded condition</button>
 {basis&&<><p>{basis.facts.assetTitle} · {basis.facts.assetTag} · {basis.facts.condition} · {basis.facts.observation}</p>
 <label>Work priority<select value={priority} disabled={!!pending||busy} onChange={e=>{setPriority(e.target.value);setConfirmed(false);}} style={{width:'100%'}}>{['standard','planned','urgent'].map(v=><option key={v}>{v}</option>)}</select></label>
 <label>Work due date<input type="date" value={dueDate} disabled={!!pending||busy} onChange={e=>{setDueDate(e.target.value);setConfirmed(false);}} style={{width:'100%'}}/></label>
 {!pending&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> This recorded observation requires ordinary maintenance. I reviewed its exact asset and version.</label>
 <button type="button" style={button} disabled={disabled||busy||!confirmed||!dueDate} onClick={()=>save(true)}>Create work from recorded observation</button></>}</>}
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(false)}>Check original condition follow-up receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section>;
}
