'use client';
import {useRef,useState,type CSSProperties} from 'react';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import type {FoodStockIngredient,FoodStockWasteBatchInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
type Props={ingredients:FoodStockIngredient[];disabled:boolean;record:(input:FoodStockWasteBatchInput,done:()=>void)=>void};
export default function FoodTruckStockWasteBatch({ingredients,disabled,record}:Props){
  const [quantities,setQuantities]=useState<Record<string,string>>({});
  const [measuredBasis,setMeasuredBasis]=useState<Record<string,Pick<FoodStockIngredient,'revision'|'unit'|'onHand'>>>({});const inputs=useRef(new Map<string,HTMLInputElement>());
  const [reason,setReason]=useState('');
  const [basis,setBasis]=useState<FoodStockWasteBatchInput|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const selected=ingredients.filter(i=>quantities[i.id]?.trim());
  const changed=selected.length!==Object.values(quantities).filter(v=>v.trim()).length||selected.some(i=>{const prior=measuredBasis[i.id];return !prior||prior.revision!==i.revision||prior.unit!==i.unit||prior.onHand!==i.onHand;});
  const matching=!changed&&selected.length>=2&&selected.length<=12&&selected.every(i=>i.onHand!==null&&/^\d{1,9}$/.test(quantities[i.id])&&Number(quantities[i.id])>0&&Number(quantities[i.id])<=i.onHand);
  function update(i:FoodStockIngredient,v:string){setQuantities(old=>({...old,[i.id]:v}));setMeasuredBasis(old=>{const next={...old};if(!v.trim())delete next[i.id];else if(!next[i.id])next[i.id]={revision:i.revision,unit:i.unit,onHand:i.onHand};return next;});}
  const shown=ingredients.filter(i=>i.onHand!==null&&i.onHand>0);
  const stale=basis?.measurements.some(m=>!ingredients.some(i=>i.id===m.ingredientId&&i.unit===m.unit&&i.revision===m.revision));
  return <details><summary>Measured spoilage batch</summary><section aria-label="Measured spoilage batch" style={panel}>
    <p>Record two to twelve actual ingredient losses from one spoilage, spill or prep-disposal incident. Do not include a sold recipe, previously recorded remake, or loss already reflected by a physical count. For remakes tied to paid tickets use the original receipt instead.</p>
    {!basis?<><label>Private spoilage incident reason<input style={field} maxLength={120} value={reason} disabled={disabled} onChange={e=>setReason(e.currentTarget.value)}/></label>
      {changed&&<><p role="alert">Recorded ingredient balances changed since measurement began. Clear and physically remeasure before reviewing.</p><button type="button" style={button} disabled={disabled} onClick={()=>{setQuantities({});setMeasuredBasis({});}}>Clear and remeasure spoilage</button></>}
      <button type="button" style={button} disabled={disabled||changed||selected.length>=12||!shown.some(i=>!quantities[i.id]?.trim())} onClick={()=>{const next=shown.find(i=>!quantities[i.id]?.trim());if(next)inputs.current.get(next.id)?.focus();}}>Go to next unmeasured loss</button>
      {shown.map(i=><article key={i.id} style={{...panel,padding:8}}><label>{i.name} waste ({i.unit}) (recorded {i.onHand})
        <input ref={el=>{if(el)inputs.current.set(i.id,el);else inputs.current.delete(i.id);}} style={field} inputMode="numeric" maxLength={9} value={quantities[i.id]??''} disabled={disabled||changed||(!quantities[i.id]?.trim()&&selected.length>=12)} onChange={e=>update(i,e.target.value)}/></label><FoodTruckStockMeasurePad positiveOnly name={i.name} unit={i.unit} maximum={i.onHand??0} value={quantities[i.id]??''} disabled={disabled||changed||(!quantities[i.id]?.trim()&&selected.length>=12)} change={v=>update(i,v)}/></article>)}
      <button type="button" style={button} disabled={disabled||!matching||!reason.trim()} onClick={()=>{setBasis({reason:reason.trim(),additionalOnly:true,measurements:selected.map(i=>({ingredientId:i.id,unit:i.unit,revision:i.revision,quantity:Number(quantities[i.id])})).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))});setConfirmed(false);}}>Review measured spoilage</button>
    </>:<><ul>{basis.measurements.map(m=><li key={m.ingredientId}>{ingredients.find(i=>i.id===m.ingredientId)?.name??m.ingredientId}: {m.quantity} {m.unit}</li>)}</ul>
      {stale&&<p role="alert">Stock changed. Refresh ingredients and measure the losses again before recording.</p>}
      <label><input type="checkbox" checked={confirmed} disabled={disabled||stale} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I physically measured every loss and none was already recorded or included in the current count.</label>
      <button type="button" style={button} disabled={disabled||stale||!confirmed} onClick={()=>record(basis,()=>{setBasis(null);setQuantities({});setMeasuredBasis({});setReason('');setConfirmed(false);})}>Record measured spoilage batch</button>
      <button type="button" style={button} disabled={disabled} onClick={()=>{setBasis(null);setConfirmed(false);if(stale){setQuantities({});setMeasuredBasis({});}}}>Return to measurement</button></>}
  </section></details>;
}
