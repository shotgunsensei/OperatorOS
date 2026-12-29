'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/training-followup/outcome';
const panel={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const outcomes={measured_planned_goal:'Recorded the planned goal measurement',adapted_session:'Adapted the session; planned goal not measured',not_performed:'Planned goal was not performed'} as const;
const decisions={record_reviewed:'Evidence reviewed; retain result',followup_required:'Follow-up session review required'} as const;
const reasons={clarify_observation:'Clarify the recorded result',correct_nonmeasurement_disposition:'Correct the non-measured session disposition',practice_adjustment_needed:'Identify practice adjustment needed'} as const;
const nextActions={repeat_same_goal:'Repeat the same goal',adapt_practice:'Adapt approved practice',manager_observation_needed:'Manager observation needed'} as const;
type Outcome=keyof typeof outcomes;type Decision=keyof typeof decisions;type Reason=keyof typeof reasons;type NextAction=keyof typeof nextActions;
type View={tenantId:string;state:'awaiting_worker'|'awaiting_manager'|'reviewed';visitId:string;visitVersion:number;date:string;planId:string;sourceDigest:string;goalLabel:string;target:number;minimum:number;planAction:string;
 previousSuccesses:number;previousAttempts:number;measurement:{successes:number;attempts:number}|null;result:{id:string;outcome:Outcome;recordedAt:string}|null;review:{id:string;decision:Decision;recordedAt:string}|null;canRecord:boolean;canReview:boolean;
 correction:{id:string;correctedOutcome:Outcome;reason:Reason;nextAction:NextAction;recordedAt:string}|null;
 finalReview:{id:string;decision:Decision;recordedAt:string}|null;canCorrect:boolean;canRereview:boolean};
const uuid=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const instant=(s:unknown)=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const bounded=(n:unknown,min:number,max:number)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;
export function PetTrainingOutcome({tenantId,visitId,visitVersion,date,ready}:{tenantId:string;visitId:string;visitVersion:number;date:string;ready:boolean}){
 const {user,loading,captureIdentity}=useAuth(),scope=JSON.stringify([tenantId,user?.id,visitId,visitVersion]),latest=useRef(scope);latest.current=scope;
 const active=useRef<AbortController|null>(null),[saved,setSaved]=useState<{v:View;valid:()=>boolean;expires:number}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [choice,setChoice]=useState<Outcome|' '>(' '),[decision,setDecision]=useState<Decision|' '>(' '),[confirm,setConfirm]=useState(false);
 const [reason,setReason]=useState<Reason|' '>(' '),[nextAction,setNextAction]=useState<NextAction|' '>(' ');
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const current=visible&&saved?.valid()&&saved.expires>Date.now()?saved.v:null;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setSaved(null);setMessage('');setChoice(' ');setDecision(' ');setReason(' ');setNextAction(' ');setConfirm(false);};
  clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const timer=window.setInterval(()=>setSaved(old=>old&&old.expires>Date.now()?old:null),1000);
  return()=>{active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const key={visitId,visitVersion},query='?'+new URLSearchParams({visitId,visitVersion:String(visitVersion)});
 function verify(raw:unknown){
  const v=raw as View;
  if(!v||v.tenantId!==tenantId||v.visitId!==visitId||v.visitVersion!==visitVersion||v.date!==date||!uuid(v.planId)||!(/^[a-f0-9]{64}$/.test(v.sourceDigest))||
   !['awaiting_worker','awaiting_manager','reviewed'].includes(v.state)||typeof v.goalLabel!=='string'||!v.goalLabel.trim()||v.goalLabel.length>100||!bounded(v.target,1,100)||!bounded(v.minimum,1,100)||
   !['baseline_measurement','repeat_goal','refine_practice','prepare_achievement_review'].includes(v.planAction)||(v.planAction==='baseline_measurement'?v.previousAttempts!==0:!bounded(v.previousAttempts,1,10000))||!bounded(v.previousSuccesses,0,v.previousAttempts)||
   (v.measurement!==null&&(!bounded(v.measurement.attempts,1,100)||!bounded(v.measurement.successes,0,v.measurement.attempts)))||
   typeof v.canRecord!=='boolean'||typeof v.canReview!=='boolean'||(v.canRecord&&v.state!=='awaiting_worker')||(v.canReview&&v.state!=='awaiting_manager')||
   (v.state==='awaiting_worker'?v.result!==null:!v.result||!uuid(v.result.id)||!Object.hasOwn(outcomes,v.result.outcome)||!instant(v.result.recordedAt)||(v.result.outcome==='measured_planned_goal')!==!!v.measurement)||
   (v.state==='reviewed'?(!v.review||!uuid(v.review.id)||!Object.hasOwn(decisions,v.review.decision)||!instant(v.review.recordedAt)):v.review!==null)||
   typeof v.canCorrect!=='boolean'||typeof v.canRereview!=='boolean'||
   (v.canCorrect&&(v.review?.decision!=='followup_required'||v.correction!==null))||(v.canRereview&&(!v.correction||v.finalReview!==null))||
   (v.correction!==null&&(!v.correction||!v.result||v.review?.decision!=='followup_required'||!uuid(v.correction.id)||!Object.hasOwn(outcomes,v.correction.correctedOutcome)||!Object.hasOwn(reasons,v.correction.reason)||
    !Object.hasOwn(nextActions,v.correction.nextAction)||!instant(v.correction.recordedAt)||(v.correction.correctedOutcome==='measured_planned_goal')!==!!v.measurement||
    (v.correction.reason==='correct_nonmeasurement_disposition')!==(v.correction.correctedOutcome!==v.result.outcome)))||
   (v.finalReview!==null&&(!v.finalReview||!v.correction||!uuid(v.finalReview.id)||!Object.hasOwn(decisions,v.finalReview.decision)||!instant(v.finalReview.recordedAt))))throw Error('Training result does not match this exact completed visit.');
  return v;
 }
 async function run(body?:object,expectation?:{planId:string;sourceDigest:string;outcome?:Outcome;decision?:Decision;correction?:{correctedOutcome:Outcome;reason:Reason;nextAction:NextAction};finalDecision?:Decision}){
  if(!visible||!user||!ready||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),valid=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setSaved(null);setMessage('');setConfirm(false);setChoice(' ');setDecision(' ');setReason(' ');setNextAction(' ');
  const call=async(data?:object)=>{if(!valid())throw Error('Account changed.');const r=await fetch(endpoint+(data?'':query),{method:data?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,
   headers:{'X-Tenant-Id':tenantId,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});const raw=await r.json() as {error?:unknown;state?:string;tenantId?:string};
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!valid())throw Error(typeof raw.error==='string'&&raw.error.length<=300?raw.error:'Result unavailable. Reopen before retrying.');return raw;};
  try{
   if(body){try{await call(body);}catch{/* Read exact stored result only; never automatic retry. */}}
   const raw=await call();
   if(raw.tenantId===tenantId&&raw.state==='no_plan'&&!body){if(valid())setMessage('No acknowledged training plan to reconcile for this completed visit.');return;}
   const v=verify(raw);
   if(expectation&&(v.planId!==expectation.planId||v.sourceDigest!==expectation.sourceDigest||
     expectation.outcome&&v.result?.outcome!==expectation.outcome||expectation.decision&&v.review?.decision!==expectation.decision||
     expectation.correction&&(!v.correction||v.correction.correctedOutcome!==expectation.correction.correctedOutcome||v.correction.reason!==expectation.correction.reason||v.correction.nextAction!==expectation.correction.nextAction)||
     expectation.finalDecision&&v.finalReview?.decision!==expectation.finalDecision))throw Error('Exact result was not confirmed. Reopen the current record.');
   if(valid()){setSaved({v,valid,expires:Date.now()+60000});if(body)setMessage(expectation?.finalDecision?'Independent correction review recorded; original evidence kept.':expectation?.correction?'Worker correction recorded; independent re-review required.':expectation?.decision?'Independent review recorded; no goal achievement or owner release implied.':'Completed plan result recorded; independent manager review required.');}
  }catch(e){if(valid())setMessage(e instanceof Error?e.message:'Result unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 if(!visible)return null;
 function record(){const v=current;if(!v||!v.canRecord||!confirm)return;const outcome=v.measurement?'measured_planned_goal':choice;if(outcome===' '||!Object.hasOwn(outcomes,outcome))return;
  void run({...key,action:'record',planId:v.planId,sourceDigest:v.sourceDigest,outcome,confirmed:true},{planId:v.planId,sourceDigest:v.sourceDigest,outcome});}
 function review(){const v=current;if(!v||!v.canReview||!confirm||!v.result||decision===' ')return;
  void run({...key,action:'review',planId:v.planId,resultId:v.result.id,sourceDigest:v.sourceDigest,decision,confirmed:true},{planId:v.planId,sourceDigest:v.sourceDigest,decision});}
 function correct(){
  const v=current;if(!v||!v.canCorrect||!v.result||!v.review||!confirm||reason===' '||nextAction===' ')return;
  const correctedOutcome=v.measurement?'measured_planned_goal':choice;
  if(correctedOutcome===' '||(reason==='correct_nonmeasurement_disposition')!==(correctedOutcome!==v.result.outcome))return;
  const correction={correctedOutcome,reason,nextAction};
  void run({...key,action:'correct',planId:v.planId,resultId:v.result.id,reviewId:v.review.id,sourceDigest:v.sourceDigest,...correction,confirmed:true},{planId:v.planId,sourceDigest:v.sourceDigest,correction});
 }
 function rereview(){
  const v=current;if(!v||!v.canRereview||!v.result||!v.review||!v.correction||!confirm||decision===' ')return;
  void run({...key,action:'rereview',planId:v.planId,resultId:v.result.id,reviewId:v.review.id,correctionId:v.correction.id,sourceDigest:v.sourceDigest,decision,confirmed:true},{planId:v.planId,sourceDigest:v.sourceDigest,finalDecision:decision});
 }
 return <details aria-label="Completed training plan outcome" style={panel}><summary>Completed training plan outcome</summary>
  <p>Compare an acknowledged internal training plan with this exact completed visit. This does not change the visit, issue credits, mark the goal achieved or share anything with the household.</p>
  <button type="button" style={button} disabled={!ready||busy} onClick={()=>void run()}>Review planned versus observed training</button>
  {current&&<><strong>{current.goalLabel}</strong><p>{current.planAction==='baseline_measurement'?'Baseline plan: no previous completed measurement was recorded at plan review.':`Prior recorded measurements: ${current.previousSuccesses}/${current.previousAttempts}.`} Goal target {current.target}% with {current.minimum} minimum trials.</p>
   <p>{current.measurement?'Exact matching native measurement: '+current.measurement.successes+'/'+current.measurement.attempts:'No matching native planned-goal measurement. No count is inferred.'}</p>
   {current.result&&<p>Worker outcome: {outcomes[current.result.outcome]}</p>}{current.review&&<p>Manager decision: {decisions[current.review.decision]}</p>}
   {current.canRecord&&<>{!current.measurement&&<label>Actual session disposition<select style={field} value={choice} onChange={e=>{setChoice(e.target.value as Outcome|' ');setConfirm(false);}}><option value=" ">Choose actual disposition</option><option value="adapted_session">{outcomes.adapted_session}</option><option value="not_performed">{outcomes.not_performed}</option></select></label>}
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm the actual completed-session outcome for this plan.</label><button type="button" style={button} disabled={!ready||busy||!confirm||(!current.measurement&&choice===' ')} onClick={record}>Record completed plan outcome</button></>}
   {current.canReview&&<><label>Independent review decision<select style={field} value={decision} onChange={e=>{setDecision(e.target.value as Decision|' ');setConfirm(false);}}><option value=" ">Choose review decision</option><option value="record_reviewed">{decisions.record_reviewed}</option><option value="followup_required">{decisions.followup_required}</option></select></label>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I independently reviewed the exact recorded result.</label><button type="button" style={button} disabled={!ready||busy||!confirm||decision===' '} onClick={review}>Save independent training review</button></>}
   {current.review?.decision==='followup_required'&&!current.correction&&<p>Returned for worker clarification. The original result is retained.</p>}
   {current.correction&&<section style={panel} aria-label="Worker training correction"><strong>Worker correction and next coaching action</strong>
    <p>{outcomes[current.correction.correctedOutcome]} | {reasons[current.correction.reason]} | {nextActions[current.correction.nextAction]}</p>{current.finalReview&&<p>Independent correction review: {decisions[current.finalReview.decision]}</p>}</section>}
   {current.canCorrect&&<section style={panel} aria-label="Correct returned training result"><p>Record one explicit correction or clarification. Native measured attempts and successes cannot be changed here.</p>
    {!current.measurement&&<label>Corrected actual session disposition<select style={field} value={choice} onChange={e=>{setChoice(e.target.value as Outcome|' ');setReason(' ');setConfirm(false);}}><option value=" ">Choose actual disposition</option><option value="adapted_session">{outcomes.adapted_session}</option><option value="not_performed">{outcomes.not_performed}</option></select></label>}
    <label>Reason for clarification or correction<select style={field} value={reason} onChange={e=>{setReason(e.target.value as Reason|' ');setConfirm(false);}}><option value=" ">Choose recorded reason</option>
     {current.measurement||choice===current.result?.outcome?<><option value="clarify_observation">{reasons.clarify_observation}</option><option value="practice_adjustment_needed">{reasons.practice_adjustment_needed}</option></>:choice!==' '&&<option value="correct_nonmeasurement_disposition">{reasons.correct_nonmeasurement_disposition}</option>}</select></label>
    <label>Recommended next coaching action<select style={field} value={nextAction} onChange={e=>{setNextAction(e.target.value as NextAction|' ');setConfirm(false);}}><option value=" ">Choose next action</option>{Object.entries(nextActions).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I confirm the correction or clarification, preserving the original measurement.</label>
    <button type="button" style={button} disabled={!ready||busy||!confirm||reason===' '||nextAction===' '||(!current.measurement&&choice===' ')} onClick={correct}>Submit exact training correction</button></section>}
   {current.canRereview&&<section style={panel} aria-label="Independent training correction review"><label>Correction review decision<select style={field} value={decision} onChange={e=>{setDecision(e.target.value as Decision|' ');setConfirm(false);}}><option value=" ">Choose review decision</option><option value="record_reviewed">{decisions.record_reviewed}</option><option value="followup_required">{decisions.followup_required}</option></select></label>
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I independently reviewed the exact correction and coaching recommendation.</label>
    <button type="button" style={button} disabled={!ready||busy||!confirm||decision===' '} onClick={rereview}>Save independent correction review</button></section>}
  </>}
  {message&&<p role="status">{message}</p>}
 </details>;
}
