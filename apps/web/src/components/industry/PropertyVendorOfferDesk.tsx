'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyVendorVisitAcknowledgment from './PropertyVendorVisitAcknowledgment';
import PropertyVendorVisitPilot from './PropertyVendorVisitPilot';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/vendor-offers';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Entry={jobId:string;eventId:string;revision:number;kind:'acknowledged'|'declined'|'reassigned';receiptHash:string;recordedAt:string};
type Offer={id:string;instructions:string;canRespond:boolean;progressObserved?:boolean;revision?:number;digest?:string;receipt?:Entry};
type Job={id:string;offerStatus:string;state:string};
type Management={jobs:Job[];vendors:Array<{id:string;name:string}>};
type Detail={id:string;vendorId:string|null;instructions:string;history:Array<Entry&{vendorId:string;nextVendorId:string|null;reason:string|null}>;
  canReassign:boolean;revision:number;declineHash:string|null;activeReassignDigest?:string|null;reassignmentBlockedByQuote?:boolean;reassignmentBlockedByProgress?:boolean};
type Mode='vendor'|'manager';
type Pending={id:string;path:string;eventId:string}&(
  {kind:'acknowledged'|'declined';body:{revision:number;offerDigest:string;decision:'acknowledged'|'declined';reason:string|null}}|
  {kind:'reassigned';priorVendorId:string|null;body:{revision:number;nextVendorId:string;reason:string;internalOnlyConfirmed:true}&({declineHash:string}|{activeOfferDigest:string})});
const exactReceipt=(result:(Entry&{vendorId?:string;nextVendorId?:string;reason?:string})|null,draft:Pending):result is Entry=>
  !!result&&result.jobId===draft.id&&result.eventId===draft.eventId&&result.kind===draft.kind&&
  result.revision===draft.body.revision+1&&typeof result.receiptHash==='string'&&/^[a-f0-9]{64}$/.test(result.receiptHash)&&
  typeof result.recordedAt==='string'&&Number.isFinite(Date.parse(result.recordedAt))&&
  (draft.kind!=='reassigned'||(result.vendorId===draft.priorVendorId&&result.nextVendorId===draft.body.nextVendorId&&result.reason===draft.body.reason));
const labels:Record<string,string>={offered:'Offered',acknowledged:'Acknowledged',declined:'Declined',reassigned:'Reassigned'};
const errors:Record<number,string>={400:'Check the response and reason.',401:'Sign in again.',403:'This role cannot use the offer workflow.',
  404:'This assignment is no longer available.',409:'This offer or recipient changed. Reload before continuing.'};
class OfferError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new OfferError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new OfferError(403);
  if(!res.ok)throw new OfferError(res.status);
  return await res.json() as T;
}

/** Mount by existing portal admission only. Never fall through to other desk on denial. */
type Props={tenantId:string;mode:Mode;onAssignmentChanged?:()=>void};
export default function PropertyVendorOfferDesk(props:Props){
  return <Desk {...props} key={props.tenantId+':'+props.mode}/>;
}
function Desk({tenantId,mode,onAssignmentChanged}:Props){
  const [offers,setOffers]=useState<Offer[]>([]);
  const [windowEnabled,setWindowEnabled]=useState(false);
  const [management,setManagement]=useState<Management|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [offerFilter,setOfferFilter]=useState('all');
  const [reference,setReference]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof OfferError&&[401,403,404,409].includes(cause.status)){
          setOffers([]);setDetail(null);setManagement(null);
        }
        setError(cause instanceof OfferError?cause.message:'Could not confirm the operation. Retry this exact request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    if(mode==='vendor'){
      const current=await request<{offers:Offer[]}>(tenantId,'/mine',signal);
      if(!signal.aborted)setOffers(current.offers);
    }else{
      const current=await request<Management>(tenantId,'/management',signal);
      if(!signal.aborted)setManagement(current);
    }
  },[mode,tenantId]);
  const hasAcknowledged=mode==='vendor'&&offers.some(offer=>offer.receipt?.kind==='acknowledged');
  useEffect(()=>{
    setWindowEnabled(false);
    if(!hasAcknowledged||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();
    void fetch('/api/modules/hoa-property-management/vendor-visit-proposals/vendor-window-access',{
      signal:controller.signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId},
    }).then(response=>response.ok?response.json():null)
      .then(flag=>{if(!controller.signal.aborted&&getActiveTenantId()===tenantId&&flag?.enabled===true)setWindowEnabled(true);})
      .catch(()=>{});
    return ()=>controller.abort();
  },[hasAcknowledged,tenantId]);
  const refresh=useCallback(()=>void run(load),[load,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const row=await request<Detail>(tenantId,'/management'+ref(id),signal);
    if(signal.aborted)return;
    if(row?.id!==id)throw new OfferError(409);
    setDetail(row);
  }
  function choose(id:string){setDetail(null);if(id)void run(signal=>read(id,signal));}
  function send(draft:Pending){
    if(active.current)return;
    pending.current=draft;
    void run(async signal=>{
      let result:(Entry&{vendorId?:string;nextVendorId?:string;reason?:string})|null;
      try{result=await request<typeof result>(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof OfferError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      if(!exactReceipt(result,draft)){
        setDetail(null);setOffers(list=>list.filter(row=>row.id!==draft.id));setRetry(draft);
        setError('Could not verify this exact offer receipt. Retry the same operation to check the retained result.');
        return;
      }
      pending.current=null;setRetry(null);setDetail(null);
      if(draft.kind==='declined')setOffers(list=>list.filter(row=>row.id!==draft.id));
      if(draft.kind==='declined'||draft.kind==='reassigned')onAssignmentChanged?.();
      setNotice(labels[draft.kind]+' · Receipt '+result.receiptHash);
      if(mode==='manager')await read(draft.id,signal);
      await load(signal);
    });
  }
  const locked=busy||Boolean(retry);
  function respond(event:FormEvent<HTMLFormElement>,offer:Offer,decision:'acknowledged'|'declined'){
    event.preventDefault();if(!offer.canRespond||decision==='declined'&&offer.progressObserved||offer.revision===undefined||!offer.digest||pending.current)return;
    const fields=new FormData(event.currentTarget);
    const eventId=crypto.randomUUID();
    send({id:offer.id,eventId,path:ref(offer.id)+'/responses'+ref(eventId),kind:decision,body:{
      revision:offer.revision,offerDigest:offer.digest,decision,reason:decision==='declined'?String(fields.get('reason')??'').trim():null,
    }});
  }
  function reassign(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!detail||pending.current)return;
    const basis=detail.canReassign&&detail.declineHash?{declineHash:detail.declineHash}:detail.activeReassignDigest?{activeOfferDigest:detail.activeReassignDigest}:null;
    if(!basis)return;
    const fields=new FormData(event.currentTarget);
    if(fields.get('verified')!=='on')return;
    const eventId=crypto.randomUUID();
    send({id:detail.id,eventId,path:'/management'+ref(detail.id)+'/reassign'+ref(eventId),kind:'reassigned',priorVendorId:detail.vendorId,body:{
      revision:detail.revision,...basis,nextVendorId:String(fields.get('vendor')??''),reason:String(fields.get('reason')??'').trim(),internalOnlyConfirmed:true,
    }});
  }
  const term=reference.trim().toLowerCase();
  const loaded=management?.jobs??[];
  const matches=loaded.filter(job=>(offerFilter==='all'||offerFilter===job.offerStatus)&&job.id.toLowerCase().includes(term));
  const pinned=detail&&!matches.some(job=>job.id===detail.id)?detail.id:null;
  const replacements=management?.vendors.filter(v=>v.id!==detail?.vendorId)??[];
  const replacementAllowed=Boolean(detail?.canReassign||detail?.activeReassignDigest);
  const person=(id:string|null)=>management?.vendors.find(v=>v.id===id)?.name??id??'Unavailable';
  return <section style={card} aria-label={mode==='vendor'?'My scoped vendor offers':'Internal vendor offer routing'}>
    <h2 style={{margin:0}}>{mode==='vendor'?'My maintenance offers':'Vendor offer responses and reassignment'}</h2>
    <p>Responses are internal. Declining removes assignment access. No emergency dispatch or external notice is sent.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status" style={wrap}>{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>send(retry)}>Retry the same offer operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh assignment offers</button>
    {mode==='vendor'&&!offers.length&&!busy&&<p>No active offers assigned to you.</p>}
    {mode==='vendor'&&offers.map(offer=><article key={offer.id} style={card} aria-label="Offered maintenance assignment">
      <p style={wrap}>Assignment {offer.id}</p><p style={wrap}>{offer.instructions}</p>
      {offer.receipt&&<>
        <p style={wrap}>Acknowledgment receipt: {offer.receipt.receiptHash}</p>
        {windowEnabled&&<PropertyVendorVisitAcknowledgment key={offer.receipt.receiptHash} tenantId={tenantId} jobId={offer.id}/>}
      </>}
      {offer.canRespond&&<>
        <form style={field} onSubmit={event=>respond(event,offer,'acknowledged')}>
          <button style={buttonStyles.primary} disabled={locked}>Acknowledge exact assignment</button>
        </form>
        {offer.progressObserved?<p>This assignment has actual work checkpoints. Report a blocker rather than declining it as unstarted.</p>:<form style={field} onSubmit={event=>respond(event,offer,'declined')}>
          <label style={field}>Decline reason<textarea name="reason" rows={3} minLength={5} maxLength={400} required disabled={locked}/></label>
          <small>Decline only if you cannot take this assignment. You will no longer see its work details.</small>
          <button style={buttonStyles.secondary} disabled={locked}>Decline exact assignment</button>
        </form>}
      </>}
    </article>)}
    {mode==='manager'&&<>
      {management&&<div style={{display:'grid',gap:space.sm,minWidth:0}}>
        <label style={field}>Filter loaded offer records<select style={{width:'100%',minWidth:0}} value={offerFilter} disabled={locked}
          onChange={e=>setOfferFilter(e.target.value)}>
          <option value="all">All statuses</option>
          {Object.entries(labels).map(([value,label])=><option value={value} key={value}>{label}</option>)}
        </select></label>
        <label style={field}>Find assignment by reference<input type="search" value={reference} maxLength={80} disabled={locked}
          style={{width:'100%',minWidth:0}} placeholder="Paste the ID or type its last characters" onChange={e=>setReference(e.target.value)} /></label>
        {!matches.length&&(term||offerFilter!=='all')
          ? <small role="status">No matching records in this loaded list.</small>
          : <small role="status">{matches.length} of {loaded.length} loaded records</small>}
        {pinned&&<small>The open record is kept outside the current filter. Its draft is unchanged.</small>}
      </div>}
      <label style={field}>Open offer routing record<select style={{width:'100%',minWidth:0}} value={detail?.id??''} disabled={locked}
        onChange={e=>choose(e.target.value)}>
        <option value="">Select a job</option>
        {pinned&&<option value={pinned}>Open record · {pinned.slice(-8)}</option>}
        {matches.map(row=><option key={row.id} value={row.id}>{labels[row.offerStatus]??'Unknown status'} · {row.id}</option>)}
      </select></label>
      {detail&&<section aria-label="Vendor offer history" style={card}>
        <p style={wrap}>Original work instructions: {detail.instructions}</p>
        <p style={wrap}>Current vendor record: {person(detail.vendorId)}</p>
        {!!detail.history.length&&<ol style={{paddingInlineStart:20}}>{detail.history.map(row=><li key={row.eventId} style={wrap}>
          {labels[row.kind]} · Version {row.revision} · {person(row.vendorId)}
          {row.nextVendorId&&' to '+person(row.nextVendorId)}{row.reason&&': '+row.reason}
          <p>Receipt: {row.receiptHash}</p>
        </li>)}</ol>}
        <PropertyVendorVisitPilot tenantId={tenantId} jobId={detail.id}/>
        {detail.reassignmentBlockedByQuote&&<p role="status">This work already has vendor-specific quote evidence. Keep that original record; route a separate work record if needed.</p>}
        {detail.reassignmentBlockedByProgress&&<p role="status">Actual vendor checkpoints are retained on this assignment. Revoke access separately if necessary, and create a new explicitly scoped job rather than replacing the worker on the original.</p>}
        {replacementAllowed&&replacements.length===0&&<p role="status">No eligible replacement vendor is available in this workspace. Refresh after a manager verifies vendor access.</p>}
        {replacementAllowed&&replacements.length>0&&<form style={field} onSubmit={reassign}>
          <label style={field}>Replacement vendor<select name="vendor" defaultValue="" required disabled={locked}>
            <option value="">Select a different eligible fenced vendor</option>
            {replacements.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
          </select></label>
          <label style={field}>Reassignment reason<textarea name="reason" rows={3} required minLength={5} maxLength={400} disabled={locked}/></label>
          <label><input name="verified" type="checkbox" required disabled={locked}/> {detail.canReassign?'I verified the decline and replacement. This keeps the original work history.':'I verified the current open assignment and replacement. Prior access and visit confirmations stop being current; no appointment or notice is sent.'}</label>
          <button style={buttonStyles.primary} disabled={locked}>{detail.canReassign?'Reassign declined work':'Replace current vendor'}</button>
        </form>}
      </section>}
    </>}
  </section>;
}
