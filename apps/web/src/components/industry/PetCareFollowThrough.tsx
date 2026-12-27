'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/completed-care-handoff/follow-through';
type Outcome='performed'|'unable'|'not_required';
type Observation='water'|'condition'|'water_and_condition';
type Pin={visitId:string;expectedVersion:number;handoffId:string};
type Attempt={id:string;previousAttemptId:string|null;water:Outcome;condition:Outcome;recordedAt:string;commandId:string|null;mine:boolean};
type Close={id:string;attemptId:string;recordedAt:string;commandId:string|null;mine:boolean};
type View={tenantId:string;visitId:string;visitVersion:number;handoffId:string;date:string;observation:Observation;acknowledgedAt:string;
 state:'awaiting_followthrough'|'unable_open'|'awaiting_manager'|'closed';attempts:Attempt[];closure:Close|null;canRecord:boolean;canClose:boolean};
type Command=Pin&{commandId:string;confirmed:true}&({action:'record';previousAttemptId:string|null;water:Outcome;condition:Outcome}|{action:'close';attemptId:string});
const states={awaiting_followthrough:'Assigned worker follow-through is still open',unable_open:'Follow-through remains open: worker was unable to complete an item',
 awaiting_manager:'Worker recorded checks/actions; awaiting independent manager closure',closed:'Internal staff follow-through task closed'};
const names={performed:'Follow-up check/action performed',unable:'Unable to complete follow-up',not_required:'Not applicable'};
const button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const stamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const complete=(a:Attempt)=>a.water!=='unable'&&a.condition!=='unable';
const params=(v:Record<string,string|number>)=>'?'+new URLSearchParams(Object.entries(v).map(([k,x])=>[k,String(x)]));
function exact(v:unknown,tenantId:string,p:Pin,date:string,observation:Observation,acknowledgedAt:string):View{
 const x=v as View;
 if(!x||x.tenantId!==tenantId||x.visitId!==p.visitId||x.visitVersion!==p.expectedVersion||x.handoffId!==p.handoffId||x.date!==date||
  x.observation!==observation||x.acknowledgedAt!==acknowledgedAt||!Object.hasOwn(states,x.state)||!Array.isArray(x.attempts)||
  x.attempts.length>12||typeof x.canRecord!=='boolean'||typeof x.canClose!=='boolean')throw Error();
 const ids=new Set<string>();let last:Attempt|undefined;
 for(const a of x.attempts){
  if(!uuid(a.id)||ids.has(a.id)||a.previousAttemptId!==(last?.id??null)||!Object.hasOwn(names,a.water)||!Object.hasOwn(names,a.condition)||
    (a.water==='not_required')!==(observation==='condition')||(a.condition==='not_required')!==(observation==='water')||
    !stamp(a.recordedAt)||a.recordedAt<acknowledgedAt||typeof a.mine!=='boolean'||(a.mine?!uuid(a.commandId):a.commandId!==null)||
    last&&(complete(last)||a.recordedAt<last.recordedAt||last.water==='performed'&&a.water!=='performed'||last.condition==='performed'&&a.condition!=='performed'))throw Error();
  ids.add(a.id);last=a;
 }
 const c=x.closure;
 if(c&&(!uuid(c.id)||!last||!complete(last)||c.attemptId!==last.id||!stamp(c.recordedAt)||c.recordedAt<last.recordedAt||
   typeof c.mine!=='boolean'||(c.mine?!uuid(c.commandId):c.commandId!==null)))throw Error();
 if(x.state!==(c?'closed':!last?'awaiting_followthrough':complete(last)?'awaiting_manager':'unable_open')||
  (x.canRecord&&(!!c||!!last&&complete(last)||x.attempts.length>=12))||(x.canClose&&(!!c||!last||!complete(last))))throw Error();
 return x;
}
function matches(x:View,c:Command){
 if(c.action==='close')return x.closure?.mine&&x.closure.commandId===c.commandId&&x.closure.attemptId===c.attemptId;
 return x.attempts.some(a=>a.mine&&a.commandId===c.commandId&&a.previousAttemptId===c.previousAttemptId&&a.water===c.water&&a.condition===c.condition);
}
async function api(tenantId:string,p:Pin,signal:AbortSignal,body?:Command){
 if(signal.aborted||getActiveTenantId()!==tenantId||!navigator.onLine)throw Error();
 const r=await fetch(endpoint+(body?'':params(p)),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenantId)throw Error();
 return await r.json() as unknown;
}
export function PetCareFollowThrough({tenantId,visitId,version,handoffId,date,observation,acknowledgedAt,ready}:{
 tenantId:string;visitId:string;version:number;handoffId:string;date:string;observation:Observation;acknowledgedAt:string;ready:boolean;
}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[water,setWater]=useState<Outcome|''>(''),
  [condition,setCondition]=useState<Outcome|''>(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null),
  [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const pin={visitId,expectedVersion:version,handoffId};
 const signature=JSON.stringify([tenantId,visitId,version,handoffId,date,observation,acknowledgedAt,user?.id]);
 const currentScope=useRef(signature);currentScope.current=signature;
 const ctl=useRef<AbortController|null>(null);
 useEffect(()=>{
  const clear=()=>{ctl.current?.abort();ctl.current=null;setView(null);setWater('');setCondition('');setConfirmed(false);setPending(null);setBusy(false);setMessage('');};
  clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);
  return ()=>{ctl.current?.abort();ctl.current=null;window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
 },[signature,user]);
 const last=view?.attempts.at(-1);
 const waterFixed=observation==='condition'?'not_required':last?.water==='performed'?'performed':null;
 const conditionFixed=observation==='water'?'not_required':last?.condition==='performed'?'performed':null;
 const waterChoice=waterFixed??water,conditionChoice=conditionFixed??condition;
 async function run(action:'review'|'record'|'close'|'recover'){
  if(!ready||!user||ctl.current||getActiveTenantId()!==tenantId||action==='review'&&pending||
   action==='record'&&(!view?.canRecord||!waterChoice||!conditionChoice||!confirmed||pending)||
   action==='close'&&(!view?.canClose||!last||!confirmed||pending)||action==='recover'&&!pending)return;
  const cn=new AbortController(),identity=captureIdentity(user),sig=signature;ctl.current=cn;setBusy(true);setMessage('');setConfirmed(false);
  const current=()=>!cn.signal.aborted&&identity()&&currentScope.current===sig&&getActiveTenantId()===tenantId&&navigator.onLine&&document.visibilityState==='visible';
  try{
   let command=pending;
   if(action==='record'&&waterChoice&&conditionChoice){
    command={...pin,action:'record',commandId:crypto.randomUUID(),previousAttemptId:last?.id??null,water:waterChoice,condition:conditionChoice,confirmed:true};
   }else if(action==='close'&&last)command={...pin,action:'close',commandId:crypto.randomUUID(),attemptId:last.id,confirmed:true};
   if(command&&action!=='recover'){
    setPending(command);setView(null);try{await api(tenantId,pin,cn.signal,command);}catch{}
   }
   const next=exact(await api(tenantId,pin,cn.signal),tenantId,pin,date,observation,acknowledgedAt);
   if(command&&!matches(next,command))throw Error();
   if(current()){setView(next);setWater('');setCondition('');setPending(null);if(command)setMessage(command.action==='close'?'Exact internal closure confirmed.':'Exact worker follow-through recorded.');}
  }catch{if(current())setMessage(pending||action==='record'||action==='close'?'The exact receipt was not confirmed. Check it without sending another action.':'The current follow-through could not be verified. Reload the exact handoff.');}
  finally{if(ctl.current===cn){ctl.current=null;setBusy(false);}}
 }
 const choose=(name:'water'|'condition',fixed:Outcome|null,value:Outcome|'',setter:(v:Outcome|'')=>void)=>
  <fieldset style={{minWidth:0,borderRadius:8}}><legend>{name==='water'?'Water follow-up':'End-of-visit condition follow-up'}</legend>
   {fixed?<p>{fixed==='performed'?'Previously recorded as performed; retained unchanged.':'Not applicable to this exact checklist concern.'}</p>:
    (['performed','unable'] as const).map(v=><label key={v} style={{display:'flex',minHeight:44,alignItems:'center',gap:8}}>
     <input type="radio" name={visitId+'-'+name} checked={value===v} onChange={()=>{setConfirmed(false);setter(v);}}/>{names[v]}</label>)}
  </fieldset>;
 return <section aria-label="Internal care follow-through" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere',display:'grid',gap:10}}>
  <strong>Finish the staff follow-through</strong>
  <p>Record only a check or action actually performed after the acknowledged handoff. This does not determine a medical or care outcome, change the original visit, or tell the household anything.</p>
  <button type="button" style={button} disabled={!ready||busy||!!pending} onClick={()=>void run('review')}>Check staff follow-through</button>
  {message&&<p role="status">{message}</p>}
  {pending&&<button type="button" style={button} disabled={!ready||busy} onClick={()=>void run('recover')}>Check exact follow-through receipt</button>}
  {view&&<>
   <p role="status">{states[view.state]}</p>
   {view.attempts.map((a,i)=><article key={a.id} style={{minWidth:0}}><strong>Worker record {i+1}</strong>
    <p>Water: {names[a.water]} · Condition: {names[a.condition]}</p><small>{a.recordedAt} · Receipt {a.id}</small></article>)}
   {view.closure&&<article><strong>Internal closure recorded</strong><p>{view.closure.recordedAt} · Receipt {view.closure.id}</p></article>}
   {view.canRecord&&!pending&&<>
    {choose('water',waterFixed,water,setWater)}{choose('condition',conditionFixed,condition,setCondition)}
    <label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" disabled={!waterChoice||!conditionChoice} checked={confirmed}
     onChange={e=>setConfirmed(e.target.checked)}/> I confirm these exact staff actions or inability to complete them.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!waterChoice||!conditionChoice||!confirmed} onClick={()=>void run('record')}>Record staff follow-through</button>
   </>}
   {view.canClose&&!pending&&<>
    <label style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact worker record and confirm closing this internal task only.</label>
    <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||busy||!confirmed} onClick={()=>void run('close')}>Close internal follow-through task</button>
   </>}
  </>}
 </section>;
}
