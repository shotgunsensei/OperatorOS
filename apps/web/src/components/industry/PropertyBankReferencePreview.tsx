'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {propertyReferenceChecklist,propertyReferenceNeedsReview,referenceReasonLabels,validPropertyReferencePreview,type PropertyReferenceRow} from './property-reference-checklist';
const headings='HOA-REVIEW-REFERENCES-V1\nreference_token,occurred_on,debit_cents,credit_cents';
type Props={tenantId:string;unitId:string;reviewId:string;isCurrent:()=>boolean};
export default function PropertyBankReferencePreview(props:Props){
 return <Desk key={props.tenantId+'/'+props.reviewId+'/'+props.unitId} {...props}/>;
}
function Desk({tenantId,unitId,reviewId,isCurrent}:Props){
 const [preview,setPreview]=useState<{rows:PropertyReferenceRow[]}|null>(null);
 const [reviewOnly,setReviewOnly]=useState(false);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 function clear(){active.current?.abort();setPreview(null);setReviewOnly(false);setError('');setBusy(false);}
 async function compare(event:FormEvent<HTMLFormElement>){
  event.preventDefault();clear();
  const form=event.currentTarget,data=new FormData(form),c=new AbortController();
  if(data.get('confirmed')!=='on')return;
  active.current=c;setBusy(true);
  const csv=String(data.get('referenceCsv')??'');
  form.reset();
  try{
   if(!isCurrent()||getActiveTenantId()!==tenantId)throw 403;
   const result=await fetch('/api/modules/hoa-property-management/assessment-reference-preview/'+encodeURIComponent(reviewId)+
     '/units/'+encodeURIComponent(unitId),{signal:c.signal,method:'POST',cache:'no-store',credentials:'same-origin',redirect:'error',
     headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
     body:JSON.stringify({referenceCsv:csv,internalReferencesOnlyConfirmed:true})});
   if(!result.ok)throw result.status;
   const report:unknown=await result.json();
   if(!validPropertyReferencePreview(report))throw 409;
   if(!c.signal.aborted&&isCurrent()&&getActiveTenantId()===tenantId)setPreview(report);
  }catch(status){if(!c.signal.aborted)setError(status===400?'Use the exact internal reference-only CSV format.':'This scoped comparison is unavailable.');}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 function download(){
  if(!preview||busy||!isCurrent()||getActiveTenantId()!==tenantId)return;
  const csv=propertyReferenceChecklist(preview);
  if(!csv)return;
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='hoa-reference-review-checklist.csv';link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 const needsReview=preview?.rows.filter(propertyReferenceNeedsReview)??[];
 const visible=reviewOnly?needsReview:preview?.rows??[];
 const showPreview=preview&&!busy&&isCurrent()&&getActiveTenantId()===tenantId;
 return <section aria-label="Internal reference comparison preview" style={{display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal reference comparison preview</h2>
  <p>Compare sanitized internal worksheet rows against this one selected assessment. Do not paste a bank statement, account number, name, memo or personal data.</p>
  <p>No transaction is verified, reconciled or posted. Debit and credit are only labels supplied by the worksheet.</p>
  <form onSubmit={event=>void compare(event)} onChange={clear} style={{display:'grid',gap:8}}>
   <label>Internal reference rows (CSV)<textarea name="referenceCsv" maxLength={12000} rows={5} required
     placeholder={headings} style={{display:'block',width:'100%',minWidth:0,boxSizing:'border-box'}}/></label>
   <label><input name="confirmed" type="checkbox" required/> I removed all bank, account and third-party details.</label>
   <div><button type="submit" disabled={busy}>Compare internal references</button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {showPreview&&<>
   <p>{needsReview.length} of {preview.rows.length} need review. Known internal references are not verified bank transactions.</p>
   {!!needsReview.length&&<>
    <label><input type="checkbox" checked={reviewOnly} onChange={event=>setReviewOnly(event.target.checked)}/> Show only rows needing review</label>
    <div><button type="button" onClick={download}>Download redacted review checklist</button></div>
    <p>Contains only data-row numbers and review reasons, not dates, amounts, reference tokens or unit details.</p>
   </>}
   <ol aria-label="Reference preview rows">{visible.map(row=><li key={row.ordinal}>
    Row {row.ordinal}: {row.occurredOn}, {row.cents} cents ({row.direction}). {referenceReasonLabels[row.reason]}
   </li>)}</ol>
  </>}
 </section>;
}
