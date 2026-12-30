'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/church-ops/industry-operations/adult-service-door';
const button={...buttonStyles.secondary,minHeight:44},primary={...buttonStyles.primary,minHeight:44};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.xs,minWidth:0,overflowWrap:'anywhere' as const};
type Adult={accountId:string;rosterId:string;name:string};
type Grant={id:string;version:number;status:string;serviceId:string;serviceVersion:number;deskId:string;operatorRosterId:string;expiresAt:string};
type Assignment=Grant&{serviceTitle:string;date:string;time:string};
type Presence={id:string;version:number;rosterId:string;name:string};
type View={tenantId:string;grant:Grant;desk:{id:string;version:number;capacity:number;status:string;capturedServiceVersion:number};available:number;linked:Adult[];inside:Presence[]};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const ver=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>0;
function validGrant(g:Grant){return !!g&&uuid(g.id)&&uuid(g.serviceId)&&uuid(g.deskId)&&uuid(g.operatorRosterId)&&ver(g.version)&&ver(g.serviceVersion)&&
 ['active','revoked'].includes(g.status)&&typeof g.expiresAt==='string'&&Number.isFinite(Date.parse(g.expiresAt));}
function validAdult(a:Adult){return !!a&&uuid(a.accountId)&&uuid(a.rosterId)&&typeof a.name==='string'&&a.name.length<=200;}
function validView(v:View,tenant:string,g:Grant){return !!v&&v.tenantId===tenant&&validGrant(v.grant)&&v.grant.id===g.id&&v.grant.version===g.version&&v.grant.serviceId===g.serviceId&&
 v.desk?.id===g.deskId&&v.desk.status==='open'&&ver(v.desk.version)&&v.desk.capturedServiceVersion===g.serviceVersion&&Number.isInteger(v.available)&&v.available>=0&&
 Array.isArray(v.linked)&&v.linked.length<=300&&v.linked.every(validAdult)&&Array.isArray(v.inside)&&v.inside.length<=300&&
 v.inside.every(p=>uuid(p.id)&&ver(p.version)&&uuid(p.rosterId)&&typeof p.name==='string'&&p.name.length<=200);}
async function call(tenant:string,path:string,c:AbortController,body?:object){
 if(c.signal.aborted||getActiveTenantId()!==tenant||document.visibilityState!=='visible'||!navigator.onLine)throw Error();
 const r=await fetch(root+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,method:body?'POST':'GET',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||c.signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const data=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)throw Error();return data;
}
function usePrivateRequest(clear:()=>void,scope:string){
 const active=useRef<AbortController|null>(null),clearRef=useRef(clear);clearRef.current=clear;
 useEffect(()=>{
  const reset=()=>{active.current?.abort();active.current=null;clearRef.current();};
  const hide=()=>{if(document.visibilityState!=='visible')reset();};
  window.addEventListener('storage',reset);window.addEventListener('offline',reset);document.addEventListener('visibilitychange',hide);
  return ()=>{active.current?.abort();active.current=null;window.removeEventListener('storage',reset);window.removeEventListener('offline',reset);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 return active;
}
export function ChurchScopedDoorManager({tenantId,serviceId,serviceVersion,deskId,linked,disabled}:{
 tenantId:string;serviceId:string;serviceVersion:number;deskId:string;linked:Adult[];disabled:boolean
}){
 const [grants,setGrants]=useState<Grant[]|null>(null),[operator,setOperator]=useState(''),[confirm,setConfirm]=useState(false),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const clear=()=>{setGrants(null);setOperator('');setConfirm(false);setBusy(false);setNotice('Reload the exact staffed access grants.');};
 const active=usePrivateRequest(clear,[tenantId,serviceId,serviceVersion,deskId].join(':'));
 const endpoint='/'+encodeURIComponent(serviceId)+'/staff-grants';
 async function run(action?:'grant'|'revoke',g?:Grant){
  if(active.current||disabled)return;
  const selected=linked.find(row=>row.rosterId===operator&&validAdult(row));
  if(action==='grant'&&(!selected||!confirm||!grants)||action==='revoke'&&(!g||!confirm||!grants))return;
  const c=new AbortController();active.current=c;const timer=window.setTimeout(()=>c.abort(),12000);
  setGrants(null);setConfirm(false);setBusy(true);setNotice('');
  try{
   let result:Grant|undefined;
   if(action==='grant'&&selected){const v=await call(tenantId,endpoint,c,{action,requestId:crypto.randomUUID(),deskId,serviceVersion,
    operatorAccountId:selected.accountId,operatorRosterId:selected.rosterId,confirmed:true});
    if(!validGrant(v?.grant)||v.grant.serviceId!==serviceId||v.grant.serviceVersion!==serviceVersion||v.grant.deskId!==deskId||v.grant.operatorRosterId!==selected.rosterId||v.grant.status!=='active')throw Error();result=v.grant;}
   if(action==='revoke'&&g){const v=await call(tenantId,endpoint,c,{action,requestId:crypto.randomUUID(),grantId:g.id,grantVersion:g.version,confirmed:true});
    if(!validGrant(v?.grant)||v.grant.id!==g.id||v.grant.version!==g.version+1||v.grant.status!=='revoked')throw Error();result=v.grant;}
   const current=await call(tenantId,endpoint,c);
   if(current?.serviceId!==serviceId||current.serviceVersion!==serviceVersion||!Array.isArray(current.grants)||current.grants.length>100||!current.grants.every(validGrant))throw Error();
   setGrants(current.grants);
   if(result){if(!current.grants.some((r:Grant)=>r.id===result!.id&&r.version===result!.version&&r.status===result!.status))throw Error();setNotice(action==='grant'?'Named adult access recorded for this exact service.':'Exact staff grant revoked.');}
  }catch{if(active.current===c){setGrants(null);setNotice('Grant operation not confirmed or pilot unavailable. Load current grants; do not duplicate a possible save.');}}
  finally{window.clearTimeout(timer);if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <details style={panel}><summary>Named adult staffed access (pilot)</summary><p>Delegate only to a physically verified linked adult for this open service.
  Staff can see current confirmed adult role holders only, for at most eight hours. No roster-wide, child, kiosk or manager access.</p>
  <button type="button" style={button} disabled={busy||disabled} onClick={()=>void run()}>Load staffed access grants</button>
  {notice&&<p role="status">{notice}</p>}
  {grants&&<><label>Adult staff member<select value={operator} disabled={busy||disabled} onChange={e=>{setOperator(e.target.value);setConfirm(false);}}>
   <option value="">Choose exact linked adult</option>{linked.filter(validAdult).map(r=><option key={r.rosterId} value={r.rosterId}>{r.name}</option>)}</select></label>
   <label><input type="checkbox" checked={confirm} disabled={busy||disabled} onChange={e=>setConfirm(e.target.checked)}/> I verified the named adult and this exact service, or reviewed the exact grant to revoke.</label>
   <button type="button" style={primary} disabled={busy||disabled||!operator||!confirm} onClick={()=>void run('grant')}>Grant exact adult staffed access</button>
   <ul>{grants.map(g=><li key={g.id}>{linked.find(r=>r.rosterId===g.operatorRosterId)?.name??'Previously linked adult'} · {g.status==='active'&&Date.parse(g.expiresAt)<=Date.now()?'expired':g.status} · expires {new Date(g.expiresAt).toLocaleString()}
   {g.status==='active'&&<button type="button" disabled={busy||disabled||!confirm} style={button} onClick={()=>void run('revoke',g)}>Revoke exact grant</button>}</li>)}</ul>
  </>}
 </details>;
}
export default function ChurchScopedDoorWork(){
 const [tenant,setTenant]=useState(''),[grants,setGrants]=useState<Assignment[]|null>(null),[selected,setSelected]=useState<Assignment|null>(null),[view,setView]=useState<View|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [choice,setChoice]=useState(''),[confirm,setConfirm]=useState(false),[depart,setDepart]=useState(false);
 const clear=()=>{setGrants(null);setSelected(null);setView(null);setChoice('');setConfirm(false);setBusy(false);setNotice('Reload your current signed staffed access.');};
 const active=usePrivateRequest(clear,'self-staffed');
 const original=useRef<{tenant:string;grantId:string;serviceId:string;requestId:string;action:'depart'|'admit';rosterId:string;deskVersion:number}|null>(null);
 useEffect(()=>{const timer=window.setInterval(()=>{if((tenant&&getActiveTenantId()!==tenant)||(selected&&Date.parse(selected.expiresAt)<=Date.now())){active.current?.abort();active.current=null;clear();}},1000);return()=>window.clearInterval(timer);},[tenant,selected]);
 async function run(mode:'list'|'read'|'act',g?:Assignment){
  if(active.current)return;
  const t=getActiveTenantId();if(!t||tenant&&t!==tenant&&mode!=='list'){clear();return;}
  const grant=g??selected,prev=view,person=prev?.linked.find(p=>p.rosterId===choice),presence=prev?.inside.find(p=>p.id===choice);
  if(mode==='act'&&(original.current||!grant||!prev||!confirm||!choice||(depart?!presence:!person)))return;
  if(mode==='read'&&!grant)return;
  const c=new AbortController();active.current=c;const timer=window.setTimeout(()=>c.abort(),12000);
  setBusy(true);setNotice('');setView(null);setConfirm(false);setChoice('');
  try{
   if(mode==='list'){
    setTenant(t);setGrants(null);setSelected(null);
    const v=await call(t,'/staffed/my-grants',c);
    if(v?.tenantId!==t||!Array.isArray(v.grants)||v.grants.length>30||!v.grants.every((x:Assignment)=>validGrant(x)&&typeof x.serviceTitle==='string'&&typeof x.date==='string'&&typeof x.time==='string'))throw Error();
    setGrants(v.grants);return;
   }
   if(!grant)return;setSelected(grant);
   let receipt:any=null;
   const endpoint='/staffed/'+encodeURIComponent(grant.serviceId);
   if(mode==='act'&&prev){
    const cmd={action:depart?'depart':'admit',grantId:grant.id,grantVersion:grant.version,deskId:prev.desk.id,deskVersion:prev.desk.version,
     ...(depart&&presence?{presenceId:presence.id,presenceVersion:presence.version,departureObserved:true}:{rosterId:person!.rosterId,accountId:person!.accountId,adultPresentVerified:true}),
     requestId:crypto.randomUUID()};
    original.current={tenant:t,grantId:grant.id,serviceId:grant.serviceId,requestId:cmd.requestId,action:depart?'depart':'admit',rosterId:depart?presence!.rosterId:person!.rosterId,deskVersion:prev.desk.version};
    try{const r=await call(t,endpoint,c,cmd);receipt=r?.receipt;}catch{/* never silently repeat */}
   }
   const latest=await call(t,endpoint+'?grantId='+grant.id+'&grantVersion='+grant.version,c);
   if(!validView(latest,t,grant))throw Error();setView(latest);
   const pending=original.current;
   if(pending&&pending.tenant===t&&pending.grantId===grant.id&&pending.serviceId===grant.serviceId){
    if(!receipt)try{const recovered=await call(t,endpoint+'/receipt/'+pending.requestId+'?grantId='+grant.id+'&grantVersion='+grant.version,c);receipt=recovered?.receipt;}catch{/* no substitute action */}
    const matches=receipt&&uuid(receipt.id)&&receipt.action===pending.action&&uuid(receipt.presenceId)&&receipt.rosterId===pending.rosterId&&
     receipt.resultVersion===pending.deskVersion+1&&latest.desk.version>=receipt.resultVersion;
    if(matches){original.current=null;setNotice('Exact observation receipt verified. Current desk state may include subsequent observations.');}
    else setNotice('Original action not confirmed. Ask the coordinator to reconcile the exact observation before retrying.');
   }
  }catch{if(active.current===c)setNotice('Scoped adult access is unavailable or changed. Load current grants; never infer a successful observation.');}
  finally{window.clearTimeout(timer);if(active.current===c){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Assigned adult staffed service doors" style={panel}><h2>My staffed adult service doors</h2>
  <p>Only explicit, current assignments appear. This is not a child check-in, anonymous kiosk, pickup pass or permission to admit unlisted people.</p>
  <button type="button" style={button} disabled={busy} onClick={()=>void run('list')}>Load my staffed assignments</button>
  {notice&&<p role="status">{notice}</p>}
  {grants&&grants.length===0&&<p>No current staffed adult assignment.</p>}
  {grants?.map(g=><button key={g.id} type="button" style={button} disabled={busy} onClick={()=>void run('read',g)}>{g.serviceTitle} · {g.date} {g.time}</button>)}
  {view&&<><strong>Available staffed capacity: {view.available}</strong>
   {original.current&&<p>Previous observation needs coordinator reconciliation. This desk will not issue a replacement.</p>}
   <label><input type="checkbox" checked={depart} onChange={e=>{setDepart(e.target.checked);setChoice('');setConfirm(false);}}/> Record observed departure</label>
   <label>Exact adult<select value={choice} onChange={e=>{setChoice(e.target.value);setConfirm(false);}}><option value="">Choose adult</option>
    {depart?view.inside.map(row=><option key={row.id} value={row.id}>{row.name}</option>):view.linked.filter(row=>!view.inside.some(i=>i.rosterId===row.rosterId)).map(row=><option key={row.rosterId} value={row.rosterId}>{row.name}</option>)}</select></label>
   <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I physically observed this exact linked adult {depart?'departing':'arriving'} now.</label>
   <button type="button" style={primary} disabled={busy||!!original.current||!choice||!confirm||!depart&&view.available<=0} onClick={()=>void run('act')}>Record exact {depart?'departure':'arrival'}</button>
  </>}
 </section>;
}
