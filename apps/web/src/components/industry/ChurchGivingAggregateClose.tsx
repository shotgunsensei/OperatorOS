'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Basis={version:number;sourceEventId:string;reviewEventId:string;reconciliationEventId:string};
type Receipt=Basis&{id:string;requestId:string;recordedAt:string;standing:'current-closed'|'superseded'};
type History={batchId:string;latestVersion:number;receipts:Receipt[]};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
function validReceipt(r:Receipt){
 return !!r&&uuid(r.id)&&uuid(r.requestId)&&Number.isInteger(r.version)&&r.version>0&&uuid(r.sourceEventId)&&uuid(r.reviewEventId)&&
  uuid(r.reconciliationEventId)&&typeof r.recordedAt==='string'&&Number.isFinite(Date.parse(r.recordedAt))&&['current-closed','superseded'].includes(r.standing);
}
const exact=(r:Receipt,b:Basis)=>r.version===b.version&&r.sourceEventId===b.sourceEventId&&r.reviewEventId===b.reviewEventId&&r.reconciliationEventId===b.reconciliationEventId;
export default function ChurchGivingAggregateClose({tenantId,batchId,version,basis,canClose,disabled}:{
 tenantId:string;batchId:string;version:number;basis:Basis|null;canClose:boolean;disabled:boolean
}){
 const [history,setHistory]=useState<History|null>(null),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const req=useRef<AbortController|null>(null);
 const original=useRef<{requestId:string;basis:Basis}|null>(null);
 const endpoint='/api/modules/church-ops/giving-ledger/batches/'+encodeURIComponent(batchId)+'/aggregate-close';
 const visible=()=>getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
 useEffect(()=>{
  const clear=()=>{req.current?.abort();req.current=null;setHistory(null);setConfirm(false);setBusy(false);setNotice('Load the current signed close history again.');};
  const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  return()=>{req.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenantId,batchId,version]);
 async function send(ctl:AbortController,body?:object){
  if(ctl.signal.aborted||!visible())throw Error();
  const r=await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,method:body?'POST':'GET',
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||ctl.signal.aborted||!visible())throw Error();
  const v=await r.json();if(ctl.signal.aborted||!visible())throw Error();return v;
 }
 async function action(close=false){
  if(req.current||disabled||!visible()||close&&(!basis||!canClose||!confirm||history?.latestVersion!==version))return;
  const ctl=new AbortController();req.current=ctl;setBusy(true);setNotice('');setConfirm(false);setHistory(null);
  const timeout=window.setTimeout(()=>ctl.abort(),12000);
  try{
   if(close&&basis){
    if(original.current&&!exact({...original.current.basis} as Receipt,basis))throw Error();
    const p=original.current??{requestId:crypto.randomUUID(),basis};original.current=p;
    // Only the exact original command may be retried; always re-read the
    // current server history before reporting a recorded close.
    try{await send(ctl,{requestId:p.requestId,expectedVersion:p.basis.version,sourceEventId:p.basis.sourceEventId,
      reviewEventId:p.basis.reviewEventId,reconciliationEventId:p.basis.reconciliationEventId,confirmed:true});}catch{/* exact readback below */}
   }
   const v=await send(ctl) as History;
   if(v.batchId!==batchId||v.latestVersion!==version||!Array.isArray(v.receipts)||v.receipts.length>100||!v.receipts.every(validReceipt)||
      new Set(v.receipts.map(r=>r.version)).size!==v.receipts.length)throw Error();
   setHistory(v);
   const p=original.current;
   if(p){const result=v.receipts.find(r=>r.requestId===p.requestId&&exact(r,p.basis));
    if(result){original.current=null;setNotice('Exact internal aggregate close recorded. No funds were posted or transferred.');}
    else setNotice('The original close was not confirmed. To retry, use the same reviewed basis; no replacement command will be issued.');}
  }catch{if(req.current===ctl)setNotice('Cannot verify the current close history. Refresh the exact batch before continuing.');}
  finally{window.clearTimeout(timeout);if(req.current===ctl){req.current=null;setBusy(false);}}
 }
 const closed=history?.receipts.find(r=>r.version===version);
 return <section aria-label="Reviewed internal aggregate close" style={{...cardStyle,padding:space.sm,display:'grid',gap:space.xs}}>
  <strong>Internal aggregate close (pilot)</strong>
  <p>Records a review receipt for the exact current source, independent count and zero recorded deposit difference. Not a bank confirmation, donor statement, posting or payment.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void action()}>Load exact close history</button>
  {notice&&<p role="status">{notice}</p>}
  {history&&<><ul>{history.receipts.map(r=><li key={r.id}>v{r.version} · {r.standing==='current-closed'?'Current internal close':'Superseded by correction'} · {new Date(r.recordedAt).toLocaleString()}</li>)}</ul>
   {!closed&&basis&&canClose&&<><label><input type="checkbox" checked={confirm} disabled={busy||disabled} onChange={e=>setConfirm(e.target.checked)}/> I independently reviewed these exact matched aggregate records.</label>
   <button type="button" style={buttonStyles.primary} disabled={busy||disabled||!confirm} onClick={()=>void action(true)}>Record exact internal close</button></>}
   {!closed&&(!basis||!canClose)&&<p>Independent finance review and zero recorded variance are required for the current version.</p>}
  </>}
 </section>;
}
