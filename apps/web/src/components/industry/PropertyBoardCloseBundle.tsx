'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {boardCloseDecisions,boardCloseStates,readExactBoardCloseBundle} from './property-board-close-bundle';
type Props={tenantId:string;meetingId:string;revision:number;digest:string};
export default function PropertyBoardCloseBundle({tenantId,meetingId,revision,digest}:Props){
 const [bundle,setBundle]=useState<ReturnType<typeof readExactBoardCloseBundle>>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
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
   const data=readExactBoardCloseBundle(await response.json(),revision,digest);
   if(!data)throw new Error('Mismatched audit response');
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
   <ol>{bundle.items.map(item=><li key={item.ordinal}>Agenda item {item.ordinal}: {boardCloseDecisions[item.decision]}.
    {' '}{boardCloseStates[item.followthrough]}{item.dueOn?' · Due '+item.dueOn:''}</li>)}</ol>
   <p>Audit reference: {bundle.bundleFingerprint}</p>
  </>}
 </section>;
}
