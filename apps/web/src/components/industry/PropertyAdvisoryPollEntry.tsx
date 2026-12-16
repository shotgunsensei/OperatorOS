'use client';
import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyAdvisoryPolls from './PropertyAdvisoryPolls';

const accessPath='/api/modules/hoa-property-management/advisory-polls/access';
/** Pass managerDeskAdmitted only for current server-admitted, unfenced staff.
 * This gate cannot replace the permanent generic portal fence or API admission. */
export default function PropertyAdvisoryPollEntry({tenantId,managerDeskAdmitted}:{
  tenantId:string;managerDeskAdmitted:boolean;
}){
  return managerDeskAdmitted?<OfficerEntry key={tenantId} tenantId={tenantId}/>:null;
}
function OfficerEntry({tenantId}:{tenantId:string}){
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
  return <section aria-label="Officer advisory poll entry" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
    <button type="button" style={buttonStyles.secondary} aria-expanded={opened} onClick={()=>setOpened(value=>!value)}>Officer advisory polls</button>
    {opened&&<PropertyAdvisoryPolls tenantId={tenantId}/>}
  </section>;
}
