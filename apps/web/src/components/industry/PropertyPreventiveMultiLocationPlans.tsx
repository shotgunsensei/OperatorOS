'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
const root='/api/modules/hoa-property-management/preventive-work-orders';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
type Asset={id:string;version:number;title:string;assetTag:string;unitId:string;unitVersion:number;propertyName:string;unitCode:string};
type Command={checkScope:string;intervalDays:number;firstDue:string;confirmed:true;assets:{planId:string;assetId:string;assetVersion:number;assetLabel:string;unitId:string;unitVersion:number}[]};
type Pending={batchId:string;body:Command};
export default function PropertyPreventiveMultiLocationPlans({tenantId,disabled,onChanged}:{tenantId:string;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [assets,setAssets]=useState<Asset[]>([]),[loaded,setLoaded]=useState(false),[more,setMore]=useState(false),[chosen,setChosen]=useState<string[]>([]),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setAssets([]);setLoaded(false);setMore(false);setChosen([]);setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 async function run(op:(api:(path:string,body?:object,method?:string)=>Promise<any>,current:()=>boolean)=>Promise<void>){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object,method=body?'PUT':'GET')=>{if(!current())throw Error();const r=await fetch(root+path,{method,signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  try{await op(api,current);}catch{if(current())setMessage('Exact equipment schedules could not be verified. Refresh changed equipment or check the original batch.');}finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 function load(){if(pending)return;setAssets([]);setChosen([]);setLoaded(false);void run(async(api,current)=>{const r=await api('/multi-location-bound-options');if(r.tenantId!==tenantId||typeof r.more!=='boolean'||!Array.isArray(r.assets)||r.assets.length>100||!r.assets.every((a:Asset)=>uuid(a.id)&&uuid(a.unitId)&&[a.version,a.unitVersion].every(n=>Number.isInteger(n)&&n>0)&&[a.title,a.assetTag,a.propertyName,a.unitCode].every(s=>typeof s==='string'))||new Set(r.assets.map((a:Asset)=>a.id)).size!==r.assets.length)throw Error();if(current()){setAssets(r.assets);setMore(r.more);setLoaded(true);}});}
 const selected=assets.filter(a=>chosen.includes(a.id));
 const valid=selected.length>=2&&selected.length<=8&&new Set(selected.map(a=>a.unitId)).size>=2;
 function save(cmd:Pending,write:boolean){
  void run(async(api,current)=>{
   const path='/multi-location-bound-batches/'+cmd.batchId;
   if(write){setPending(cmd);try{await api(path,cmd.body);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setAssets([]);setChosen([]);setLoaded(false);}throw e;}}}
   const d=await api(path+'/recover',cmd.body,'POST'),b=cmd.body;
   if(d.batchId!==cmd.batchId||!Array.isArray(d.receipts)||d.receipts.length!==b.assets.length||!b.assets.every(a=>d.receipts.filter((r:Command['assets'][number]&{checkScope:string;intervalDays:number;firstDue:string;bindingDigest:string})=>r.planId===a.planId&&r.assetId===a.assetId&&r.assetVersion===a.assetVersion&&r.assetLabel===a.assetLabel&&r.unitId===a.unitId&&r.unitVersion===a.unitVersion&&r.checkScope===b.checkScope&&r.intervalDays===b.intervalDays&&r.firstDue===b.firstDue&&/^[a-f0-9]{64}$/.test(r.bindingDigest)).length===1))throw Error();
   if(current()){setPending(null);setChosen([]);setAssets([]);setLoaded(false);setMessage('Created '+b.assets.length+' separate native recurring schedules, each pinned to its exact asset and location. No work order or automatic generation.');onChanged();}
  });
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!valid||pending||busy||disabled)return;const f=new FormData(e.currentTarget);if(f.get('confirmed')!=='on')return;
  save({batchId:crypto.randomUUID(),body:{checkScope:String(f.get('scope')).trim(),intervalDays:Number(f.get('interval')),firstDue:String(f.get('due')),confirmed:true,assets:selected.map(a=>({planId:crypto.randomUUID(),assetId:a.id,assetVersion:a.version,unitId:a.unitId,unitVersion:a.unitVersion,assetLabel:String(f.get(a.id+'label')).trim()}))}},true);}
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>Set up common inspection cadence across locations</summary><section aria-label="Multi-location bound preventive schedules" style={pane}>
 <p>Choose 2–8 physical assets at two or more verified locations with the same actual inspection scope and cadence. Separate native plans and bindings. No automatic work generation or notices.</p>
 <button type="button" style={button} disabled={disabled||busy||!!pending} onClick={load}>Load registered equipment across locations</button>
 {loaded&&!assets.length&&<p>No current registered assets available.</p>}{more&&<p>First 100 active equipment records shown; use the single-location workdesk for unlisted equipment.</p>}
 <form style={pane} onSubmit={submit}><fieldset disabled={disabled||busy||!!pending} style={pane}>
 {assets.map(a=><label key={a.id}><input type="checkbox" checked={chosen.includes(a.id)} disabled={!chosen.includes(a.id)&&chosen.length>=8} onChange={e=>setChosen(prior=>e.target.checked?[...prior,a.id]:prior.filter(id=>id!==a.id))}/> {a.propertyName} / {a.unitCode} · {a.title} · {a.assetTag}</label>)}
 {selected.map(a=><label key={a.id}>Schedule label for {a.assetTag}<input name={a.id+'label'} required minLength={2} maxLength={100} defaultValue={a.title.slice(0,100)} style={{width:'100%'}}/></label>)}
 {selected.length>=2&&<><label>Shared actual check scope<textarea name="scope" rows={3} required minLength={8} maxLength={1000} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <label>Shared interval in days<input name="interval" type="number" min={1} max={366} required/></label><label>First due date<input name="due" type="date" min="2000-01-01" max="2099-12-31" required/></label>
 <label><input name="confirmed" type="checkbox" required/> I reviewed each location, physical asset and the common inspection scope and cadence.</label></>}</fieldset>
 {!pending&&<button style={button} disabled={disabled||busy||!valid}>Create reviewed schedules across locations</button>}</form>
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(pending,false)}>Check original multi-location schedule receipt</button>}
 {message&&<p role="status">{message}</p>}
 </section></details>;
}
