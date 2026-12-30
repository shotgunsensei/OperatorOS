'use client';
import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';

const base='/api/modules/church-ops/industry-operations/free-event-attendance';
type Candidate={registrationId:string;registrationVersion:number;rosterId:string;name:string;alreadyRecorded:boolean;seatCount?:number};
type Correction={id:string;version:number;proposedOutcome:'attended'|'no-show';reason:'entry-error'|'verified-observation-update';
  status:'approved'|'declined'|'stale'|'proposed';ownProposal:boolean;decisionReceiptId:string|null};
type Receipt={id:string;registrationId:string;registrationVersion:number;eventVersion:number;date:string;rosterId:string;
  outcome:'attended'|'no-show';recordedAt:string;
  effective?:{id:string;outcome:'attended'|'no-show';revision:number};corrections?:Correction[]};
type View={event:{id:string;title:string;date:string;status:'open'|'closed';version:number};candidates:Candidate[];confirmedCount:number;receipts:Receipt[];
  correctionLedger?:Array<{originalId:string;effective:NonNullable<Receipt['effective']>;corrections:Correction[]}>};
type Pending={candidate:Candidate;outcome:Receipt['outcome'];eventVersion:number;eventDate:string;requestId:string};
type BatchObservation={registrationId:string;registrationVersion:number;rosterId:string;outcome:Receipt['outcome'];adultVerified:true;observedVerified:true;requestId:string};
type BatchPending={command:{eventVersion:number;batchId:string;observations:BatchObservation[]};eventDate:string};

class Failure extends Error{constructor(readonly status:number,message:string){super(message);}}
class AttendanceScopeError extends Error{}
const shouldClearAttendance=(error:unknown)=>error instanceof AttendanceScopeError||
  (error instanceof Failure&&[401,403,404].includes(error.status));
async function api<T>(tenantId:string,path:string,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new AttendanceScopeError('Organization changed. Reload before continuing.');
  const response=await fetch(base+'/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenantId)throw new AttendanceScopeError('Organization changed. Reload before continuing.');
  const result=await response.json().catch(()=>null);
  if(getActiveTenantId()!==tenantId)throw new AttendanceScopeError('Organization changed. Reload before continuing.');
  if(!response.ok)throw new Failure(response.status,typeof result?.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
type Counts={confirmed:number;attended:number;noShow:number;unobserved:number;historicalUnmatched:number;pendingReviews:number};
type CloseReceipt={id:string;eventVersion:number;recordedAt:string;counts:Counts;current?:boolean};
type CloseView={basis:{event:{id:string;version:number;date:string};digest:string;counts:Counts};history:CloseReceipt[]};
function AttendanceCloseout({tenantId,eventId,disabled}:{tenantId:string;eventId:string;disabled:boolean}){
  const [view,setView]=useState<CloseView|null>(null),[confirmed,setConfirmed]=useState(false);
  const [intent,setIntent]=useState<{eventVersion:number;digest:string;requestId:string;confirmed:true}|null>(null);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  const load=async()=>{
    const body=await api<CloseView>(tenantId,eventId+'/closeout');
    if(body.basis.event.id!==eventId||!Number.isSafeInteger(body.basis.event.version)||!Array.isArray(body.history)||
      !/^[a-f0-9]{64}$/.test(body.basis.digest))throw new Error('The reviewed event could not be verified.');
    setView(body);setConfirmed(false);
  };
  async function run(action:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}catch(e){
      if(shouldClearAttendance(e)||(e instanceof Failure&&[400,409].includes(e.status))){
        setIntent(null);setView(null);setConfirmed(false);setNotice('');
      }
      setError(e instanceof Error?e.message:'After-action evidence could not be verified.');
    }finally{busy.current=false;setWorking(false);}
  }
  async function seal(){
    if(!view||!confirmed||view.basis.counts.pendingReviews)return;
    const input=intent??{eventVersion:view.basis.event.version,digest:view.basis.digest,requestId:crypto.randomUUID(),confirmed:true as const};
    setIntent(input);
    const {receipt}=await api<{receipt:CloseReceipt}>(tenantId,eventId+'/closeout',input);
    const reviewed=view.basis.counts;
    if(!receipt.id||receipt.eventVersion!==input.eventVersion||!receipt.counts||
      (['confirmed','attended','noShow','unobserved','historicalUnmatched','pendingReviews'] as const)
        .some(key=>receipt.counts[key]!==reviewed[key]))throw new Error('Receipt not confirmed. Retry the same review.');
    setNotice('After-action counts saved. Receipt '+receipt.id+'.');setIntent(null);await load();
  }
  const counts=view?.basis.counts;
  return <details>
    <summary>Verify free-event after-action counts</summary>
    <p>Only effective observed outcomes are counted as attended or no-show. Missing observations remain unobserved. No seat, attendance record, or notification changes.</p>
    <button type="button" disabled={disabled||working||!!intent} onClick={()=>void run(load)}>Load exact after-action counts</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {counts&&view&&<>
      <p>{counts.confirmed} confirmed seats · {counts.attended} observed attended · {counts.noShow} observed no-show · {counts.unobserved} unobserved</p>
      <p>{counts.historicalUnmatched} historical receipts not matched to these exact seats.</p>
      {!!counts.pendingReviews&&<p>Review pending current corrections before sealing these counts.</p>}
      {!counts.pendingReviews&&!view.history.some(row=>row.current)&&<>
        <label><input type="checkbox" checked={confirmed} disabled={disabled||working||!!intent}
          onChange={e=>setConfirmed(e.target.checked)}/> I reviewed these exact anonymous counts.</label>
        <button type="button" disabled={disabled||working||!confirmed} onClick={()=>void run(seal)}>
          {intent?'Retry same after-action review':'Seal reviewed after-action counts'}</button>
      </>}
      {view.history.length>0&&<ul aria-label="Retained anonymous after-action receipts">{view.history.map(row=><li key={row.id}>
        Receipt {row.id} · {row.current?'Matched at last check':'Prior basis; preserved'} · {row.counts.attended} observed attended · {row.counts.noShow} observed no-show · {row.counts.unobserved} unobserved
      </li>)}</ul>}
    </>}
  </details>;
}


type CountPin={originalId:string;leadEffectiveId:string;eventVersion:number;registrationId:string;registrationVersion:number};
type CountReceipt=CountPin&{id:string;seatCount:number;observedCompanions:number;previousId:string|null;revision:number;requestId:string;
 action:'record'|'correct';reason:string|null;recordedAt:string;historical?:boolean};
type Cohort=CountPin&{seatCount:number;current:CountReceipt|null;canCorrect:boolean};
type CohortView={eventId:string;eventVersion:number;reserved:number;observedOccupied:number;unobserved:number;eligible:Cohort[];history:CountReceipt[]};
type CountCommand=CountPin&{requestId:string;observedCompanions:number;observedVerified:true}&(
 {action:'record'}|{action:'correct';previousId:string;reason:'entry-error'|'verified-recount'});
export function CompanionSeatObservations({tenantId,eventId,eventVersion,candidates,disabled}:{tenantId:string;eventId:string;eventVersion:number;candidates:Candidate[];disabled:boolean}){
 const [data,setData]=useState<CohortView|null>(null),[selected,setSelected]=useState<Cohort|null>(null),[count,setCount]=useState(''),[checked,setChecked]=useState(false);
 const [reason,setReason]=useState<'entry-error'|'verified-recount'>('entry-error'),[pending,setPending]=useState<CountCommand|null>(null);
 const [error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const gate=useRef(false);
 async function run(work:()=>Promise<void>){
  if(gate.current||disabled)return;gate.current=true;setBusy(true);setError('');
  try{await work();}catch(e){
    if(shouldClearAttendance(e)){setData(null);setSelected(null);setPending(null);setMessage('');}
    setError(e instanceof Error?e.message:'The anonymous observation could not be verified.');
  }finally{gate.current=false;setBusy(false);}
 }
 async function load(){
  const view=await api<CohortView>(tenantId,eventId+'/cohort-counts');
  if(view.eventId!==eventId||view.eventVersion!==eventVersion||!Array.isArray(view.eligible)||!Array.isArray(view.history)||
    !Number.isSafeInteger(view.reserved)||!Number.isSafeInteger(view.observedOccupied)||!Number.isSafeInteger(view.unobserved)||
    view.observedOccupied+view.unobserved!==view.reserved||view.unobserved<0)throw Error('Exact companion counts require review.');
  setData(view);setSelected(null);setChecked(false);setCount('');
 }
 async function submit(command:CountCommand){
  const {receipt}=await api<{receipt:CountReceipt}>(tenantId,eventId+'/cohort-counts',command);
  if(!selected||!receipt?.id||receipt.requestId!==command.requestId||receipt.originalId!==command.originalId||
    receipt.leadEffectiveId!==command.leadEffectiveId||receipt.eventVersion!==command.eventVersion||receipt.registrationId!==command.registrationId||
    receipt.registrationVersion!==command.registrationVersion||receipt.observedCompanions!==command.observedCompanions||receipt.seatCount!==selected.seatCount||
    receipt.revision!==(selected.current?selected.current.revision+1:1)||receipt.previousId!==(selected.current?.id??null)||receipt.action!==command.action)
    throw Error('The exact observation receipt was not verified. Retry only the same command.');
  setPending(null);setMessage('Anonymous occupied-seat observation saved. Receipt '+receipt.id+'.');await load();
 }
 return <details><summary>Record observed anonymous companion seats</summary>
  <p>Only physical seats actually observed with the current verified adult lead. No companion names, individual attendance, pickup, or absent-person claims. These counts remain separate from named adult attendance and its closeout.</p>
  <button type="button" disabled={busy||disabled||!!pending} onClick={()=>void run(load)}>Load companion-seat observations</button>
  {data&&<><p>At last verified load: {data.reserved} reserved companion seats; {data.observedOccupied} physically observed occupied; {data.unobserved} remain unobserved (not absence).</p>
    {data.eligible.length===0&&<p>No currently attended verified adult party is eligible for a companion count.</p>}
    {data.eligible.map(row=><article key={row.originalId}><h4>{candidates.find(c=>c.registrationId===row.registrationId)?.name??'Verified adult party '+row.registrationId.slice(0,8)}</h4>
      <p>{row.seatCount-1} reserved companion seats; {row.current?row.current.observedCompanions+' observed occupied':'no count recorded'}.</p>
      {(!row.current||row.canCorrect)&&<button type="button" disabled={busy||disabled||!!pending} onClick={()=>{setSelected(row);setCount('');setChecked(false);setMessage('');}}> {row.current?'Review companion count correction':'Review physical companion count'}</button>}
      {row.current&&!row.canCorrect&&<p>A different authorized manager must correct this current observation.</p>}
    </article>)}
  </>}
  {selected&&<section aria-label="Review anonymous occupied seats">
    <p>Enter the number physically observed with this exact adult party, from zero to {selected.seatCount-1}. Do not enter identities or infer absence.</p>
    {!pending&&<>
      <label>Physically observed companion seats <input type="number" inputMode="numeric" min={0} max={selected.seatCount-1} step={1} value={count}
        disabled={busy||disabled} onChange={e=>setCount(e.target.value)}/></label>
      {selected.current&&<label>Correction reason <select value={reason} disabled={busy||disabled} onChange={e=>setReason(e.target.value as typeof reason)}>
        <option value="entry-error">Entry error</option><option value="verified-recount">Verified physical recount</option></select></label>}
      <label><input type="checkbox" checked={checked} disabled={busy||disabled} onChange={e=>setChecked(e.target.checked)}/> I verified this exact adult lead and physically observed seat count.</label>
      <button type="button" disabled={disabled||busy||!checked||count===''||!Number.isInteger(Number(count))||Number(count)<0||Number(count)>=selected.seatCount||selected.current?.observedCompanions===Number(count)}
        onClick={()=>void run(async()=>{
          const pin={originalId:selected.originalId,leadEffectiveId:selected.leadEffectiveId,eventVersion:selected.eventVersion,registrationId:selected.registrationId,
            registrationVersion:selected.registrationVersion,observedCompanions:Number(count),observedVerified:true as const,requestId:crypto.randomUUID()};
          const command:CountCommand=selected.current?{...pin,action:'correct',previousId:selected.current.id,reason}:{...pin,action:'record'};
          setPending(command);await submit(command);
        })}>Record exact companion count</button>
      <button type="button" disabled={busy||disabled} onClick={()=>setSelected(null)}>Cancel count review</button>
    </>}
    {pending&&<><button type="button" disabled={busy||disabled} onClick={()=>void run(()=>submit(pending))}>Retry same companion observation</button>
      <button type="button" disabled={busy||disabled} onClick={()=>{setPending(null);setSelected(null);setData(null);}}>Close uncertain review and reload</button></>}
  </section>}
  {data?.history.length? <ul aria-label="Retained anonymous count evidence">{data.history.map(row=><li key={row.id}>Receipt {row.id}: {row.observedCompanions} physically occupied, revision {row.revision}{row.historical?' (historical; excluded from current count)':''}</li>)}</ul>:null}
  {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
 </details>;
}

export default function ChurchFreeEventAttendance({tenantId,eventId,disabled}:{
  tenantId:string;eventId:string;disabled:boolean;
}){
  const [view,setView]=useState<View|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [adult,setAdult]=useState(false),[observed,setObserved]=useState(false);
  const [draft,setDraft]=useState<{receipt:Receipt;reason:Correction['reason'];checked:boolean}|null>(null);
  const [correctionReview,setCorrectionReview]=useState<{originalId:string;correction:Correction;decision:'approve'|'decline'}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [search,setSearch]=useState(''),[onlyUnrecorded,setOnlyUnrecorded]=useState(false);
  const [batchMode,setBatchMode]=useState(false),[batchChoices,setBatchChoices]=useState<Record<string,Receipt['outcome']|undefined>>({}),
    [batchConfirmed,setBatchConfirmed]=useState(false),[batchPending,setBatchPending]=useState<BatchPending|null>(null);
  useEffect(()=>{
    const clear=()=>{setBatchMode(false);setBatchChoices({});setBatchConfirmed(false);setBatchPending(null);};
    const hide=()=>{if(document.visibilityState!=='visible')clear();};
    window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
    return()=>{window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
  },[tenantId,eventId]);
  const query=search.trim().toLowerCase();
  const visibleCandidates=view?.candidates.filter(row=>
    (!onlyUnrecorded||!row.alreadyRecorded)&&(!query||row.name.toLowerCase().includes(query)))??[];
  const inFlight=useRef(false);
  async function run(action:()=>Promise<void>){
    if(disabled||inFlight.current)return;
    inFlight.current=true;setBusy(true);setError('');
    try{await action();}
    catch(e){
      if(shouldClearAttendance(e)){
        setView(null);setPending(null);setDraft(null);setCorrectionReview(null);
        setAdult(false);setObserved(false);setMessage('');setSearch('');setOnlyUnrecorded(false);setBatchMode(false);setBatchChoices({});setBatchConfirmed(false);setBatchPending(null);
      }
      setError(e instanceof Error?e.message:'Could not verify this action.');
    }
    finally{inFlight.current=false;setBusy(false);}
  }
  async function refresh(publish=true){
    const response=await api<View>(tenantId,eventId);
    if(response?.event?.id!==eventId||!['open','closed'].includes(response.event.status)||
      !Number.isSafeInteger(response.event.version)||response.event.version<1||
      !Number.isSafeInteger(response.confirmedCount)||response.confirmedCount<0||
      !Array.isArray(response.candidates)||!Array.isArray(response.receipts)||
      (response.correctionLedger!==undefined&&!Array.isArray(response.correctionLedger)))
      throw new AttendanceScopeError('Attendance for this exact event could not be verified. Load its confirmed seats again.');
    const history=new Map((response.correctionLedger??[]).map(entry=>[entry.originalId,entry]));
    const next={...response,receipts:response.receipts.map(receipt=>{
      const current=history.get(receipt.id);
      return current?{...receipt,effective:current.effective,corrections:current.corrections}:receipt;
    })};
    if(publish)setView(next);
    return next;
  }
  function choose(candidate:Candidate,outcome:Receipt['outcome']){
    if(!view||view.event.id!==eventId)return;
    setAdult(false);setObserved(false);setPending({candidate,outcome,eventVersion:view.event.version,eventDate:view.event.date,requestId:crypto.randomUUID()});
  }
  async function send(){
    if(!pending||!adult||!observed)return;
    setMessage('');
    try{
      const outcome=await api<{receipt:Receipt}>(tenantId,eventId,{registrationId:pending.candidate.registrationId,
        registrationVersion:pending.candidate.registrationVersion,eventVersion:pending.eventVersion,rosterId:pending.candidate.rosterId,
        outcome:pending.outcome,adultVerified:true,observedVerified:true,requestId:pending.requestId});
      const receipt=outcome?.receipt;
      if(!receipt||typeof receipt.id!=='string'||!receipt.id.trim()||
        receipt.registrationId!==pending.candidate.registrationId||receipt.registrationVersion!==pending.candidate.registrationVersion||
        receipt.rosterId!==pending.candidate.rosterId||receipt.eventVersion!==pending.eventVersion||
        receipt.date!==pending.eventDate||receipt.outcome!==pending.outcome||
        typeof receipt.recordedAt!=='string'||!Number.isFinite(Date.parse(receipt.recordedAt)))
        throw new Error('Receipt was not confirmed. Retry the same request to check the original outcome.');
      setMessage('Receipt '+receipt.id+' · '+receipt.outcome);
      setPending(null);await refresh();
    }catch(e){
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);}
      throw e;
    }
  }
  const opposite=(row:Receipt)=>((row.effective?.outcome??row.outcome)==='attended'?'no-show':'attended');
  async function proposeCorrection(){
    if(!view||!draft?.checked)return;
    const result=await api<{proposalId:string}>(tenantId,eventId+'/corrections',{
      originalId:draft.receipt.id,eventVersion:view.event.version,expectedEffectiveId:draft.receipt.effective?.id??draft.receipt.id,
      proposedOutcome:opposite(draft.receipt),reason:draft.reason,observedVerified:true,
    });
    setDraft(null);setMessage('Correction proposed: '+result.proposalId+'. The effective outcome is unchanged.');await refresh();
  }
  async function decideCorrection(){
    if(!view||!correctionReview)return;
    const {originalId,correction,decision}=correctionReview;
    const eventVersion=view.event.version;
    const expectedStatus=decision==='approve'?'approved':'declined';
    const unverified='Correction decision could not be verified. Reload linked seats and check the original proposal before reviewing it again.';
    setMessage('');
    try{
      const result=await api<{status:string;decisionReceiptId:string}>(tenantId,eventId+'/corrections/'+correction.id+'/review',{
        expectedVersion:correction.version,eventVersion,decision,reviewed:true,
      });
      const next=await refresh(false);
      const retained=next.receipts.find(row=>row.id===originalId)?.corrections?.filter(row=>row.id===correction.id);
      const stored=retained?.length===1?retained[0]:undefined;
      if(next.event.version!==eventVersion||next.event.status!=='closed'||
        result?.status!==expectedStatus||typeof result.decisionReceiptId!=='string'||!result.decisionReceiptId.trim()||
        stored?.status!==expectedStatus||stored.version!==correction.version||stored.proposedOutcome!==correction.proposedOutcome||
        stored.reason!==correction.reason||stored.decisionReceiptId!==result.decisionReceiptId)throw new Error(unverified);
      setView(next);setMessage('Correction '+expectedStatus+' · Receipt '+stored.decisionReceiptId);
    }catch(e){
      setView(null);
      if(shouldClearAttendance(e))throw e;
      throw new Error(unverified);
    }finally{
      setCorrectionReview(null);
    }
  }
  const selectedBatch=view?.candidates.filter(candidate=>!candidate.alreadyRecorded&&!!batchChoices[candidate.registrationId])??[];
  async function sendBatch(){
    if(getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')throw new AttendanceScopeError('Reload current event evidence before reviewing selected observations.');
    const work=batchPending??(view?.event.status==='closed'&&batchConfirmed&&selectedBatch.length>=2&&selectedBatch.length<=12?{
      command:{eventVersion:view.event.version,batchId:crypto.randomUUID(),observations:selectedBatch.map(candidate=>({
        registrationId:candidate.registrationId,registrationVersion:candidate.registrationVersion,rosterId:candidate.rosterId,
        outcome:batchChoices[candidate.registrationId]!,adultVerified:true as const,observedVerified:true as const,requestId:crypto.randomUUID()}))},
      eventDate:view.event.date}:null);
    if(!work)return;
    setBatchPending(work);setMessage('');
    const result=await api<{batchId:string;receipts:Receipt[]}>(tenantId,eventId+'/batch',work.command);
    if(!navigator.onLine||document.visibilityState!=='visible')throw new AttendanceScopeError('The original response is not current. Reopen saved attendance evidence before acting.');
    if(result?.batchId!==work.command.batchId||!Array.isArray(result.receipts)||result.receipts.length!==work.command.observations.length||
      new Set(result.receipts.map(row=>row.id)).size!==result.receipts.length||result.receipts.some((receipt,index)=>{
        const expected=work.command.observations[index];return !receipt.id||receipt.registrationId!==expected.registrationId||receipt.registrationVersion!==expected.registrationVersion||
          receipt.rosterId!==expected.rosterId||receipt.eventVersion!==work.command.eventVersion||receipt.date!==work.eventDate||receipt.outcome!==expected.outcome||
          !Number.isFinite(Date.parse(receipt.recordedAt));}))throw Error('Exact selected attendance receipts were not confirmed. Retry only the original batch or reopen current evidence.');
    setBatchPending(null);setBatchMode(false);setBatchChoices({});setBatchConfirmed(false);
    setMessage('Recorded '+result.receipts.length+' independently selected adult attendance receipts. No seats, waitlists or contact changed.');
    await refresh();
  }
  return <details>
    <summary>Adult attendance and no-show receipts</summary>
    <p>Use only verified adults with a confirmed seat and an exact active roster link. Attendance does not release the seat or change the waitlist. For a household reservation, an observation applies to the verified adult lead only; companion seats remain unobserved. It is not a child check-in or notification.</p>
    <button type="button" disabled={disabled||busy||!!pending||!!draft||!!correctionReview||batchMode||!!batchPending} onClick={()=>void run(async()=>{
      setView(null);setMessage('');await refresh();
    })}>Load linked confirmed seats</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {view&&<>
      <p>{view.candidates.length} linked eligible roster entries of {view.confirmedCount} confirmed seats. Staff must still verify adult eligibility.</p>
      {view.event.status==='closed'&&<CompanionSeatObservations key={tenantId+':'+eventId+':'+view.event.version+':'+view.receipts.map(r=>r.effective?.id??r.id).join(',')}
        tenantId={tenantId} eventId={eventId} eventVersion={view.event.version} candidates={view.candidates} disabled={disabled||busy||!!pending||!!draft||!!correctionReview||batchMode||!!batchPending}/>}
      {view.event.status==='closed'&&<AttendanceCloseout key={tenantId+':'+eventId+':'+view.event.version}
        tenantId={tenantId} eventId={eventId} disabled={disabled||busy||!!pending||!!draft||!!correctionReview||batchMode||!!batchPending}/>}
      {view.event.status!=='closed'&&<p>Close registration before recording outcomes.</p>}
      {view.event.status==='closed'&&view.candidates.filter(row=>!row.alreadyRecorded).length>=2&&!batchMode&&!batchPending&&!pending&&!draft&&!correctionReview&&
        <button type="button" style={{minHeight:44,whiteSpace:'normal'}} disabled={disabled||busy} onClick={()=>{setBatchMode(true);setBatchChoices({});setBatchConfirmed(false);}}>Review multiple adult outcomes</button>}
      {batchMode&&!batchPending&&<p>Choose each observed adult outcome independently. Leave anyone not verified unchanged. Review 2–12 current linked adults only; no anonymous companions or children are marked.</p>}
      {view.candidates.length>0&&<fieldset disabled={disabled||busy||!!pending||!!draft||!!correctionReview||!!batchPending}>
        <legend>Filter loaded adult seats</legend>
        <label>Find linked adult <input type="search" value={search} autoComplete="off" maxLength={160}
          onChange={event=>setSearch(event.target.value)}/></label>
        <label><input type="checkbox" checked={onlyUnrecorded} onChange={event=>setOnlyUnrecorded(event.target.checked)}/>
          Only adults without a recorded outcome</label>
      </fieldset>}
      {view.candidates.length>0&&visibleCandidates.length===0&&<p>No loaded linked adults match these filters.</p>}
      {visibleCandidates.length>0&&<ul aria-label="Exact confirmed roster links">{visibleCandidates.map(row=><li key={row.registrationId}>
        <strong>{row.name}</strong> · Registration v{row.registrationVersion}
        {row.alreadyRecorded?<p>Attendance receipt already recorded.</p>:view.event.status==='closed'&&(batchMode?
          <label style={{display:'grid',gap:4}}>Observed outcome for {row.name}
            <select style={{minHeight:44,width:'100%',maxWidth:'100%'}} disabled={disabled||busy||!!batchPending||selectedBatch.length>=12&&!batchChoices[row.registrationId]} value={batchChoices[row.registrationId]??''}
              onChange={e=>{const next=e.target.value;setBatchChoices(previous=>({...previous,[row.registrationId]:next==='attended'||next==='no-show'?next:undefined}));setBatchConfirmed(false);}}>
              <option value="">Leave unrecorded</option><option value="attended">Verified attended</option><option value="no-show">Verified no-show</option>
            </select></label>:<>
          <button type="button" disabled={disabled||busy||!!pending||!!batchPending} onClick={()=>choose(row,'attended')}>Review attended for {row.name}</button>
          <button type="button" disabled={disabled||busy||!!pending||!!batchPending} onClick={()=>choose(row,'no-show')}>Review no-show for {row.name}</button>
        </>)}
      </li>)}</ul>}
      {view.receipts.length>0&&<ul aria-label="Locked event attendance receipts">{view.receipts.map(row=>{
        const linked=view.candidates.find(candidate=>candidate.registrationId===row.registrationId&&candidate.registrationVersion===row.registrationVersion&&candidate.rosterId===row.rosterId);
        return <li key={row.id}>
        <p>{linked?<strong>{linked.name} · </strong>:''}{row.date} · Original: {row.outcome} · Registration v{row.registrationVersion} · Receipt {row.id}</p>
        <p>Effective outcome: {row.effective?.outcome??row.outcome}</p>
        {linked&&view.event.status==='closed'?<button type="button" disabled={disabled||busy||!!pending||!!draft||!!correctionReview||batchMode||!!batchPending}
          onClick={()=>setDraft({receipt:row,reason:'entry-error',checked:false})}>Propose correction to {opposite(row)}</button>:<p>The exact currently linked seat is unavailable for a new correction.</p>}
        {(row.corrections??[]).map(item=><div key={item.id}>
          <p>Correction proposal {item.id} · {item.proposedOutcome} · {item.status} · {item.reason==='entry-error'?'Entry error':'Verified observation update'}
            {item.decisionReceiptId?' · Decision receipt '+item.decisionReceiptId:''}</p>
          {item.status==='proposed'&&(item.ownProposal?<p>A different manager must review this correction.</p>:<>
            <button type="button" disabled={disabled||busy||!!draft||!!correctionReview||batchMode||!!batchPending}
              onClick={()=>setCorrectionReview({originalId:row.id,correction:item,decision:'approve'})}>Review approval</button>
            <button type="button" disabled={disabled||busy||!!draft||!!correctionReview||batchMode||!!batchPending}
              onClick={()=>setCorrectionReview({originalId:row.id,correction:item,decision:'decline'})}>Review decline</button>
          </>)}
        </div>)}
      </li>;
      })}</ul>}
    </>}
    {batchMode&&!batchPending&&<section aria-label="Confirm selected adult attendance outcomes" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10,border:'1px solid currentColor',borderRadius:8}}>
      <strong>{selectedBatch.length} individually selected outcomes for {view?.event.title}</strong>
      <ul>{selectedBatch.map(candidate=><li key={candidate.registrationId}>{candidate.name}: {batchChoices[candidate.registrationId]} (registration v{candidate.registrationVersion})</li>)}</ul>
      <p>Only these selected adult outcomes become immutable receipts. Unselected seats remain unobserved; no registration or waitlist change.</p>
      <label><input type="checkbox" disabled={disabled||busy||selectedBatch.length<2} checked={batchConfirmed} onChange={e=>setBatchConfirmed(e.target.checked)}/> I individually verified each selected adult roster entry and the exact observed outcome for this event.</label>
      <button type="button" style={{minHeight:44}} disabled={disabled||busy||!batchConfirmed||selectedBatch.length<2||selectedBatch.length>12} onClick={()=>void run(sendBatch)}>Record selected adult attendance outcomes</button>
      <button type="button" disabled={busy} onClick={()=>{setBatchMode(false);setBatchChoices({});setBatchConfirmed(false);}}>Cancel selected attendance review</button>
    </section>}
    {batchPending&&<section aria-label="Uncertain exact attendance batch"><p>Check only the same original selected observations; no additional request is created when the original committed.</p>
      <button type="button" disabled={disabled||busy} onClick={()=>void run(sendBatch)}>Retry exact selected attendance outcomes</button>
      <button type="button" disabled={busy} onClick={()=>{setBatchPending(null);setBatchMode(false);setBatchChoices({});setBatchConfirmed(false);setView(null);}}>Close uncertain batch and reload</button>
    </section>}
    {draft&&<section aria-label="Propose exact attendance correction">
      <p>Propose {opposite(draft.receipt)} for original receipt {draft.receipt.id}. No outcome changes until a different manager approves.</p>
      <label>Correction reason <select value={draft.reason} onChange={e=>setDraft({...draft,reason:e.target.value as Correction['reason']})}>
        <option value="entry-error">Entry error</option><option value="verified-observation-update">Verified observation update</option>
      </select></label>
      <label><input type="checkbox" checked={draft.checked} onChange={e=>setDraft({...draft,checked:e.target.checked})}/>
        I verified the exact adult attendance evidence for this correction.</label>
      <button type="button" disabled={disabled||busy||!draft.checked} onClick={()=>void run(proposeCorrection)}>Record correction proposal</button>
      <button type="button" disabled={busy} onClick={()=>setDraft(null)}>Keep original result</button>
    </section>}
    {correctionReview&&<section aria-label="Confirm independent attendance review">
      <p>{correctionReview.decision==='approve'?'Approve':'Decline'} exact proposal {correctionReview.correction.id} to record {correctionReview.correction.proposedOutcome}.
        The original attendance receipt stays locked. No seat, waitlist or notification changes.</p>
      <button type="button" disabled={disabled||busy} onClick={()=>void run(decideCorrection)}>Confirm {correctionReview.decision==='approve'?'approval':'decline'}</button>
      <button type="button" disabled={busy} onClick={()=>setCorrectionReview(null)}>Go back</button>
    </section>}
    {pending&&<section aria-label="Confirm adult attendance outcome">
      <p>{pending.candidate.name} · {pending.outcome}. This receipt is immutable; it does not book, cancel or send anything.</p>
      <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I verified the exact confirmed adult roster entry.</label>
      <label><input type="checkbox" checked={observed} onChange={e=>setObserved(e.target.checked)}/> I verified the attendance outcome for this actual event.</label>
      <button type="button" disabled={!adult||!observed||disabled||busy} onClick={()=>void run(send)}>
        {error?'Retry exact receipt':pending.outcome==='attended'?'Confirm attended':'Confirm no-show'}</button>
      <button type="button" disabled={busy} onClick={()=>setPending(null)}>Go back</button>
    </section>}
  </details>;
}
