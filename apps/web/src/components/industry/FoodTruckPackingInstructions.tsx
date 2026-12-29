'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPackingDesk,type FoodPackingChoice,type FoodPackingInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
export const bagLabels={standard:'Standard packing',separate:'Separate bags'} as const;
export const utensilLabels={not_specified:'Utensils not specified',include:'Include utensils',omit:'No utensils requested'} as const;
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,padding:8,borderRadius:6} satisfies CSSProperties;
type Pending={id:string;input:FoodPackingInput;orderId:string};
const defaults:FoodPackingChoice={bags:'standard',utensils:'not_specified'};
export default function FoodTruckPackingInstructions({tenant,station,drawer,receipt,order,disabled=false}:{tenant:string;station:string;drawer:string;receipt:string;order:string;disabled?:boolean}){
 const [view,setView]=useState<FoodPackingDesk|null>(null),[choice,setChoice]=useState<FoodPackingChoice>(defaults),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 async function load(){if(lock.current||disabled||pending||!current())return;lock.current=true;setBusy(true);setStatus('');setView(null);setConfirmed(false);
  try{const r=await api.packingDesk(tenant,station,drawer,receipt);
   if(!current()||r.stationId!==station||r.drawerId!==drawer||r.orderId!==order||r.receiptId!==receipt||!r.currentActorId||r.current&&(!Object.hasOwn(bagLabels,r.current.bags)||!Object.hasOwn(utensilLabels,r.current.utensils)||!Number.isSafeInteger(r.current.revision)||r.current.revision<1))throw Error();
   setView(r);setChoice(r.current?{bags:r.current.bags,utensils:r.current.utensils}:defaults);
  }catch{setStatus('Could not verify an eligible paid order for packing. Refresh its original receipt.');}finally{lock.current=false;setBusy(false);}}
 async function save(m:Pending){if(lock.current||disabled||!current())return;lock.current=true;setBusy(true);setStatus('');
  try{const r=await api.recordPacking(tenant,station,drawer,receipt,m.id,m.input);
   if(!current()||r.commandId!==m.id||r.actorId!==m.input.expectedActorId||r.stationId!==station||r.drawerId!==drawer||r.receiptId!==receipt||r.orderId!==m.orderId||r.revision!==m.input.expectedRevision+1||
     r.input.expectedActorId!==m.input.expectedActorId||r.input.expectedRevision!==m.input.expectedRevision||r.input.bags!==m.input.bags||r.input.utensils!==m.input.utensils||r.input.reviewed!==true||!Number.isFinite(Date.parse(r.recordedAt)))throw Error();
   setPending(null);setView(null);setConfirmed(false);setStatus('Packing instruction recorded for the exact paid order. Expo will recheck it before assembly; the receipt and payment remain unchanged.');
  }catch(error){const c=error&&typeof error==='object'&&'code'in error?String(error.code):'';
   if(['PACKING_CHANGED','PACKING_NOT_FOUND','PACKING_CONFLICT'].includes(c)){setPending(null);setView(null);setConfirmed(false);setStatus('No matching new instruction confirmed. Recheck the current paid order and packing state.');}
   else setStatus('The original packing instruction could not be confirmed. Retry the same reference only.');
  }finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!view?.canEdit||pending||busy||disabled||!confirmed||view.current?.bags===choice.bags&&view.current?.utensils===choice.utensils)return;
  const m:Pending={id:crypto.randomUUID(),orderId:order,input:{expectedActorId:view.currentActorId,expectedRevision:view.current?.revision??0,...choice,reviewed:true}};setPending(m);void save(m);}
 return <details><summary>Add packing instructions for expo</summary><section aria-label="Paid order packing instructions" style={panel}>
  <p>Record the customer’s packing preference for this exact paid order before assembly. Packaging only: never change ingredients, allergy instructions, price, payment or pickup status.</p>
  {status&&<p role="status">{status}</p>}
  {pending?<button type="button" style={button} disabled={busy||disabled} onClick={()=>void save(pending)}>Retry original packing instruction</button>:<>
   <button type="button" style={button} disabled={busy||disabled} onClick={()=>void load()}>Review packing instruction for paid order</button>
   {view&&<>{view.current&&<p>Current: {bagLabels[view.current.bags]} · {utensilLabels[view.current.utensils]}</p>}
   {!view.canEdit?<p>Order is no longer eligible for a new packing instruction. Review existing expo or pickup records.</p>:
   <form aria-label="Record reviewed packing preference" style={{display:'grid',gap:8}} onSubmit={submit}>
    <label>Bag preference<select style={field} disabled={busy||disabled} value={choice.bags} onChange={e=>{setChoice(v=>({...v,bags:e.target.value as FoodPackingChoice['bags']}));setConfirmed(false);}}>{Object.entries(bagLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label>Utensil preference<select style={field} disabled={busy||disabled} value={choice.utensils} onChange={e=>{setChoice(v=>({...v,utensils:e.target.value as FoodPackingChoice['utensils']}));setConfirmed(false);}}>{Object.entries(utensilLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><input type="checkbox" disabled={busy||disabled} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirmed these packing choices for this paid order.</label>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={busy||disabled||!confirmed||view.current?.bags===choice.bags&&view.current?.utensils===choice.utensils}>Record reviewed packing instruction</button>
   </form>}</>}
  </>}
 </section></details>;
}
