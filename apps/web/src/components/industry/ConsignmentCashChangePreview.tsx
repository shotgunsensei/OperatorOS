'use client';

import {useEffect,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {cashChangePreview} from './consignment-cash-change-preview';

const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const money=(n:number)=>new Intl.NumberFormat('en-US',{currency:'USD',style:'currency'}).format(n/100);
const denominations=[
 [10000,'$100 bill','$100 bills'],[5000,'$50 bill','$50 bills'],[2000,'$20 bill','$20 bills'],
 [1000,'$10 bill','$10 bills'],[500,'$5 bill','$5 bills'],[100,'$1 bill','$1 bills'],
 [25,'quarter','quarters'],[10,'dime','dimes'],[5,'nickel','nickels'],[1,'penny','pennies'],
] as const;
function countChange(cents:number){
 let remaining=cents;
 return denominations.flatMap(([value,singular,plural])=>{
  const count=Math.floor(remaining/value);
  remaining%=value;
  return count?[{value,count,label:count===1?singular:plural}]:[];
 });
}
export default function ConsignmentCashChangePreview({proceeds,tax,expiresAt}:{proceeds:number;tax:string;expiresAt:number|null}){
 const [handed,setHanded]=useState(''),[stale,setStale]=useState(false);
 const expired=expiresAt===null||expiresAt<=Date.now()||stale;
 useEffect(()=>{
   if(expiresAt===null)return;
   const timer=setTimeout(()=>setStale(true),Math.max(0,expiresAt-Date.now()));
   return ()=>clearTimeout(timer);
 },[expiresAt]);
 const summary=!expired?cashChangePreview(proceeds,tax,handed):null;
 return <section aria-label="Cash change estimate" style={pane}>
   <h3 style={{margin:0}}>Cash change estimate</h3>
   <p style={{margin:0}}>Calculator only. Check the tax amount separately. Cash entered here is not taken, saved, or sent to the drawer. Record only the sale total after any change has been given outside OperatorOS.</p>
   {expired?<p role="status">Basket hold expired or could not be verified. Refresh the basket before estimating change.</p>:
    summary?<><p style={{margin:0}}>Reviewed cash total: <strong>{money(summary.total)}</strong></p>
      <label>Cash handed over (estimate only, USD) <input value={handed} onChange={e=>setHanded(e.target.value)}
        inputMode="decimal" enterKeyHint="done" autoComplete="off" maxLength={10}/></label>
      <div role="group" aria-label="Quick cash amounts" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
        <button type="button" style={buttonStyles.secondary} onClick={()=>setHanded((summary.total/100).toFixed(2))}>Exact total</button>
        {[5,10,20,50,100].map(bill=><button key={bill} type="button" style={buttonStyles.secondary}
          onClick={()=>setHanded(bill.toFixed(2))}>${bill}</button>)}
        <button type="button" style={buttonStyles.secondary} disabled={!handed} onClick={()=>setHanded('')}>Clear cash estimate</button>
      </div>
      <p role="status" style={{margin:0}}>{summary.change===null?(handed?'Enter unsigned USD with up to two decimal places.':'Enter the cash amount to estimate change.'):
        summary.short?'Cash short by '+money(summary.short):'Change due: '+money(summary.change)}</p>
      {summary.change!==null&&summary.change>0&&<details>
        <summary style={{minHeight:44,alignContent:'center',cursor:'pointer'}}>Show one way to count the change</summary>
        <p>Check that these denominations are available before giving change.</p>
        <ul aria-label="Example bills and coins">{countChange(summary.change).map(({value,count,label})=>
          <li key={value}>{count} × {label}</li>)}</ul>
      </details>}
    </>:<p role="status">Enter valid externally determined tax in the checkout form before estimating change.</p>}
 </section>;
}
