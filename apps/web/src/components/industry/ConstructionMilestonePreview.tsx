'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {constructionMilestonePreview} from './construction-milestone-preview';

const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const fields=[['contract','Documented contract amount (USD)'],['progress','Cumulative approved progress (%)'],['prior','Already invoiced on the same basis (USD)']] as const;
const blank={contract:'',progress:'',prior:''};
export function ConstructionMilestonePreview({estimateVersion,canDownload=false}:{estimateVersion:number;canDownload?:boolean}){
 const [inputs,setInputs]=useState(blank);
 const [result,setResult]=useState<ReturnType<typeof constructionMilestonePreview>|null>(null);
 const [error,setError]=useState('');
 const [downloadError,setDownloadError]=useState('');
 function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();setResult(null);setError('');setDownloadError('');
  try{setResult(constructionMilestonePreview(inputs.contract,inputs.progress,inputs.prior));}
  catch(cause){setError(cause instanceof Error?cause.message:'Review the three figures.');}
 }
 function download(){
  if(!canDownload||!result)return;
  setDownloadError('');
  let url:string|undefined;
  const a=document.createElement('a');
  try{
   const worksheet=[
    'PRIVATE WORKSHEET · NOT AN INVOICE',
    'Manual figures, not verified against a contract or accounting system.',
    'Accepted estimate v'+estimateVersion+' is context only, not a billing source.',
    'Amounts exclude tax, retainage and credits.',
    '',
    'Entered contract amount: '+money.format((result.earned+result.unearned)/100),
    'Entered cumulative approved progress: '+inputs.progress.trim()+'%',
    'Entered prior invoiced amount: '+money.format((result.earned-result.increment)/100),
    '',
    'Cumulative value: '+money.format(result.earned/100),
    'Potential next milestone amount: '+money.format(result.increment/100),
    'Contract value beyond entered progress: '+money.format(result.unearned/100),
    '',
    'Prepared locally only. Nothing was saved to OperatorOS, approved, sent, or posted.',
   ].join('\n')+'\n';
   url=URL.createObjectURL(new Blob([worksheet],{type:'text/plain;charset=utf-8'}));
   a.href=url;a.download='milestone-billing-worksheet.txt';
   document.body.appendChild(a);a.click();
  }catch{setDownloadError('The worksheet did not download. Your comparison is still here; try again.');}
  finally{a.remove();if(url){const objectUrl=url;window.setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);}}
 }
 return <details aria-label="Private milestone billing preview" style={{...cardStyle,padding:space.sm,marginBlock:space.sm,overflowWrap:'anywhere'}}>
  <summary>Preview milestone billing</summary>
  <p>Working beside accepted estimate v{estimateVersion}. Enter figures from your contract and approved progress. The accepted estimate and job budget are not used as billable amounts.</p>
  <p>Use amounts before tax, retainage and credits. If your contract uses different rules, review it separately. Nothing is saved, sent or posted, and this does not create or approve an invoice.</p>
  <form noValidate autoComplete="off" onSubmit={compare} style={{display:'grid',gap:space.sm,maxWidth:'27rem'}}>
   {fields.map(([key,label])=><label key={key} style={{display:'grid',minWidth:0}}>
    {label}<input inputMode="decimal" value={inputs[key]} maxLength={11} placeholder={key==='progress'?'0–100':'0.00'}
     aria-required="true" style={{boxSizing:'border-box',width:'100%',minHeight:44}}
     onChange={event=>{setInputs({...inputs,[key]:event.target.value});setResult(null);setError('');setDownloadError('');}}/>
   </label>)}
   <div style={{display:'flex',gap:space.sm,flexWrap:'wrap'}}>
    <button type="submit" style={{...buttonStyles.primary,minHeight:44}}>Compare milestone amounts</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44}}
     onClick={()=>{setInputs(blank);setResult(null);setError('');setDownloadError('');}}>Clear milestone preview</button>
   </div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<div role="status">
   <dl><dt>Cumulative value at entered progress</dt><dd>{money.format(result.earned/100)}</dd>
    <dt>Potential next milestone amount</dt><dd>{money.format(result.increment/100)}</dd>
    <dt>Contract value beyond entered progress</dt><dd>{money.format(result.unearned/100)}</dd>
   </dl>
   <p>{result.increment===0?'No additional amount at these inputs.':'Check the source figures before preparing an invoice elsewhere.'}</p>
   {canDownload&&<button type="button" onClick={download} style={{...buttonStyles.secondary,minHeight:44}}>Download private worksheet</button>}
  </div>}
  {downloadError&&<p role="alert">{downloadError}</p>}
 </details>;
}
