'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {constructionMilestonePreview} from './construction-milestone-preview';

const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const fields=[['contract','Documented contract amount (USD)'],['progress','Cumulative approved progress (%)'],['prior','Already invoiced on the same basis (USD)']] as const;
const blank={contract:'',progress:'',prior:''};
export function ConstructionMilestonePreview({estimateVersion}:{estimateVersion:number}){
 const [inputs,setInputs]=useState(blank);
 const [result,setResult]=useState<ReturnType<typeof constructionMilestonePreview>|null>(null);
 const [error,setError]=useState('');
 function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();setResult(null);setError('');
  try{setResult(constructionMilestonePreview(inputs.contract,inputs.progress,inputs.prior));}
  catch(cause){setError(cause instanceof Error?cause.message:'Review the three figures.');}
 }
 return <details aria-label="Private milestone billing preview" style={{...cardStyle,padding:space.sm,marginBlock:space.sm,overflowWrap:'anywhere'}}>
  <summary>Preview milestone billing</summary>
  <p>Working beside accepted estimate v{estimateVersion}. Enter figures from your contract and approved progress. The accepted estimate and job budget are not used as billable amounts.</p>
  <p>Use amounts before tax, retainage and credits. If your contract uses different rules, review it separately. Nothing is saved, sent or posted, and this does not create or approve an invoice.</p>
  <form noValidate autoComplete="off" onSubmit={compare} style={{display:'grid',gap:space.sm,maxWidth:'27rem'}}>
   {fields.map(([key,label])=><label key={key} style={{display:'grid',minWidth:0}}>
    {label}<input inputMode="decimal" value={inputs[key]} maxLength={11} placeholder={key==='progress'?'0–100':'0.00'}
     aria-required="true" style={{boxSizing:'border-box',width:'100%',minHeight:44}}
     onChange={event=>{setInputs({...inputs,[key]:event.target.value});setResult(null);setError('');}}/>
   </label>)}
   <div style={{display:'flex',gap:space.sm,flexWrap:'wrap'}}>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}}>Compare milestone amounts</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}}
     onClick={()=>{setInputs(blank);setResult(null);setError('');}}>Clear milestone preview</button>
   </div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<div role="status">
   <dl><dt>Cumulative value at entered progress</dt><dd>{money.format(result.earned/100)}</dd>
    <dt>Potential next milestone amount</dt><dd>{money.format(result.increment/100)}</dd>
    <dt>Contract value beyond entered progress</dt><dd>{money.format(result.unearned/100)}</dd>
   </dl>
   <p>{result.increment===0?'No additional amount at these inputs.':'Check the source figures before preparing an invoice elsewhere.'}</p>
  </div>}
 </details>;
}
