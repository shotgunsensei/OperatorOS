'use client';
import {buttonStyles,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,minWidth:46,whiteSpace:'normal' as const,flex:'1 1 auto'};
export const isPhysicalPortionCount=(value:string,max:number)=>/^\d{1,4}$/.test(value)&&Number.isInteger(max)&&max>=0&&max<=5000&&Number(value)<=max;
export default function FoodTruckPhysicalCountPad({line,planned,value,change,disabled,context='ready'}:{line:number;planned:number;value:string;change:(count:string)=>void;disabled:boolean;context?:'ready'|'dispatched'}){
 const valid=isPhysicalPortionCount(value,planned),count=valid?Number(value):null,canAdd=(n:number)=>value===''?n<=planned:count!==null&&count+n<=planned;
 return <div aria-label={'Physical count shortcuts for line '+line} role="group" style={{display:'flex',gap:6,flexWrap:'wrap',paddingTop:4,minWidth:0}}>
 <button type="button" style={button} disabled={disabled} onClick={()=>change('0')} aria-label={'Observed zero for line '+line}>0 observed</button>
 <button type="button" style={button} disabled={disabled||count===null||count<=0} onClick={()=>change(String(count!-1))} aria-label={'Subtract one observed portion from line '+line}>−1</button>
 <button type="button" style={button} disabled={disabled||!canAdd(1)} onClick={()=>change(String((count??0)+1))} aria-label={'Add one observed portion to line '+line}>+1</button>
 <button type="button" style={button} disabled={disabled||!canAdd(5)} onClick={()=>change(String((count??0)+5))} aria-label={'Add five observed portions to line '+line}>+5</button>
 <button type="button" style={{...button,color:semantic.text}} disabled={disabled||planned<1||planned>5000} onClick={()=>change(String(planned))} aria-label={'Counted all '+planned+' '+context+' for line '+line}>Counted all {planned}</button>
 <button type="button" style={button} disabled={disabled||value===''} onClick={()=>change('')} aria-label={'Clear count for line '+line}>Clear</button>
 </div>;
}
