'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodKitchenStaffSwapReview,type FoodKitchenStaffSwapInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,padding:8,borderRadius:6} satisfies CSSProperties;
type Pending={id:string;input:FoodKitchenStaffSwapInput};
export default function FoodTruckKitchenStaffSwap({tenant,station,disabled,onRecorded,onBusy}:{tenant:string;station:string;disabled:boolean;onRecorded:()=>void;onBusy:(v:boolean)=>void}){
 const [review,setReview]=useState<FoodKitchenStaffSwapReview|null>(null),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 async function load(){if(lock.current||disabled||pending||!current())return;lock.current=true;setBusy(true);setReview(null);setConfirmed(false);setNotice('');
  try{const r=await api.kitchenStaffSwapReview(tenant,station);if(!current()||r.stationId!==station||!r.actorId||![r.hot,r.cold].every(l=>l&&Number.isSafeInteger(l.revision)&&l.revision>=0))throw Error();setReview(r);}
  catch{setNotice('Could not verify both current prep staff assignments. Refresh before making changes.');}finally{lock.current=false;setBusy(false);}}
 async function record(m:Pending){
  if(lock.current||disabled||!current())return;lock.current=true;onBusy(true);setBusy(true);setNotice('');
  try{const r=await api.swapKitchenStaff(tenant,station,m.id,m.input);
   if(!current()||r.stationId!==station||r.actorId!==m.input.expectedActorId||r.commandId!==m.id||r.hot.staffId!==m.input.cold.staffId||r.cold.staffId!==m.input.hot.staffId||
     r.hot.revision!==m.input.hot.revision+1||r.cold.revision!==m.input.cold.revision+1||r.input.expectedActorId!==m.input.expectedActorId||
     r.input.hot.staffId!==m.input.hot.staffId||r.input.hot.revision!==m.input.hot.revision||r.input.cold.staffId!==m.input.cold.staffId||r.input.cold.revision!==m.input.cold.revision||
     r.input.reason!==m.input.reason||r.input.reviewed!==true||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setPending(null);setReview(null);setConfirmed(false);setReason('');setNotice('Both prep staff assignments swapped together. No ticket, readiness, priority or cashier assignment changed.');onRecorded();
  }catch(error){const c=error&&typeof error==='object'&&'code' in error?String(error.code):'';
   if(['KITCHEN_ASSIGNMENT_CHANGED','KITCHEN_STAFF_NOT_AVAILABLE'].includes(c)){
     setPending(null);setReview(null);setConfirmed(false);setNotice('The current assignment or worker eligibility changed. No new partial swap was recorded; review both lanes again.');
   }else setNotice('Could not verify the original crew swap. Retry this exact reference only.');
  }finally{lock.current=false;onBusy(false);setBusy(false);}
 }
 function submit(e:FormEvent){e.preventDefault();if(!review?.canSwap||!review.hot.staffId||!review.cold.staffId||!confirmed||reason.trim().length<3||busy||disabled||pending)return;
  const m:Pending={id:crypto.randomUUID(),input:{expectedActorId:review.actorId,hot:{staffId:review.hot.staffId,revision:review.hot.revision},cold:{staffId:review.cold.staffId,revision:review.cold.revision},reason:reason.trim(),reviewed:true}};
  setPending(m);void record(m);}
 return <details><summary>Swap staffed hot and cold prep lanes</summary><section aria-label="Review both staffed prep lanes" style={panel}>
   <p>Move the two already assigned, eligible prep workers between the hot and cold lanes at this exact station in one operation. Pay, cashier assignments, ticket routing, paid orders and readiness do not change. Tell the crew about the handoff separately.</p>
   {notice&&<p role="status">{notice}</p>}
   {pending?<button type="button" style={button} disabled={busy||disabled} onClick={()=>void record(pending)}>Retry original two-lane staff swap</button>:<>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>void load()}>Review both current prep workers</button>
    {review&&<><div style={panel}><strong>Hot prep: {review.hot.name??'Unassigned or unavailable'}</strong><strong>Cold prep: {review.cold.name??'Unassigned or unavailable'}</strong></div>
    {!review.canSwap?<p>Both lanes must have different, current eligible workers. Use normal lane assignment if one is unstaffed.</p>:
     <form style={{display:'grid',gap:8}} aria-label="Confirm two-lane prep staff swap" onSubmit={submit}>
       <p>After: Hot prep — {review.cold.name}; Cold prep — {review.hot.name}.</p>
       <label>Private staffing handoff reason<input style={field} maxLength={200} minLength={3} required disabled={busy||disabled} value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
       <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed both workers and their new prep lanes.</label>
       <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||disabled||!confirmed||reason.trim().length<3}>Record reviewed staff swap</button>
     </form>}</>}
   </>}
 </section></details>;
}
