'use client';
import type {FoodStockUnit} from '@/lib/auth';
import {buttonStyles,semantic} from '@/lib/design-tokens';
const absoluteMax=999999999;
const button={...buttonStyles.secondary,minHeight:46,minWidth:46,whiteSpace:'normal' as const,flex:'1 1 auto'};
export default function FoodTruckStockMeasurePad({name,unit,value,change,disabled,maximum=absoluteMax,receiving=false}:{name:string;unit:FoodStockUnit;value:string;change:(value:string)=>void;disabled:boolean;maximum?:number;receiving?:boolean}){
 const max=Math.min(absoluteMax,maximum);
 const valid=/^\d{1,9}$/.test(value),count=valid?Number(value):null,steps=unit==='each'?[-1,1,5,10,25]:[-10,-1,1,10,100,1000];
 return <section aria-label={'Measured stock shortcuts for '+name} style={{display:'grid',gap:6,minWidth:0}}><strong style={{fontVariantNumeric:'tabular-nums',fontSize:20}}>{valid?count!.toLocaleString()+' '+unit:'No quantity measured yet'}</strong><small style={{color:semantic.textMuted}}>Enter only observed quantities in {unit}. {receiving?'No units are recorded until you confirm the actual usable delivery and invoice.':'Blank is not measured; zero is a physical observation.'}</small><div role="group" aria-label={'Observed '+name+' amounts in '+unit} style={{display:'flex',flexWrap:'wrap',gap:6,minWidth:0}}>
 <button type="button" style={button} disabled={disabled} onClick={()=>change('0')} aria-label={'Observed zero '+name}>0 observed</button>{steps.map(step=>{const next=(count??0)+step;return <button key={step} type="button" style={button} disabled={disabled||(!valid&&value!=='')||next<0||next>max} aria-label={(step>0?'Add '+step:'Subtract '+(-step))+' '+unit+' for '+name} onClick={()=>change(String(next))}>{step>0?'+'+step:step} {unit}</button>;})}{receiving&&<button type="button" style={button} disabled={disabled||max<1} aria-label={'Observed all remaining for '+name} onClick={()=>change(String(max))}>All {max.toLocaleString()} {unit} observed</button>}<button type="button" style={button} disabled={disabled||value===''} onClick={()=>change('')} aria-label={'Clear measured '+name}>Clear</button></div></section>;
}
