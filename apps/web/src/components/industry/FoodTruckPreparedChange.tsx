'use client';

import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const denominations=[['$100 bill',10000],['$50 bill',5000],['$20 bill',2000],['$10 bill',1000],['$5 bill',500],['$2 bill',200],['$1 bill',100],['$1 coin',100],['half dollar',50],['quarter',25],['dime',10],['nickel',5],['penny',1]] as const;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:46,minWidth:0,whiteSpace:'normal'} satisfies CSSProperties;
export default function FoodTruckPreparedChange({changeDue,disabled}:{changeDue:number;disabled:boolean}){
 const [counts,setCounts]=useState<number[]>([]);
 const total=counts.reduce((sum,i)=>sum+denominations[i][1],0);
 let remaining=changeDue;
 const example=denominations.flatMap(([name,cents])=>{
   const count=Math.floor(remaining/cents);remaining%=cents;
   return count?[{name,count}]:[];
 });
 return <details style={{...cardStyle,padding:10,minWidth:0}}><summary>Prepare and count exact change</summary>
 <section aria-label="Prepare physical cash change" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Check which bills and coins are actually available. Physically count the change separately; this tool does not record payment, reserve bills or tell you change has already been handed out.</p>
  <strong style={{fontSize:24,fontVariantNumeric:'tabular-nums'}}>Estimated change to prepare: {money(changeDue)}</strong>
  <details><summary>Example denomination combination</summary><p>Illustrative only; available cash is not known.</p><ul>{example.map(e=><li key={e.name}>{e.count} × {e.name}</li>)}</ul></details>
  <div role="group" aria-label="Count prepared change denominations" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,100px),1fr))',gap:6}}>
    {denominations.map(([name,cents],i)=>{const n=counts.filter(v=>v===i).length;return <button type="button" key={name} aria-label={'Count one '+name+' toward change'} style={{...button,borderColor:n?'#fbbf24':semantic.border}} disabled={disabled||counts.length>=1000||cents>changeDue}
      onClick={()=>setCounts(old=>old.length<1000?[...old,i]:old)}><strong>{name}</strong><small style={{display:'block'}}>{n} counted</small></button>;})}
  </div>
  <div style={{display:'flex',flexWrap:'wrap',gap:6}}><button type="button" style={button} disabled={disabled||!counts.length} onClick={()=>setCounts(old=>old.slice(0,-1))}>Undo last prepared denomination</button>
   <button type="button" style={button} disabled={disabled||!counts.length} onClick={()=>setCounts([])}>Clear prepared change</button></div>
  <p role="status" style={{margin:0}}>Physically counted: {money(total)}. {total===changeDue?'Exact amount counted — check actual cash before recording the tender.':total<changeDue?money(changeDue-total)+' still to count.':money(total-changeDue)+' too much counted.'}</p>
  <small>Changing the tender, ticket or balance clears this count. Only the normal Record cash action submits the tender. Never give change twice after a recovery.</small>
 </section></details>;
}
