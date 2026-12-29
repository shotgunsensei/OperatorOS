'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/return-followthrough';
const fields={pet:'Pet handback',entry:'Entry / exit',equipment:'Service equipment'} as const,keys=Object.keys(fields) as (keyof typeof fields)[];
const values={verified_after_review:'Verified after actual review',still_unverified:'Still unverified',not_applicable:'Not part of this task'} as const;
type Outcome=keyof typeof values;type Result=Record<keyof typeof fields,Outcome>;type Entry={id:string;commandId:string|null;recordedAt:string};
type View={tenantId:string;visitId:string;visitVersion:number;mask:number;task:Entry|null;results:(Entry&Result)[];closure:Entry|null;canAssign:boolean;canRecord:boolean;canClose:boolean};
type Command={visitId:string;visitVersion:number;commandId:string;confirmed:true}&({action:'assign'}|{action:'record';taskId:string;previousId:string|null;results:Result}|{action:'close';taskId:string;resultId:string});
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44};
const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const validEntry=(x:Entry)=>!!x&&uuid(x.id)&&(x.commandId===null||uuid(x.commandId))&&Number.isFinite(Date.parse(x.recordedAt));
export function PetReturnFollowthrough({tenantId,visitId,version,mask,ready}:{tenantId:string;visitId:string;version:number;mask:number;ready:boolean}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[selection,setSelection]=useState<Partial<Result>>({}),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,visitId,version,mask,ready]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setSelection({});setConfirmed(false);setBusy(false);setAttempt(null);setNotice('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 const last=view?.results.at(-1),required=(k:keyof typeof fields)=>!!(mask&(1<<keys.indexOf(k))),complete=keys.every(k=>!required(k)||last?.[k]==='verified_after_review'||!!selection[k]);
 async function run(action?:'assign'|'record'|'close'|'recover'){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible'||action==='recover'&&!attempt||action&&action!=='recover'&&(!!attempt||!confirmed)||!action&&!!attempt)return;
  const shared={visitId,visitVersion:version,commandId:crypto.randomUUID(),confirmed:true as const};let cmd:Command|null=null;
  if(action==='assign'){if(!view?.canAssign)return;cmd={...shared,action};}
  if(action==='record'){if(!view?.canRecord||!view.task||!complete)return;const values:Result={pet:'not_applicable',entry:'not_applicable',equipment:'not_applicable'};for(const k of keys)if(required(k))values[k]=last?.[k]==='verified_after_review'?'verified_after_review':selection[k]!;cmd={...shared,action,taskId:view.task.id,previousId:last?.id??null,results:values};}
  if(action==='close'){if(!view?.canClose||!view.task||!last)return;cmd={...shared,action,taskId:view.task.id,resultId:last.id};}
  if(action==='recover')cmd=attempt;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=ctl;setBusy(true);setConfirmed(false);setNotice('');if(cmd)setAttempt(cmd);
  async function call(body?:object){if(!live())throw Error();const r=await fetch(endpoint+(body?'':'?'+new URLSearchParams({visitId,visitVersion:String(version)})),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;}
  try{if(cmd&&action!=='recover')try{await call(cmd);}catch{/* read exact source, never repeat a write */}const v=await call();
   if(v.tenantId!==tenantId||v.visitId!==visitId||v.visitVersion!==version||v.mask!==mask||!Array.isArray(v.results)||v.results.length>5||[v.canAssign,v.canClose,v.canRecord].some(x=>typeof x!=='boolean')||v.task&&!validEntry(v.task)||v.closure&&!validEntry(v.closure)||!v.task&&(v.results.length>0||!!v.closure)||new Set(v.results.map(x=>x.id)).size!==v.results.length||v.results.some(x=>!validEntry(x)||keys.some(k=>!Object.hasOwn(values,x[k])||(x[k]==='not_applicable')===required(k))))throw Error();
   if(cmd){const exactCommand=cmd;const exact=exactCommand.action==='assign'?v.task?.commandId===exactCommand.commandId:exactCommand.action==='close'?v.closure?.commandId===exactCommand.commandId:v.results.some(x=>x.commandId===exactCommand.commandId&&keys.every(k=>x[k]===exactCommand.results[k]));if(!exact)throw Error();}
   if(live()){setView(v);setSelection({});setAttempt(null);if(cmd)setNotice('Exact internal handback action confirmed. Original service record is unchanged.');}
  }catch{if(live())setNotice(cmd?'Action not confirmed. Check the exact recorded action; do not submit again.':'Current handback follow-through unavailable.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId||mask<1||mask>7)return null;
 const locked=busy||!ready||!!attempt;
 return <section aria-label="Private service handback follow-through" style={panel}><strong>Operational handback follow-through</strong><p>An independent manager assigns the exact unverified items. The assigned worker records actual review findings; only an independent manager can close all verified items. No outside contact, new access, care certification or change to the completed visit.</p><button type="button" style={button} disabled={locked} onClick={()=>void run()}>Review current handback task</button>
 {view&&<><p>{view.closure?'Independent manager closure recorded. Original unverified observation retained.':view.task?'Assigned follow-up task is open.':'No internal handback follow-up task recorded.'}</p><p>Items to review: {keys.filter(required).map(k=>fields[k]).join(' · ')}</p>
 {view.results.map(x=><article key={x.id} style={panel}><strong>{new Date(x.recordedAt).toLocaleString()}</strong>{keys.filter(required).map(k=><span key={k}>{fields[k]}: {values[x[k]]}</span>)}</article>)}
 {view.canRecord&&keys.filter(required).map(k=><label key={k}>{fields[k]}<select style={{width:'100%',minHeight:44}} disabled={locked||last?.[k]==='verified_after_review'} value={last?.[k]==='verified_after_review'?'verified_after_review':selection[k]??''} onChange={e=>{setSelection(old=>({...old,[k]:e.target.value as Outcome}));setConfirmed(false);}}><option value="">Choose actual result</option><option value="verified_after_review">Verified after actual review</option><option value="still_unverified">Still unverified</option></select></label>)}
 {(view.canAssign||view.canRecord||view.canClose)&&<label><input type="checkbox" checked={confirmed} disabled={locked||view.canRecord&&!complete} onChange={e=>setConfirmed(e.target.checked)}/> Confirm this exact internal action based on current instructions and actual evidence.</label>}
 {view.canAssign&&<button type="button" style={buttonStyles.primary} disabled={locked||!confirmed} onClick={()=>void run('assign')}>Assign exact handback follow-up to the original worker</button>}
 {view.canRecord&&<button type="button" style={buttonStyles.primary} disabled={locked||!confirmed||!complete} onClick={()=>void run('record')}>Record actual review findings</button>}
 {view.canClose&&<button type="button" style={buttonStyles.primary} disabled={locked||!confirmed} onClick={()=>void run('close')}>Close independently reviewed handback task</button>}</>}
 {attempt&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('recover')}>Check exact recorded action</button>}{notice&&<p role="status">{notice}</p>}</section>;
}
