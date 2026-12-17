'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
export type CheckoutRecoveryAttempt={tenantId:string;data:{
  tenderReference:string;tenderMethod:string;recordedOn:string;itemRefs:string;externalTaxCents:number;recordedTenderCents:number;drawerShiftId?:string;
}};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function ConsignmentCheckoutRecovery({attempt,onFound,onDismiss}:{
  attempt:CheckoutRecoveryAttempt;onFound:(id:string,reference:string)=>void;onDismiss:()=>void;
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[reviewed,setReviewed]=useState(false);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function check(){
    if(controller.current)return;
    const ctl=new AbortController();
    controller.current=ctl;setBusy(true);setError('');
    try{
      if(getActiveTenantId()!==attempt.tenantId)throw new Error('Reselect this shop before checking the original receipt.');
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
    <p>Checkout is unconfirmed for {attempt.data.tenderReference}. Check the original saved receipt without recording checkout again. Do not take another tender.</p>
    <button type="button" onClick={()=>void check()} disabled={busy} style={buttonStyles.secondary}>Check original recorded checkout</button>
    {busy&&<p role="status">Checking the original receipt.</p>}
    {error&&<p role="alert">{error}</p>}
    <details>
      <summary>Dismiss after checking the external tender separately</summary>
      <label><input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)} disabled={busy}/>
        I checked the original external tender. Dismissing does not confirm a sale, clear the basket, or authorize collecting it again.</label>
      <button type="button" onClick={onDismiss} disabled={busy||!reviewed} style={buttonStyles.secondary}>Dismiss receipt recovery</button>
    </details>
  </section>;
}
