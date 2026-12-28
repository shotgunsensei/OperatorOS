'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';

const root='/api/modules/hoa-property-management/resident-architectural-intake';
const card={...cardStyle,padding:space.md,minWidth:0,display:'grid',gap:space.sm,overflowWrap:'anywhere'} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const input={minHeight:44,width:'100%',boxSizing:'border-box'} as const;
const primary={...buttonStyles.primary,minHeight:44},secondary={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=10000;
const string=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const outcomes={recommended:'Recommended internally',not_recommended:'Not recommended internally',more_information:'More information requested'} as const;
type Outcome=keyof typeof outcomes;
const outcome=(v:unknown):v is Outcome=>typeof v==='string'&&Object.hasOwn(outcomes,v);
type Release={id:string;revision:number;version:1|2;state?:'active'|'withdrawn';outcome?:Outcome};
type Entry={id:string;version:1|2;previousRevision:number;status:'received'|'forwarded'|'withheld';summary:string;reason:string;
 digest?:string;canForward?:boolean;releaseId?:string};
type Snapshot={requestId:string;manager:boolean;release:Release|null;corrections:Entry[];decision?:{revision:number;decisionHash:string;outcome:Outcome}|null;
 canRelease?:boolean;canWithdraw?:boolean;canCorrect?:boolean};
function valid(v:unknown,requestId:string,manager:boolean):v is Snapshot {
 const x=v as Snapshot|null;
 if(!x||x.requestId!==requestId||x.manager!==manager||!Array.isArray(x.corrections)||x.corrections.length>50||
  new Set(x.corrections.map(c=>c.id)).size!==x.corrections.length||
  !x.corrections.every(c=>c&&uuid(c.id)&&positive(c.previousRevision)&&string(c.summary,1500)&&string(c.reason,300)&&
  (c.status==='forwarded'?c.version===2:['received','withheld'].includes(c.status)&&c.version===1)&&
  (manager?digest(c.digest)&&uuid(c.releaseId)&&c.canForward===(c.status==='received'):c.digest===undefined&&c.canForward===undefined&&c.releaseId===undefined)))return false;
 const r=x.release;
 if(r!==null&&(!r||!uuid(r.id)||!positive(r.revision)||
  (manager?!((r.state==='active'&&r.version===1||r.state==='withdrawn'&&r.version===2)&&r.outcome===undefined):r.version!==1||!outcome(r.outcome)||r.state!==undefined)))return false;
 if(manager){
  const d=x.decision;
  return (d===null||!!d&&positive(d.revision)&&digest(d.decisionHash)&&outcome(d.outcome))&&
   typeof x.canRelease==='boolean'&&typeof x.canWithdraw==='boolean'&&x.canCorrect===undefined;
 }
 return typeof x.canCorrect==='boolean'&&(!x.canCorrect||!!r&&r.outcome!=='recommended')&&x.decision===undefined&&x.canRelease===undefined&&x.canWithdraw===undefined;
}
class ApiError extends Error{constructor(readonly status:number){super('Could not verify the private review.');}}
async function api(tenant:string,requestId:string,path:string,signal:AbortSignal,body?:object){
 if(getActiveTenantId()!==tenant||signal.aborted)throw new ApiError(403);
 const res=await fetch(root+'/'+requestId+'/disposition'+path,{method:body?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
 headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw new ApiError(res.status);
 const data:unknown=await res.json();if(signal.aborted||getActiveTenantId()!==tenant)throw new ApiError(403);return data;
}
type Command={path:string;body:object;verify:(v:Snapshot)=>boolean;message:string;nativeChanged?:boolean};
const correctionStatus={received:'Received — awaiting manager review',forwarded:'Forwarded to a new unassigned internal revision',withheld:'Withheld — the earlier release is no longer current'};
export default function PropertyArcDisposition({tenantId,requestId,manager,onNativeChanged}:{tenantId:string;requestId:string;manager:boolean;onNativeChanged?:()=>void}){
 const {user,captureIdentity}=useAuth();
 const [visible,setVisible]=useState(false),[state,setState]=useState<Snapshot|null>(null),[message,setMessage]=useState('');
 const [busy,setBusy]=useState(false),[confirmation,setConfirmation]=useState<'release'|'withdraw'|'correct'|'forward'|null>(null),[selected,setSelected]=useState('');
 const running=useRef<AbortController|null>(null),pending=useRef<Command|null>(null);
 const [unconfirmed,setUnconfirmed]=useState(false);
 const snapshotKey=useRef(''),poll=useRef<()=>void>(()=>{});
 function clear(){snapshotKey.current='';running.current?.abort();running.current=null;setState(null);setBusy(false);setConfirmation(null);setSelected('');setMessage('');}
 useEffect(()=>{
  pending.current=null;setUnconfirmed(false);clear();setVisible(false);
  const conceal=()=>{if(document.visibilityState!=='visible'||!navigator.onLine){clear();if(pending.current)setUnconfirmed(true);}};
  const reset=()=>{pending.current=null;setUnconfirmed(false);clear();setVisible(false);};
  document.addEventListener('visibilitychange',conceal);window.addEventListener('offline',conceal);window.addEventListener('storage',reset);
  return ()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',conceal);window.removeEventListener('offline',conceal);window.removeEventListener('storage',reset);};
 },[tenantId,requestId,manager,user?.id]);
 function run(fn:(c:AbortController,current:()=>boolean)=>Promise<void>){
  if(running.current||!user||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController(),identity=captureIdentity(user);running.current=c;setBusy(true);setMessage('');
  const current=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  void fn(c,current).catch(()=>{if(current()){setState(null);setMessage('No current verified update. Recheck access before continuing.');}})
   .finally(()=>{if(running.current===c){running.current=null;if(current())setBusy(false);}});
 }
 async function read(c:AbortController,current:()=>boolean){
  const result=await api(tenantId,requestId,'',c.signal);
  if(!current())throw Error();
  if(!valid(result,requestId,manager))throw Error('Invalid disposition');
  const key=JSON.stringify(result);
  if(key!==snapshotKey.current){snapshotKey.current=key;setConfirmation(null);setSelected('');}
  setState(result);return result;
 }
 poll.current=()=>{if(visible&&!pending.current&&!running.current&&document.visibilityState==='visible'&&navigator.onLine)run(async(c,current)=>{await read(c,current);});};
 useEffect(()=>{if(!visible)return;const tick=()=>poll.current();const timer=window.setInterval(tick,15_000);
  window.addEventListener('online',tick);document.addEventListener('visibilitychange',tick);
  return ()=>{window.clearInterval(timer);window.removeEventListener('online',tick);document.removeEventListener('visibilitychange',tick);};
 },[visible]);
 function refresh(){setVisible(true);setState(null);setConfirmation(null);setSelected('');run(async(c,current)=>{await read(c,current);});}
 async function readBack(cmd:Command,c:AbortController,current:()=>boolean){
  try{
   const result=await read(c,current);
   if(!cmd.verify(result))throw Error('Unconfirmed');
   if(current()){pending.current=null;setUnconfirmed(false);setConfirmation(null);setSelected('');setMessage(cmd.message);if(cmd.nativeChanged)onNativeChanged?.();}
  }catch{if(current()){setUnconfirmed(true);setMessage('Operation unconfirmed. Check the same operation without submitting again.');}}
 }
 function save(cmd:Command,action:'release'|'withdraw'|'correct'|'forward'){
  if(busy||pending.current||confirmation!==action)return;pending.current=cmd;setState(null);setConfirmation(null);
  run(async(c,current)=>{
   try{await api(tenantId,requestId,cmd.path,c.signal,cmd.body);}
   catch(e){if(e instanceof ApiError&&[400,401,403,404,409].includes(e.status)){
    if(current()){pending.current=null;setUnconfirmed(false);setMessage('The exact source or access changed. Refresh before another action.');}return;
   }}
   await readBack(cmd,c,current);
  });
 }
 function release(){
  const d=state?.decision;if(!state?.canRelease||!d)return;
  save({path:'/release',body:{revision:d.revision,decisionHash:d.decisionHash,confirmed:true},
   verify:v=>v.manager&&v.decision?.decisionHash===d.decisionHash&&v.release?.revision===d.revision&&v.release.state==='active',
   message:'Exact internal disposition released to the verified resident. No notification was sent.'},'release');
 }
 function withdraw(){
  const d=state?.decision,r=state?.release;if(!state?.canWithdraw||!d||!r)return;
  save({path:'/withdraw',body:{revision:d.revision,decisionHash:d.decisionHash,releaseId:r.id,expectedVersion:1,confirmed:true},
   verify:v=>v.manager&&v.release?.id===r.id&&v.release.state==='withdrawn'&&v.release.version===2,
   message:'Exact release withdrawn. It cannot be released again for this decision.'},'withdraw');
 }
 function correct(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const r=state?.release;if(!state?.canCorrect||!r)return;
  const f=new FormData(e.currentTarget),summary=String(f.get('summary')??'').trim(),reason=String(f.get('reason')??'').trim();
  if(summary.length<10||reason.length<8)return;
  save({path:'/correct',body:{releaseId:r.id,revision:r.revision,summary,reason,confirmed:true},
   verify:v=>!v.manager&&v.corrections.some(x=>x.previousRevision===r.revision&&x.summary===summary&&x.reason===reason),
   message:'Exact corrected request received. A manager must review it before a new native revision is created.'},'correct');
 }
 function forward(){
  const x=state?.corrections.find(r=>r.id===selected);if(!x?.canForward||!x.releaseId||!x.digest)return;
  save({path:'/forward-correction',body:{releaseId:x.releaseId,correctionId:x.id,expectedVersion:1,digest:x.digest,confirmed:true},
   verify:v=>v.manager&&v.corrections.some(r=>r.id===x.id&&r.digest===x.digest&&r.status==='forwarded'&&r.version===2&&r.summary===x.summary&&r.reason===x.reason),
   message:'Exact correction forwarded to a new unassigned internal revision. The previous decision is unchanged.',nativeChanged:true},'forward');
 }
 const correction=state?.corrections.find(x=>x.id===selected);
 return <section aria-label={manager?'Resident disposition management':'Current internal architectural review'} style={card}>
  <button type="button" style={secondary} disabled={busy||unconfirmed} onClick={refresh}>Check current internal review</button>
  {visible&&<>
   <p style={{margin:0,color:semantic.textMuted}}>Internal committee disposition only. It is not legal approval or authorization to begin work. No private review reasons or identities are shared here.</p>
   {busy&&<p role="status">Checking exact current review…</p>}{message&&<p role="status">{message}</p>}
   {unconfirmed&&<button type="button" style={secondary} disabled={busy} onClick={()=>{const cmd=pending.current;if(cmd)run((c,current)=>readBack(cmd,c,current));}}>Recheck exact operation</button>}
   {state&&<>
    {manager?<>
     {state.decision?<p>Current internal decision: {outcomes[state.decision.outcome]} · revision {state.decision.revision}</p>:<p>No current verified native decision is available for release.</p>}
     {state.release?.state==='withdrawn'&&<p>This decision's release was withdrawn.</p>}
     {state.release?.state==='active'&&<p>This exact status is currently released.</p>}
     {(state.canRelease||state.canWithdraw)&&<><label><input type="checkbox" checked={confirmation===(state.canRelease?'release':'withdraw')} disabled={busy||unconfirmed} onChange={e=>setConfirmation(e.target.checked?(state.canRelease?'release':'withdraw'):null)}/>
      {state.canRelease?' Release only this exact status to the verified resident.':' Withdraw this exact status release.'}</label>
      <button type="button" style={primary} disabled={busy||unconfirmed||confirmation!==(state.canRelease?'release':'withdraw')} onClick={state.canRelease?release:withdraw}>{state.canRelease?'Release internal disposition':'Withdraw disposition release'}</button></>}
    </>:<>
     {state.release?.outcome?<p>Current released status: {outcomes[state.release.outcome]} · internal revision {state.release.revision}</p>:<p>No current review disposition has been released to you.</p>}
     {state.canCorrect&&<form onSubmit={correct} style={card}>
      <label style={field}>Corrected proposed change<textarea name="summary" rows={4} minLength={10} maxLength={1500} required style={input}/></label>
      <label style={field}>What changed and why<textarea name="reason" rows={3} minLength={8} maxLength={300} required style={input}/></label>
      <label><input type="checkbox" checked={confirmation==='correct'} disabled={busy||unconfirmed} onChange={e=>setConfirmation(e.target.checked?'correct':null)}/> I deliberately request a fresh internal review of these corrected facts.</label>
      <button type="submit" style={primary} disabled={confirmation!=='correct'||busy||unconfirmed}>Submit corrected architectural request</button>
     </form>}
    </>}
    {!!state.corrections.length&&<section aria-label="Corrected architectural requests" style={card}><h3 style={{margin:0}}>Corrected requests</h3>
     {state.corrections.map(x=><article style={card} key={x.id}><strong>{correctionStatus[x.status]}</strong><small>Previous internal revision {x.previousRevision} · reference {x.id}</small>
      <p>{x.summary}</p><p>Reason for change: {x.reason}</p>
      {manager&&x.canForward&&<button type="button" style={secondary} onClick={()=>{setSelected(x.id);setConfirmation(null);}}>Review exact correction</button>}</article>)}
     {manager&&correction?.canForward&&<section aria-label="Review exact corrected submission" style={card}>
      <p>{correction.summary}</p><p>{correction.reason}</p>
      <label><input type="checkbox" checked={confirmation==='forward'} disabled={busy||unconfirmed} onChange={e=>setConfirmation(e.target.checked?'forward':null)}/> I reviewed this exact correction and want a fresh unassigned native revision.</label>
      <button type="button" style={primary} disabled={confirmation!=='forward'||busy||unconfirmed} onClick={forward}>Forward correction for fresh review</button>
     </section>}
    </section>}
   </>}
  </>}
 </section>;
}
