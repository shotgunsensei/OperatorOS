'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterOrder,type FoodRegisterVoidRequest} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text};
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const sameScope=(r:FoodRegisterVoidRequest,drawer:string,order?:string)=>r.drawerId===drawer&&(!order||r.orderId===order);
export default function FoodTruckVoidRequest({tenant,drawer,ticket,refresh}:{tenant:string;drawer:string;ticket:FoodRegisterOrder;refresh:()=>void}){
  const [request,setRequest]=useState<FoodRegisterVoidRequest|null|undefined>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const pending=useRef<{id:string;command:{expectedVersion:number;reason:string}}|null>(null),lock=useRef(false);
  async function run(fn:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await fn();}catch{setMessage('Could not confirm the original void request. Refresh its status before another request.');}finally{lock.current=false;setBusy(false);}}
  async function read(){const r=(await api.voidRequest(tenant,drawer,ticket.id)).request;
    if(getActiveTenantId()!==tenant||r&&!sameScope(r,drawer,ticket.id))throw Error('Wrong request');
    if(!r||r.id===pending.current?.id)pending.current=null;setRequest(r);}
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(pending.current||busy||request?.status==='pending')return;
    const reason=String(new FormData(e.currentTarget).get('reason')??'').trim();if(!reason)return;
    const m={id:crypto.randomUUID(),command:{expectedVersion:ticket.version,reason}};pending.current=m;
    void run(async()=>{const r=await api.createVoidRequest(tenant,drawer,ticket.id,m.id,m.command);
      if(getActiveTenantId()!==tenant||!sameScope(r,drawer,ticket.id)||r.id!==m.id||r.expectedVersion!==ticket.version||r.reason!==reason||r.status!=='pending')throw Error('Wrong request');
      pending.current=null;setRequest(r);setMessage('Manager review requested. No ticket or cash changed.');});
  }
  return <details><summary>Request manager void</summary><section aria-label="Cashier void request" style={{display:'grid',gap:8,minWidth:0}}>
    <p>Optional independent review of this exact unpaid held ticket. A request does not void it, release stock or take payment. Existing cashier void remains available under your current permissions.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void run(read)}>{request===undefined?'Check existing void request':'Refresh void request status'}</button>
    {message&&<p role="status">{message}</p>}
    {request&&<><p role="status">Requested whole unpaid ticket {money(request.totalCents)} - {request.status}</p><p>{request.reason}</p>{request.decisionReason&&<p>Manager decision: {request.decisionReason}</p>}
      {request.status==='approved'&&<button type="button" style={button} onClick={refresh}>Refresh approved voided ticket</button>}</>}
    {request!==undefined&&!pending.current&&(!request||request.status==='declined')&&<form onSubmit={submit} style={{display:'grid',gap:8}}>
      <label>Void request reason<input name="reason" required maxLength={240} style={field}/></label><button style={button} disabled={busy}>Send manager void request</button>
    </form>}
  </section></details>;
}
export function FoodTruckVoidRequestDesk({tenant,drawer,refresh}:{tenant:string;drawer:string;refresh?:()=>void}){
  const [page,setPage]=useState<Awaited<ReturnType<typeof api.voidRequests>>|null>(null),[selection,setSelection]=useState(''),[decisionReason,setDecisionReason]=useState(''),
    [pending,setPending]=useState<{id:string;basis:string;outcome:'approve'|'decline';reason:string}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false),chosen=page?.requests.find(r=>r.id===selection);
  const storage='food-manager-void-request-v1:'+tenant+':'+drawer;
  const [storageBlocked,setStorageBlocked]=useState(false);
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as NonNullable<typeof pending>;
    if(!/^[a-f0-9-]{36}$/i.test(m.id)||!(/^[a-f0-9]{64}$/).test(m.basis)||!['approve','decline'].includes(m.outcome)||!m.reason)throw Error('Invalid marker');setPending(m);}}
    catch{setStorageBlocked(true);}},[storage]);
  async function run(fn:()=>Promise<void>){if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await fn();}catch{setMessage('Could not confirm original manager decision. Retry its exact saved reference.');}finally{lock.current=false;setBusy(false);}}
  async function load(after?:string){const p=await api.voidRequests(tenant,drawer,after);
    if(getActiveTenantId()!==tenant||p.requests.some(r=>!sameScope(r,drawer)))throw Error('Wrong drawer');
    setPage(old=>({...p,requests:after?[...(old?.requests??[]),...p.requests]:p.requests}));if(!after){setSelection('');setDecisionReason('');}}
  async function decide(outcome:'approve'|'decline'){
    const reason=decisionReason.trim();const m=pending??(chosen&&reason&&((outcome==='approve'&&chosen.canReview)||(outcome==='decline'&&chosen.canDecline))?{id:chosen.id,basis:chosen.basis,outcome,reason}:null);
    if(!m||storageBlocked)return;
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setStorageBlocked(true);return;}
    await run(async()=>{let r:FoodRegisterVoidRequest;
      try{r=await api.decideVoidRequest(tenant,drawer,m.id,{basis:m.basis,outcome:m.outcome,reason:m.reason});}
      catch(e){if(e&&typeof e==='object'&&'code' in e&&e.code==='VOID_REQUEST_CHANGED'){
        sessionStorage.removeItem(storage);setPending(null);await load();setMessage('The exact ticket changed. No approval recorded; review the current request.');return;}throw e;}
      if(getActiveTenantId()!==tenant||!sameScope(r,drawer)||r.id!==m.id||r.basis!==m.basis||r.status!==(m.outcome==='approve'?'approved':'declined')||
        r.decisionReason!==m.reason||(m.outcome==='approve'&&(!r.voidReceipt||r.voidReceipt.orderId!==r.orderId||r.voidReceipt.version!==r.expectedVersion+1||r.voidReceipt.reason!==m.reason)))throw Error('Wrong decision');
      sessionStorage.removeItem(storage);setPending(null);await load();refresh?.();setMessage(m.outcome==='approve'?'Manager approved unpaid void. No cash recorded.':'Manager declined void request. Ticket was not changed.');});
  }
  return <details><summary>Manager unpaid void requests</summary><section aria-label="Manager unpaid void requests" style={{...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <p>Review exact outstanding cashier requests. Approval uses the native unpaid void, never a zero tender or refund. Stale requests may be declined but not approved.</p>
    <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(()=>load())}>{page?'Refresh void requests':'Load cashier void requests'}</button>
    {message&&<p role="status">{message}</p>}{storageBlocked&&<p role="alert">Original decision storage unavailable; manager changes blocked.</p>}{pending&&<button type="button" style={button} disabled={busy||storageBlocked} onClick={()=>void decide(pending.outcome)}>Retry original manager void decision</button>}
    {page&&<><label>Cashier void request<select value={selection} disabled={busy||!!pending} onChange={e=>{setSelection(e.currentTarget.value);setDecisionReason('');}} style={field}><option value="">Choose a request</option>
      {page.requests.map(r=><option key={r.id} value={r.id}>Ticket {r.orderId.slice(-6).toUpperCase()} - {money(r.totalCents)} - {r.status}</option>)}</select></label>
      {chosen&&<><p>Cashier reason: {chosen.reason}; original revision {chosen.expectedVersion}.</p><label>Manager void decision reason<input value={decisionReason} onChange={e=>setDecisionReason(e.target.value)} maxLength={240} disabled={busy||!!pending} style={field}/></label>
        <button type="button" style={button} disabled={busy||!!pending||storageBlocked||!chosen.canReview||!decisionReason.trim()} onClick={()=>void decide('approve')}>Approve whole unpaid void</button>
        <button type="button" style={button} disabled={busy||!!pending||storageBlocked||!chosen.canDecline||!decisionReason.trim()} onClick={()=>void decide('decline')}>Decline whole unpaid void request</button></>}
      {page.nextCursor&&<button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(()=>load(page.nextCursor??undefined))}>More void requests</button>}</>}
  </section></details>;
}
