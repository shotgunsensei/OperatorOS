'use client';
import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import PropertyUnitTimeZone from './PropertyUnitTimeZone';

type Props={tenantId:string;unitId:string};
export default function PropertyUnitTimeZoneEntry(props:Props){
  return <Entry key={props.tenantId+':'+props.unitId} {...props}/>;
}
function Entry({tenantId,unitId}:Props){
  const [enabled,setEnabled]=useState(false),[open,setOpen]=useState(false);
  useEffect(()=>{
    if(getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();
    void fetch('/api/modules/hoa-property-management/managed-unit-time-zones/access',{
      signal:controller.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId},
    }).then(async result=>{
      if(!result.ok)return;
      const body=await result.json() as {enabled?:boolean};
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId&&body.enabled===true)setEnabled(true);
    }).catch(()=>{ /* Keep ownership available if this separately gated desk is unavailable. */ });
    return ()=>controller.abort();
  },[tenantId]);
  if(!enabled)return null;
  return <section aria-label="Scheduling zone for the selected unit" style={{display:'grid',gap:8,minWidth:0}}>
    <button type="button" style={buttonStyles.secondary} aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Scheduling time zone for this unit</button>
    {open&&<PropertyUnitTimeZone tenantId={tenantId} unitId={unitId}/>}
  </section>;
}
