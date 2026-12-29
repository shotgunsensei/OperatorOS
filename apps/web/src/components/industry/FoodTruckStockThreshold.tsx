'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodStockIngredient} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Input={expectedStockRevision:number;expectedThresholdRevision:number;expectedLowStockAt:number|null;lowStockAt:number|null;reason:string;reviewed:true};
type Pending={commandId:string;input:Input};
export default function FoodTruckStockThreshold({tenant,station,ingredient,disabled,onPending,onUpdated}:{tenant:string;station:string;ingredient:string;disabled:boolean;onPending:(v:boolean)=>void;onUpdated:(v:FoodStockIngredient)=>void}){
 const [review,setReview]=useState<Awaited<ReturnType<typeof api.stockThresholdReview>>|null>(null),[value,setValue]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),
 [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant;
 async function load(){if(lock.current||pending||disabled||!current())return;lock.current=true;setBusy(true);setNotice('');setReview(null);setConfirmed(false);
  try{const r=await api.stockThresholdReview(tenant,station,ingredient);if(!current()||r.stationId!==station||r.ingredient.id!==ingredient)throw Error();
   setReview(r);setValue(r.ingredient.lowStockAt===null?'':String(r.ingredient.lowStockAt));setReason('');}
  catch{setNotice('Could not verify the current stock and threshold. Refresh before reviewing.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await api.reviseStockThreshold(tenant,station,ingredient,m.commandId,m.input);
   if(!current()||r.stationId!==station||r.ingredientId!==ingredient||r.commandId!==m.commandId||r.thresholdRevision!==m.input.expectedThresholdRevision+1||
    r.input.expectedStockRevision!==m.input.expectedStockRevision||r.input.expectedLowStockAt!==m.input.expectedLowStockAt||r.input.lowStockAt!==m.input.lowStockAt||r.input.reason!==m.input.reason)throw Error();
   setPending(null);onPending(false);setReview(null);setConfirmed(false);setNotice('Reorder warning threshold revised. No physical stock count, movement or purchase was recorded.');
   const fresh=await api.stockThresholdReview(tenant,station,ingredient);if(!current()||fresh.stationId!==station||fresh.ingredient.id!==ingredient)throw Error();onUpdated(fresh.ingredient);
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['REGISTER_STOCK_CHANGED','REGISTER_STOCK_CONFLICT','REGISTER_INVALID_STOCK'].includes(code)){setPending(null);onPending(false);setReview(null);setNotice('No threshold revision was confirmed. Review current stock and settings again.');}
   else setNotice('Could not confirm the latest threshold state. Retry the original reference if pending; otherwise refresh.');
  }finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!review||pending||busy||disabled||!confirmed||reason.trim().length<1)return;
  if(value!==''&&!/^\d{1,9}$/.test(value))return;const next=value===''?null:Number(value);if(next===review.ingredient.lowStockAt)return;
  const m={commandId:crypto.randomUUID(),input:{expectedStockRevision:review.ingredient.revision,expectedThresholdRevision:review.thresholdRevision,expectedLowStockAt:review.ingredient.lowStockAt,lowStockAt:next,reason:reason.trim(),reviewed:true as const}};
  setPending(m);onPending(true);void persist(m);}
 return <details><summary>Adjust low-stock warning threshold</summary><section aria-label="Ingredient restock warning threshold" style={panel}>
  <h4 style={{margin:0}}>Adjust low-stock warning threshold</h4><p>Set when this ingredient should appear in low-stock planning, based on upcoming service. This does not order stock or change the actual count.</p>
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original threshold revision</button>:<>
   <button type="button" style={button} disabled={busy||disabled} onClick={()=>void load()}>Review exact count and threshold</button>
   {review&&<form style={{display:'grid',gap:8}} onSubmit={submit}><strong>{review.ingredient.name}</strong><p>Recorded on hand: {review.ingredient.onHand===null?'Not counted':review.ingredient.onHand+' '+review.ingredient.unit}. Current warning: {review.ingredient.lowStockAt===null?'Not set':review.ingredient.lowStockAt+' '+review.ingredient.unit}.</p>
    <label>New warning threshold ({review.ingredient.unit})<input type="text" style={field} inputMode="numeric" maxLength={9} value={value} disabled={busy||disabled} onChange={e=>{setValue(e.target.value);setConfirmed(false);}}/></label>
    <p>Leave blank to disable the warning. Zero means warn when no stock is recorded. Existing reorder worksheets may need a fresh review.</p>
    <label>Planning reason<input style={field} required maxLength={200} value={reason} disabled={busy||disabled} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
    <label><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the current count and new warning threshold.</label>
    <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||disabled||!confirmed||!reason.trim()||(value!==''&&!/^\d{1,9}$/.test(value))||(value===''?null:Number(value))===review.ingredient.lowStockAt}>Save reviewed warning threshold</button>
   </form>}</>}
 </section></details>;
}
