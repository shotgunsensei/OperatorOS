'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord as Row} from './useIndustryRecords';
const base='/api/modules/hoa-property-management/industry-operations/internal-maintenance';
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={minHeight:44,width:'100%',whiteSpace:'normal' as const,boxSizing:'border-box' as const};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const categories=['plumbing','electrical','exterior','grounds','common_area','other'];
type Target={unitId:string;unitVersion:number;assetId?:string;assetVersion?:number};
type Input={requestId:string;units:Target[];title:string;category:string;priority:string;description:string;dueDate:string;observedEachConfirmed:true};
type Receipt={id:string;requestId:string;orders:(Target&{workId:string;workVersion:number;title:string;dueDate:string;status:string})[]};
export default function PropertyMaintenanceIntakeBatch({tenantId,units,assets,disabled,onChanged}:{tenantId:string;units:Row[];assets?:Row[];disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [chosen,setChosen]=useState<string[]>([]),[title,setTitle]=useState(''),[category,setCategory]=useState('common_area'),[priority,setPriority]=useState('standard'),[description,setDescription]=useState(''),[dueDate,setDueDate]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Input|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setChosen([]);setTitle('');setCategory('common_area');setPriority('standard');setDescription('');setDueDate('');setConfirmed(false);setPending(null);setReceipt(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};document.addEventListener('visibilitychange',hide);window.addEventListener('offline',clear);window.addEventListener('storage',clear);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user]);
 const currentUnits=units.filter(u=>u.tenantId===tenantId&&u.status==='active');
 const available=assets?assets.filter(a=>a.tenantId===tenantId&&a.status==='active'&&currentUnits.some(u=>u.id===a.data.unitId)).map(a=>{const u=currentUnits.find(u=>u.id===a.data.unitId)!;return {id:a.id,label:a.title+' · '+String(a.data.assetTag)+' · '+String(u.data.propertyName)+' / '+String(u.data.unitCode),target:{unitId:u.id,unitVersion:u.version,assetId:a.id,assetVersion:a.version}};}):currentUnits.map(u=>({id:u.id,label:String(u.data.propertyName)+' / '+String(u.data.unitCode),target:{unitId:u.id,unitVersion:u.version}}));
 const selected=available.filter(u=>chosen.includes(u.id));
 const valid=selected.length===chosen.length&&selected.length>=2&&selected.length<=10&&title.trim().length>=2&&description.trim().length>=8&&!!dueDate;
 function changed(){setConfirmed(false);setReceipt(null);}
 function save(write:boolean){
  const cmd:Input|null=write?{requestId:crypto.randomUUID(),units:selected.map(u=>u.target),title:title.trim(),category,priority,description:description.trim(),dueDate,observedEachConfirmed:true}:pending;
  if(!cmd||!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId||write&&(!valid||!confirmed||pending))return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setMessage('');
  const api=async(path:string,body?:object)=>{if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!current())throw Object.assign(Error(),{status:r.status});return r.json();};
  void (async()=>{try{
   if(write){setPending(cmd);try{await api('/intake-batch',cmd);}catch(e){if([400,403,404,409].includes((e as {status?:number}).status??0)){if(current()){setPending(null);setConfirmed(false);}throw e;}}}
   const {receipt:r}=await api('/intake-batch-receipts/'+cmd.requestId) as {receipt:Receipt};
   if(!r||!uuid(r.id)||r.requestId!==cmd.requestId||!Array.isArray(r.orders)||r.orders.length!==cmd.units.length||new Set(r.orders.map(o=>o.workId)).size!==r.orders.length||!cmd.units.every(u=>r.orders.some(o=>o.unitId===u.unitId&&o.unitVersion===u.unitVersion&&o.assetId===u.assetId&&o.assetVersion===u.assetVersion&&uuid(o.workId)&&o.workVersion===1&&o.status==='reported'&&o.title===cmd.title&&o.dueDate===cmd.dueDate)))throw Error();
   if(current()){setReceipt(r);setPending(null);setChosen([]);setConfirmed(false);setTitle('');setDescription('');setDueDate('');setMessage('Created '+r.orders.length+' separate reported maintenance orders. Assign and schedule each when ready.');onChanged();}
  }catch{if(current())setMessage('Exact intake was not verified. Check the original receipt or refresh and review for an existing open order.');}finally{if(running.current===c){running.current=null;setBusy(false);}}})();
 }
 if(!user||!uuid(tenantId))return null;
 return <details style={{...pane,border:'1px solid currentColor',padding:12,borderRadius:8}}><summary>{assets?'Create ordinary work for several registered assets':'Report the same observed issue at multiple locations'}</summary><section aria-label={assets?'Multi-asset maintenance intake':'Multi-location maintenance intake'} style={pane}>
 <p>{assets?'Enter the same actual work need once for 2–10 current physical assets, each pinned to its reviewed tag/location/version.':'Enter a shared operational issue once for 2–10 distinct locations where it was actually observed.'} Creates separate unassigned native orders with independent completion. No private resident details, preventive inspection claim or external notice.</p>
 <fieldset disabled={disabled||busy||!!pending} style={pane}><label>Issue title<input value={title} maxLength={160} onChange={e=>{setTitle(e.target.value);changed();}} style={button}/></label>
 <label>Category<select value={category} onChange={e=>{setCategory(e.target.value);changed();}} style={button}>{categories.map(c=><option key={c} value={c}>{c.replace('_',' ')}</option>)}</select></label>
 <label>Priority<select value={priority} onChange={e=>{setPriority(e.target.value);changed();}} style={button}>{['urgent','standard','planned'].map(c=><option key={c} value={c}>{c}</option>)}</select></label>
 <label>Shared observed issue<textarea value={description} maxLength={2000} rows={3} onChange={e=>{setDescription(e.target.value);changed();}} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <label>Shared due date<input type="date" value={dueDate} max="2099-12-31" onChange={e=>{setDueDate(e.target.value);changed();}} style={button}/></label>
 {available.map(u=><label key={u.id}><input type="checkbox" checked={chosen.includes(u.id)} disabled={!chosen.includes(u.id)&&chosen.length>=10} onChange={e=>{setChosen(prior=>e.target.checked?[...prior,u.id]:prior.filter(id=>id!==u.id));changed();}}/> {u.label}</label>)}
 <label><input type="checkbox" checked={confirmed} disabled={!valid} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed all {selected.length} {assets?'physical assets':'locations'} and observed this same work need at each. These are separate ordinary maintenance orders.</label></fieldset>
 {!pending&&<button type="button" style={button} disabled={disabled||busy||!valid||!confirmed} onClick={()=>save(true)}>Create selected maintenance orders</button>}
 {pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>save(false)}>Check original intake receipt</button>}
 {message&&<p role="status">{message}</p>}{receipt&&<p>Original intake receipt: {receipt.id}</p>}
 </section></details>;
}
