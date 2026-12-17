'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import PropertyUnitTimeZone from './PropertyUnitTimeZone';
import PropertyVendorVisitProposal from './PropertyVendorVisitProposal';

type Accepted={unitId:string;offerHash:string;hold:{holdHash:string}|null;unitZone:{zone:string;zoneHash:string}|null};
type Desk={acceptedOffer:Accepted|null};
type Props={tenantId:string;jobId:string};
export default function PropertyVendorVisitPilot(props:Props){
 return <Pilot key={props.tenantId+'/'+props.jobId} {...props}/>;
}
function Pilot({tenantId,jobId}:Props){
 const base='/api/modules/hoa-property-management/vendor-visit-handoff/'+encodeURIComponent(jobId);
 const [desk,setDesk]=useState<Desk|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 async function request<T>(signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw 403;
  const response=await fetch(base+(body?'/hold':''),{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
   method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw 403;
  if(!response.ok)throw response.status;
  return await response.json() as T;
 }
 async function run(offerHash?:string){
  active.current?.abort();const c=new AbortController();active.current=c;
  setBusy(true);setError('');
  try{
   if(offerHash)await request(c.signal,{offerHash,internalHoldConfirmed:true});
   const snapshot=await request<Desk>(c.signal);
   if(!c.signal.aborted)setDesk(snapshot);
  }catch(status){
   if(c.signal.aborted)return;
   if(status===401||status===403||status===404)setDesk(null);
   else if(status===409){setDesk({acceptedOffer:null});setError('The offer changed. Refresh the visit prerequisites.');}
   else if(offerHash)setError('Could not confirm the scheduling hold. Refresh or retry.');
  }finally{if(!c.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{void run();return ()=>active.current?.abort();},[tenantId,jobId]);
 // Deliberately silent when the private pilot is off or caller lacks manager access.
 if(!desk)return null;
 const offer=desk.acceptedOffer;
 const version=offer?.offerHash+':'+offer?.hold?.holdHash+':'+offer?.unitZone?.zoneHash;
 return <section aria-label="Internal vendor visit planning" style={{display:'grid',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h2>Internal vendor visit planning</h2>
  <div><button type="button" disabled={busy} onClick={()=>void run()}>Refresh visit prerequisites</button></div>
  {error&&<p role="alert">{error}</p>}
  {!offer&&<p>No current eligible vendor acknowledgment. Previous proposals remain internal history.</p>}
  {offer&&<>
   <p>Accepted vendor offer confirmed. {offer.hold?'Scheduling hold recorded.':'Scheduling hold missing.'}
    {' '}{offer.unitZone?'Declared unit time zone: '+offer.unitZone.zone+'.':'Exact unit scheduling time zone missing.'}</p>
   {!offer.hold&&<div><button type="button" disabled={busy} onClick={()=>void run(offer.offerHash)}>Record internal scheduling hold</button></div>}
   <details><summary>Manage this unit's scheduling time zone</summary>
    <PropertyUnitTimeZone tenantId={tenantId} unitId={offer.unitId}/>
    <p>After declaring a new zone, refresh visit prerequisites above.</p>
   </details>
  </>}
  <PropertyVendorVisitProposal key={version} tenantId={tenantId} jobId={jobId}/>
 </section>;
}
