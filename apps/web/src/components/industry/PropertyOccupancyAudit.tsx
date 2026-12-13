'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Audit={unit:{id:string;label:string};asOf:string;occupancy:{state:'unresolved';reason:string};
 currentPortalGrants:{state:'access-evidence-only'|'withheld-over-limit';observedAt:string;
  rows:{label:string;grantStateChangedAt:string;evidence:'undated-portal-access-only'}[]}};
type Props={tenantId:string;unitId:string};
export default function PropertyOccupancyAudit(props:Props){
 return <AuditDesk key={props.tenantId+'/'+props.unitId} {...props}/>;
}
function AuditDesk({tenantId,unitId}:Props){
 const [audit,setAudit]=useState<Audit|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const current=useRef<AbortController|null>(null);
 useEffect(()=>()=>current.current?.abort(),[]);
 async function open(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const asOf=String(new FormData(event.currentTarget).get('asOf')??'');
  current.current?.abort();
  const c=new AbortController();current.current=c;
  setBusy(true);setError('');setAudit(null);
  try{
   if(getActiveTenantId()!==tenantId)throw Error();
   const response=await fetch('/api/modules/hoa-property-management/occupancy-audit/'+encodeURIComponent(unitId)+'?asOf='+encodeURIComponent(asOf),
     {signal:c.signal,cache:'no-store',redirect:'error',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId}});
   if(!response.ok)throw Error();
   const snapshot=await response.json() as Audit;
   if(getActiveTenantId()===tenantId&&!c.signal.aborted)setAudit(snapshot);
  }catch{if(!c.signal.aborted)setError('This exact unit audit is unavailable.');}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Private unit occupancy audit" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Private unit occupancy audit</h2>
  <form onSubmit={event=>void open(event)}>
   <label>Occupancy as of (UTC)<input name="asOf" required type="date" min="2000-01-01" max="2099-12-31" style={{display:'block',maxWidth:'100%'}}/></label>
   <div><button type="submit" disabled={busy}>Review exact unit evidence</button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  {audit&&<>
   <h3>{audit.unit.label}: occupancy unresolved as of {audit.asOf}.</h3>
   <p>{audit.occupancy.reason}</p>
   <h4>Current portal access records, not an occupancy roster</h4>
   <p>Read {audit.currentPortalGrants.observedAt} (UTC). This is not a historical portal-access snapshot.</p>
   {audit.currentPortalGrants.state==='withheld-over-limit'?<p>Access evidence is withheld rather than showing an incomplete list.</p>:<>
    {!audit.currentPortalGrants.rows.length&&<p>No current matching grant records. This does not show a vacant unit.</p>}
    <ul>{audit.currentPortalGrants.rows.map((row,index)=><li key={row.grantStateChangedAt+':'+index}>
     {row.label}: portal grant last changed {row.grantStateChangedAt} (UTC). Not an occupancy date.
    </li>)}</ul>
   </>}
  </>}
 </section>;
}
