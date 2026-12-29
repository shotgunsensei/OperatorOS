'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
import {currentPetHomework} from './PetHomeworkLibrary';
const endpoint='/api/modules/pet-service-manager/industry-operations/training-followup';
const box={...cardStyle,padding:'clamp(10px,3vw,16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const;
const field={width:'100%',maxWidth:'100%',minHeight:44,boxSizing:'border-box'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const actions={baseline_measurement:'Plan baseline measurement (no prior recorded evidence)',repeat_goal:'Repeat measured goal',refine_practice:'Refine using approved practice',prepare_achievement_review:'Prepare achievement review'} as const;
type Action=keyof typeof actions;
const returnReasons={practice_material_unavailable:'Practice material unavailable',goal_needs_clarification:'Goal needs clarification',assignment_needs_review:'Assignment needs review'} as const;
type ReturnReason=keyof typeof returnReasons;
type Selection={visitId:string;visitVersion:number;goalId:string;goalVersion:number;action:Action;homeworkId:string|null;homeworkVersion:number|null};
type Content={visitId:string;visitVersion:number;visitDate:string;petId:string;petName:string;goalId:string;goalVersion:number;goalLabel:string;target:number;minimum:number;action:Action;
 homework:{id:string;version:number;edition:number;label:string;instructions:string;video:string}|null;measurements:{id:string;version:number;date:string;successes:number;attempts:number}[];excluded:number;successes:number;attempts:number};
type Preview={tenantId:string;content:Content;sourceDigest:string;reviewDigest:string;revision:number;priorResponse?:ReturnReason|null};
type Current={tenantId:string;content:Content;planId:string;requestId:string;reviewDigest:string;revision:number;recordedAt:string;acknowledgedAt:string|null;returned?:{at:string;reason:ReturnReason}|null;canAcknowledge:boolean};
function checkedContent(c:Content,visit:IndustryRecord,source?:Selection){
 if(!c||c.visitId!==visit.id||c.visitVersion!==visit.version||c.petId!==visit.data.petId||c.visitDate!==visit.data.date||!uuid(c.goalId)||
  !Object.hasOwn(actions,c.action)||!Array.isArray(c.measurements)||c.measurements.length>100||(c.action==='baseline_measurement'?c.measurements.length!==0||c.excluded!==0:!c.measurements.length)||
  c.measurements.some(m=>!uuid(m.id)||!Number.isInteger(m.version)||!Number.isInteger(m.successes)||!Number.isInteger(m.attempts)||m.successes<0||m.attempts<1||m.successes>m.attempts)||
  c.successes!==c.measurements.reduce((n,m)=>n+m.successes,0)||c.attempts!==c.measurements.reduce((n,m)=>n+m.attempts,0)||
  source&&(source.goalId!==c.goalId||source.goalVersion!==c.goalVersion||source.action!==c.action||source.homeworkId!==(c.homework?.id??null)||source.homeworkVersion!==(c.homework?.version??null)))throw Error('Training plan did not match exact current selection.');
 return c;
}
function Plan({content:c}:{content:Content}){
 return <section style={box} aria-label="Reviewed training follow-up details">
  <strong>{c.petName} — {c.goalLabel}</strong><p>Next visit: {c.visitDate} | {actions[c.action]}</p>
  {c.action==='baseline_measurement'?<p>No prior completed measurement is recorded for this working goal. The assigned worker will record actual observed attempts and successes at visit completion. Target {c.target}% with at least {c.minimum} attempts.</p>:<p>{c.successes}/{c.attempts} observed successes across {c.measurements.length} completed training visits; target {c.target}% with at least {c.minimum} attempts in one visit. {c.excluded} unverified measurements excluded.</p>}
  <ul>{c.measurements.map(m=><li key={m.id}>{m.date}: {m.successes}/{m.attempts}</li>)}</ul>
  {c.homework&&<article style={box}><strong>{c.homework.label} — approved edition {c.homework.edition}</strong><p style={{whiteSpace:'pre-wrap'}}>{c.homework.instructions}</p>{c.homework.video&&<p>{c.homework.video}</p>}</article>}
  <p>Internal training follow-up only. No attendance, achievement, credits, owner disclosure, or visit status is recorded by this plan.</p>
 </section>;
}
export function PetTrainingFollowup({tenantId,visit,records,manager,ready}:{tenantId:string;visit:IndustryRecord;records:IndustryRecord[];manager:boolean;ready:boolean}){
 const {user,loading,captureIdentity}=useAuth(),[goal,setGoal]=useState(''),[practice,setPractice]=useState(''),[action,setAction]=useState<Action>('repeat_goal');
 const [draft,setDraft]=useState<{source:Selection;preview:Preview;id:string}|null>(null),[current,setCurrent]=useState<Current|null>(null),[history,setHistory]=useState<Content|null>(null),
  [reason,setReason]=useState<ReturnReason|''>(''),[command,setCommand]=useState(''),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,visit.id,visit.version,manager]),latest=useRef(scope);latest.current=scope;
 const visible=!!user&&!loading&&getActiveTenantId()===tenantId;
 const goals=records.filter(r=>r.tenantId===tenantId&&r.kind==='training_goal'&&r.status==='working'&&r.data.petId===visit.data.petId);
 const practices=currentPetHomework(records.filter(r=>r.tenantId===tenantId)).filter(r=>r.status==='approved');
 const clearDraft=()=>{setDraft(null);setConfirm(false);setMessage('');};
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setDraft(null);setCurrent(null);setHistory(null);setCommand('');setReason('');setConfirm(false);setMessage('');setGoal('');setPractice('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{active.current?.abort();active.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 async function run(fn:(call:(path:string,body?:object)=>Promise<unknown>,live:()=>boolean)=>Promise<void>){
  if(!visible||!user||active.current||!navigator.onLine)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=ctl;setBusy(true);setMessage('');
  const call=async(path:string,body?:object)=>{if(!live())throw Error('Current organization changed.');const r=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error('No exact current plan confirmed. Review or reopen before retrying.');return r.json() as Promise<unknown>;};
  try{await fn(call,live);}catch(e){if(live())setMessage(e instanceof Error?e.message:'Training follow-up unavailable.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 const query='?'+new URLSearchParams({visitId:visit.id,visitVersion:String(visit.version)});
 function verifiedCurrent(raw:unknown){const r=raw as Current;if(!r||r.tenantId!==tenantId||!uuid(r.planId)||!uuid(r.requestId)||!hex(r.reviewDigest)||typeof r.canAcknowledge!=='boolean'||r.acknowledgedAt!==null&&!Number.isFinite(Date.parse(r.acknowledgedAt))||r.canAcknowledge&&r.acknowledgedAt!==null||r.returned&&(!Object.hasOwn(returnReasons,r.returned.reason)||!Number.isFinite(Date.parse(r.returned.at))||r.canAcknowledge||r.acknowledgedAt!==null))throw Error('Current approval receipt could not be verified.');checkedContent(r.content,visit);return r;}
 function review(){
  const g=goals.find(r=>r.id+':'+r.version===goal),h=practices.find(r=>r.id+':'+r.version===practice);
  if(!manager||!ready||!g||practice&&!h||action==='refine_practice'&&!h)return;
  const source={visitId:visit.id,visitVersion:visit.version,goalId:g.id,goalVersion:g.version,action,homeworkId:h?.id??null,homeworkVersion:h?.version??null};clearDraft();setHistory(null);setCurrent(null);
  void run(async(call,live)=>{const p=await call('/preview',source) as Preview;if(p.tenantId!==tenantId||!hex(p.reviewDigest)||!hex(p.sourceDigest))throw Error('Exact review unavailable.');checkedContent(p.content,visit,source);if(live()){setDraft({source,preview:p,id:crypto.randomUUID()});setMessage('Review current progress and next training visit before approval.');}});
 }
 function record(){
  if(!draft||!confirm||!ready)return;const exact=draft;setCommand(exact.id);setDraft(null);setConfirm(false);
  void run(async(call,live)=>{const check=(x:unknown)=>{const r=x as {tenantId:string;state:string;planId:string;requestId:string;reviewDigest:string};if(r.tenantId!==tenantId||r.state!=='recorded'||!uuid(r.planId)||r.requestId!==exact.id||r.reviewDigest!==exact.preview.reviewDigest)throw Error('Exact approval not confirmed.');return r;};
   let result;try{result=check(await call('/record',{...exact.source,requestId:exact.id,reviewDigest:exact.preview.reviewDigest,confirmed:true}));}catch{if(!live())return;try{result=check(await call('/receipt?requestId='+exact.id));}catch{if(live())setMessage('Approval unconfirmed. Keep command ID; reopen before another write.');return;}}
   try{const r=verifiedCurrent(await call(query));if(r.planId!==result.planId||r.reviewDigest!==result.reviewDigest)throw Error('Plan changed.');if(live()){setCurrent(r);setMessage('Exact next-session plan approved. Assigned worker acknowledgement is separate.');}}catch{if(live())setMessage('Approval receipt recorded; current assignment changed. Reopen historical receipt or review again.');}
  });
 }
 function open(){setCurrent(null);setDraft(null);setHistory(null);setConfirm(false);void run(async(call,live)=>{const raw=await call(query) as {tenantId:string;state?:string};if(raw.tenantId===tenantId&&raw.state==='none'){if(live())setMessage('No approved next-session plan for this visit.');return;}const r=verifiedCurrent(raw);if(live())setCurrent(r);});}
 function acknowledge(){if(!current?.canAcknowledge||!ready)return;const exact=current;setCurrent(null);
  void run(async(call,live)=>{const check=(raw:unknown)=>{const r=verifiedCurrent(raw);if(r.planId!==exact.planId||r.reviewDigest!==exact.reviewDigest||!r.acknowledgedAt||r.canAcknowledge)throw Error('Acknowledgement unconfirmed.');return r;};
   let r;try{r=check(await call('/acknowledge',{visitId:visit.id,visitVersion:visit.version,planId:exact.planId,reviewDigest:exact.reviewDigest,confirmed:true}));}catch{if(!live())return;r=check(await call(query));}if(live()){setCurrent(r);setMessage('Exact assigned-worker acknowledgement recorded.');}});
 }
  function returnPlan(){if(!current?.canAcknowledge||!ready||!reason)return;const exact=current,selected=reason;setCurrent(null);setReason('');
  void run(async(call,live)=>{const check=(raw:unknown)=>{const r=verifiedCurrent(raw);if(r.planId!==exact.planId||r.reviewDigest!==exact.reviewDigest||r.returned?.reason!==selected||r.canAcknowledge)throw Error('Return unconfirmed.');return r;};
   let r;try{r=check(await call('/return',{visitId:visit.id,visitVersion:visit.version,planId:exact.planId,reviewDigest:exact.reviewDigest,reason:selected,confirmed:true}));}catch{if(!live())return;r=check(await call(query));}if(live()){setCurrent(r);setMessage('Exact training plan returned for manager revision.');}});
 }
 if(!visible)return null;
 return <details aria-label="Training follow-up plan" style={box}><summary>Training follow-up plan and assigned worker acknowledgement</summary>
  <button type="button" style={button} disabled={!ready||busy} onClick={open}>Open current approved plan</button>
  {manager&&<><label>Current working goal<select style={field} value={goal} disabled={busy} onChange={e=>{setGoal(e.target.value);clearDraft();}}><option value="">Choose current goal</option>{goals.map(g=><option key={g.id} value={g.id+':'+g.version}>{String(g.data.goalLabel)}</option>)}</select></label>
   <label>Next session focus<select style={field} value={action} disabled={busy} onChange={e=>{setAction(e.target.value as Action);clearDraft();}}>{Object.entries(actions).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Current approved practice (optional)<select style={field} value={practice} disabled={busy} onChange={e=>{setPractice(e.target.value);clearDraft();}}><option value="">No practice revision</option>{practices.map(h=><option key={h.id} value={h.id+':'+h.version}>{String(h.data.label)} — edition {h.data.revision}</option>)}</select></label>
   <button type="button" style={button} disabled={!ready||busy||!goal||action==='refine_practice'&&!practice} onClick={review}>Review measured progress and next visit</button>
   {draft&&<><p>Approval command ID: <code>{draft.id}</code> | Proposed revision {draft.preview.revision}</p><Plan content={draft.preview.content}/>{draft.preview.priorResponse&&<p>Assigned worker returned previous plan: {returnReasons[draft.preview.priorResponse]}</p>}<label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Approve this exact internal training follow-up.</label><button type="button" style={button} disabled={!ready||busy||!confirm} onClick={record}>Approve next-session plan</button></>}
   <label>Approval command ID<input style={field} value={command} disabled={busy} onChange={e=>{setCommand(e.target.value);setHistory(null);}}/></label>
   <button type="button" style={button} disabled={busy||!uuid(command)} onClick={()=>{setDraft(null);setCurrent(null);setHistory(null);void run(async(call,live)=>{const r=await call('/receipt?requestId='+command) as {tenantId:string;requestId:string;content:Content};if(r.tenantId!==tenantId||r.requestId!==command)throw Error('Historical receipt unavailable.');if(live()){setHistory(r.content);setMessage('Historical approval reopened; not current staff authority.');}});}}>Reopen approval receipt</button></>}
  {message&&<p role="status">{message}</p>}
  {history&&<Plan content={history}/>}
  {current&&<><p>Current revision {current.revision} | {current.returned?'Returned for revision: '+returnReasons[current.returned.reason]:current.acknowledgedAt?'Acknowledged '+current.acknowledgedAt:'Awaiting assigned worker acknowledgement'}</p><Plan content={current.content}/>
   {current.canAcknowledge&&<><button type="button" disabled={!ready||busy} style={button} onClick={acknowledge}>I reviewed this exact training plan</button><label>Reason for returning training plan<select style={field} value={reason} disabled={busy} onChange={e=>setReason(e.target.value as ReturnReason|'')}><option value="">Choose reason</option>{Object.entries(returnReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><button type="button" disabled={!ready||busy||!reason} style={button} onClick={returnPlan}>Return exact training plan for revision</button></>}</>}
 </details>;
}
