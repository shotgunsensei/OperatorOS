'use client';

import {useId,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

const fields=[
 ['general','General giving total'],
 ['designated','Designated giving total'],
 ['counted','Independently counted deposit'],
] as const;
const blank={general:'',designated:'',counted:''};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});

function cents(raw:string):number|null{
 const parts=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(raw.trim());
 return parts?Number(parts[1])*100+Number((parts[2]??'').padEnd(2,'0')):null;
}

export default function ChurchGivingCountCheck(){
 const sectionTitle=useId();
 const [values,setValues]=useState(blank);
 const [error,setError]=useState('');
 const [proof,setProof]=useState<{allocated:number;counted:number}|null>(null);
 function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();setError('');setProof(null);
  if(fields.some(([key])=>!values[key].trim())){
   setError('Enter all three totals. Enter 0 for a category with no giving.');return;
  }
  const general=cents(values.general),designated=cents(values.designated),counted=cents(values.counted);
  if(general===null||designated===null||counted===null){
   setError('Use dollars with no more than two decimal places. Each total must be between $0 and $9,999,999.99.');return;
  }
  setProof({allocated:general+designated,counted});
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
   {fields.map(([key,label])=><label key={key} style={{display:'grid',gap:space.xs,width:'min(100%, 22rem)'}}>
    {label}
    <input inputMode="decimal" value={values[key]} autoComplete="off" spellCheck={false} placeholder="0.00" aria-required="true"
     style={{minHeight:44,minWidth:0,width:'100%',boxSizing:'border-box'}}
     onChange={event=>{setValues({...values,[key]:event.target.value});setError('');setProof(null);}}/>
   </label>)}
   {error&&<p role="alert">{error}</p>}
   <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}}>Compare counted deposit</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}}
      onClick={()=>{setValues(blank);setError('');setProof(null);}}>Clear worksheet</button>
   </div>
  </form>
  {proof&&<div role="status" style={{display:'grid',gap:space.xs}}>
   <strong>{variance===0?'Totals match: '+money.format(proof.allocated/100):
    'Count is '+money.format(Math.abs(variance)/100)+(variance<0?' below':' above')+' the giving total.'}</strong>
   <span>Giving total {money.format(proof.allocated/100)} · Counted {money.format(proof.counted/100)}</span>
   <span>{variance===0?'This compares the amounts you entered, not bank or ledger records.':
    'Recheck the count and allocations before handing over the deposit.'}</span>
  </div>}
 </section>;
}
