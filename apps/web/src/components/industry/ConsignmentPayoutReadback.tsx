'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {exactPayoutReceipt,type PayoutEvidence} from './consignment-payout-exact-receipt';

export default function ConsignmentPayoutReadback({tenantId,draft,statement,expected,disabled,onFound}:{
  tenantId:string;draft:IndustryRecord;statement:IndustryRecord;expected?:PayoutEvidence;disabled:boolean;
  onFound:(receipt:IndustryRecord)=>void;
}){
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const locked=useRef(false),request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function check(){
    if(disabled||locked.current||getActiveTenantId()!==tenantId)return;
    locked.current=true;setBusy(true);setProblem('');const controller=new AbortController();request.current=controller;
    try{
      const response=await fetch('/api/modules/consignment/industry-operations/payout-readback/'+encodeURIComponent(draft.id),{
        credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},cache:'no-store',signal:controller.signal});
      const data=await response.json();
      if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!response.ok||!exactPayoutReceipt(data,draft,statement,tenantId,expected))
        throw new Error('The exact original receipt could not be confirmed. Compare the outside evidence with finance; never pay again to resolve this check.');
      onFound(data);
    }catch{if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setProblem('The exact original receipt could not be confirmed. Compare the outside evidence with finance; never pay again to resolve this check.');}
    finally{locked.current=false;if(!controller.signal.aborted)setBusy(false);}
  }
  return <div style={{display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'}}>
    <button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={disabled||busy} onClick={()=>void check()}>
      {busy?'Checking original payout receipt…':'Check original payout receipt'}</button>
    <small>This check only reads the exact saved worksheet. It does not pay, submit, or retry a payout.</small>
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
