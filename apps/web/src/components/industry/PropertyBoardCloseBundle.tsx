'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
type Bundle={signedStatus:'current-signed-version'|'historical-signed-version';revision:number;bundleFingerprint:string;
 items:Array<{ordinal:number;decision:string;followthrough:string;dueOn?:string}>};
const state:Record<string,string>={'no-signed-action':'No action in signed minutes','not-routed':'Not routed',
 'source-unverified':'Related evidence could not be verified','routed-unacknowledged':'Routed, not acknowledged',
 'acknowledged-not-verified-complete':'Acknowledged; completion not verified',
 'internal-completion-review-pending':'Internal completion evidence awaiting review',
 'internally-reviewed-completion':'Completion evidence reviewed for internal tracking'};
const decisions:Record<string,string>={none:'No recorded decision',recorded:'Decision recorded',deferred:'Deferred'};
type Props={tenantId:string;meetingId:string;revision:number;digest:string};
export default function PropertyBoardCloseBundle({tenantId,meetingId,revision,digest}:Props){
 const [bundle,setBundle]=useState<Bundle|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId,meetingId,revision,digest]);
 async function load(){
  active.current?.abort();const c=new AbortController();active.current=c;setBundle(null);setError('');setBusy(true);
  try{
   if(getActiveTenantId()!==tenantId)throw 403;
   const response=await fetch('/api/modules/hoa-property-management/board-close-bundle/'+encodeURIComponent(meetingId)+
    '/revisions/'+revision+'?digest='+encodeURIComponent(digest),{signal:c.signal,cache:'no-store',redirect:'error',credentials:'same-origin',
     headers:{'X-Tenant-Id':tenantId}});
   if(!response.ok)throw response.status;
   const data=await response.json() as Bundle;
   if(!c.signal.aborted&&getActiveTenantId()===tenantId)setBundle(data);
  }catch{if(!c.signal.aborted)setError('The exact signed version or its follow-through is unavailable. Reload the meeting.');}
  finally{if(!c.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Redacted signed meeting audit" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4>Signed meeting audit bundle</h4>
  <div><button type="button" disabled={busy} onClick={()=>void load()}>Review signed version and actions</button></div>
  {error&&<p role="alert">{error}</p>}
  {bundle&&<>
   <p>Version {bundle.revision} · {bundle.signedStatus==='current-signed-version'?'Current signed version':'Historical signed version'}</p>
   <p>Internal evidence only. No legal certification or external proof of completion.</p>
   <ol>{bundle.items.map(item=><li key={item.ordinal}>Agenda item {item.ordinal}: {decisions[item.decision]??'Unknown outcome'}.
    {' '}{state[item.followthrough]??'Unresolved'}{item.dueOn?' · Due '+item.dueOn:''}</li>)}</ol>
   <p>Audit reference: {bundle.bundleFingerprint}</p>
  </>}
 </section>;
}
