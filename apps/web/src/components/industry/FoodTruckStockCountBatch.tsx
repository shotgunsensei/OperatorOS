'use client';
import {useRef,useState,type CSSProperties} from 'react';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import type {FoodStockIngredient,FoodStockCountBatchInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
type Props={ingredients:FoodStockIngredient[];disabled:boolean;record:(input:FoodStockCountBatchInput,done:()=>void)=>void};
export default function FoodTruckStockCountBatch({ingredients,disabled,record}:Props){
  const [quantities,setQuantities]=useState<Record<string,string>>({});
  const [measuredBasis,setMeasuredBasis]=useState<Record<string,Pick<FoodStockIngredient,'unit'|'revision'|'onHand'>>>({});
  const [reason,setReason]=useState('');
  const [search,setSearch]=useState('');
  const [basis,setBasis]=useState<FoodStockCountBatchInput|null>(null);
  const [confirmed,setConfirmed]=useState(false);const inputs=useRef(new Map<string,HTMLInputElement>());
  const selected=ingredients.filter(i=>quantities[i.id]?.trim());
  const basisChanged=selected.length!==Object.values(quantities).filter(value=>value.trim()).length||selected.some(i=>{const prior=measuredBasis[i.id];return !prior||prior.unit!==i.unit||prior.revision!==i.revision||prior.onHand!==i.onHand;});
  const matching=selected.length>=2&&selected.length<=12&&!basisChanged&&selected.every(i=>/^\d{1,9}$/.test(quantities[i.id]));
  const shown=ingredients.filter(i=>quantities[i.id]?.trim()||i.name.toLowerCase().includes(search.trim().toLowerCase()));
  function updateQuantity(i:FoodStockIngredient,value:string){
    setQuantities(old=>({...old,[i.id]:value}));
    setMeasuredBasis(old=>{const next={...old};if(!value.trim())delete next[i.id];else if(!next[i.id])next[i.id]={unit:i.unit,revision:i.revision,onHand:i.onHand};return next;});
  }
  const stale=basis?.measurements.some(m=>!ingredients.some(i=>i.id===m.ingredientId&&i.unit===m.unit&&i.revision===m.revision&&i.onHand===m.priorOnHand));
  return <details><summary>Atomic physical count sheet</summary><section aria-label="Atomic physical count sheet" style={panel}>
    <p>Enter measured quantities for two to twelve loaded ingredients. Blank means not counted. Zero is a real measured count. Every selected balance changes together, or none changes. Use the ordinary count run when you need to save one item at a time.</p>
    {!basis?<><label>Private physical count reason<input style={field} maxLength={120} value={reason} disabled={disabled} onChange={e=>setReason(e.currentTarget.value)}/></label>
      <label>Find ingredients to measure<input type="search" style={field} value={search} disabled={disabled} onChange={e=>setSearch(e.currentTarget.value)}/></label>
      <p>{selected.length}/12 measured ingredients</p>
      {basisChanged&&<><p role="alert">Recorded stock changed while this sheet was being measured. Clear and physically remeasure before reviewing.</p><button type="button" style={button} disabled={disabled} onClick={()=>{setQuantities({});setMeasuredBasis({});}}>Clear measurements and recount</button></>}
      <button type="button" style={button} disabled={disabled||basisChanged||selected.length>=12||!shown.some(i=>!/^\d{1,9}$/.test(quantities[i.id]??''))} onClick={()=>{const next=shown.find(i=>!/^\d{1,9}$/.test(quantities[i.id]??''));if(next)inputs.current.get(next.id)?.focus();}}>Go to next unmeasured ingredient</button>
      {shown.map(i=><article key={i.id} style={{...panel,padding:8}}><label>{i.name} physical count ({i.unit}) (recorded {i.onHand??'not counted'})
        <input ref={el=>{if(el)inputs.current.set(i.id,el);else inputs.current.delete(i.id);}} style={field} inputMode="numeric" maxLength={9} value={quantities[i.id]??''} disabled={disabled||basisChanged||(!quantities[i.id]?.trim()&&selected.length>=12)} onChange={e=>updateQuantity(i,e.target.value)}/></label><FoodTruckStockMeasurePad name={i.name} unit={i.unit} value={quantities[i.id]??''} change={v=>updateQuantity(i,v)} disabled={disabled||basisChanged||(!quantities[i.id]?.trim()&&selected.length>=12)}/></article>)}
      <button type="button" style={button} disabled={disabled||!matching||!reason.trim()} onClick={()=>{setBasis({reason:reason.trim(),physicallyCounted:true,measurements:selected.map(i=>({ingredientId:i.id,unit:i.unit,revision:i.revision,priorOnHand:i.onHand,quantity:Number(quantities[i.id])})).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))});setConfirmed(false);}}>Review physical count sheet</button>
    </>:<><ul>{basis.measurements.map(m=><li key={m.ingredientId}>{ingredients.find(i=>i.id===m.ingredientId)?.name??m.ingredientId}: {m.priorOnHand===null?'Uncounted':m.priorOnHand} to {m.quantity} {m.unit}; {m.priorOnHand===null?'Opening measurement':(m.quantity-m.priorOnHand>0?'+':'')+String(m.quantity-m.priorOnHand)+' '+m.unit+' variance'}</li>)}</ul>
      {stale&&<p role="alert">Stock changed. Refresh ingredients and physically recount before recording.</p>}
      <label><input type="checkbox" checked={confirmed} disabled={disabled||stale} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I physically counted every selected ingredient against the displayed basis. This replaces recorded balances only, not purchase or waste entries.</label>
      <button type="button" style={button} disabled={disabled||stale||!confirmed} onClick={()=>record(basis,()=>{setBasis(null);setQuantities({});setMeasuredBasis({});setReason('');setConfirmed(false);})}>Record atomic physical count sheet</button>
      <button type="button" style={button} disabled={disabled} onClick={()=>{setBasis(null);setConfirmed(false);if(stale){setQuantities({});setMeasuredBasis({});}}}>Return to count measurement</button></>}
  </section></details>;
}
