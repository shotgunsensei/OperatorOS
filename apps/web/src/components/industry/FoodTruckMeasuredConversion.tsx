'use client';
import {useState,type CSSProperties} from 'react';
import {convertObservedReading,measuredUnits,type MeasuredUnit,type MeasuredConversion} from './food-measured-unit';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:46,padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
export default function FoodTruckMeasuredConversion({target,disabled,onUse}:{target:'g'|'mL';disabled:boolean;onUse:(v:MeasuredConversion)=>void}){
 const [raw,setRaw]=useState(''),[unit,setUnit]=useState<MeasuredUnit>(target==='g'?'kg':'L'),[review,setReview]=useState('');
 const value=convertObservedReading(raw,unit,target),basis=value?JSON.stringify(value):'';
 return <details><summary>Convert physical scale or measuring-jug reading</summary><section aria-label="Convert observed ingredient quantity" style={panel}>
   <p>Use the reading actually observed on a scale or measuring jug. Weight stays weight; liquid volume stays volume. No density, recipe, or purchase estimate is inferred.</p>
   <label>Observed reading unit<select style={field} value={unit} disabled={disabled} onChange={e=>{setUnit(e.target.value as MeasuredUnit);setReview('');}}>{Object.entries(measuredUnits).filter(([,u])=>u.target===target).map(([key,u])=><option key={key} value={key}>{u.label}</option>)}</select></label>
   <label>Actual observed reading<input style={field} value={raw} inputMode="decimal" maxLength={16} disabled={disabled} onChange={e=>{setRaw(e.target.value);setReview('');}}/></label>
   {raw&&!value&&<p role="alert">Enter a nonnegative measurement within the supported integer stock range. A positive reading that would round to zero is not a measured zero; use a sufficiently precise native-unit reading.</p>}
   {value&&<><strong>{value.exact} {target} {value.rounded?'before whole-unit rounding':'exact'}</strong>
     {value.rounded&&<p>Existing stock stores whole {target}. Nearest whole reading is {value.quantity.toLocaleString()} {target}. The original reading and reviewed rounding will be recorded in the private count reason.</p>}
     <label><input type="checkbox" disabled={disabled} checked={review===basis} onChange={e=>setReview(e.target.checked?basis:'')}/> I checked the actual observed unit and {value.rounded?'reviewed the shown whole-unit rounding':'confirmed the exact conversion'}.</label>
     <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={disabled||review!==basis} onClick={()=>{onUse(value);setReview('');}}>Use reviewed reading ({value.quantity.toLocaleString()} {target})</button>
   </>}
   <p style={{margin:0,color:semantic.textMuted}}>Applying a reading fills the existing physical count only. Nothing is recorded until you confirm the count.</p>
 </section></details>;
}
