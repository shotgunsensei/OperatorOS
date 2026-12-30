'use client';
import {useEffect,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyFinanceLedger,{type FinanceGrant} from './PropertyFinanceLedger';
import PropertyFinanceSetup from './PropertyFinanceSetup';

export default function PropertyFinanceLedgerEntry({tenantId,managerDeskAdmitted}:{tenantId:string;managerDeskAdmitted:boolean}){
 return managerDeskAdmitted?<Entry tenantId={tenantId} key={tenantId}/>:null;
}
function Entry({tenantId}:{tenantId:string}){
 const [grants,setGrants]=useState<FinanceGrant[]>([]);
 const [open,setOpen]=useState(false);
 useEffect(()=>{
  if(getActiveTenantId()!==tenantId)return;
  const abort=new AbortController();
  fetch('/api/modules/hoa-property-management/finance-ledger/access',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:abort.signal,headers:{'X-Tenant-Id':tenantId}})
   .then(async r=>{if(!r.ok)return;const d=await r.json() as {enabled?:boolean;grants?:FinanceGrant[]};
    if(!abort.signal.aborted&&getActiveTenantId()===tenantId&&d.enabled===true&&Array.isArray(d.grants))setGrants(d.grants.filter(g=>g&&['operating','reserve'].includes(g.fund)&&['preparer','reviewer'].includes(g.role)));
   }).catch(()=>{/* disabled/unavailable deliberately does not admit finance */});
  return ()=>abort.abort();
 },[tenantId]);
 if(!grants.length)return <PropertyFinanceSetup tenantId={tenantId}/>;
 return <section aria-label="Internal HOA finance ledger" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
  <PropertyFinanceSetup tenantId={tenantId}/>
  <button type="button" aria-expanded={open} style={buttonStyles.secondary} onClick={()=>setOpen(x=>!x)}>Internal finance and reconciliation</button>
  {open&&<PropertyFinanceLedger tenantId={tenantId} grants={grants}/>}
 </section>;
}
