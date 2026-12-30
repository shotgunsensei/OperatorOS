'use client';
import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {cashSplitMatches,makeCashSplitPlan,type CashSplitBasis,type CashSplitPlan} from './food-cash-split-plan';
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const button={...buttonStyles.secondary,minHeight:44,minWidth:0,whiteSpace:'normal'} satisfies CSSProperties;
export default function FoodTruckCashSplitPlan({ticket,plan,disabled,onPlan,onUse}:{ticket:CashSplitBasis;plan:CashSplitPlan|null;disabled:boolean;onPlan:(plan:CashSplitPlan|null)=>void;onUse:(value:string)=>void}){
  const [parties,setParties]=useState(2);
  const current=plan?.orderId===ticket.id?plan:null;
  const active=current&&cashSplitMatches(current,ticket)?current:null;
  const preview=makeCashSplitPlan(ticket,parties);
  return <details open={current?true:undefined} style={{...cardStyle,padding:10,minWidth:0}}><summary>Split remaining cash balance</summary><section aria-label="Cash share planning" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p style={{margin:0,color:semantic.textMuted}}>Divide the exact remaining ticket balance into anonymous cash installments. No person or payment is recorded by this planner. Only the normal cash action posts a tender after you physically receive it.</p>
    {current&&!active&&<p role="status">The verified ticket balance or actual installment changed. Replan the remaining balance rather than treating an old share as paid.</p>}
    {!active?<><label>Number of remaining shares<select style={{display:'block',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text}} value={parties} disabled={disabled} onChange={e=>setParties(Number(e.target.value))}>{Array.from({length:11},(_,i)=>i+2).map(n=><option key={n} value={n}>{n}</option>)}</select></label>
      <div role="group" aria-label="Quick number of cash shares" style={{display:'flex',flexWrap:'wrap',gap:6}}>{[2,3,4,5,6].map(n=><button key={n} type="button" aria-pressed={n===parties} style={{...button,minWidth:44}} disabled={disabled||n>ticket.remainingCents} onClick={()=>setParties(n)}>{n}</button>)}</div>
      {preview?<><p>Proposed installments: {preview.shares.map(money).join(' + ')} = {money(ticket.remainingCents)}. Extra cents go to the first shares.</p><button type="button" style={button} disabled={disabled} onClick={()=>{if(!disabled)onPlan(preview);}}>Plan exact cash shares</button></>:<p>Choose no more shares than remaining cents. Every planned installment must be positive.</p>}
    </>:<><strong>Next planned installment {active.next+1} of {active.shares.length}: {money(active.shares[active.next])}</strong>
      <small>{active.next} matching verified installments since this plan started. Remaining planned shares: {active.shares.slice(active.next).map(money).join(' + ')}.</small>
      <p>Use this amount only if that exact cash was physically received. If cash received differs, enter the actual amount instead; a different recorded installment retires this plan. Partial cash does not produce change.</p>
      <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled} onClick={()=>{if(!disabled&&cashSplitMatches(active,ticket))onUse((active.shares[active.next]/100).toFixed(2));}}>Use next planned cash amount</button>
      <button type="button" style={button} disabled={disabled} onClick={()=>onPlan(null)}>Clear cash share plan</button>
    </>}
    <small>Planning only for this open tab and exact ticket. Reloading requires a fresh plan from the verified remaining balance; recorded cash stays in the original journal.</small>
  </section></details>;
}
