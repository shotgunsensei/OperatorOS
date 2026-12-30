'use client';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/volunteer-self/substitution-offers';
async function api<T>(tenant:string,path:string,payload?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
  const res=await fetch(base+path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  if(path.startsWith('/qualification-gap/')&&!res.headers.get('cache-control')?.includes('no-store'))throw Error('The current signed qualification-gap response could not be verified.');
  const body=await res.json();
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reload before continuing.');
  if(!res.ok)throw Error(typeof body.error==='string'?body.error:'The private offer could not be verified.');
  return body as T;
}
type Offer={id:string;version:number;status:'offered'|'available'};
type ManagerOffer=Offer&{candidate:string};
type OwnOffer=Offer&{role:string;service:string;date:string;time:string;zone:string};
type ReplacementRequest={id:string;version:number;status:'requested'|'withdrawn'|'dismissed'|'fulfilled'|'superseded';coverageId:string;coverageVersion:number};
type QueueRequest=ReplacementRequest&{serviceId:string;serviceVersion:number;role:string;service:string;date:string;time:string};
export function ReplacementRequestQueue({tenantId,records,disabled,onOpen}:{tenantId:string;records:readonly IndustryRecord[];disabled:boolean;onOpen:(row:QueueRequest)=>void}){
  const [rows,setRows]=useState<QueueRequest[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const gate=useRef(false);
  async function load(){
    if(gate.current||disabled)return;
    gate.current=true;setBusy(true);setError('');setRows(null);
    try{setRows((await api<{requests:QueueRequest[]}>(tenantId,'/requests/manage')).requests);}
    catch(e){setError(e instanceof Error?e.message:'Requests could not be verified.');}
    finally{gate.current=false;setBusy(false);}
  }
  return <section aria-label="Coordinator replacement queue"><h3>Volunteer replacement requests</h3>
    <p>Open an exact service and duty to review the request. No duty changes until a replacement is approved.</p>
    <button type="button" disabled={disabled||busy} onClick={()=>void load()}>Load replacement queue</button>
    {rows?.length===0&&<p>No current replacement requests.</p>}
    {rows?.map(row=>{
      const exact=records.some(r=>r.id===row.coverageId&&r.version===row.coverageVersion&&r.data.serviceId===row.serviceId)&&
        records.some(r=>r.id===row.serviceId&&r.version===row.serviceVersion&&r.status==='planned');
      return <article key={row.id}><h4>{row.service}: {row.role}</h4><p>{row.date} at {row.time}</p>
        <button type="button" disabled={disabled||busy||!exact} onClick={()=>onOpen(row)}>Open requested duty</button>
        {!exact&&<p>Refresh the service list to review this exact duty.</p>}
      </article>;
    })}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
export function MyReplacementRequest({assignment,disabled}:{assignment:{coverageId:string;coverageVersion:number;serviceVersion:number};disabled:boolean}){
  const [current,setCurrent]=useState<ReplacementRequest|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const gate=useRef(false);
  async function run(work:(tenant:string)=>Promise<void>){
    if(gate.current||disabled)return;
    gate.current=true;setBusy(true);setError('');
    try{const tenant=getActiveTenantId();if(!tenant)throw Error('Select your organization.');await work(tenant);}
    catch(e){setError(e instanceof Error?e.message:'Request could not be verified.');}
    finally{gate.current=false;setBusy(false);}
  }
  return <details><summary>Request a replacement without releasing my duty</summary>
    <p>Your current duty stays assigned until a coordinator approves an eligible replacement. Nothing is sent. Withdrawing the request does not cancel a coordinator's separate offer.</p>
    <button type="button" disabled={busy||disabled} onClick={()=>void run(async tenant=>{
      const {requests}=await api<{requests:ReplacementRequest[]}>(tenant,'/requests');
      setCurrent(requests.find(row=>row.coverageId===assignment.coverageId&&row.coverageVersion===assignment.coverageVersion)??null);setLoaded(true);
    })}>Load my replacement request</button>
    {loaded&&current?.status==='requested'?<>
      <p role="status">Replacement requested. You are still responsible for this duty.</p>
      <button type="button" disabled={busy||disabled} onClick={()=>void run(async tenant=>{
        const data=await api<{request:ReplacementRequest}>(tenant,'/request/withdraw',{requestId:current.id,requestVersion:current.version});
        setCurrent(data.request);
      })}>Withdraw replacement request</button>
    </>:loaded&&<button type="button" disabled={busy||disabled} onClick={()=>void run(async tenant=>{
      const data=await api<{request:ReplacementRequest}>(tenant,'/request',{coverageId:assignment.coverageId,coverageVersion:assignment.coverageVersion,serviceVersion:assignment.serviceVersion});setCurrent(data.request);
    })}>Request coordinator replacement</button>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}

type GapCandidate={candidateId:string;candidateVersion:number;name:string;digest:string};
type GapReview={coverageId:string;coverageVersion:number;serviceId:string;serviceVersion:number;role:string;service:string;campus:string;zone:string;date:string;through:string;code:string;candidates:GapCandidate[];checked:number;remaining:number};
type GapCommand={coverageId:string;coverageVersion:number;serviceVersion:number;candidateId:string;candidateVersion:number;digest:string;requestId:string;verifiedAdult:true;confirmed:true};
export function ManagerSubstitutionOffer({tenantId,slot,service,roster,disabled,arrivalLocked=false,reload}:{
  tenantId:string;slot:IndustryRecord;service:IndustryRecord;roster:readonly IndustryRecord[];disabled:boolean;arrivalLocked?:boolean;reload:()=>void;
}){
  const [loaded,setLoaded]=useState(false),[offer,setOffer]=useState<ManagerOffer|null>(null),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [pending,setPending]=useState(false),gate=useRef(false);
  const [replacementRequest,setReplacementRequest]=useState<ReplacementRequest|null>(null);
  const [gap,setGap]=useState<GapReview|null>(null),[gapChoice,setGapChoice]=useState(''),[gapAdult,setGapAdult]=useState(false),[gapPending,setGapPending]=useState<GapCommand|null>(null);
  useEffect(()=>{const clear=()=>{setGap(null);setGapChoice('');setGapAdult(false);setGapPending(null);};window.addEventListener('storage',clear);window.addEventListener('offline',clear);return()=>{window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);};},[]);
  const exactGap=gap&&gap.coverageId===slot.id&&gap.coverageVersion===slot.version&&gap.serviceId===service.id&&gap.serviceVersion===service.version?gap:null;
  const chosenGap=exactGap?.candidates.find(c=>c.candidateId===gapChoice);
  async function load(){
    const data=await api<{offer:ManagerOffer|null;request?:ReplacementRequest|null}>(tenantId,'/manage/'+encodeURIComponent(slot.id));
    setOffer(data.offer);setReplacementRequest(data.request??null);
    setLoaded(true);
  }
  async function run(action:()=>Promise<void>){
    if(gate.current||disabled)return;
    gate.current=true;setPending(true);setMessage('');setError('');
    try{await action();}catch(e){setError(e instanceof Error?e.message:'The request could not be confirmed.');}
    finally{gate.current=false;setPending(false);}
  }
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget),candidate=roster.find(row=>row.id===form.get('person'));
    if(arrivalLocked||!candidate||form.get('adult')!=='on')return;
    void run(async()=>{
      await api(tenantId,'/offer',{coverageId:slot.id,coverageVersion:slot.version,serviceVersion:service.version,
        candidateId:candidate.id,candidateVersion:candidate.version,verifiedAdult:true});
      await load();setMessage('Offer saved privately. Nothing was sent or reassigned.');
    });
  }
  function gapReview(){setGap(null);setGapChoice('');setGapAdult(false);void run(async()=>{
    const d={coverageId:slot.id,coverageVersion:slot.version,serviceVersion:service.version};
    const {review}=await api<{review:GapReview}>(tenantId,'/qualification-gap/review',d);
    if(!review||review.coverageId!==d.coverageId||review.coverageVersion!==d.coverageVersion||review.serviceId!==service.id||review.serviceVersion!==d.serviceVersion||
      !Array.isArray(review.candidates)||review.candidates.length>4||review.candidates.some(c=>!/^[a-f0-9]{64}$/.test(c.digest)||!roster.some(r=>r.id===c.candidateId&&r.version===c.candidateVersion)))throw Error('The reviewed candidate list does not match this exact staffed role.');
    setGap(review);
  });}
  function postGap(){const cmd=gapPending??(chosenGap&&gapAdult?{coverageId:slot.id,coverageVersion:slot.version,serviceVersion:service.version,candidateId:chosenGap.candidateId,candidateVersion:chosenGap.candidateVersion,digest:chosenGap.digest,requestId:crypto.randomUUID(),verifiedAdult:true as const,confirmed:true as const}:null);
    if(!cmd||arrivalLocked)return;setGapPending(cmd);void run(async()=>{
      const result=await api<{offer:{id:string;version:number;coverageId:string;status:string}}>(tenantId,'/qualification-gap/offer',cmd);
      if(!result?.offer?.id||result.offer.coverageId!==cmd.coverageId||!Number.isSafeInteger(result.offer.version))throw Error('Original gap offer was not verified. Retry the same exact offer.');
      setGapPending(null);setGap(null);setGapChoice('');setGapAdult(false);await load();
      setMessage('Reviewed private qualification-gap offer recorded. No duty changed and nothing was sent.');
    });
  }
  const decide=(action:'assign'|'withdraw')=>void run(async()=>{
    if(!offer||(arrivalLocked&&action==='assign'))return;
    await api(tenantId,'/manage',{offerId:offer.id,offerVersion:offer.version,action});
    if(action==='assign'){setOffer(null);setLoaded(false);reload();}
    else {await load();setMessage('Private offer withdrawn. Original assignment unchanged.');}
  });
  return <details>
    <summary>Check a substitute before replacing</summary>
    <p>Ask one linked adult whether they are available. The existing duty stays assigned until you explicitly assign an available substitute. Nothing is sent.</p>
    <button type="button" disabled={pending||disabled} onClick={()=>void run(load)}>Load current substitution offer</button>
    {replacementRequest?.status==='requested'&&<section aria-label="Volunteer replacement request"><p role="status">The currently assigned volunteer requested a replacement. Duty remains with them until a substitute is approved.</p>
      <button type="button" disabled={pending||disabled} onClick={()=>void run(async()=>{
        await api(tenantId,'/request/dismiss',{requestId:replacementRequest.id,requestVersion:replacementRequest.version});await load();
        setMessage('Replacement request dismissed. Original assignment unchanged.');
      })}>Dismiss replacement request</button>
    </section>}
    {arrivalLocked&&<p>Arrival already recorded. Existing offers may be withdrawn, but a routine offer cannot replace this adult.</p>}
    {loaded&&!offer&&!arrivalLocked&&!!slot.data.qualificationCode&&<section aria-label="Current qualification-gap remediation">
      <p>When the currently assigned adult lacks full-window operational proof, review linked adult replacements with current verified proof. The existing duty stays assigned until the candidate responds and a manager ratifies the offer.</p>
      {!gapPending&&<button type="button" disabled={pending||disabled} onClick={gapReview}>Review qualification-gap candidates</button>}
      {exactGap&&!gapPending&&<><p>{exactGap.role} - {exactGap.campus} - {exactGap.date} to {exactGap.through}: {exactGap.code}. {exactGap.checked} adults checked; {exactGap.remaining} not yet checked.</p>
        {!exactGap.candidates.length&&<p>No linked adult candidate satisfied the exact reviewed role window.</p>}
        {exactGap.candidates.map(c=><label key={c.candidateId} style={{display:'block'}}><input type="radio" name={'gap-'+slot.id} disabled={pending||disabled} checked={gapChoice===c.candidateId} onChange={()=>{setGapChoice(c.candidateId);setGapAdult(false);}}/> {c.name} - verified operational proof and current availability</label>)}
        {chosenGap&&<><label><input type="checkbox" checked={gapAdult} onChange={e=>setGapAdult(e.target.checked)} disabled={pending||disabled}/> I verified the selected adult and reviewed this private availability offer.</label><button type="button" disabled={pending||disabled||!gapAdult} onClick={postGap}>Post reviewed gap offer</button></>}
      </>}
      {gapPending&&<><p>The original reviewed offer needs verification.</p><button type="button" disabled={pending||disabled} onClick={postGap}>Retry exact gap offer</button><button type="button" disabled={pending||disabled} onClick={()=>void run(async()=>{await load();setGapPending(null);setGap(null);setGapChoice('');setGapAdult(false);setMessage('Current offer checked. Review a fresh gap only if no offer is active.');})}>Check current offer before another review</button></>}
    </section>}
    {loaded&&!offer&&!arrivalLocked&&!gapPending&&<form onSubmit={create} aria-label="Offer private substitution">
      <label>Replacement volunteer <select name="person" required defaultValue="">
        <option value="">Choose an adult roster volunteer</option>
        {roster.filter(row=>row.id!==slot.data.volunteerId).map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
      <label><input type="checkbox" name="adult" required/>I verified this is an adult volunteer</label>
      <button type="submit" disabled={pending||disabled}>Post private substitution offer</button>
    </form>}
    {offer&&<section aria-label="Current substitution offer">
      <p>{offer.candidate} · {offer.status==='available'?'Reported available':'Waiting for a private response'}</p>
      {offer.status==='available'&&!arrivalLocked&&<button type="button" disabled={pending||disabled} onClick={()=>decide('assign')}>Assign available substitute</button>}
      <button type="button" disabled={pending||disabled} onClick={()=>decide('withdraw')}>Withdraw substitution offer</button>
      {offer.status==='available'&&<p>The substitute must still confirm the actual assignment in their own account.</p>}
    </section>}
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </details>;
}
export function MySubstitutionOffers({disabled}:{disabled:boolean}){
  const [loaded,setLoaded]=useState(false),[scope,setScope]=useState(''),[offers,setOffers]=useState<OwnOffer[]>([]);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const gate=useRef(false);
  const [requests,setRequests]=useState<ReplacementRequest[]>([]),[requestsLoaded,setRequestsLoaded]=useState(false);
  useEffect(()=>{
    const listener=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setOffers([]);setLoaded(false);setScope('');setStatus('');setError('');setRequests([]);setRequestsLoaded(false);
    };
    window.addEventListener('storage',listener);
    return ()=>window.removeEventListener('storage',listener);
  },[]);
  async function run(work:()=>Promise<void>){
    if(gate.current||disabled)return;
    gate.current=true;setWorking(true);setError('');setStatus('');
    try{await work();}catch(e){setOffers([]);setLoaded(false);setError(e instanceof Error?e.message:'The substitution could not be verified.');}
    finally{gate.current=false;setWorking(false);}
  }
  async function load(tenant:string) {
    const {offers:rows}=await api<{offers:OwnOffer[]}>(tenant,'');
    setScope(tenant);setOffers(rows);setLoaded(true);
  }
  const respond=(offer:OwnOffer,decision:'available'|'decline'|'withdraw-availability')=>void run(async()=>{
    await api(scope,'/respond',{offerId:offer.id,offerVersion:offer.version,decision});await load(scope);
    setStatus(decision==='available'?'Availability recorded. No assignment changed.':decision==='decline'?'Private offer declined.':
      'Availability withdrawn. The existing assignment did not change.');
  });
  return <details><summary>My private substitution offers</summary>
    <p>A private response tells the manager whether you are available. It does not replace anyone or confirm a duty.</p>
    <button type="button" disabled={working||disabled} onClick={()=>void run(async()=>{
      const tenant=getActiveTenantId();if(!tenant)throw Error('Sign in and select your organization first.');await load(tenant);
    })}>Load my substitution offers</button>
    <button type="button" disabled={working||disabled} onClick={()=>void run(async()=>{
      const tenant=getActiveTenantId();if(!tenant)throw Error('Select your organization.');
      const result=await api<{requests:ReplacementRequest[]}>(tenant,'/requests');setRequests(result.requests);setRequestsLoaded(true);
    })}>Load my replacement request history</button>
    {requestsLoaded&&<ul aria-label="Replacement request history">{requests.map(row=><li key={row.id}>{row.status==='fulfilled'?'Coordinator assigned a substitute':row.status==='requested'?'Replacement pending':row.status==='withdrawn'?'Request withdrawn':row.status==='superseded'?'Duty changed; old request no longer current':'Request dismissed'} (duty revision {row.coverageVersion})</li>)}</ul>}
    {loaded&&offers.length===0&&<p>No current substitution offers.</p>}
    {offers.map(offer=><article key={offer.id}>
      <h2>{offer.service}: {offer.role}</h2><p>{offer.date} · {offer.time} · {offer.zone}</p>
      {offer.status==='available'?<>
        <p>Availability recorded. You can withdraw it until a manager assigns the duty.</p>
        <button type="button" disabled={working||disabled} onClick={()=>respond(offer,'withdraw-availability')}>Withdraw my substitution availability</button>
      </>:(['available','decline'] as const).map(decision=><button type="button"
        key={decision} disabled={working||disabled} onClick={()=>respond(offer,decision)}>{decision==='available'?'I am available for this substitution':'Decline substitution offer'}</button>)}
    </article>)}
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
  </details>;
}
