'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import PropertyPreventiveBoundPlanBatch from './PropertyPreventiveBoundPlanBatch';
import PropertyPreventiveMultiLocationPlans from './PropertyPreventiveMultiLocationPlans';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Asset={id:string;version:number;title:string;assetTag:string};
type Unit={id:string;name:string};
type Command={unitId:string;assetId:string;assetVersion:number;assetLabel:string;checkScope:string;intervalDays:number;firstDue:string;confirmed:true};
type Draft={planId:string;body:Command};
const root='/api/modules/hoa-property-management/preventive-work-orders';
const field={display:'grid',gap:4,minWidth:0} as const;
export default function PropertyPreventiveBoundPlan({tenantId,units,disabled,onChanged}:{tenantId:string;units:Unit[];disabled:boolean;onChanged:()=>void}){
 const [unit,setUnit]=useState('');
 const [assets,setAssets]=useState<Asset[]>([]);
 const [assetId,setAssetId]=useState('');
 const [more,setMore]=useState(false);
 const [label,setLabel]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [retry,setRetry]=useState<Draft|null>(null);
 const [batchLocked,setBatchLocked]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const eligible=units.some(u=>u.id===unit);
 const asset=assets.find(a=>a.id===assetId);
 const locked=disabled||busy||!!retry||batchLocked;
 async function request<T>(path:string,signal:AbortSignal,body?:Command):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
  const response=await fetch(root+path,{signal,credentials:'same-origin',cache:'no-store',redirect:'error',method:body?'PUT':'GET',
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw Error('Organization changed.');
  if(!response.ok)throw Object.assign(Error(response.status===409?'Asset or schedule changed. Check the register before trying again.':'Unable to verify the schedule.'),{status:response.status});
  return await response.json() as T;
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  void fn(c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Unable to confirm the schedule.');}).finally(()=>{if(active.current===c){active.current=null;setBusy(false);}});
 }
 function load(id:string){
  setUnit(id);setAssets([]);setAssetId('');setLabel('');setMore(false);
  if(!id)return;
  run(async signal=>{
   const result=await request<{unitId:string;assets:Asset[];more:boolean}>('/bound-plan-options?unitId='+encodeURIComponent(id),signal);
   if(signal.aborted)return;
   if(result.unitId!==id||!Array.isArray(result.assets)||result.assets.some(a=>!a.id||!Number.isInteger(a.version)||a.version<1))throw Error('Unverified asset list.');
   setAssets(result.assets);setMore(result.more===true);
  });
 }
 function save(draft:Draft){
  run(async signal=>{
   try{
    const {confirmed:_,...fields}=draft.body;
    const result=await request<Omit<Command,'confirmed'>&{planId:string;bindingDigest:string}>('/bound-plans/'+encodeURIComponent(draft.planId),signal,draft.body);
    if(signal.aborted)return;
    if(result.planId!==draft.planId||Object.entries(fields).some(([k,v])=>result[k as keyof typeof fields]!==v)||!/^[a-f0-9]{64}$/.test(result.bindingDigest))throw Error('Unconfirmed exact schedule.');
    setRetry(null);setNotice('Recurring plan and physical asset binding saved together. No work order or automatic generation enabled.');
    setAssetId('');setLabel('');onChanged();
   }catch(e){
    if(signal.aborted)return;
    const status=(e as {status?:number})?.status;
    if(status&&[400,401,403,404,409].includes(status)){setRetry(null);setAssets([]);setAssetId('');}
    else setRetry(draft);
    throw e;
   }
  });
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(locked||!eligible||!asset)return;
  const form=new FormData(e.currentTarget);
  if(form.get('confirmed')!=='on')return;
  save({planId:crypto.randomUUID(),body:{unitId:unit,assetId:asset.id,assetVersion:asset.version,assetLabel:label.trim(),
   checkScope:String(form.get('scope')??'').trim(),intervalDays:Number(form.get('interval')),firstDue:String(form.get('due')??''),confirmed:true}});
 }
 return <section aria-label="Create bound preventive schedule" style={{...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0}}>
  <h3 style={{margin:0}}>Schedule a registered asset</h3><p>Choose actual equipment and define its inspection cadence in one save. Neither a work order nor automatic generation is enabled.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {retry&&<button type="button" disabled={disabled||busy} style={buttonStyles.secondary} onClick={()=>save(retry)}>Retry exact schedule and binding</button>}
  <form style={field} onSubmit={submit}>
   <label style={field}>Asset location<select value={eligible?unit:''} disabled={locked} onChange={e=>load(e.currentTarget.value)}>
    <option value="">Choose an active unit</option>{units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
   </select></label>
   {eligible&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>load(unit)}>Refresh assets at this location</button>}
   {more&&<small>Only the first 50 active equipment records are listed. The list is capped; unlisted equipment cannot be selected here.</small>}
   <label style={field}>Registered equipment<select required value={assetId} disabled={locked||!eligible||!assets.length} onChange={e=>{const id=e.currentTarget.value;setAssetId(id);setLabel(assets.find(a=>a.id===id)?.title.slice(0,100)??'');}}>
    <option value="">Choose exact equipment</option>{assets.map(a=><option key={a.id} value={a.id}>{a.title} · {a.assetTag}</option>)}
   </select></label>
   <label style={field}>Schedule label<input required minLength={2} maxLength={100} value={label} disabled={locked} onChange={e=>setLabel(e.currentTarget.value)}/></label>
   <label style={field}>Inspection scope<textarea name="scope" minLength={8} maxLength={1000} required disabled={locked}/></label>
   <label style={field}>Bound inspection interval (days)<input name="interval" type="number" min={1} max={366} required disabled={locked}/></label>
   <label style={field}>Bound inspection first due date<input name="due" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
   <label><input key={unit+':'+assetId+':'+(asset?.version??0)} name="confirmed" type="checkbox" required disabled={locked||!asset}/> I reviewed the actual asset and this inspection scope and cadence.</label>
   <button disabled={locked||!asset||!eligible} style={buttonStyles.primary}>Save schedule and bind equipment</button>
  </form>
  <PropertyPreventiveMultiLocationPlans tenantId={tenantId} disabled={locked} onChanged={onChanged}/>
  {eligible&&assets.length>=2&&<PropertyPreventiveBoundPlanBatch key={unit} tenantId={tenantId} unitId={unit} assets={assets} disabled={disabled||busy||!!retry} onChanged={onChanged} onPendingChange={setBatchLocked}/>}
 </section>;
}
