'use client';

import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyVendorOfferDesk from './PropertyVendorOfferDesk';

type Mode='vendor'|'manager';
type Props={tenantId:string;mode:Mode;onAssignmentChanged:()=>void};

export default function PropertyVendorOffersEntry(props:Props){
  return <Entry key={props.tenantId+':'+props.mode} {...props}/>;
}

function Entry({tenantId,mode,onAssignmentChanged}:Props){
  const [admitted,setAdmitted]=useState(false);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if(getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();
    void fetch('/api/modules/hoa-property-management/vendor-offers/'+mode+'/access',{
      credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'X-Tenant-Id':tenantId},
    }).then(async result=>{
      if(!result.ok)return;
      const value=await result.json() as {enabled?:boolean};
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId&&value.enabled===true)setAdmitted(true);
    }).catch(()=>{ /* Existing assigned-work view stays available if offers are disabled. */ });
    return ()=>controller.abort();
  },[tenantId,mode]);
  if(!admitted)return null;
  return <section aria-label="Vendor assignment offer entry" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
    <button type="button" style={buttonStyles.secondary} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>Vendor assignment offers</button>
    {open&&<PropertyVendorOfferDesk tenantId={tenantId} mode={mode} onAssignmentChanged={onAssignmentChanged}/>}
  </section>;
}
