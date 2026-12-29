'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/worker-period';
const box={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',minHeight:44,maxWidth:'100%',boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const integer=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const day=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const tenths=(s:string)=>{if(!/^\d{1,6}(\.\d)?$/.test(s))return null;const [whole,fraction='0']=s.split('.');return Number(whole)*10+Number(fraction);};
type Mileage={tenantId:string;visitId:string;visitVersion:number;date:string;sourceDigest:string;state:'none'|'pending'|'approved'|'declined';canClaim:boolean;canCorrect?:boolean;canApprove:boolean;canDecline:boolean;canChallenge?:boolean;canResolveChallenge?:boolean;challenge?:{id:string;reason:string;recordedAt:string;actorOwns:boolean;resolution:{id:string;outcome:'retain'|'exclude';recordedAt:string;actorOwns:boolean}|null};
 claim:{id:string;digest:string;revision:number;mode:'odometer'|'no_travel';meterRef:string|null;startTenths:number|null;endTenths:number|null;milesTenths:number;recordedAt:string}|null;decision:{id:string;recordedAt:string}|null;correction?:{previousClaimId:string;previousMilesTenths:number;reason:string}};
type Pin={workerId:string;from:string;through:string};
type PendingReview={id:string;digest:string;mode:'odometer'|'no_travel';meterRef:string|null;startTenths:number|null;endTenths:number|null;milesTenths:number;canApprove:boolean};
type Row={visitId:string;visitVersion:number;date:string;observedMilliseconds:number|null;mileageTenths:number|null;mileageClaimId:string|null;approvalId:string|null;pendingReview?:PendingReview;state?:string;challengeId?:string;challengeResolutionId?:string};
type Preview=Pin&{tenantId:string;rows:Row[];unplaced:number;oversized:boolean;verifiedTime:number;verifiedMileage:number;canSeal:boolean;reviewDigest:string};
type Receipt=Pin&{commandId:string;reviewDigest:string;receiptId:string;recordedAt:string;rows:Row[];totalMilliseconds:number;totalMileageTenths:number};
function useExact<T>(tenantId:string,key:string,onClear?:()=>void){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,key]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{value:T;current:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const clearRef=useRef(onClear);clearRef.current=onClear;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setMessage('');clearRef.current?.();};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>setSaved(old=>old&&old.expires>Date.now()?old:null),1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId,value=visible&&saved?.current()&&saved.expires>Date.now()?saved.value:null;
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean,show:(r:T)=>void)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');setSaved(null);
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Organization changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const raw=await r.json() as {error?:unknown};if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Exact review unavailable. Reopen before retrying.');return raw;};
  try{await fn(call,live,r=>{if(live())setSaved({value:r,current:live,expires:Date.now()+60_000});});}catch(e){if(live())setMessage(e instanceof Error?e.message:'Review unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 return {visible,value,busy,message,setMessage,run};
}
export function PetVisitMileage({tenantId,visitId,visitVersion,ready}:{tenantId:string;visitId:string;visitVersion:number;ready:boolean}){
 const [challengeReason,setChallengeReason]=useState(''),[challengeConfirmed,setChallengeConfirmed]=useState(false);
 const [mode,setMode]=useState<'no_travel'|'odometer'>('odometer'),[meter,setMeter]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState(''),[confirm,setConfirm]=useState(false),[reason,setReason]=useState('odometer_entry_error');
 const state=useExact<Mileage>(tenantId,visitId+':'+visitVersion,()=>{setMeter('');setStart('');setEnd('');setConfirm(false);setChallengeReason('');setChallengeConfirmed(false);});
 const key={visitId,visitVersion},path='/mileage',query='?'+new URLSearchParams({visitId,visitVersion:String(visitVersion)}),v=state.value;
 useEffect(()=>{if(!state.value&&!state.busy){setMeter('');setStart('');setEnd('');setConfirm(false);}},[state.value,state.busy]);
 function verify(raw:unknown){const r=raw as Mileage;
  if(!r||r.tenantId!==tenantId||r.visitId!==visitId||r.visitVersion!==visitVersion||!day(r.date)||!hex(r.sourceDigest)||!['none','pending','approved','declined'].includes(r.state)||
   typeof r.canClaim!=='boolean'||(r.canChallenge!==undefined&&typeof r.canChallenge!=='boolean')||(r.canResolveChallenge!==undefined&&typeof r.canResolveChallenge!=='boolean')||r.challenge!==undefined&&(r.state!=='approved'||!uuid(r.challenge.id)||!['odometer_entry_error','wrong_internal_meter','travel_method_correction','duplicate_trip'].includes(r.challenge.reason)||typeof r.challenge.actorOwns!=='boolean'||r.challenge.resolution!==null&&(!r.challenge.resolution||!uuid(r.challenge.resolution.id)||!['retain','exclude'].includes(r.challenge.resolution.outcome)||typeof r.challenge.resolution.actorOwns!=='boolean'))||(r.canCorrect!==undefined&&(typeof r.canCorrect!=='boolean'||r.canCorrect&&r.state!=='pending'))||typeof r.canApprove!=='boolean'||typeof r.canDecline!=='boolean'||r.correction!==undefined&&(!r.claim||r.claim.revision<2||!uuid(r.correction.previousClaimId)||r.correction.previousClaimId===r.claim.id||!integer(r.correction.previousMilesTenths,5000)||!['odometer_entry_error','wrong_internal_meter','travel_method_correction'].includes(r.correction.reason))||(r.state==='none'?r.claim!==null:!r.claim||!uuid(r.claim.id)||!hex(r.claim.digest)||!integer(r.claim.milesTenths,5000))||
   (r.state==='approved'||r.state==='declined'?(!r.decision||!uuid(r.decision.id)):r.decision!==null))throw Error('Exact mileage receipt unavailable.');return r;}
 const startTenths=tenths(start),endTenths=tenths(end),reviewable=mode==='no_travel'||/^[a-z0-9][a-z0-9-]{1,23}$/.test(meter)&&startTenths!==null&&endTenths!==null&&endTenths>startTenths&&endTenths-startTenths<=5000;
 function submit(){
  if(!v||(!v.canClaim&&!v.canCorrect)||!confirm||!ready||!reviewable)return;
  const prior=v.canCorrect?v.claim:null;
  if(v.canCorrect&&!prior)return;
  const body={...key,action:prior?'correct':'claim',...(prior?{claimId:prior.id,claimDigest:prior.digest,reason}:{}),sourceDigest:v.sourceDigest,mode,meterRef:mode==='odometer'?meter:null,startTenths:mode==='odometer'?startTenths:null,endTenths:mode==='odometer'?endTenths:null,confirmed:true};
  setConfirm(false);void state.run(async(call,live,show)=>{try{await call(path,body);}catch{/* Exact read only. */}
   const r=verify(await call(path+query));if(!r.claim||r.sourceDigest!==v.sourceDigest||r.claim.mode!==body.mode||r.claim.meterRef!==body.meterRef||r.claim.startTenths!==body.startTenths||r.claim.endTenths!==body.endTenths||prior&&(r.claim.id===prior.id||r.claim.revision!==prior.revision+1))throw Error('Mileage attestation not confirmed. Reopen before retrying.');
   show(r);if(live()){setMeter('');setStart('');setEnd('');state.setMessage(prior?'Original pending claim retained; corrected mileage attested, independent manager review required.':'Exact business mileage attested; independent manager review required.');}});
 }
 function decide(outcome:'approved'|'declined'){if(!v?.claim||!confirm||!ready||!(outcome==='approved'?v.canApprove:v.canDecline))return;const c=v.claim;setConfirm(false);
  void state.run(async(call,live,show)=>{try{await call(path,{...key,action:'decide',claimId:c.id,claimDigest:c.digest,outcome,confirmed:true});}catch{/* Exact read only. */}
   const r=verify(await call(path+query));if(r.claim?.id!==c.id||r.claim.digest!==c.digest||r.state!==outcome)throw Error('Mileage decision not confirmed. Reopen before retrying.');show(r);if(live())state.setMessage('Independent mileage '+outcome+' decision recorded. No wages or reimbursement paid.');});
 }
 function challenge(outcome?:'retain'|'exclude'){
  if(!v?.claim||!v.decision||!ready||!challengeConfirmed||outcome&&(!v.canResolveChallenge||!v.challenge)||!outcome&&(!v.canChallenge||!challengeReason))return;
  const body={...key,claimId:v.claim.id,claimDigest:v.claim.digest,approvalId:v.decision.id,...(outcome?{action:'resolve_challenge',challengeId:v.challenge!.id,outcome}:{action:'challenge',reason:challengeReason}),confirmed:true};
  setChallengeConfirmed(false);void state.run(async(call,live,show)=>{try{await call(path,body);}catch{/* Read the exact action, never repeat it. */}const r=verify(await call(path+query));
   if(r.claim?.id!==body.claimId||r.claim.digest!==body.claimDigest||r.decision?.id!==body.approvalId||!r.challenge||(outcome?(!('challengeId' in body)||r.challenge.id!==body.challengeId||r.challenge.resolution?.outcome!==outcome||!r.challenge.resolution.actorOwns):r.challenge.reason!==challengeReason||!r.challenge.actorOwns))throw Error('Challenge action not confirmed. Reopen exact evidence.');
   show(r);if(live())state.setMessage(outcome?'Independent challenge resolution recorded; historical approval and prior sealed evidence remain unchanged.':'Challenge recorded. New clean handoff is blocked until independent review.');});
 }
 if(!state.visible)return null;
 return <details style={box} aria-label="Visit business mileage"><summary>Business mileage attestation</summary><p>Only record actual work travel allocated to this completed visit, not commuting or estimated routes. No addresses, license plates or GPS data are requested.</p>
  <button type="button" style={button} disabled={!ready||state.busy} onClick={()=>{setConfirm(false);void state.run(async(call,_live,show)=>show(verify(await call(path+query))));}}>Open exact mileage review</button>
  {v&&<><p>{v.date} | Mileage {v.state}</p>{v.claim&&<><p>Claim revision {v.claim.revision}: {(v.claim.milesTenths/10).toFixed(1)} miles, {v.claim.mode==='no_travel'?'explicit no business travel':'actual odometer attestation'}</p>
   {v.claim.mode==='odometer'&&<p>Internal meter {v.claim.meterRef} | {(Number(v.claim.startTenths)/10).toFixed(1)} → {(Number(v.claim.endTenths)/10).toFixed(1)} mi</p>}</>}
   {v.correction&&<p>Previous pending claim: {(v.correction.previousMilesTenths/10).toFixed(1)} miles; corrected for {v.correction.reason.replaceAll('_',' ')}. The previous attestation remains in history.</p>}
   {v.challenge&&<p role="status">Approved mileage challenged: {v.challenge.reason.replaceAll('_',' ')} · {v.challenge.resolution?v.challenge.resolution.outcome==='retain'?'Original evidence retained after independent review':'Excluded from new clean worker period handoffs':'Independent review pending; new clean handoff blocked'}.</p>}
   {v.canChallenge&&<section style={box}><strong>Question already approved mileage</strong><p>Flag actual evidence concerns without changing the original claim, approval, payment or earlier sealed handoffs.</p><label>Challenge reason<select style={field} value={challengeReason} onChange={e=>{setChallengeReason(e.target.value);setChallengeConfirmed(false);}}><option value="">Choose actual concern</option><option value="odometer_entry_error">Odometer entry error</option><option value="wrong_internal_meter">Wrong internal meter</option><option value="travel_method_correction">Wrong travel method</option><option value="duplicate_trip">Potential duplicate trip</option></select></label><label><input type="checkbox" checked={challengeConfirmed} onChange={e=>setChallengeConfirmed(e.target.checked)}/> Confirm this exact approved mileage concern.</label><button type="button" style={button} disabled={!ready||state.busy||!challengeConfirmed||!challengeReason} onClick={()=>challenge()}>Flag approved mileage for independent review</button></section>}
   {v.canResolveChallenge&&<section style={box}><strong>Independent mileage challenge decision</strong><p>Review actual evidence. Retain the original only if verified; otherwise exclude it from new clean handoffs. No replacement mileage or reimbursement is created.</p><label><input type="checkbox" checked={challengeConfirmed} onChange={e=>setChallengeConfirmed(e.target.checked)}/> Confirm independent current review.</label><button type="button" style={button} disabled={!ready||state.busy||!challengeConfirmed} onClick={()=>challenge('retain')}>Retain verified original mileage</button><button type="button" style={button} disabled={!ready||state.busy||!challengeConfirmed} onClick={()=>challenge('exclude')}>Exclude unverified mileage evidence</button></section>}
   {(v.canClaim||v.canCorrect)&&<>{v.canCorrect&&<><p>Correct the exact pending claim before independent review. The previous claim is retained; no approved mileage, other visits, or payroll records change.</p><label>Mileage correction reason<select aria-label="Mileage correction reason" style={field} value={reason} onChange={e=>{setReason(e.target.value);setConfirm(false);}}><option value="odometer_entry_error">Odometer entry error</option><option value="wrong_internal_meter">Wrong internal meter reference</option><option value="travel_method_correction">Travel method correction</option></select></label></>}<label>Recorded mileage method<select aria-label="Recorded mileage method" style={field} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setConfirm(false);}}><option value="odometer">Actual odometer readings</option><option value="no_travel">Explicitly no business travel</option></select></label>
    {mode==='odometer'&&<><label>Internal meter reference<input aria-label="Internal meter reference" style={field} maxLength={24} value={meter} onChange={e=>{setMeter(e.target.value.toLowerCase());setConfirm(false);}} placeholder="vehicle-a"/></label><p>Use a stable internal identifier, not a plate, VIN or personal name.</p>
     <label>Actual odometer start (miles)<input style={field} inputMode="decimal" value={start} onChange={e=>{setStart(e.target.value);setConfirm(false);}}/></label><label>Actual odometer end (miles)<input style={field} inputMode="decimal" value={end} onChange={e=>{setEnd(e.target.value);setConfirm(false);}}/></label>
     {reviewable&&<p>Recorded difference: {((endTenths!-startTenths!)/10).toFixed(1)} miles.</p>}</>}
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I attest actual business-only travel allocated once to this visit; no estimated miles.</label>
    <button type="button" style={button} disabled={!ready||state.busy||!confirm||!reviewable} onClick={submit}>{v.canCorrect?'Correct pending mileage attestation':'Record mileage attestation'}</button></>}
   {(v.canApprove||v.canDecline)&&<><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I independently verified these recorded readings or no-travel attestation for this visit.</label>
    {v.canApprove&&<button type="button" style={button} disabled={!ready||state.busy||!confirm} onClick={()=>decide('approved')}>Approve mileage evidence</button>}
    {v.canDecline&&<button type="button" style={button} disabled={!ready||state.busy||!confirm} onClick={()=>decide('declined')}>Decline mileage evidence</button>}</>}
  </>}
  {state.message&&<p role="status">{state.message}</p>}
 </details>;
}
function validPending(r:Row){const p=r.pendingReview;if(!p)return true;return r.state==='mileage_pending'&&r.mileageClaimId===p.id&&uuid(p.id)&&hex(p.digest)&&typeof p.canApprove==='boolean'&&integer(p.milesTenths,5000)&&
 (p.mode==='no_travel'?p.meterRef===null&&p.startTenths===null&&p.endTenths===null&&p.milesTenths===0:p.mode==='odometer'&&typeof p.meterRef==='string'&&/^[a-z0-9][a-z0-9-]{1,23}$/.test(p.meterRef)&&integer(p.startTenths,9999999)&&integer(p.endTenths,9999999)&&p.endTenths>p.startTenths&&p.endTenths-p.startTenths===p.milesTenths);}
function checkRows(rows:Row[],from:string,through:string,clean:boolean){
 if(!Array.isArray(rows)||rows.length>100||new Set(rows.map(r=>r.visitId)).size!==rows.length||rows.some(r=>!uuid(r.visitId)||!Number.isSafeInteger(r.visitVersion)||r.visitVersion<1||!day(r.date)||r.date<from||r.date>through||
  (r.observedMilliseconds!==null&&!integer(r.observedMilliseconds,86400000))||(r.mileageTenths!==null&&!integer(r.mileageTenths,5000))||
  r.mileageClaimId!==null&&!uuid(r.mileageClaimId)||r.approvalId!==null&&!uuid(r.approvalId)||r.challengeId!==undefined&&(!uuid(r.challengeId)||!['mileage_challenge_pending','mileage_challenge_excluded'].includes(String(r.state))||r.mileageTenths!==null)||r.challengeResolutionId!==undefined&&(!uuid(r.challengeResolutionId)||!r.challengeId||r.state!=='mileage_challenge_excluded')||!validPending(r)||clean&&(r.observedMilliseconds===null||r.mileageTenths===null||!uuid(r.mileageClaimId)||!uuid(r.approvalId))))throw Error('Exact period rows cannot be verified.');
}
export function PetWorkerPeriodDesk({tenantId,worker,from,through,ready}:{tenantId:string;worker:string;from:string;through:string;ready:boolean}){
 const [selected,setSelected]=useState<string[]>([]),[confirmMileage,setConfirmMileage]=useState(false);
 const [command,setCommand]=useState(''),[confirm,setConfirm]=useState(false),[draft,setDraft]=useState<{preview:Preview;id:string}|null>(null);
 const state=useExact<Receipt>(tenantId,worker+':'+from+':'+through,()=>{setDraft(null);setCommand('');setConfirm(false);setSelected([]);setConfirmMileage(false);});
 const pin={workerId:worker,from,through},bounded=uuid(worker)&&day(from)&&day(through)&&Date.parse(through)-Date.parse(from)>=0&&Date.parse(through)-Date.parse(from)<14*86400000;
 function verify(raw:unknown,id:string,exact?:Preview){
  const p=raw as {tenantId:string;receipt:Receipt},r=p?.receipt;
  if(p?.tenantId!==tenantId||!r||r.commandId!==id||r.workerId!==worker||r.from!==from||r.through!==through||!uuid(r.receiptId)||!hex(r.reviewDigest)||!Number.isFinite(Date.parse(r.recordedAt))||
   exact&&r.reviewDigest!==exact.reviewDigest)throw Error('Exact worker period receipt unavailable.');
  checkRows(r.rows,from,through,true);
  if(!r.rows.length||r.totalMilliseconds!==r.rows.reduce((n,x)=>n+Number(x.observedMilliseconds),0)||r.totalMileageTenths!==r.rows.reduce((n,x)=>n+Number(x.mileageTenths),0))throw Error('Frozen period totals do not match.');
  if(exact&&r.rows.some((x,i)=>Object.keys(x).some(k=>x[k as keyof Row]!==exact.rows[i][k as keyof Row])))throw Error('Frozen rows differ from approved preview.');
  return r;
 }
 function verifiedPreview(raw:unknown){const r=raw as Preview;
  if(!r||r.tenantId!==tenantId||r.workerId!==worker||r.from!==from||r.through!==through||!hex(r.reviewDigest)||!integer(r.unplaced,1800)||typeof r.oversized!=='boolean'||typeof r.canSeal!=='boolean')throw Error('Exact period preview does not match selection.');
  checkRows(r.rows,from,through,false);if(r.verifiedTime!==r.rows.reduce((n,x)=>n+(x.observedMilliseconds??0),0)||r.verifiedMileage!==r.rows.reduce((n,x)=>n+(x.mileageTenths??0),0)||
   r.canSeal!==(!r.oversized&&r.unplaced===0&&r.rows.length>0&&r.rows.every(x=>x.state==='ready')))throw Error('Exact period totals or completeness differ.');return r;
 }
 function preview(){if(!bounded||!ready)return;setConfirm(false);setDraft(null);setSelected([]);setConfirmMileage(false);
  void state.run(async(call,live)=>{const r=verifiedPreview(await call('/preview',pin));
   if(live()){setDraft({preview:r,id:crypto.randomUUID()});state.setMessage(r.canSeal?'All observed visit-time and mileage evidence verified. Review before sealing.':'Incomplete evidence. No payroll handoff can be sealed.');}});
 }
 function approveMileage(){
  if(!draft||!ready||!confirmMileage||!selected.length||selected.length>12||draft.preview.oversized||draft.preview.unplaced!==0)return;
  const exact=draft.preview,claims=exact.rows.filter(r=>selected.includes(r.visitId)&&r.pendingReview?.canApprove).map(r=>({visitId:r.visitId,visitVersion:r.visitVersion,claimId:r.pendingReview!.id,claimDigest:r.pendingReview!.digest}));
  if(claims.length!==selected.length)return;
  setDraft(null);setSelected([]);setConfirmMileage(false);setConfirm(false);
  void state.run(async(call,live)=>{
   let r:Preview;
   try{r=verifiedPreview(await call('/approve-mileage',{...pin,reviewDigest:exact.reviewDigest,selected:claims,confirmed:true}));}
   catch{if(!live())return;r=verifiedPreview(await call('/preview',pin));}
   const checked=claims.every(c=>r.rows.some(x=>x.visitId===c.visitId&&x.visitVersion===c.visitVersion&&x.mileageClaimId===c.claimId&&x.state==='ready'&&uuid(x.approvalId)));
   if(live()){setDraft({preview:r,id:crypto.randomUUID()});state.setMessage(checked?'Selected exact mileage claims now have independent approved evidence. No wages or reimbursement paid.':'Selected outcome not confirmed. Review current evidence before another decision.');}
  });
 }
 function seal(){if(!draft?.preview.canSeal||!confirm||!ready)return;const exact=draft;setCommand(exact.id);setConfirm(false);setDraft(null);
  void state.run(async(call,live,show)=>{let r:Receipt;try{r=verify(await call('/seal',{...pin,commandId:exact.id,reviewDigest:exact.preview.reviewDigest,confirmed:true}),exact.id,exact.preview);}
   catch{if(!live())return;try{r=verify(await call('/receipt?commandId='+exact.id),exact.id,exact.preview);}catch{if(live())state.setMessage('Handoff outcome unconfirmed. Keep command ID and reopen before another write.');return;}}
   show(r);if(live())state.setMessage('Exact worker period sealed; no payroll or reimbursement payment.');});
 }
 function reopen(download=false){const current=state.value,id=download?current?.commandId:command;if(!uuid(id))return;setDraft(null);setConfirm(false);
  void state.run(async(call,live,show)=>{const r=verify(await call('/receipt?commandId='+id),id);
   if(download&&(!current||r.receiptId!==current.receiptId||r.reviewDigest!==current.reviewDigest||JSON.stringify(r.rows)!==JSON.stringify(current.rows)))throw Error('Exact frozen download differs.');
   show(r);if(!live())return;
   if(download){const header='worker_reference,service_date,visit_reference,visit_version,observed_milliseconds,approved_mileage_tenths,claim_reference,approval_reference';
    const csv=[header,...r.rows.map(x=>[r.workerId,x.date,x.visitId,x.visitVersion,x.observedMilliseconds,x.mileageTenths,x.mileageClaimId,x.approvalId].join(','))].join('\r\n')+'\r\n';
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download='pet-worker-evidence-'+from+'-to-'+through+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);state.setMessage('Frozen exact evidence CSV downloaded. No names, routes or wages.');
   }else state.setMessage('Historical worker period reopened; frozen source evidence, not current payroll approval.');
  });
 }
 if(!state.visible||!worker)return null;
 return <details style={box} aria-label="Worker time and mileage period handoff"><summary>Worker time + mileage evidence handoff</summary>
  <p>Choose one worker and 1–14 service dates above. Only server-recorded observed visit intervals and independently approved business travel are included. Missing or conflicting evidence blocks sealing; no shift time, wage rate, payment or inferred miles.</p>
  <button type="button" style={button} disabled={!ready||state.busy||!bounded} onClick={preview}>Review exact worker period</button>
  {state.message&&<p role="status">{state.message}</p>}
  {draft&&<section aria-label="Exact worker period plan" style={box}><p>Command ID <code>{draft.id}</code></p><p>Verified subset: {draft.preview.verifiedTime} observed ms; {(draft.preview.verifiedMileage/10).toFixed(1)} approved business miles. {draft.preview.unplaced} unplaced; {draft.preview.oversized?'source exceeds bounds':''}</p>
   {draft.preview.rows.map(r=><p key={r.visitId}>{r.date} | {r.state?.replaceAll('_',' ')} | {r.observedMilliseconds??'Unverified'} ms | {r.mileageTenths===null?'Mileage unknown':(r.mileageTenths/10).toFixed(1)+' mi'}<br/><code>{r.visitId}</code></p>)}
   {draft.preview.rows.some(r=>r.pendingReview)&&<section aria-label="Pending mileage review" style={box}><strong>Review pending business mileage</strong>
    <p>Review each actual attestation. Select only verified claims (up to 12). Conflicting or changed evidence blocks the entire selected action.</p>
    {draft.preview.rows.filter(r=>r.pendingReview).map(r=>{const c=r.pendingReview!;return <label key={r.visitId} style={box}><span>{r.date} | {(c.milesTenths/10).toFixed(1)} miles | {c.mode==='no_travel'?'Explicit no business travel':`Meter ${c.meterRef}: ${(Number(c.startTenths)/10).toFixed(1)} to ${(Number(c.endTenths)/10).toFixed(1)} miles`}</span><code>{r.visitId}</code>
      <span><input type="checkbox" checked={selected.includes(r.visitId)} disabled={!ready||!c.canApprove||draft.preview.oversized||draft.preview.unplaced!==0||selected.length>=12&&!selected.includes(r.visitId)} onChange={()=>{setSelected(old=>old.includes(r.visitId)?old.filter(v=>v!==r.visitId):[...old,r.visitId]);setConfirmMileage(false);}}/> Select this exact claim {c.canApprove?'':'(individual review required)'}</span></label>;})}
    <label><input type="checkbox" checked={confirmMileage} disabled={!selected.length} onChange={e=>setConfirmMileage(e.target.checked)}/> I independently verified each selected actual travel or no-travel attestation.</label>
    <button style={button} type="button" disabled={!ready||state.busy||!confirmMileage||!selected.length} onClick={approveMileage}>Approve selected mileage evidence</button></section>}
   <label><input type="checkbox" checked={confirm} disabled={!draft.preview.canSeal} onChange={e=>setConfirm(e.target.checked)}/> Confirm exact evidence for separate payroll review, not pay approval.</label>
   <button type="button" style={button} disabled={!ready||state.busy||!confirm||!draft.preview.canSeal} onClick={seal}>Seal clean worker evidence handoff</button></section>}
  <label>Worker period command ID<input style={field} value={command} disabled={state.busy} onChange={e=>setCommand(e.target.value)}/></label>
  <button type="button" style={button} disabled={state.busy||!uuid(command)} onClick={()=>reopen()}>Reopen worker period receipt</button>
  {state.value&&<section style={box} aria-label="Frozen worker period handoff"><strong>{state.value.rows.length} verified visits</strong><p>Exact observed {state.value.totalMilliseconds} ms | Approved business miles {(state.value.totalMileageTenths/10).toFixed(1)} | Receipt <code>{state.value.receiptId}</code></p>
   <button type="button" style={button} disabled={state.busy} onClick={()=>reopen(true)}>Download exact time and mileage CSV</button></section>}
 </details>;
}
