'use client';
import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyVendorHistoricalReference from './PropertyVendorHistoricalReference';

const accessPath='/api/modules/hoa-property-management/vendor-historical-refs/access';
/** Pass managerDeskAdmitted only for current server-admitted, unfenced staff.
 * This gate cannot replace the permanent generic portal fence or API admission. */
export default function PropertyVendorHistoricalReferenceEntry({tenantId,managerDeskAdmitted}:{
  tenantId:string;managerDeskAdmitted:boolean;
}){
  return managerDeskAdmitted?<ManagerEntry key={tenantId} tenantId={tenantId}/>:null;
}
function ManagerEntry({tenantId}:{tenantId:string}){
  const [eligible,setEligible]=useState(false);
  const [opened,setOpened]=useState(false);
  useEffect(()=>{
    if(getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();
    void fetch(accessPath,{
      method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'X-Tenant-Id':tenantId},
    }).then(async response=>{
      if(!response.ok)return;
      const result=await response.json() as {enabled?:boolean};
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId&&result.enabled===true)setEligible(true);
    }).catch(()=>{ /* Disabled or unavailable means no entry. The underlying board remains unchanged. */ });
    return ()=>controller.abort();
  },[tenantId]);
  if(!eligible)return null;
  return <section aria-label="Historical vendor reference entry" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
    <button type="button" style={buttonStyles.secondary} aria-expanded={opened} onClick={()=>setOpened(value=>!value)}>Historical vendor references</button>
    {opened&&<PropertyVendorHistoricalReference tenantId={tenantId}/>}
  </section>;
}
