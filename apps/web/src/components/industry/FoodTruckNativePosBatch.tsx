'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodNativePosCapDesk,type FoodNativePosCapBatchInput,
  type FoodNativePosAdjustmentBatchInput,type FoodNativePosReconciliation,type FoodNativePosCapBatchReceipt,type FoodNativePosAdjustmentBatchReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box' as const};
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const,padding:12};
type Marker={id:string;kind:'activate';input:FoodNativePosCapBatchInput}|{id:string;kind:'adjust';input:FoodNativePosAdjustmentBatchInput;
  expected:{capId:string;effective:number;used:number}[]};
const hash=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const rawUnits=(v:string|undefined)=>v!==undefined&&/^\d{1,5}$/.test(v)&&Number(v)<=10000;
function validMarker(m:Marker,desk:FoodNativePosCapDesk){
 if(!m||!uuid.test(m.id)||!m.input||!Array.isArray(m.input.items)||m.input.items.length<2||m.input.items.length>20)return false;
 if(m.kind==='activate')return m.input.menuId===desk.menuId&&m.input.planRevision===desk.planRevision&&m.input.windowStart===desk.windowStart&&m.input.windowEnd===desk.windowEnd&&
  m.input.confirmNativeEnforcement===true&&new Set(m.input.items.map(c=>c.itemId)).size===m.input.items.length&&m.input.items.every(c=>desk.items.some(i=>i.id===c.itemId)&&integer(c.quantity,0,10000));
 if(m.kind!=='adjust'||m.input.confirmed!==true||typeof m.input.reason!=='string'||m.input.reason.length<5||m.input.reason.length>240||
  !Array.isArray(m.expected)||m.expected.length!==m.input.items.length||new Set(m.input.items.map(c=>c.capId)).size!==m.input.items.length)return false;
 return m.input.items.every(c=>uuid.test(c.capId)&&hash.test(c.basis)&&['add','remove'].includes(c.direction)&&integer(c.units,1,10000)&&
  desk.caps.some(d=>d.id===c.capId)&&m.expected.some(e=>e.capId===c.capId&&integer(e.effective,0,10000)&&integer(e.used,0,e.effective)));
}
function verifiesActivation(r:FoodNativePosCapBatchReceipt,m:Extract<Marker,{kind:'activate'}>,d:FoodNativePosCapDesk){
 return r?.batchId===m.id&&r.stationId===d.stationId&&r.stopId===d.stopId&&Number.isFinite(Date.parse(r.recordedAt))&&
  Array.isArray(r.caps)&&r.caps.length===m.input.items.length&&new Set(r.caps.map(c=>c.id)).size===r.caps.length&&
  m.input.items.every(i=>r.caps.some(c=>uuid.test(c.id)&&c.stationId===d.stationId&&c.stopId===d.stopId&&c.planRevision===m.input.planRevision&&
   c.menuId===m.input.menuId&&c.windowStart===m.input.windowStart&&c.windowEnd===m.input.windowEnd&&c.itemId===i.itemId&&c.quantity===i.quantity));
}
function verifiesAdjustment(r:FoodNativePosAdjustmentBatchReceipt,m:Extract<Marker,{kind:'adjust'}>,d:FoodNativePosCapDesk){
 return r?.batchId===m.id&&r.stopId===d.stopId&&r.stationId===d.stationId&&Number.isFinite(Date.parse(r.recordedAt))&&
  Array.isArray(r.adjustments)&&r.adjustments.length===m.input.items.length&&new Set(r.adjustments.map(a=>a.id)).size===r.adjustments.length&&
  m.input.items.every(i=>{const a=r.adjustments.find(v=>v.capId===i.capId),e=m.expected.find(v=>v.capId===i.capId);
   return !!a&&!!e&&uuid.test(a.id)&&a.stationId===d.stationId&&a.stopId===d.stopId&&a.basis===i.basis&&a.direction===i.direction&&a.units===i.units&&
    a.reason===m.input.reason&&a.before===e.effective&&a.used===e.used&&a.after===e.effective+(i.direction==='add'?i.units:-i.units);});
}
export default function FoodTruckNativePosBatch({tenant,desk,disabled,onBlocked,onRecorded}:{tenant:string;desk:FoodNativePosCapDesk;disabled:boolean;onBlocked:(b:boolean)=>void;onRecorded:()=>Promise<unknown>}){
 const key='operatoros:food-native-pos-batch:'+JSON.stringify([tenant,desk.stopId,desk.stationId,desk.menuId,desk.planRevision,desk.windowStart,desk.windowEnd]);
 const [mode,setMode]=useState<'activate'|'adjust'>('activate'),[draft,setDraft]=useState<Record<string,string>>({}),[confirm,setConfirm]=useState(false),
  [selected,setSelected]=useState<string[]>([]),[reports,setReports]=useState<FoodNativePosReconciliation[]>([]),[changes,setChanges]=useState<Record<string,{direction:'add'|'remove';units:string}>>({}),
  [reason,setReason]=useState(''),[pending,setPending]=useState<Marker|null>(null),[unreadable,setUnreadable]=useState(false),[busy,setBusy]=useState(false),
  [fault,setFault]=useState(''),[notice,setNotice]=useState('');
 const lock=useRef(false);
 function readMarker(){const raw=sessionStorage.getItem(key);if(raw===null)return null;const m=JSON.parse(raw) as Marker;if(!validMarker(m,desk))throw Error('Original native batch could not be verified.');return m;}
 useEffect(()=>{try{const m=readMarker();setPending(m);onBlocked(!!m);}
  catch{setUnreadable(true);onBlocked(true);}},[key]); // eslint-disable-line react-hooks/exhaustive-deps
 const blocked=disabled||busy||!!pending||unreadable;
 const caps=desk.caps.filter(c=>c.menuId===desk.menuId&&c.planRevision===desk.planRevision&&c.windowStart===desk.windowStart&&c.windowEnd===desk.windowEnd);
 const available=desk.items.filter(i=>!caps.some(c=>c.itemId===i.id));
 const activation=available.filter(i=>draft[i.id]!==undefined&&draft[i.id]!=='');
 const toAdjust=reports.filter(r=>changes[r.cap.id]?.units);
 const activationValid=desk.activationEnabled&&activation.length>=2&&activation.length<=20&&activation.every(i=>rawUnits(draft[i.id]))&&confirm;
 const adjustValid=desk.activationEnabled&&toAdjust.length>=2&&toAdjust.length<=20&&reason.trim().length>=5&&confirm&&toAdjust.every(r=>{
  const c=changes[r.cap.id];return r.adjustmentEnabled&&rawUnits(c.units)&&Number(c.units)>0&&Number(c.units)<=(c.direction==='add'?10000-r.effective:r.remaining);});
 async function execute(m:Marker){
  if(lock.current||disabled||getActiveTenantId()!==tenant)return;
  lock.current=true;setBusy(true);setFault('');setNotice('');onBlocked(true);
  try{
   if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error('The original native batch did not match its saved reference.');
   if(m.kind==='activate'){
    const r=await api.activateNativePosCapBatch(tenant,desk.stopId,desk.stationId,m.id,m.input);
    if(getActiveTenantId()!==tenant||!verifiesActivation(r,m,desk))throw Error('Exact activation batch receipt not confirmed.');
   }else{
    const r=await api.adjustNativePosCapBatch(tenant,desk.stopId,desk.stationId,m.id,m.input);
    if(getActiveTenantId()!==tenant||!verifiesAdjustment(r,m,desk))throw Error('Exact adjustment batch receipt not confirmed.');
   }
   sessionStorage.removeItem(key);setPending(null);onBlocked(false);setDraft({});setChanges({});setReports([]);setSelected([]);setConfirm(false);setReason('');
   setNotice(m.kind==='activate'?'Selected native allowances enabled together.':'Selected native allowances adjusted together. Prior payments and ingredient stock unchanged.');
   try{await onRecorded();}catch{setFault('Original batch recorded. Refresh native limits to reload the current desk.');}
  }catch(e){
   const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['NATIVE_POS_CAP_SCOPE','NATIVE_POS_CAP_PRIOR_ORDERS','NATIVE_POS_CAP_OFFLINE','NATIVE_POS_CAP_DISABLED','NATIVE_POS_CAP_ADJUSTMENT_CHANGED','NATIVE_POS_CAP_ADJUSTMENT_LIMIT'].includes(code)){
    sessionStorage.removeItem(key);setPending(null);setReports([]);setChanges({});setConfirm(false);onBlocked(false);
   }
   setFault(e instanceof Error?e.message:e&&typeof e==='object'&&'error' in e?String(e.error):'Batch not confirmed. Retry the exact original reference.');
  }finally{lock.current=false;setBusy(false);}
 }
 function begin(m:Marker){
  try{sessionStorage.setItem(key,JSON.stringify(m));if(JSON.stringify(readMarker())!==JSON.stringify(m))throw Error();
   setPending(m);onBlocked(true);void execute(m);}
  catch{setUnreadable(true);onBlocked(true);setFault('Could not preserve the original batch; no request was sent.');}
 }
 function submit(e:FormEvent){e.preventDefault();if(blocked||getActiveTenantId()!==tenant)return;
  if(mode==='activate'&&activationValid)begin({kind:'activate',id:crypto.randomUUID(),input:{menuId:desk.menuId,planRevision:desk.planRevision,
   windowStart:desk.windowStart,windowEnd:desk.windowEnd,confirmNativeEnforcement:true,items:activation.map(i=>({itemId:i.id,quantity:Number(draft[i.id])})).sort((a,b)=>a.itemId.localeCompare(b.itemId))}});
  if(mode==='adjust'&&adjustValid)begin({kind:'adjust',id:crypto.randomUUID(),input:{confirmed:true,reason:reason.trim(),items:toAdjust.map(r=>({capId:r.cap.id,basis:r.basis,
   direction:changes[r.cap.id].direction,units:Number(changes[r.cap.id].units)})).sort((a,b)=>a.capId.localeCompare(b.capId))},
   expected:toAdjust.map(r=>({capId:r.cap.id,effective:r.effective,used:r.used})).sort((a,b)=>a.capId.localeCompare(b.capId))});
 }
 async function review(){
  if(blocked||selected.length<2||selected.length>20||lock.current)return;
  lock.current=true;setBusy(true);setFault('');setReports([]);setChanges({});setConfirm(false);
  try{
   const result=await Promise.all(selected.map(id=>api.nativePosReconciliation(tenant,desk.stopId,desk.stationId,id)));
   if(getActiveTenantId()!==tenant||result.some((r,i)=>r.cap.id!==selected[i]||r.cap.stationId!==desk.stationId||r.cap.stopId!==desk.stopId||
     r.cap.menuId!==desk.menuId||r.cap.planRevision!==desk.planRevision||r.cap.windowStart!==desk.windowStart||r.cap.windowEnd!==desk.windowEnd||
     !hash.test(r.basis)||!integer(r.effective,0,10000)||!integer(r.used,0,r.effective)||r.remaining!==r.effective-r.used))throw Error('Exact current allowances did not verify.');
   setReports(result);
  }catch(e){setFault(e instanceof Error?e.message:'Could not review selected allowances.');}
  finally{lock.current=false;setBusy(false);}
 }
 if(!pending&&!unreadable&&!desk.activationEnabled)return null;
 return <section aria-label="Batch native stock allowances" style={panel}>
  <h4 style={{margin:0}}>Set or adjust multiple allowances</h4><p>Review selected items together. Every selected limit changes atomically or none do. These are online native ticket allowances, not automatic physical or ingredient stock changes.</p>
  {fault&&<p role="alert">{fault}</p>}{notice&&<p role="status">{notice}</p>}
  {unreadable?<p role="alert">Saved batch could not be verified. Ask a manager to review its original reference.</p>:pending?<><p role="status">Original batch awaiting exact receipt. Do not enter another batch.</p>
   <button type="button" style={button} disabled={busy||disabled} onClick={()=>void execute(pending)}>Retry original native batch</button></>:<>
   <div role="group" aria-label="Native allowance batch action"><button type="button" style={button} aria-pressed={mode==='activate'} disabled={blocked} onClick={()=>{setMode('activate');setConfirm(false);}}>Initial allowances</button>
    <button type="button" style={button} aria-pressed={mode==='adjust'} disabled={blocked} onClick={()=>{setMode('adjust');setConfirm(false);}}>Adjust active allowances</button></div>
   <form aria-label={mode==='activate'?'Enable multiple native limits':'Adjust multiple native limits'} onSubmit={submit} style={{display:'grid',gap:8}}>
    {mode==='activate'?<>
      <p>Enter reviewed quantities for two to twenty uncapped items. Blank skips an item; zero deliberately blocks it.</p>
      {available.map(i=><label key={i.id}>{i.name}<input aria-label={'Initial units for '+i.name} disabled={blocked} inputMode="numeric" maxLength={5} style={field} value={draft[i.id]??''}
        onChange={e=>{setDraft(v=>({...v,[i.id]:e.target.value}));setConfirm(false);}}/></label>)}
     </>:<>
      <p>Select active allowances and refresh exact held/sold usage before entering measured incremental changes.</p>
      {caps.map(c=><label key={c.id}><input type="checkbox" checked={selected.includes(c.id)} disabled={blocked} onChange={e=>{setSelected(v=>e.target.checked?[...v,c.id]:v.filter(id=>id!==c.id));setReports([]);setChanges({});setConfirm(false);}}/> {desk.items.find(i=>i.id===c.itemId)?.name??c.itemId}</label>)}
      <button type="button" style={button} disabled={blocked||selected.length<2||selected.length>20} onClick={()=>void review()}>Review selected allowances</button>
      {reports.map(r=>{const label=desk.items.find(i=>i.id===r.cap.itemId)?.name??r.cap.itemId,c=changes[r.cap.id]??{direction:'add',units:''};return <fieldset style={{minWidth:0}} key={r.cap.id}><legend>{label}</legend>
       <p>Effective {r.effective} | Held or sold {r.used} | Remaining {r.remaining}</p>
       {!r.adjustmentEnabled?<p>Adjustment unavailable.</p>:<>
        <label>Adjustment for {label}<select style={field} value={c.direction} disabled={blocked} onChange={e=>{setChanges(v=>({...v,[r.cap.id]:{direction:e.target.value as 'add'|'remove',units:c.units}}));setConfirm(false);}}>
          <option value="add">Add newly stocked units</option><option value="remove">Remove unused units</option></select></label>
        <label>Adjustment units for {label}<input style={field} inputMode="numeric" maxLength={5} value={c.units} disabled={blocked}
          onChange={e=>{setChanges(v=>({...v,[r.cap.id]:{direction:c.direction,units:e.target.value}}));setConfirm(false);}}/></label></>}
      </fieldset>;})}
      <label>Batch adjustment reason<input style={field} minLength={5} maxLength={240} value={reason} disabled={blocked} onChange={e=>{setReason(e.target.value);setConfirm(false);}}/></label>
     </>}
    <label><input type="checkbox" checked={confirm} disabled={blocked} onChange={e=>setConfirm(e.target.checked)}/> I personally verified all entered quantities and their selected items.</label>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={blocked||!(mode==='activate'?activationValid:adjustValid)}>
      {mode==='activate'?'Enable selected native limits':'Record selected native adjustments'}</button>
   </form>
  </>}
 </section>;
}
