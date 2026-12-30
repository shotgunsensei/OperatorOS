'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type FoodCateringCase} from '@/lib/auth';
import FoodTruckCateringDepositReceipts from './FoodTruckCateringDepositReceipts';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {exactCateringInvoiceDraft,sameCateringInvoiceDraft,cateringInvoiceDraftDocument,cateringDraftMoney,type CateringInvoiceDraft} from '@/lib/food-catering-invoice-draft';

export default function FoodTruckCateringInvoiceDraft({tenant,source,disabled}:{tenant:string;source:FoodCateringCase;disabled:boolean}){
  const [draft,setDraft]=useState<CateringInvoiceDraft|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const ctl=useRef<AbortController|null>(null);
  useEffect(()=>()=>ctl.current?.abort(),[]);
  async function load(download:boolean){
    if(disabled||ctl.current||!source.quote||download&&(!draft||!checked))return;
    const controller=new AbortController();ctl.current=controller;setBusy(true);setError('');
    if(!download){setDraft(null);setChecked(false);}
    try{
      if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
      const url='/api/modules/food-truck-ops/register/catering/'+encodeURIComponent(source.inquiry.id)+'/quotes/'+encodeURIComponent(source.quote.requestId)+'/invoice-draft'+
        (download?'?reviewDigest='+encodeURIComponent(draft!.reviewDigest):'');
      const result=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant},signal:controller.signal});
      const payload=await result.json();if(controller.signal.aborted||getActiveTenantId()!==tenant)throw new Error('Organization changed.');
      if(!result.ok)throw new Error(typeof payload.error==='string'?payload.error:'Finance draft unavailable.');
      const exact=exactCateringInvoiceDraft(payload,tenant,source,download);
      if(download){
        if(!draft||!sameCateringInvoiceDraft(draft,exact))throw new Error('Reviewed source changed.');
        const href=URL.createObjectURL(new Blob([cateringInvoiceDraftDocument(exact)],{type:'text/html;charset=utf-8'})),link=document.createElement('a');
        try{link.href=href;link.download='internal-finance-draft-'+exact.inquiryReference+'.html';document.body.append(link);link.click();}
        finally{link.remove();setTimeout(()=>URL.revokeObjectURL(href),1500);}
        setChecked(false);
      }else setDraft(exact);
    }catch(e){if(!controller.signal.aborted){setChecked(false);setDraft(null);setError(download?'No file downloaded. The exact reviewed evidence could not be rechecked. Load a fresh review.':e instanceof Error?e.message:'Finance draft unavailable.');}}
    finally{if(ctl.current===controller){ctl.current=null;if(!controller.signal.aborted)setBusy(false);}}
  }
  const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal' as const};
  return <section aria-label="Internal catering finance handoff" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12}}>
    <h4>Internal invoice preparation draft</h4><p>Prepare an itemized finance handoff only after exact witnessed customer acceptance. This is not an issued invoice and does not request or record money.</p>
    <button type="button" style={button} disabled={disabled||busy} onClick={()=>void load(false)}>{busy?'Checking exact evidence…':'Load finance draft for review'}</button>
    {error&&<p role="alert">{error}</p>}
    {draft&&<div style={{display:'grid',gap:8,minWidth:0}}>
      <strong>Witnessed quote {draft.inquiryReference} · {cateringDraftMoney(draft.subtotalCents)} before tax and fees</strong>
      <p>Witness receipt: {draft.acceptance.reference} · {draft.acceptance.method==='phone'?'Phone':'In person'} · {draft.acceptance.recordedAt}</p>
      <p>Requested service: {draft.serviceAt} · {draft.headcount} guests</p>
      <ul>{draft.lines.map((line,i)=><li key={i}>{line.quantity} × {line.item} · {cateringDraftMoney(line.unitCents)} each · {cateringDraftMoney(line.lineCents)}</li>)}</ul>
      {draft.deposit?<p>Reviewed deposit target: {cateringDraftMoney(draft.deposit.targetCents)} · due {draft.deposit.dueAt} · revision {draft.deposit.revision}. Target only; not deducted.</p>:
        <p>{draft.depositState==='unavailable'?'Deposit planning is unavailable.':'No reviewed deposit target is recorded.'}</p>}
      <p>Tax, fees, actual payments received, final invoice total and actual balance are all unknown. Finance must verify these separately.</p>
      <label><input type="checkbox" checked={checked} disabled={busy||disabled} onChange={e=>setChecked(e.target.checked)}/> I reviewed these exact line amounts and acceptance evidence for internal finance only.</label>
      <button type="button" style={button} disabled={busy||disabled||!checked} onClick={()=>void load(true)}>Recheck and download non-issued draft</button>
    </div>}
    {source.depositPlanAvailable&&source.quote&&<FoodTruckCateringDepositReceipts key={source.quote.requestId} tenant={tenant}
      inquiry={source.inquiry.id} quote={source.quote.requestId} disabled={disabled}/>}
  </section>;
}
