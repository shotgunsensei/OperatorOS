'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {useTenant} from '@/components/TenantProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const base='/api/modules/church-ops/industry-operations/volunteer-interest';
const edition='adult-volunteer-interest-v1';
const href='/app/church-volunteer-interest';
const labels={'service-setup':'Service setup','hospitality':'Hospitality','music-support':'Music support','administration':'Administration','general':'General adult support'} as const;
type Interest=keyof typeof labels;
type State='pending'|'accepted'|'declined'|'withdrawn'|'expired'|'review-required';
type Own={id:string;requestId:string;version:number;interest:Interest;state:State;submittedAt:string;expiresAt:string;consentEdition:typeof edition;canWithdraw:boolean};
type Evidence={linkId:string;linkVersion:number;rosterId:string;rosterVersion:number};
type Review=Own&{accountId:string;linked:(Evidence&{rosterName:string})|null;canAccept:boolean;decidedByMe:boolean};
const states:Record<State,string>={pending:'Awaiting coordinator review',accepted:'Interest accepted for roster follow-up',declined:'Interest declined',withdrawn:'Consent withdrawn',expired:'Consent period expired','review-required':'Roster link changed; coordinator review required'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<2147483647;
const stamp=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function own(v:unknown):v is Own{
 const x=v as Own|null;return !!x&&uuid(x.id)&&uuid(x.requestId)&&version(x.version)&&Object.hasOwn(labels,x.interest)&&Object.hasOwn(states,x.state)&&stamp(x.submittedAt)&&stamp(x.expiresAt)&&
 Date.parse(x.expiresAt)-Date.parse(x.submittedAt)===30*86400000&&x.consentEdition===edition&&typeof x.canWithdraw==='boolean';
}
function adminRow(v:unknown):v is Review{
 const x=v as Review|null;if(!own(x)||!uuid(x.accountId)||typeof x.canAccept!=='boolean'||typeof x.decidedByMe!=='boolean')return false;
 const l=x.linked;
 return (l===null?!x.canAccept:!!l&&uuid(l.linkId)&&version(l.linkVersion)&&uuid(l.rosterId)&&version(l.rosterVersion)&&typeof l.rosterName==='string'&&l.rosterName.length<=200)&&(!x.canAccept||x.state==='pending');
}
type Bound={tenant:string;account:string;scope:string;current:()=>boolean;expires:number};
const panel={...cardStyle,padding:14,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const field={minHeight:44,maxWidth:'100%',width:'100%',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7,padding:8,boxSizing:'border-box'} as const;
async function call(tenant:string,path:string,signal:AbortSignal,body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const r=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
 headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||signal.aborted||getActiveTenantId()!==tenant)throw Error();
 const v=await r.json();if(signal.aborted||getActiveTenantId()!==tenant)throw Error();return v;
}
function useAvailable(mode:'owner'|'admin',selected?:string){
 const {user,loading:authLoading,captureIdentity}=useAuth();
 const {activeTenant,activeRole,loading}=useTenant();
 const tenant=activeTenant?.id??'',account=user?.id??'';
 const scope=JSON.stringify([tenant,account,activeRole,mode,selected]);
 const latest=useRef(scope);latest.current=scope;
 const [bound,setBound]=useState<Bound|null>(null);
 useEffect(()=>{
  setBound(null);
  if(authLoading||loading||!user||!tenant||selected&&tenant!==selected||!activeRole||activeRole==='viewer')return;
  const identity=captureIdentity(user);let stop=false,ctl:AbortController|null=null,timer:number|undefined,expiry:number|undefined;
  const current=()=>!stop&&identity()&&latest.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible'&&navigator.onLine;
  function clear(){ctl?.abort();ctl=null;if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);setBound(null);}
  async function check(){
   if(!current()){clear();return;}if(timer!==undefined)window.clearTimeout(timer);ctl?.abort();const c=new AbortController();ctl=c;
   const timeout=window.setTimeout(()=>c.abort(),5000);
   try{
    const result=await call(tenant,mode==='admin'?'/admin/availability':'/availability',c.signal);
    if(!current()||ctl!==c)return;
    if(result?.tenantId!==tenant||result.accountId!==account||result.enabled!==true){clear();return;}
    if(expiry!==undefined)window.clearTimeout(expiry);
    setBound({tenant,account,scope,current,expires:Date.now()+20000});
    expiry=window.setTimeout(()=>setBound(null),20000);timer=window.setTimeout(()=>void check(),15000);
   }catch{if(ctl===c)clear();}finally{window.clearTimeout(timeout);}
  }
  const visibility=()=>{if(document.visibilityState==='visible')void check();else clear();};
  const focus=()=>void check();
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);window.addEventListener('online',focus);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visibility);
  void check();
  return ()=>{stop=true;ctl?.abort();if(timer!==undefined)window.clearTimeout(timer);if(expiry!==undefined)window.clearTimeout(expiry);
   window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);window.removeEventListener('online',focus);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visibility);};
 },[scope,user,account,tenant,activeRole,authLoading,loading,selected,mode,captureIdentity]);
 return bound&&bound.scope===scope&&bound.current()&&Date.now()<bound.expires?bound:null;
}
export function ChurchVolunteerInterestEntry(){
 const available=useAvailable('owner');
 if(!available)return null;
 return <section aria-label="Adult volunteer interest" style={panel}>
  <h2 style={{margin:0,fontSize:18}}>Volunteer with my church</h2>
  <p style={{margin:0}}>Send a private adult interest request for coordinator review. No role is assigned.</p>
  <Link href={href} prefetch={false} style={{...button,display:'inline-flex',alignItems:'center'}}>Open adult volunteer interest</Link>
 </section>;
}
function InterestDesk({mode,bound,disabled=false}:{mode:'owner'|'admin';bound:Bound;disabled?:boolean}){
 const admin=mode==='admin',endpoint=admin?'/admin':'';
 const [rows,setRows]=useState<(Own|Review)[]|null>(null),[canSubmit,setCanSubmit]=useState(false),[selected,setSelected]=useState<Own|Review|null>(null);
 const [interest,setInterest]=useState<Interest>('general'),[adult,setAdult]=useState(false),[consent,setConsent]=useState(false),[confirm,setConfirm]=useState(false);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const pending=useRef<AbortController|null>(null),current=useRef(bound),readExpires=useRef(0);current.current=bound;
 const fresh=()=>current.current.scope===bound.scope&&current.current.current()&&getActiveTenantId()===bound.tenant&&Date.now()<current.current.expires;
 function clear(){readExpires.current=0;pending.current?.abort();pending.current=null;setRows(null);setSelected(null);setCanSubmit(false);setConfirm(false);setAdult(false);setConsent(false);setNotice('');setBusy(false);}
 useEffect(()=>{
  clear();
  const hide=()=>{if(document.visibilityState!=='visible')clear();};
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);
  const check=window.setInterval(()=>{if(!fresh())clear();if(readExpires.current&&Date.now()>=readExpires.current&&!pending.current){readExpires.current=0;setRows(null);setSelected(null);setCanSubmit(false);setAdult(false);setConsent(false);setConfirm(false);setNotice('Review expired. Check current requests again.');}},1000);
  return ()=>{pending.current?.abort();window.clearInterval(check);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};
 },[bound.scope]);
 function parse(value:any){
  if(!value||value.tenantId!==bound.tenant||value.accountId!==bound.account||!Array.isArray(value.requests)||
  value.requests.length>(admin?200:50)||!(admin?value.requests.every(adminRow):value.requests.every(own))||
   !admin&&(value.consentEdition!==edition||typeof value.canSubmit!=='boolean'))throw Error();
  return {rows:value.requests as (Own|Review)[],canSubmit:!admin&&value.canSubmit===true};
 }
 async function read(ctl:AbortController,q=''){
  const parsed=parse(await call(bound.tenant,endpoint+q,ctl.signal));
  if(!fresh()||ctl.signal.aborted)throw Error();return parsed;
 }
 async function run(action:'load'|'submit'|'withdraw'|'accept'|'decline'){
  if(disabled||pending.current||!fresh())return;
  const row=selected,review=adminRow(row)?row:null;
  if(action==='submit'&&(admin||!canSubmit||!adult||!consent))return;
  if(action==='withdraw'&&(!row?.canWithdraw||admin||!confirm))return;
  if((action==='accept'||action==='decline')&&(!admin||!review||review.state!=='pending'||!confirm||action==='accept'&&(!review.canAccept||!review.linked)))return;
  const ctl=new AbortController();pending.current=ctl;setBusy(true);setNotice('');setError('');setSelected(null);setRows(null);setCanSubmit(false);setConfirm(false);setAdult(false);setConsent(false);
  const timeout=window.setTimeout(()=>ctl.abort(),12000);
  const commandId=action==='submit'?crypto.randomUUID():null;
  try{
   if(action==='submit'){
    try{await call(bound.tenant,'',ctl.signal,{requestId:commandId,interest,consentEdition:edition,adultAttested:true,consentConfirmed:true});}catch{/* Never repeat a potentially committed write. */}
   }else if(action==='withdraw'&&row){
    try{await call(bound.tenant,'/withdraw',ctl.signal,{requestId:row.id,expectedVersion:row.version,confirmed:true});}catch{/* exact read only */}
   }else if((action==='accept'||action==='decline')&&review){
    const linked=review.linked;
    try{await call(bound.tenant,'/admin',ctl.signal,{action,requestId:review.id,expectedVersion:review.version,confirmed:true,
     ...(action==='accept'&&linked?{evidence:{linkId:linked.linkId,linkVersion:linked.linkVersion,rosterId:linked.rosterId,rosterVersion:linked.rosterVersion}}:{})});}catch{/* exact read only */}
   }
   const result=await read(ctl);
   if(!fresh()||pending.current!==ctl)return;
   readExpires.current=Date.now()+60_000;setRows(result.rows);setCanSubmit(result.canSubmit);
   const exact=action==='submit'?result.rows.find(x=>x.requestId===commandId&&x.interest===interest):
    row?result.rows.find(x=>x.id===row.id):undefined;
   const expected=action==='submit'?'pending':action==='withdraw'?'withdrawn':action==='accept'?'accepted':action==='decline'?'declined':null;
   if(expected){
    const sameResult=exact&&exact.state===expected&&(action==='submit'?exact.version===1:exact.version===row!.version+1)&&(!admin||adminRow(exact)&&exact.decidedByMe);
    setNotice(sameResult?states[expected]+'. Receipt '+exact!.id+'. No assignment or message was sent.':'Original outcome not confirmed. Review the current records before taking another action.');
   }else setNotice('Current requests checked.');
  }catch{if(fresh()){setError('The exact current requests could not be verified. Check again before another action.');setRows(null);}}
  finally{window.clearTimeout(timeout);if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 const usable=fresh()&&!disabled;
 return <section aria-label={admin?'Coordinator adult volunteer interests':'My adult volunteer interest'} style={panel}>
  <h2 style={{margin:0,fontSize:18}}>{admin?'Adult volunteer interest review':'My adult volunteer interest'}</h2>
  <p style={{margin:0}}>{admin?'Review the signed request and existing exact roster account link. Accepting interest is a private coordination handoff, not eligibility, safeguarding clearance, assignment, certification, or contact.':'Adults may ask the coordinator to review their interest. This is not enrollment in a role, eligibility or safeguarding clearance; no external message is sent.'}</p>
  <button type="button" style={button} disabled={!usable||busy} onClick={()=>void run('load')}>{admin?'Load current volunteer interests':'Check my volunteer interest'}</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {usable&&rows&&<>
   {!rows.length&&<p>No current {admin?'consented requests':'requests'} found.</p>}
   <ul aria-label={admin?'Current consented volunteer interests':'My volunteer requests'} style={{paddingLeft:20,display:'grid',gap:8,minWidth:0}}>
    {rows.map(row=><li key={row.id} style={{overflowWrap:'anywhere'}}>
     <strong>{labels[row.interest]} · {Date.parse(row.expiresAt)<=Date.now()&&row.state!=='withdrawn'?states.expired:states[row.state]}</strong>
     <div>Receipt {row.id} · Consent through {row.expiresAt.slice(0,10)} UTC</div>
     {adminRow(row)&&<><div>Exact account: {row.accountId}</div><div>{row.linked?'Existing roster link: '+row.linked.rosterName+' · '+row.linked.rosterId.slice(0,8):'No current exact linked roster. Verify the account using the existing roster link tool before accepting.'}</div></>}
     {admin?row.state==='pending'&&<button type="button" style={button} disabled={busy||Date.parse(row.expiresAt)<=Date.now()} onClick={()=>{setSelected(row);setConfirm(false);}}>Review exact interest</button>:
      row.canWithdraw&&<button type="button" style={button} disabled={busy||Date.parse(row.expiresAt)<=Date.now()} onClick={()=>{setSelected(row);setConfirm(false);}}>Review withdrawal</button>}
    </li>)}
   </ul>
   {!admin&&canSubmit&&!selected&&<fieldset disabled={busy||!usable} style={{minWidth:0,display:'grid',gap:8}}>
    <legend>Request adult volunteer follow-up</legend>
    <label>Area of interest <select style={field} value={interest} onChange={e=>{setInterest(e.target.value as Interest);setConsent(false);}}>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I am at least 18 years old.</label>
    <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I consent to this organization’s coordinator viewing my signed account ID and selected adult interest for 30 days, to review an existing roster link. I may withdraw this consent. This does not authorize contact, scheduling or further information.</label>
    <button type="button" style={buttonStyles.primary} disabled={!adult||!consent||busy} onClick={()=>void run('submit')}>Submit adult interest</button>
   </fieldset>}
   {selected&&<section aria-label={admin?'Review exact volunteer interest':'Review my consent withdrawal'} style={panel}>
    <strong>{labels[selected.interest]} · Receipt {selected.id}</strong>
    {adminRow(selected)&&selected.linked&&<p>Exact reviewed linked roster: {selected.linked.rosterName} ({selected.linked.rosterId})</p>}
    <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>{admin?' I reviewed this exact signed adult consent and account/roster identity; no clearance or assignment is implied.':' Withdraw my consent for this exact interest request.'}</label>
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    {admin?<>
      <button type="button" style={button} disabled={!confirm||!adminRow(selected)||!selected.canAccept||busy} onClick={()=>void run('accept')}>Accept exact interest for follow-up</button>
      <button type="button" style={button} disabled={!confirm||busy} onClick={()=>void run('decline')}>Decline exact interest</button>
    </>:<button type="button" style={button} disabled={!confirm||busy} onClick={()=>void run('withdraw')}>Withdraw exact consent</button>}
    <button type="button" style={button} onClick={()=>{setSelected(null);setConfirm(false);}}>Cancel review</button>
    </div>
   </section>}
  </>}
 </section>;
}
export function ChurchVolunteerInterestManager({tenantId,disabled}:{tenantId:string;disabled:boolean}){
 const bound=useAvailable('admin',tenantId);return bound?<InterestDesk key={bound.scope} mode="admin" bound={bound} disabled={disabled}/>:null;
}
export default function ChurchVolunteerInterest(){
 const bound=useAvailable('owner');
 return <main style={{maxWidth:'42rem',margin:'auto',padding:'clamp(12px,3vw,24px)',display:'grid',gap:14,minWidth:0}}>
  <h1 style={{margin:0}}>Adult volunteer interest</h1>
  {bound?<InterestDesk key={bound.scope} mode="owner" bound={bound}/>:<p role="status">This private pilot is not available for the selected account and organization.</p>}
  <Link href="/app">Return to OperatorOS</Link>
 </main>;
}
