'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodNativePosCap,type FoodNativePosReconciliation,type FoodNativePosAdjustmentInput} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function FoodTruckNativePosReconciliation({tenant,cap,disabled=false,onBlocked}:{tenant:string;cap:FoodNativePosCap;disabled?:boolean;onBlocked?:(blocked:boolean)=>void}){
 const [report,setReport]=useState<FoodNativePosReconciliation|null>(null),[pending,setPending]=useState<{id:string;input:FoodNativePosAdjustmentInput}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [entryMode,setEntryMode]=useState<'delta'|'physical'>('delta'),[physical,setPhysical]=useState('');
 const [direction,setDirection]=useState<'add'|'remove'>('add'),[units,setUnits]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant;
 const read=async()=>{
  if(!current())throw Error('The workspace changed.');const r=await api.nativePosReconciliation(tenant,cap.stopId,cap.stationId,cap.id);
  if(!current()||r.cap.id!==cap.id||r.cap.stationId!==cap.stationId||r.cap.stopId!==cap.stopId||r.cap.menuId!==cap.menuId||r.cap.itemId!==cap.itemId||r.cap.quantity!==cap.quantity||r.cap.planRevision!==cap.planRevision)throw Error('The original allowance could not be verified.');
  setReport(r);setConfirmed(false);setPhysical('');return r;
 };
 const run=async(task:()=>Promise<void>)=>{if(lock.current||disabled)return;lock.current=true;setBusy(true);setError('');setNotice('');try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not verify this adjustment. Keep the original reference.');}finally{lock.current=false;setBusy(false);}};
 const recover=async(command:{id:string;input:FoodNativePosAdjustmentInput})=>{
  const r=await read();const a=r.events.find(a=>a.id===command.id);
  if(!a||a.capId!==cap.id||a.basis!==command.input.basis||a.direction!==command.input.direction||a.units!==command.input.units||a.reason!==command.input.reason)throw Error('Original adjustment not verified. Retry only the same reference.');
  setPending(null);onBlocked?.(false);setUnits('');setPhysical('');setReason('');setConfirmed(false);setNotice('Exact stock adjustment recorded. The original allowance and orders are unchanged.');
 };
 const apply=async(command:{id:string;input:FoodNativePosAdjustmentInput})=>{
  if(!current())throw Error('The workspace changed.');
  try{const a=await api.adjustNativePosCap(tenant,cap.stopId,cap.stationId,cap.id,command.id,command.input);
   if(!current()||a.id!==command.id||a.capId!==cap.id||a.direction!==command.input.direction||a.units!==command.input.units||a.basis!==command.input.basis||a.reason!==command.input.reason)throw Error('Original adjustment was not confirmed.');
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';if(code&&!code.endsWith('_RETRY')){setPending(null);onBlocked?.(false);setReport(null);}throw e;}
  await recover(command);
 };
 const observed=/^\d{1,5}$/.test(physical)?Number(physical):null;
 const countValid=!!report&&observed!==null&&Number.isSafeInteger(report.remaining)&&Number.isSafeInteger(report.used)&&observed>=0&&observed<=10000-report.used;
 const delta=countValid&&report?observed!-report.remaining:0;
 const chosenDirection: 'add'|'remove'=entryMode==='physical'?(delta<0?'remove':'add'):direction;
 const n=entryMode==='physical'?Math.abs(delta):/^\d{1,5}$/.test(units)?Number(units):0;
 const valid=!!report?.adjustmentEnabled&&(entryMode==='delta'||countValid)&&n>0&&n<=(chosenDirection==='add'?10000-report.effective:report.remaining)&&reason.trim().length>=5&&confirmed;
 const changePhysical=(v:string)=>{setPhysical(v);setConfirmed(false);};
 const submit=(e:FormEvent)=>{e.preventDefault();if(!valid||!report||pending||busy||disabled)return;const command={id:crypto.randomUUID(),input:{basis:report.basis,direction:chosenDirection,units:n,reason:reason.trim(),confirmed:true as const}};setPending(command);onBlocked?.(true);void run(()=>apply(command));};
 return <details><summary>Replenish or remove stock allowance</summary><section aria-label="Reconcile native stock allowance" style={{...cardStyle,minWidth:0,overflowWrap:'anywhere',display:'grid',gap:8,padding:'clamp(10px,3vw,16px)'}}>
  <p>Count only newly added physical stock or unsold units removed from service. This changes native admission allowance, not ingredient inventory, prior payments, or the original cap.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {pending?<><p>Original reference awaiting confirmation.</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void run(()=>recover(pending))}>Check original stock adjustment</button><button type="button" style={button} disabled={busy||disabled} onClick={()=>void run(()=>apply(pending))}>Retry original stock adjustment</button></>:<button type="button" style={button} disabled={busy||disabled} onClick={()=>void run(async()=>{await read();})}>{report?'Refresh exact allowance':'Review current allowance'}</button>}
  {report&&<><p>Original allowance <strong>{cap.quantity}</strong>. Effective allowance <strong>{report.effective}</strong>. Held or sold units <strong>{report.used}</strong>. Available for new native tickets <strong>{report.remaining}</strong>.</p>
   {!report.adjustmentEnabled?<p>Adjustment unavailable for this window or pilot. Existing admission protection remains enforced.</p>:<form style={{display:'grid',gap:8}} onSubmit={submit}>
    <label>Adjustment entry method<select value={entryMode} disabled={busy||disabled||!!pending} onChange={e=>{setEntryMode(e.target.value as 'delta'|'physical');setConfirmed(false);setPhysical('');setUnits('');}} style={{display:'block',width:'100%',minHeight:44}}><option value="delta">Add or remove exact units</option><option value="physical">Recount actual uncommitted units</option></select></label>
    {entryMode==='physical'?<section aria-label="Actual available stock recount" style={{display:'grid',gap:6}}>
     <p>Physically count only units available to new tickets. Exclude units already held, sold, discarded or unavailable. The native adjustment is the difference from the exact current allowance; this does not re-count committed units or change ingredient balances.</p>
     <label>Actual uncommitted units physically counted<input inputMode="numeric" required value={physical} onChange={e=>changePhysical(e.target.value)} disabled={busy||disabled||!!pending} style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
     <div style={{display:'flex',gap:6,flexWrap:'wrap'}}><button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>changePhysical('0')}>0 observed</button>{[1,5,10].map(step=><button type="button" style={button} key={step} disabled={busy||disabled||!!pending||physical!==''&&!countValid||(observed??0)+step>10000-report.used} onClick={()=>changePhysical(String((observed??0)+step))}>+{step} counted</button>)}<button type="button" style={button} disabled={busy||disabled||!!pending||!countValid||observed===0} onClick={()=>changePhysical(String(observed!-1))}>−1 counted</button></div>
     {countValid?<p><strong>{delta===0?'Count matches current available units; no adjustment needed.':delta>0?'Add '+delta+' newly verified uncommitted units.':'Remove '+Math.abs(delta)+' unavailable uncommitted units.'}</strong> Revised available for new tickets {observed}.</p>:<p>Enter a whole physically observed quantity between 0 and {10000-report.used}.</p>}
    </section>:<><label>Stock adjustment<select value={direction} disabled={busy||disabled||!!pending} onChange={e=>{setDirection(e.target.value as 'add'|'remove');setConfirmed(false);}} style={{display:'block',width:'100%',minHeight:44}}><option value="add">Add newly stocked units</option><option value="remove">Remove unsold units</option></select></label>
    <label>Adjustment units<input type="number" min={1} step={1} max={direction==='add'?10000-report.effective:report.remaining} value={units} onChange={e=>{setUnits(e.target.value);setConfirmed(false);}} disabled={busy||disabled||!!pending} required style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
    </>}
    <label>Adjustment reason<textarea value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} required minLength={5} maxLength={240} disabled={busy||disabled||!!pending} style={{display:'block',width:'100%',minHeight:60,boxSizing:'border-box'}}/></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||disabled||!!pending}/> {entryMode==='physical'?'I personally verified the actual uncommitted count and resulting adjustment.':'I personally verified these newly added or removed uncommitted units.'}</label>
    <button type="submit" style={button} disabled={!valid||busy||disabled||!!pending}>Record native stock adjustment</button>
   </form>}
   {report.events.length>0&&<div aria-label="Immutable allowance adjustments">{report.events.map(a=><p key={a.id}>{a.direction==='add'?'+':'-'}{a.units} units, {a.before} to {a.after}. {a.reason} ({new Date(a.recordedAt).toLocaleString()})</p>)}</div>}
  </>}
 </section></details>;
}
