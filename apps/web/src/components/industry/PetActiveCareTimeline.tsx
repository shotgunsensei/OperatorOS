'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/active-care-timeline';
const milestones={activity_started:'Planned activity started',activity_paused:'Planned activity paused',activity_resumed:'Planned activity resumed',activity_finished:'Planned activity finished',activity_ended_early:'Planned activity ended early / could not begin',water_offered:'Water offered',rest_break_provided:'Rest break provided',training_trial_met:'Observed trial met chosen goal criterion',training_trial_not_met:'Observed trial did not meet chosen goal criterion'} as const;
type Milestone=keyof typeof milestones;
const states={not_started:'No activity start recorded',in_progress:'Activity started',paused:'Activity paused',finished:'Activity finished',ended_early:'Activity ended early'} as const;
const reasons={pet_needed_rest:'Pet needed rest',environment_unsuitable:'Environment unsuitable',operational_limit:'Operational limitation',worker_safety:'Worker safety'} as const;type StopReason=keyof typeof reasons;
const trial=(m:string)=>m==='training_trial_met'||m==='training_trial_not_met';
type Goal={goalId:string;goalVersion:number;label:string};
type View={tenantId:string;visitId:string;visitVersion:number;visitStatus:string;activityState:keyof typeof states;events:{id:string;commandId:string;milestone:Milestone;recordedAt:string;stopReason?:StopReason;goal?:Goal}[];available:Milestone[];training?:{goal:Goal|null;attempts:number;successes:number;goals:Goal[]}|null};
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const validGoal=(g:Goal)=>!!g&&uuid(g.goalId)&&Number.isInteger(g.goalVersion)&&g.goalVersion>0&&typeof g.label==='string'&&!!g.label.trim()&&g.label.length<=100;
export function PetActiveCareTimeline({tenantId,visitId,version,status,ready,allowCompletion=false,onOpenCompletion}:{tenantId:string;visitId:string;version:number;status:string;ready:boolean;allowCompletion?:boolean;onOpenCompletion?:()=>void}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[choice,setChoice]=useState<Milestone|''>(''),[goalId,setGoalId]=useState(''),[reason,setReason]=useState<StopReason|''>(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,visitId,version,status,ready,allowCompletion]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setChoice('');setGoalId('');setReason('');setConfirmed(false);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(write=false,continueToCompletion=false){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||write&&(!confirmed||!choice||!view?.available.includes(choice))||continueToCompletion&&(!write||!['activity_finished','activity_ended_early'].includes(choice)||!allowCompletion||!onOpenCompletion))return;
  const goal=trial(choice)?view?.training?.goals.find(g=>g.goalId===goalId):undefined;if(write&&(trial(choice)&&!goal||choice==='activity_ended_early'&&!reason))return;
  const key={visitId,visitVersion:version},body=write?{...key,commandId:crypto.randomUUID(),previousId:view!.events.at(-1)?.id??null,milestone:choice,...(choice==='activity_ended_early'?{stopReason:reason}:{}),...(goal?{goal:{goalId:goal.goalId,goalVersion:goal.goalVersion}}:{}),confirmed:true}:undefined;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&latest.current===scope&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setView(null);setChoice('');setGoalId('');setReason('');setConfirmed(false);setMessage('');
  async function call(command?:object){if(!live())throw Error();const r=await fetch(endpoint+(command?'':'?'+new URLSearchParams({visitId,visitVersion:String(version)})),{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify(command)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;}
  try{if(body)try{await call(body);}catch{/* Read exact command, never automatically repeat. */}
   const v=await call();if(v.tenantId!==tenantId||v.visitId!==visitId||v.visitVersion!==version||v.visitStatus!==status||!Object.hasOwn(states,v.activityState)||!Array.isArray(v.events)||v.events.length>32||!Array.isArray(v.available)||new Set(v.available).size!==v.available.length||v.available.some(x=>!Object.hasOwn(milestones,x))||status==='completed'&&v.available.length||
    new Set(v.events.map(x=>x.commandId)).size!==v.events.length||new Set(v.events.map(x=>x.id)).size!==v.events.length||v.events.some((x,i)=>!uuid(x.id)||!uuid(x.commandId)||!Object.hasOwn(milestones,x.milestone)||!Number.isFinite(Date.parse(x.recordedAt))||i>0&&x.recordedAt<v.events[i-1].recordedAt||trial(x.milestone)!==!!x.goal||x.goal&&!validGoal(x.goal)||(x.milestone==='activity_ended_early')!==!!x.stopReason||x.stopReason&&!Object.hasOwn(reasons,x.stopReason)))throw Error();
   if(v.training){const observed=v.events.filter(e=>trial(e.milestone));if(!Array.isArray(v.training.goals)||v.training.goals.length>50||v.training.goals.some(g=>!validGoal(g))||v.training.attempts!==observed.length||v.training.successes!==observed.filter(e=>e.milestone==='training_trial_met').length||observed.length>0&&(!v.training.goal||!validGoal(v.training.goal)||observed.some(e=>e.goal?.goalId!==v.training?.goal?.goalId||e.goal?.goalVersion!==v.training?.goal?.goalVersion||e.goal?.label!==v.training?.goal?.label)))throw Error();}else if(v.events.some(e=>trial(e.milestone))||v.available.some(trial))throw Error();
   if(live()){setView(v);if(body){
    const recorded=v.events.some(x=>x.commandId===body.commandId&&x.milestone===body.milestone&&x.stopReason===body.stopReason&&x.goal?.goalId===body.goal?.goalId&&x.goal?.goalVersion===body.goal?.goalVersion);
    setMessage(recorded?'Exact care milestone recorded. Visit completion remains separate.':'Milestone not confirmed; reopen this visit before recording another.');
    // Open the native report only after reading the exact finish receipt. No
    // automatic visit completion, owner report, or credit transition.
    if(recorded&&continueToCompletion&&['finished','ended_early'].includes(v.activityState)&&allowCompletion)onOpenCompletion?.();
   }}
  }catch{if(live())setMessage('Current exact care timeline unavailable. Refresh the visit before retrying.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details aria-label="In-service care timeline" style={panel}><summary>In-service care timeline</summary><p>Record things actually observed during this checked-in visit. The server records the time and exact assigned account. The timeline is internal and is not a measured training, clinical or visit completion result.</p>
  <button type="button" style={button} disabled={!ready||busy} onClick={()=>void run()}>Review current care timeline</button>
  {view&&<><p>{states[view.activityState]} · {view.events.length} recorded milestones</p>
    {view.events.map(e=><div key={e.id} style={panel}><strong>{milestones[e.milestone]}{e.goal?' · '+e.goal.label:''}{e.stopReason?' · '+reasons[e.stopReason]:''}</strong><small>{new Date(e.recordedAt).toLocaleTimeString()} ({new Date(e.recordedAt).toLocaleDateString()})</small></div>)}
    {status==='arrived'&&['finished','ended_early'].includes(view.activityState)&&allowCompletion&&onOpenCompletion&&
     <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy} onClick={()=>{
      if(!user||!ready||busy||pending.current||latest.current!==scope||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible'||!captureIdentity(user)())return;
      onOpenCompletion();
     }}>Continue to actual visit completion</button>}
    {view.training&&<section aria-label="Observed training trial counter" style={panel}><strong>Observed training trials</strong><p>{view.training.goal?view.training.goal.label+': ':''}{view.training.successes} of {view.training.attempts} observed trials met the chosen goal. These are private working observations, not a completion measurement or achieved goal.</p>{view.training.goal&&view.training.goals.length===0&&status==='arrived'&&<p>The original working goal is no longer available for further trial entry.</p>}</section>}
    {view.available.length>0&&<><label>Actual care milestone<select style={{width:'100%',minHeight:44}} value={choice} onChange={e=>{setChoice(e.target.value as Milestone|'');setGoalId('');setReason('');setConfirmed(false);}}><option value="">Choose observed milestone</option>{view.available.map(x=><option key={x} value={x}>{milestones[x]}</option>)}</select></label>
    {choice==='activity_ended_early'&&<label>Actual operational reason<select style={{width:'100%',minHeight:44}} value={reason} onChange={e=>{setReason(e.target.value as StopReason|'');setConfirmed(false);}}><option value="">Choose reason</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
    {trial(choice)&&<label>Exact working goal<select value={goalId} style={{width:'100%',minHeight:44}} onChange={e=>{setGoalId(e.target.value);setConfirmed(false);}}><option value="">Choose the observed goal</option>{view.training?.goals.map(g=><option key={g.goalId} value={g.goalId}>{g.label}</option>)}</select></label>}
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I personally performed or observed this milestone on the exact visit.</label><button type="button" style={button} disabled={!ready||busy||!choice||!confirmed||trial(choice)&&!goalId||choice==='activity_ended_early'&&!reason} onClick={()=>void run(true)}>Record observed care milestone</button>
    {choice==='activity_ended_early'&&<p>Record that planned activity stopped, without claiming the visit finished or a clinical result. Final care observations, handback and private follow-up remain separate. If you choose an owner report, use Ended early.</p>}
    {choice==='activity_ended_early'&&allowCompletion&&onOpenCompletion&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!confirmed||!reason} onClick={()=>void run(true,true)}>Record early stop and open completion</button>}
    {choice==='activity_finished'&&allowCompletion&&onOpenCompletion&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!confirmed} onClick={()=>void run(true,true)}>Record activity finish and open completion</button>}</>}
  </>}{message&&<p role="status">{message}</p>}</details>;
}
