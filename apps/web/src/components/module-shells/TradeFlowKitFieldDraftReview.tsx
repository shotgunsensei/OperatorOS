'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,hash=/^[a-f0-9]{64}$/;
const panel={display:'grid',gap:8,border:'1px solid var(--tfk-border,#8795a8)',borderRadius:10,padding:12,minWidth:0,overflowWrap:'anywhere' as const};
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
type Basis={invoiceId:string;version:number;jobId:string;customerId:string;customerName:string;quoteId:string;quoteNumber:number|null;totalCents:number;originalReceiptId:string;completionReceiptId:string;digest:string};
type Marker={requestId:string;version:number;digest:string};
export default function TradeFlowKitFieldDraftReview({tenantId,invoice,disabled,historical=false,onChanged}:{tenantId:string;invoice:{id:string;version:number;jobId:string|null;customerId:string;totalCents:number};disabled:boolean;historical?:boolean;onChanged?:()=>void}){
 const key='tfk-field-draft-withdrawal:'+tenantId+':'+invoice.id,path='/api/modules/tradeflowkit/invoices/'+encodeURIComponent(invoice.id)+'/field-draft-review',active=()=>getActiveTenantId()===tenantId;
 const [basis,setBasis]=useState<Basis|null>(null),[marker,setMarker]=useState<Marker|null>(null),[reason,setReason]=useState(''),[checked,setChecked]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);const run=useRef<AbortController|null>(null);
 useEffect(()=>{try{const m=JSON.parse(sessionStorage.getItem(key)??'null');if(m&&uuid.test(m.requestId)&&hash.test(m.digest)&&Number.isSafeInteger(m.version))setMarker(m);}catch{}return()=>run.current?.abort();},[key]);
 async function submit(mode:'review'|'withdraw'|'recover'){
  if(run.current||!active()||disabled||mode==='review'&&(marker||historical)||mode==='withdraw'&&(!basis||marker||historical||!checked||reason.trim().length<10)||mode==='recover'&&!marker)return;
  let m=marker;
  if(mode==='withdraw'){m={requestId:crypto.randomUUID(),version:invoice.version,digest:basis!.digest};try{sessionStorage.setItem(key,JSON.stringify(m));}catch{setError('Cannot retain an exact recovery reference. Nothing was submitted.');return;}setMarker(m);}
  const ctl=new AbortController();run.current=ctl;setBusy(true);setError('');setMessage('');
  try{
   const res=await fetch(path+(mode==='review'?'?version='+invoice.version:mode==='recover'?'?requestId='+encodeURIComponent(m!.requestId):''),{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},method:mode==='withdraw'?'POST':'GET',signal:ctl.signal,...(mode==='withdraw'?{body:JSON.stringify({...m,reason:reason.trim(),reviewed:true})}:{})}),r=await res.json();
   if(ctl.signal.aborted||!active())return;
   if(mode==='review'){if(!res.ok||r.invoiceId!==invoice.id||r.version!==invoice.version||r.jobId!==invoice.jobId||r.customerId!==invoice.customerId||r.totalCents!==invoice.totalCents||!uuid.test(r.quoteId)||!uuid.test(r.originalReceiptId)||!uuid.test(r.completionReceiptId)||!hash.test(r.digest))throw Error('Current draft and original accepted scope no longer agree.');setBasis(r);setChecked(false);return;}
   if(mode==='withdraw'&&res.status===409&&r.code==='FIELD_DRAFT_CHANGED'){sessionStorage.removeItem(key);setMarker(null);setBasis(null);setChecked(false);throw Error(r.error);}
   if(!res.ok||r.invoiceId!==invoice.id||r.jobId!==invoice.jobId||r.customerId!==invoice.customerId||r.totalCents!==invoice.totalCents||r.requestId!==m!.requestId||r.digest!==m!.digest||r.version!==m!.version||r.newVersion!==m!.version+1||r.status!=='void'||r.archived!==true||!uuid.test(r.receiptId))throw Error('Withdrawal not confirmed. Check the original request, not another submission.');
   sessionStorage.removeItem(key);setMarker(null);setBasis(null);setChecked(false);setReason('');setMessage('Reviewed unsent draft withdrawn and history retained. No payment or customer communication.');onChanged?.();
  }catch(e){if(!ctl.signal.aborted&&active()){setError(e instanceof Error?e.message:'Original draft action not confirmed.');if(mode==='review')setBasis(null);}}finally{if(run.current===ctl){run.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 if(historical&&!marker&&!message)return null;
 return <section style={panel} aria-label="Field-reviewed draft custody"><strong>{historical?'Recover original withdrawal':'Review or withdraw exact unsent draft'}</strong>{!historical&&<small>Original accepted recipient and amounts are protected. Withdraw with a factual correction reason, then prepare a new reviewed draft from the native job. Nothing is sent or charged.</small>}{marker?<button type="button" disabled={busy||disabled} onClick={()=>void submit('recover')}>Recover original draft withdrawal</button>:!historical&&!message&&<><button type="button" disabled={busy||disabled} onClick={()=>void submit('review')}>Verify original accepted draft</button>{basis&&<><strong>{basis.customerName} · accepted quote #{basis.quoteNumber??'—'} · {money(basis.totalCents)}</strong><label>Why this unsent draft must be withdrawn<textarea value={reason} maxLength={240} disabled={busy||disabled} onChange={e=>{setReason(e.target.value);setChecked(false);}}/></label><label><input type="checkbox" checked={checked} disabled={busy||disabled} onChange={e=>setChecked(e.target.checked)}/> I reviewed the exact original unsent draft and confirm withdrawal, not a refund or payment.</label><button type="button" disabled={busy||disabled||!checked||reason.trim().length<10} onClick={()=>void submit('withdraw')}>Withdraw reviewed unsent draft</button></>}</>}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</section>;
}
