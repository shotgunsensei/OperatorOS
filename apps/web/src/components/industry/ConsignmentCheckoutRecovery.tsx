'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {recoverCheckoutAttempt,type CheckoutRecoveryMarker} from './consignment-checkout-reload-marker';
export type {CheckoutRecoveryAttempt} from './consignment-checkout-reload-marker';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function ConsignmentCheckoutRecovery({marker,originalReference='',writePending=false,onFound,onDismiss}:{
  marker:CheckoutRecoveryMarker;originalReference?:string;writePending?:boolean;onFound:(id:string,reference:string)=>void;onDismiss:()=>void;
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[reviewed,setReviewed]=useState(false);
  const [reference,setReference]=useState(originalReference);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function check(){
    if(controller.current||writePending)return;
    const ctl=new AbortController();
    controller.current=ctl;setBusy(true);setError('');
    try{
      if(getActiveTenantId()!==marker.tenantId)throw new Error('Reselect this shop before checking the original receipt.');
      const attempt=await recoverCheckoutAttempt(marker,reference);
      if(!attempt)throw new Error('Enter the exact original external receipt reference. Nothing was sent.');
      if(ctl.signal.aborted||getActiveTenantId()!==marker.tenantId)return;
      const result=await fetch('/api/modules/consignment/industry-operations/checkout-recovery',{
        method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,
        headers:{'X-Tenant-Id':attempt.tenantId,'Content-Type':'application/json'},body:JSON.stringify(attempt.data),
      });
      const body=await result.json();
      if(ctl.signal.aborted)return;
      if(getActiveTenantId()!==attempt.tenantId)throw new Error('Shop changed. Original checkout is still unconfirmed.');
      if(!result.ok||typeof body?.id!=='string'||!uuid.test(body.id)||body.tenderReference!==attempt.data.tenderReference)
        throw new Error('The exact original receipt could not be confirmed. Do not take another tender.');
      onFound(body.id,body.tenderReference);
    }catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Original checkout is still unconfirmed. Do not take another tender.');}
    finally{if(controller.current===ctl){controller.current=null;if(!ctl.signal.aborted)setBusy(false);}}
  }
  return <section aria-label="Recover unconfirmed checkout">
    <p>Checkout is unconfirmed. Check the original saved receipt without recording checkout again. Do not take another tender.</p>
    <label>Original external receipt reference <input type="text" value={reference} maxLength={90} disabled={busy||writePending}
      onChange={event=>{setReference(event.target.value);setError('');}} autoComplete="off"/></label>
    {writePending&&<p role="status">Waiting for the original checkout response. Do not check or dismiss it yet.</p>}
    <button type="button" onClick={()=>void check()} disabled={busy||writePending||!reference.trim()} style={buttonStyles.secondary}>Check original recorded checkout</button>
    {busy&&<p role="status">Checking the original receipt.</p>}
    {error&&<p role="alert">{error}</p>}
    <details>
      <summary>Dismiss after checking the external tender separately</summary>
      <label><input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)} disabled={busy||writePending}/>
        I checked the original external tender. Dismissing does not confirm a sale, clear the basket, or authorize collecting it again.</label>
      <button type="button" onClick={()=>{if(!busy&&!writePending&&reviewed)onDismiss();}} disabled={busy||writePending||!reviewed} style={buttonStyles.secondary}>Dismiss receipt recovery</button>
    </details>
  </section>;
}
