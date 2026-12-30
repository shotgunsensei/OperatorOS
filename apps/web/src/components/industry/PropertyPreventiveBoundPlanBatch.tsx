'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Asset={id:string;version:number;title:string;assetTag:string};
type Command={unitId:string;checkScope:string;intervalDays:number;firstDue:string;confirmed:true;assets:{planId:string;assetId:string;assetVersion:number;assetLabel:string}[]};
type Receipt=Command['assets'][number]&{unitId:string;checkScope:string;intervalDays:number;firstDue:string;bindingDigest:string};
export default function PropertyPreventiveBoundPlanBatch({tenantId,unitId,assets,disabled,onChanged,onPendingChange}:{tenantId:string;unitId:string;assets:Asset[];disabled:boolean;onChanged:()=>void;onPendingChange:(value:boolean)=>void}){
 const [chosen,setChosen]=useState<Asset[]>([]),[pending,setPending]=useState<{batchId:string;body:Command}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>{active.current?.abort();onPendingChange(false);},[onPendingChange]);
 const stale=chosen.some(a=>!assets.some(v=>v.id===a.id&&v.version===a.version));
 async function run(command:{batchId:string;body:Command},recover=false){
  if(disabled||active.current||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setPending(command);onPendingChange(true);setMessage('');
  try{
   const res=await fetch('/api/modules/hoa-property-management/preventive-work-orders/bound-plan-batches/'+encodeURIComponent(command.batchId)+(recover?'/recover':''),{method:recover?'POST':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command.body)});
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok){if([401,403,404].includes(res.status)||!pending&&!recover&&[400,409].includes(res.status)){setPending(null);onPendingChange(false);}throw Error();}
   const d=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   const b=command.body;if(d.batchId!==command.batchId||d.unitId!==b.unitId||!Array.isArray(d.receipts)||d.receipts.length!==b.assets.length||!b.assets.every(a=>d.receipts.filter((r:Receipt)=>r.planId===a.planId&&r.assetId===a.assetId&&r.assetVersion===a.assetVersion&&r.assetLabel===a.assetLabel&&r.unitId===b.unitId&&r.checkScope===b.checkScope&&r.intervalDays===b.intervalDays&&r.firstDue===b.firstDue&&/^[a-f0-9]{64}$/.test(r.bindingDigest)).length===1))throw Error();
   setPending(null);onPendingChange(false);setChosen([]);setMessage('Each exact equipment schedule and binding was saved together. No work order, automatic generation or notice was created.');onChanged();
  }catch{if(!ctl.signal.aborted)setMessage('The exact bound schedules could not be confirmed. Refresh changed equipment or check the original batch before a retry.');}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(pending||stale||chosen.length<2||chosen.length>8)return;const f=new FormData(e.currentTarget);
  if(f.get('confirm')!=='on')return;void run({batchId:crypto.randomUUID(),body:{unitId,checkScope:String(f.get('scope')).trim(),intervalDays:Number(f.get('interval')),firstDue:String(f.get('due')),confirmed:true,assets:chosen.map(a=>({planId:crypto.randomUUID(),assetId:a.id,assetVersion:a.version,assetLabel:String(f.get(a.id+'label')).trim()}))}});
 }
 return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Schedule multiple registered assets at this location</summary>
 <p>Choose 2–8 existing pieces of equipment that share one verified inspection scope, interval and first due date. Separate native recurring plans stay attached to their exact asset IDs and versions. No automatic work generation.</p>
 {message&&<p role="status">{message}</p>}{stale&&<p role="alert">Equipment changed. Clear and reselect the exact current assets.</p>}
 <form onSubmit={submit} style={{display:'grid',gap:space.sm}}><fieldset disabled={busy||disabled||!!pending} style={{minWidth:0,maxHeight:280,overflowY:'auto',display:'grid',gap:space.sm}}><legend>Registered equipment ({chosen.length}/8)</legend>
 {assets.map(a=><label key={a.id}><input type="checkbox" checked={chosen.some(v=>v.id===a.id)} disabled={!chosen.some(v=>v.id===a.id)&&chosen.length>=8} onChange={e=>{const checked=e.currentTarget.checked;setChosen(old=>checked?[...old,a]:old.filter(v=>v.id!==a.id));}}/> {a.title} · {a.assetTag}</label>)}</fieldset>
 <fieldset disabled={busy||disabled||!!pending||stale} style={{display:'grid',gap:space.sm,minWidth:0}}>
 {chosen.map(a=><label key={a.id+':'+a.version}>Schedule label for {a.assetTag}<input name={a.id+'label'} required minLength={2} maxLength={100} defaultValue={a.title.slice(0,100)}/></label>)}
 <label>Shared verified inspection scope<textarea name="scope" required minLength={8} maxLength={1000} rows={3}/></label>
 <label>Shared interval in days<input name="interval" type="number" min={1} max={366} required/></label>
 <label>Shared initial due date<input type="date" name="due" min="2000-01-01" max="2099-12-31" required/></label>
 <label><input type="checkbox" name="confirm" required/> I verified every selected physical asset and that this exact cadence and scope apply.</label></fieldset>
 {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void run(pending,true)}>Check original bound schedule batch</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void run(pending)}>Retry exact bound schedules</button></>:<><button style={buttonStyles.primary} disabled={busy||disabled||stale||chosen.length<2}>Save all reviewed bound schedules</button><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>setChosen([])}>Clear asset selection</button></>}
 </form></details>;
}
