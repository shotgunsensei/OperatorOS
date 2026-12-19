'use client';

import {useId,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {churchGivingCents,churchGivingCount,churchGivingDenominations} from './church-giving-deposit-count';

const fields=[
 ['general','General giving total'],
 ['designated','Designated giving total'],
 ['counted','Independently counted deposit'],
] as const;
const blank={general:'',designated:'',counted:''};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});

export default function ChurchGivingCountCheck(){
 const sectionTitle=useId();
 const [values,setValues]=useState(blank);
 const [error,setError]=useState('');
 const [denominated,setDenominated]=useState(false);
 const [quantities,setQuantities]=useState<Record<string,string>>({});
 const [checkTotal,setCheckTotal]=useState('');
 const [proof,setProof]=useState<{allocated:number;counted:number;parts?:{cash:number;checks:number}}|null>(null);
 function clearResult(){setError('');setProof(null);}
 function switchCount(){
  setDenominated(!denominated);setQuantities({});setCheckTotal('');
  setValues({...values,counted:''});clearResult();
 }
 function reset(){
  setValues(blank);setQuantities({});setCheckTotal('');setDenominated(false);clearResult();
 }
 function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();setError('');setProof(null);
  if(!denominated&&fields.some(([key])=>!values[key].trim())){
   setError('Enter all three totals. Enter 0 for a category with no giving.');return;
  }
  if(denominated&&(!values.general.trim()||!values.designated.trim()||!checkTotal.trim())){
   setError('Enter both giving totals and the counted check total. Enter 0 if there are no checks.');return;
  }
  const general=churchGivingCents(values.general),designated=churchGivingCents(values.designated);
  const parts=denominated?churchGivingCount(quantities,checkTotal):null;
  if(denominated&&!parts){
   setError('Use whole bill and coin quantities and a valid check amount. The deposit must not exceed $9,999,999.99.');return;
  }
  const counted=denominated?parts?.total:null;
  const checkedTotal=counted??churchGivingCents(values.counted);
  if(general===null||designated===null||checkedTotal===null){
   setError('Use dollars with no more than two decimal places. Each total must be between $0 and $9,999,999.99.');return;
  }
  setProof({allocated:general+designated,counted:checkedTotal,...(parts?{parts}:{})});
 }
 const variance=proof?proof.counted-proof.allocated:0;
 return <section aria-labelledby={sectionTitle}
    style={{...cardStyle,padding:space.md,display:'grid',gap:space.md,minWidth:0,overflowWrap:'anywhere'}}>
  <div>
   <h3 id={sectionTitle}>Giving deposit check</h3>
   <p>Compare your general and designated giving totals against a separate count before handing over a deposit.</p>
   <p>Use totals only. Nothing is saved or sent, and this does not post, reconcile, or approve a deposit.</p>
  </div>
  <form noValidate aria-label="Giving totals" onSubmit={compare} autoComplete="off" style={{display:'grid',gap:space.sm,minWidth:0}}>
   {fields.filter(([key])=>!denominated||key!=='counted').map(([key,label])=><label key={key} style={{display:'grid',gap:space.xs,width:'min(100%, 22rem)'}}>
    {label}
    <input inputMode="decimal" value={values[key]} autoComplete="off" spellCheck={false} placeholder="0.00" aria-required="true"
     style={{minHeight:44,minWidth:0,width:'100%',boxSizing:'border-box'}}
     onChange={event=>{setValues({...values,[key]:event.target.value});clearResult();}}/>
   </label>)}
   <button type="button" style={{...buttonStyles.secondary,minHeight:44,width:'fit-content'}} onClick={switchCount}>
    {denominated?'Enter one counted deposit total instead':'Count cash by denomination'}
   </button>
   {denominated&&<fieldset style={{minWidth:0}}>
    <legend>Independent cash and check count</legend>
    <p>Count each bill or coin once. Blank quantities count as zero. Enter only the combined check amount, not individual checks.</p>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 7rem),1fr))',gap:space.sm}}>
      {churchGivingDenominations.map(([amount,label])=><label key={amount} style={{display:'grid',minWidth:0}}>
       {label} quantity
       <input inputMode="numeric" maxLength={5} value={quantities[amount]??''} placeholder="0"
        style={{minWidth:0,minHeight:44,width:'100%',boxSizing:'border-box'}}
        onChange={event=>{setQuantities({...quantities,[amount]:event.target.value});clearResult();}}/>
      </label>)}
    </div>
    <label style={{display:'grid',gap:space.xs,marginTop:space.sm,width:'min(100%, 22rem)'}}>
     Counted checks total
     <input inputMode="decimal" maxLength={10} value={checkTotal} placeholder="0.00" aria-required="true"
      style={{minHeight:44,width:'100%',boxSizing:'border-box'}}
      onChange={event=>{setCheckTotal(event.target.value);clearResult();}}/>
    </label>
   </fieldset>}
   {error&&<p role="alert">{error}</p>}
   <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}}>Compare counted deposit</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}}
      onClick={reset}>Clear worksheet</button>
   </div>
  </form>
  {proof&&<div role="status" style={{display:'grid',gap:space.xs}}>
   <strong>{variance===0?'Totals match: '+money.format(proof.allocated/100):
    'Count is '+money.format(Math.abs(variance)/100)+(variance<0?' below':' above')+' the giving total.'}</strong>
   <span>Giving total {money.format(proof.allocated/100)} · Counted {money.format(proof.counted/100)}</span>
   {proof.parts&&<span>Cash {money.format(proof.parts.cash/100)} · Checks {money.format(proof.parts.checks/100)}</span>}
   <span>{variance===0?'This compares the amounts you entered, not bank or ledger records.':
    'Recheck the count and allocations before handing over the deposit.'}</span>
  </div>}
 </section>;
}
