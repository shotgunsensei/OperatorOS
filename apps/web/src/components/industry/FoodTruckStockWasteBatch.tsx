'use client';
import {useState,type CSSProperties} from 'react';
import type {FoodStockIngredient,FoodStockWasteBatchInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
type Props={ingredients:FoodStockIngredient[];disabled:boolean;record:(input:FoodStockWasteBatchInput,done:()=>void)=>void};
export default function FoodTruckStockWasteBatch({ingredients,disabled,record}:Props){
  const [quantities,setQuantities]=useState<Record<string,string>>({});
  const [reason,setReason]=useState('');
  const [basis,setBasis]=useState<FoodStockWasteBatchInput|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const selected=ingredients.filter(i=>quantities[i.id]?.trim());
  const matching=selected.length>=2&&selected.length<=12&&selected.every(i=>i.onHand!==null&&/^\d{1,9}$/.test(quantities[i.id])&&Number(quantities[i.id])>0&&Number(quantities[i.id])<=i.onHand);
  const stale=basis?.measurements.some(m=>!ingredients.some(i=>i.id===m.ingredientId&&i.unit===m.unit&&i.revision===m.revision));
  return <details><summary>Measured spoilage batch</summary><section aria-label="Measured spoilage batch" style={panel}>
    <p>Record two to twelve actual ingredient losses from one spoilage, spill or prep-disposal incident. Do not include a sold recipe, previously recorded remake, or loss already reflected by a physical count. For remakes tied to paid tickets use the original receipt instead.</p>
    {!basis?<><label>Private spoilage incident reason<input style={field} maxLength={120} value={reason} disabled={disabled} onChange={e=>setReason(e.currentTarget.value)}/></label>
      {ingredients.filter(i=>i.onHand!==null&&i.onHand>0).map(i=><label key={i.id}>{i.name} waste ({i.unit}) (recorded {i.onHand})
        <input style={field} inputMode="numeric" maxLength={9} value={quantities[i.id]??''} disabled={disabled} onChange={e=>setQuantities(old=>({...old,[i.id]:e.target.value}))}/></label>)}
      <button type="button" style={button} disabled={disabled||!matching||!reason.trim()} onClick={()=>{setBasis({reason:reason.trim(),additionalOnly:true,measurements:selected.map(i=>({ingredientId:i.id,unit:i.unit,revision:i.revision,quantity:Number(quantities[i.id])})).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))});setConfirmed(false);}}>Review measured spoilage</button>
    </>:<><ul>{basis.measurements.map(m=><li key={m.ingredientId}>{ingredients.find(i=>i.id===m.ingredientId)?.name??m.ingredientId}: {m.quantity} {m.unit}</li>)}</ul>
      {stale&&<p role="alert">Stock changed. Refresh ingredients and measure the losses again before recording.</p>}
      <label><input type="checkbox" checked={confirmed} disabled={disabled||stale} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I physically measured every loss and none was already recorded or included in the current count.</label>
      <button type="button" style={button} disabled={disabled||stale||!confirmed} onClick={()=>record(basis,()=>{setBasis(null);setQuantities({});setReason('');setConfirmed(false);})}>Record measured spoilage batch</button>
      <button type="button" style={button} disabled={disabled} onClick={()=>{setBasis(null);setConfirmed(false);if(stale)setQuantities({});}}>Return to measurement</button></>}
  </section></details>;
}
