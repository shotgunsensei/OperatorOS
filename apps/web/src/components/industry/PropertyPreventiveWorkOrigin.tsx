'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

type Receipt={workOrderId:string;workVersion:number;workState:string;unitId:string;planId:string;dueOn:string;sourceDigest:string};
const unavailable='The preventive origin could not be verified for this exact work order.';

export default function PropertyPreventiveWorkOrigin({tenantId,workOrderId,unitId,version,state}:{
  tenantId:string;workOrderId:string;unitId:string;version:number;state:string;
}){
  const [due,setDue]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function read(){
    if(active.current)return;
    setDue('');setError('');
    const controller=new AbortController();
    active.current=controller;setBusy(true);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error(unavailable);
      const response=await fetch('/api/modules/hoa-property-management/preventive-work-orders/origins/'+encodeURIComponent(workOrderId)+
        '?expectedVersion='+encodeURIComponent(version),{credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
      if(!response.ok)throw new Error(unavailable);
      const origin=await response.json() as Receipt;
      if(controller.signal.aborted)return;
      if(getActiveTenantId()!==tenantId||origin.workOrderId!==workOrderId||origin.workVersion!==version||origin.unitId!==unitId||
        origin.workState!==state||!/^20\d{2}-\d{2}-\d{2}$/.test(origin.dueOn)||!/^[a-f0-9]{64}$/.test(origin.sourceDigest))
        throw new Error(unavailable);
      setDue(origin.dueOn);
    }catch{
      if(!controller.signal.aborted)setError(unavailable);
    }finally{
      if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}
    }
  }
  return <section aria-label="Preventive work order origin" style={{display:'grid',gap:8}}>
    <div><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void read()}>Verify preventive origin</button></div>
    {busy&&<p role="status">Verifying the original occurrence…</p>}
    {error&&<p role="alert">{error}</p>}
    {due&&<p role="status">Verified preventive occurrence · originally due {due}. This does not confirm inspection completion.</p>}
  </section>;
}
