'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const headings='HOA-REVIEW-REFERENCES-V1\nreference_token,occurred_on,debit_cents,credit_cents';
const labels:Record<string,string>={
 'ambiguous-input-reference':'Ambiguous: reference repeated in input',
 'unmatched-in-selected-review':'Unmatched in this selected assessment',
 'stale-or-unreviewed-internal-proof':'Stale or unreviewed internal source',
 'known-reference-different-date-or-cents':'Known reference; date or cents differ',
 'known-internal-reference-only':'Known internal reference only',
};
type Preview={rows:Array<{ordinal:number;occurredOn:string;cents:number;direction:'debit'|'credit';reason:string}>};
function validPreview(input:unknown):input is Preview{
 if(!input||typeof input!=='object')return false;
 const data=input as Record<string,unknown>;
 if(data.comparisonScope!=='one-internal-assessment-unit'||data.referenceOnly!==true||
   data.noVerifiedBankTransaction!==true||data.noPostingApplied!==true||
   !Array.isArray(data.rows)||data.rows.length<1||data.rows.length>60)return false;
 return data.rows.every((row,index)=>{
  if(!row||row.ordinal!==index+1||typeof row.occurredOn!=='string'||!/^20\d\d-\d{2}-\d{2}$/.test(row.occurredOn)||
    !Number.isSafeInteger(row.cents)||row.cents<1||row.cents>999_999_999||
    (row.direction!=='debit'&&row.direction!=='credit')||typeof row.reason!=='string'||!Object.hasOwn(labels,row.reason))return false;
  const date=new Date(row.occurredOn+'T00:00:00Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===row.occurredOn;
 });
}
type Props={tenantId:string;unitId:string;reviewId:string;isCurrent:()=>boolean};
export default function PropertyBankReferencePreview(props:Props){
 return <Desk key={props.tenantId+'/'+props.reviewId+'/'+props.unitId} {...props}/>;
}
function Desk({tenantId,unitId,reviewId,isCurrent}:Props){
 const [preview,setPreview]=useState<Preview|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 function clear(){active.current?.abort();setPreview(null);setError('');setBusy(false);}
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
   if(!validPreview(report))throw 409;
   if(!c.signal.aborted&&isCurrent()&&getActiveTenantId()===tenantId)setPreview(report);
  }catch(status){if(!c.signal.aborted)setError(status===400?'Use the exact internal reference-only CSV format.':'This scoped comparison is unavailable.');}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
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
  {preview&&<ol aria-label="Reference preview rows">{preview.rows.map(row=><li key={row.ordinal}>
   Row {row.ordinal}: {row.occurredOn}, {row.cents} cents ({row.direction}). {labels[row.reason]??'Not verified.'}
  </li>)}</ol>}
 </section>;
}
