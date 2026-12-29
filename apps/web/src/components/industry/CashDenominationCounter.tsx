'use client';
import {useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {countedDenominations,denoms} from './cash-denominations';
import type {OpeningReserveGuide} from './FoodTruckOpeningFloatPlan';
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function CashDenominationCounter({disabled,onUse,maximumCents=Number.MAX_SAFE_INTEGER,touchCount=false,purpose='close',useDescription,openingGuide}:{
 disabled:boolean;onUse:(amount:string)=>void;maximumCents?:number;touchCount?:boolean;purpose?:'close'|'custody'|'opening'|'movement';useDescription?:string;openingGuide?:OpeningReserveGuide|null
}){
 const [counts,setCounts]=useState<Partial<Record<typeof denoms[number][0],string>>>({});
 const result=countedDenominations(counts);
 const [used,setUsed]=useState(false);
 const change=(key:typeof denoms[number][0],raw:string)=>{if(disabled)return;setCounts(current=>({...current,[key]:raw}));setUsed(false);};
 const step=(key:typeof denoms[number][0],delta:number)=>{if(disabled)return;setCounts(current=>{const raw=current[key]??'';if(raw&&!/^\d{1,8}$/.test(raw))return current;const next=Number(raw)+delta;if(next<0||next>99999999)return current;return {...current,[key]:String(next)};});setUsed(false);};
 const overLimit=result.total!==null&&result.total>maximumCents;
 const guide=purpose==='opening'&&openingGuide&&Number.isInteger(openingGuide.revision)&&openingGuide.revision>0&&openingGuide.counts.length===denoms.length&&openingGuide.counts.every(n=>Number.isInteger(n)&&n>=0&&n<=9999)?openingGuide:null;
 const explicitlyCounted=denoms.filter(([id])=>/^\d{1,8}$/.test(counts[id]??'')).length;
 const planTotal=guide?guide.counts.reduce((n,count,i)=>n+count*denoms[i][2],0):null;

 return <details style={panel}>
   <summary>Count bills and coins</summary>
   <p>Enter how many of each you physically counted. Blank means none. {purpose==='opening'||purpose==='movement'?'This is only a calculator; it does not record a drawer opening or cash movement.':'This is only a calculator; it does not show the expected drawer or seal the count.'}</p>
   {guide&&<p>Opening reserve comparison · reviewed plan revision {guide.revision} · planned {usd.format(planTotal!/100)}. Enter actual quantities, including 0 if physically absent. Blank is not yet independently checked; planned counts never fill actual quantities.</p>}
   {touchCount&&<p>Count physical stacks or loose currency using the large +1, +5 or +10 controls. Correct any entry using -1 or the quantity field. No expected balance is used.</p>}
   <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,'+(touchCount?'16rem':'7.5rem')+'),1fr))',gap:space.sm}}>
    {denoms.map(([key,label,cents],i)=>{const raw=counts[key]??'',valid=!raw||/^\d{1,8}$/.test(raw),quantity=valid?Number(raw):0;const planned=guide?.counts[i],difference=planned!==undefined&&raw&&valid?quantity-planned:null;return <div key={key} style={touchCount?panel:{display:'grid',minWidth:0}}><label style={{display:'grid',minWidth:0}}>{label}
      <input value={raw} inputMode="numeric" maxLength={8} autoComplete="off" disabled={disabled} style={{minWidth:0,maxWidth:'100%',minHeight:touchCount?44:undefined}}
        onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}}
        onChange={e=>change(key,e.target.value)}/></label>
      {planned!==undefined&&<p>Plan: {planned}. {difference===null?'Not yet physically checked.':difference===0?'Actual count matches reserve.':difference<0?Math.abs(difference)+' fewer than reserve.':difference+' more than reserve.'}</p>}
      {touchCount&&<><strong>{valid?usd.format(quantity*cents/100):'Correct quantity'}</strong><div role="group" aria-label={'Physically counted '+label} style={{display:'grid',gridTemplateColumns:'repeat(5,minmax(0,1fr))',gap:4}}>{[-1,1,5,10].map(delta=><button key={delta} type="button" style={{...buttonStyles.secondary,minHeight:44,minWidth:0,padding:4}} disabled={disabled||!valid||quantity+delta<0||quantity+delta>99999999} aria-label={(delta>0?'Add '+delta:'Remove 1')+' '+label} onClick={()=>step(key,delta)}>{delta>0?'+'+delta:'-1'}</button>)}<button type="button" style={{...buttonStyles.secondary,minHeight:44,minWidth:0,padding:4}} disabled={disabled} aria-label={'Count zero '+label} onClick={()=>change(key,'0')}>0</button></div></>}
    </div>;})}
   </div>
   <p role="status">{result.total===null?'Use whole, nonnegative quantities.':result.entered?'Physical count total: '+usd.format(result.total/100):'Enter a counted quantity.'}</p>
   {guide&&<p role="status">{explicitlyCounted} of {denoms.length} denominations explicitly checked. {explicitlyCounted===denoms.length&&result.total!==null?'Actual opening count '+usd.format(result.total/100)+' versus plan '+usd.format(planTotal!/100)+'.':'Use the actual count; no plan amount is assumed.'}</p>}
   {overLimit&&<p role="alert">This count exceeds the maximum for this drawer.</p>}
   <button type="button" style={buttonStyles.secondary} disabled={disabled||!result.entered||result.total===null||overLimit}
     onClick={()=>{if(!disabled&&!overLimit&&result.total!==null&&result.entered){onUse((result.total/100).toFixed(2));setUsed(true);}}}>Use physically counted total</button>
   <button type="button" style={buttonStyles.secondary} disabled={disabled||!result.entered} onClick={()=>{setCounts({});setUsed(false);}}>Clear bill and coin counts</button>
   {touchCount&&used&&<p role="status">{useDescription??(purpose==='custody'?'Physical total copied to actual received amount. No custody receipt has been submitted.':purpose==='opening'?'Physical total copied to Opening cash. No drawer opening has been submitted.':purpose==='movement'?'Physical total copied to Movement amount. No cash movement has been submitted.':'Physical total copied to Counted cash. No drawer close has been submitted.')}</p>}
 </details>;
}
