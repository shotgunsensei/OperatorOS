'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
type Page=Awaited<ReturnType<typeof moduleShellApi.pulsedesk.pendingCallIntakes>>;
export default function PulseDeskPendingCallIntakes({tenantKey,busy,revision,onOpen}:{tenantKey:string;busy:boolean;revision:number;onOpen:(id:string)=>void}){
 const [page,setPage]=useState<Page|null>(null),[loading,setLoading]=useState(false),[notice,setNotice]=useState(''),[loadedRevision,setLoadedRevision]=useState(-1);
 const lock=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 async function load(after?:string){if(lock.current||busy||getActiveTenantId()!==tenantKey)return;lock.current=true;setLoading(true);setNotice('');
  if(!after)setPage(null);
  try{const r=await moduleShellApi.pulsedesk.pendingCallIntakes(tenantKey,after);
   if(!mounted.current||getActiveTenantId()!==tenantKey)return;
   if(r.tenantId!==tenantKey||r.entries.some(e=>!e.id||!e.humanId||!Number.isSafeInteger(e.version))||after&&r.nextCursor===after)throw Error();
   setPage(old=>({...r,entries:after?[...new Map([...(old?.entries??[]),...r.entries].map(e=>[e.id,e])).values()]:r.entries}));setLoadedRevision(revision);
  }catch{if(mounted.current){setPage(null);setNotice('Exact routed call intake is unavailable for this account or workspace. No intake state was inferred.');}}
  finally{lock.current=false;if(mounted.current)setLoading(false);}}
 const stale=loadedRevision!==revision;
 return <section className="pds-card pds-form" aria-label="Routed calls waiting for review">
  <h3>Routed calls waiting for review</h3><p>Open existing requests that have one verified delivered CallCommand handoff. The queue does not display caller identities, transcripts or unreviewed summary text.</p>
  <button type="button" className="pds-secondary" disabled={loading||busy} onClick={()=>void load()}>{page?'Refresh exact call intake queue':'Load routed calls awaiting review'}</button>
  {notice&&<p role="alert">{notice}</p>}
  {page&&stale&&<p role="status">This queue changed since loading. Refresh before opening another intake.</p>}
  {page&&!stale&&<>{page.entries.length===0&&<p>No delivered call intakes await review.</p>}{page.entries.map(e=><article className="pds-row" key={e.id}><strong>{e.humanId}</strong><small>{e.priority} priority - created {new Date(e.createdAt).toLocaleString()}</small>
   <button type="button" className="pds-secondary" disabled={loading||busy} onClick={()=>{if(getActiveTenantId()===tenantKey)onOpen(e.id);}}>Open routed intake {e.humanId}</button></article>)}
   {page.nextCursor&&<button type="button" className="pds-secondary" disabled={loading||busy} onClick={()=>void load(page.nextCursor!)}>More routed calls</button>}</>}
 </section>;
}
