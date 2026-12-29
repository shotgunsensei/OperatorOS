'use client';

import {useEffect,useMemo,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {cashChangePreview,cashPreviewCents,planAvailableChange} from './consignment-cash-change-preview';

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
 const [handed,setHanded]=useState(''),[stale,setStale]=useState(false),[lastHanded,setLastHanded]=useState<string|null>(null),[available,setAvailable]=useState<string[]>(denominations.map(()=>'')),[bounded,setBounded]=useState(false);
 const expired=expiresAt===null||expiresAt<=Date.now()||stale;
 useEffect(()=>{
   if(expiresAt===null)return;
   const timer=setTimeout(()=>setStale(true),Math.max(0,expiresAt-Date.now()));
   return ()=>clearTimeout(timer);
 },[expiresAt]);
 const summary=!expired?cashChangePreview(proceeds,tax,handed):null;
 const availabilityValid=available.every(v=>v===''||/^\d{1,4}$/.test(v));
 const plan=useMemo(()=>bounded&&summary?.change!==null&&summary?.change!==undefined&&summary.change>0&&availabilityValid?planAvailableChange(summary.change,available.map(v=>Number(v)||0)):null,[bounded,summary?.change,available,availabilityValid]);
 function amount(value:string){setHanded(value);setLastHanded(null);}
 function addDenomination(cents:number){
  if(expired)return;const old=handed.trim()?cashPreviewCents(handed):0;if(old===null)return;
  const next=((old+cents)/100).toFixed(2);if(cashPreviewCents(next)===null)return;setLastHanded(handed);setHanded(next);
 }

 return <section aria-label="Cash change estimate" style={pane}>
   <h3 style={{margin:0}}>Cash change estimate</h3>
   <p style={{margin:0}}>Calculator only. Check the tax amount separately. Cash entered here is not taken, saved, or sent to the drawer. Record only the sale total after any change has been given outside OperatorOS.</p>
   {expired?<p role="status">Basket hold expired or could not be verified. Refresh the basket before estimating change.</p>:
    summary?<><p style={{margin:0}}>Reviewed cash total: <strong>{money(summary.total)}</strong></p>
      <label>Cash handed over (estimate only, USD) <input value={handed} onChange={e=>amount(e.target.value)}
        inputMode="decimal" enterKeyHint="done" autoComplete="off" maxLength={10}/></label>
      <div role="group" aria-label="Quick cash amounts" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
        <button type="button" style={buttonStyles.secondary} onClick={()=>amount((summary.total/100).toFixed(2))}>Exact total</button>
        {[5,10,20,50,100].map(bill=><button key={bill} type="button" style={buttonStyles.secondary}
          onClick={()=>amount(bill.toFixed(2))}>${bill}</button>)}
        <button type="button" style={buttonStyles.secondary} disabled={!handed} onClick={()=>amount('')}>Clear cash estimate</button>
      </div>
      <details style={pane}><summary>Add each physical bill or coin handed over</summary><p>Tap each denomination as you count it. This is the amount the customer handed you, not a tender record.</p><div role="group" aria-label="Add physically counted customer cash" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,80px),1fr))',gap:space.xs}}>{denominations.map(([value,label])=><button type="button" key={value} style={{...buttonStyles.secondary,minHeight:44,padding:4}} disabled={!!handed&&summary.handed===null} aria-label={'Add '+label+' to cash estimate'} onClick={()=>addDenomination(value)}>+{money(value)}</button>)}</div><button type="button" style={buttonStyles.secondary} disabled={lastHanded===null} onClick={()=>{if(lastHanded!==null)amount(lastHanded);}}>Undo last denomination</button></details>
      <p role="status" style={{margin:0}}>{summary.change===null?(handed?'Enter unsigned USD with up to two decimal places.':'Enter the cash amount to estimate change.'):
        summary.short?'Cash short by '+money(summary.short):'Change due: '+money(summary.change)}</p>
      {summary.change!==null&&summary.change>0&&<details>
        <summary style={{minHeight:44,alignContent:'center',cursor:'pointer'}}>Show one way to count the change</summary>
        <p>Check that these denominations are available before giving change.</p>
        <ul aria-label="Example bills and coins">{countChange(summary.change).map(({value,count,label})=>
          <li key={value}>{count} × {label}</li>)}</ul>
        <section style={pane} aria-label="Plan exact change from available physical currency"><label><input type="checkbox" checked={bounded} onChange={e=>setBounded(e.target.checked)}/> Use denominations actually available in the till</label>{bounded&&<><p>Enter counts of bills/coins available for making this change. Blank means none. This does not read, change or reserve any drawer balance.</p><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,125px),1fr))',gap:space.xs}}>{denominations.map(([value,label],i)=><label key={value} style={{display:'grid',minWidth:0}}>{label} available<input inputMode="numeric" maxLength={4} value={available[i]} onChange={e=>setAvailable(old=>old.map((v,n)=>n===i?e.target.value:v))} style={{minHeight:44,width:'100%',boxSizing:'border-box'}}/></label>)}</div><button type="button" style={buttonStyles.secondary} onClick={()=>setAvailable(denominations.map(()=>''))}>Clear actual available counts</button>{!availabilityValid?<p role="alert">Enter whole nonnegative denomination quantities.</p>:plan?.state==='ready'?<><strong>Exact available change: {money(summary.change)}</strong><ul aria-label="Exact available bills and coins">{plan.pieces.map(p=><li key={p.value}>{p.count} × {money(p.value)}</li>)}</ul></>:plan?.state==='over_limit'?<p role="status">Change over $1,000 needs manual denomination planning.</p>:<p role="status">No exact change combination using the available quantities entered. Obtain suitable denominations before recording the sale.</p>}</>}</section>

      </details>}
    </>:<p role="status">Enter valid externally determined tax in the checkout form before estimating change.</p>}
 </section>;
}
