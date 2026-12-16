'use client';
import {useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {countedDenominations,denoms} from './cash-denominations';
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function CashDenominationCounter({disabled,onUse,maximumCents=Number.MAX_SAFE_INTEGER}:{
 disabled:boolean;onUse:(amount:string)=>void;maximumCents?:number
}){
 const [counts,setCounts]=useState<Partial<Record<typeof denoms[number][0],string>>>({});
 const result=countedDenominations(counts);
 const overLimit=result.total!==null&&result.total>maximumCents;
 return <details style={panel}>
   <summary>Count bills and coins</summary>
   <p>Enter how many of each you physically counted. Blank means none. This is only a calculator; it does not show the expected drawer or seal the count.</p>
   <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,7.5rem),1fr))',gap:space.sm}}>
    {denoms.map(([key,label])=><label key={key} style={{display:'grid',minWidth:0}}>{label}
      <input value={counts[key]??''} inputMode="numeric" maxLength={8} autoComplete="off" disabled={disabled} style={{minWidth:0,maxWidth:'100%'}}
        onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}}
        onChange={e=>setCounts(current=>({...current,[key]:e.target.value}))}/></label>)}
   </div>
   <p role="status">{result.total===null?'Use whole, nonnegative quantities.':result.entered?'Physical count total: '+usd.format(result.total/100):'Enter a counted quantity.'}</p>
   {overLimit&&<p role="alert">This count exceeds the maximum for this drawer.</p>}
   <button type="button" style={buttonStyles.secondary} disabled={disabled||!result.entered||result.total===null||overLimit}
     onClick={()=>{if(!disabled&&!overLimit&&result.total!==null&&result.entered)onUse((result.total/100).toFixed(2));}}>Use physically counted total</button>
   <button type="button" style={buttonStyles.secondary} disabled={disabled||!result.entered} onClick={()=>setCounts({})}>Clear bill and coin counts</button>
 </details>;
}
