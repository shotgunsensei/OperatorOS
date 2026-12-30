'use client';
import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {cashTenderEstimate} from './food-quick-cash-tender';
const bills=[['$100 bill',10000],['$50 bill',5000],['$20 bill',2000],['$10 bill',1000],['$5 bill',500],['$2 bill',200],['$1 bill',100],['$1 coin',100],['50-cent coin',50],['25-cent coin',25],['10-cent coin',10],['5-cent coin',5],['1-cent coin',1]] as const;
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const button={...buttonStyles.secondary,minHeight:46,minWidth:0,whiteSpace:'normal'} satisfies CSSProperties;
const limit=999999999;
export default function FoodTruckTenderCountPad({balance,fullOnly,disabled,onUse}:{balance:number;fullOnly:boolean;disabled:boolean;onUse:(cash:string)=>void}){
 const [counts,setCounts]=useState<number[]>([]),[used,setUsed]=useState(false);const total=counts.reduce((n,i)=>n+bills[i][1],0),estimate=cashTenderEstimate(balance,total,fullOnly);
 const add=(i:number)=>{if(disabled)return;setCounts(current=>{const amount=current.reduce((n,k)=>n+bills[k][1],0);return current.length>=1000||amount+bills[i][1]>limit?current:[...current,i];});setUsed(false);};
 return <details style={{...cardStyle,display:'grid',minWidth:0,padding:10,gap:8}}><summary>Count mixed cash tender</summary><section aria-label="Count physically received mixed cash" style={{display:'grid',gap:8,minWidth:0}}><p style={{margin:0,color:semantic.textMuted}}>Tap each bill or coin only as it is physically received. This is an input calculator, not a cash posting. Use the counted total, then record cash in the normal register.</p><strong style={{fontSize:25,fontVariantNumeric:'tabular-nums'}}>Counted received: {money(total)}</strong>
 <div role="group" aria-label="Observed cash denominations" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,104px),1fr))',gap:6}}>{bills.map(([label,value],i)=>{const count=counts.filter(k=>k===i).length;return <button key={label} type="button" style={{...button,borderColor:count?'#fbbf24':semantic.border}} disabled={disabled||counts.length>=1000||total+value>limit} aria-label={'Add one '+label} onClick={()=>add(i)}><strong>{label}</strong><small style={{display:'block'}}>{count} counted</small></button>;})}</div>
 <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" style={button} disabled={disabled||!counts.length} onClick={()=>{setCounts(v=>v.slice(0,-1));setUsed(false);}}>Undo last counted denomination</button><button type="button" style={button} disabled={disabled||!counts.length} onClick={()=>{setCounts([]);setUsed(false);}}>Clear counted tender</button></div>
 {estimate?<p style={{margin:0}}>{estimate.kind==='remaining'?'Remaining after this tender: '+money(estimate.cents):estimate.kind==='change'?'Estimated change: '+money(estimate.cents):'Exact tender, no change.'} Not recorded.</p>:fullOnly&&total>0?<p>One full tender required; count at least {money(balance)} before using this total.</p>:null}
 <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled||!estimate||total<=0||used} onClick={()=>{if(!disabled&&estimate&&total>0){onUse((total/100).toFixed(2));setUsed(true);}}}>Use counted tender amount</button>{used&&<p role="status">Amount transferred to Cash received. No cash recorded yet.</p>}
 </section></details>;
}
