'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const base='/api/modules/church-ops/industry-operations/volunteer-self/calendar-subscription';
const panel={...cardStyle,display:'grid',gap:10,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const field={minHeight:44,width:'100%',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
type Grant={id:string;version:number;requestId:string;days:7|30;issuedAt:string;expiresAt:string;status:'active'|'expired'|'revoked';revokeRequestId?:string;revokedAt?:string};
type Event={uid:string;startUtc:string;endUtc:string;sequence:number};
type State={enabled:true;tenantId:string;actorId:string;grant:Grant|null};
type Feed=State&{grant:Grant;events:Event[];withheld:number;checkedAt:string};
type Command={action:'enable';days:7|30;requestId:string;confirmed:true}|{action:'revoke';grantId:string;expectedVersion:number;requestId:string;confirmed:true};
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const validGrant=(g:Grant)=>!!g&&uuid(g.id)&&uuid(g.requestId)&&[7,30].includes(g.days)&&[1,2].includes(g.version)&&['active','revoked','expired'].includes(g.status)&&Number.isFinite(Date.parse(g.issuedAt))&&Date.parse(g.expiresAt)-Date.parse(g.issuedAt)===g.days*86400000;
const validEvent=(e:Event)=>!!e&&/^[a-f0-9]{40}@operatoros\.invalid$/.test(e.uid)&&Number.isFinite(Date.parse(e.startUtc))&&Date.parse(e.endUtc)>Date.parse(e.startUtc)&&Number.isSafeInteger(e.sequence)&&e.sequence>0;
function label(x:string){return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(x));}
class RequestError extends Error{constructor(readonly status:number){super('The private calendar is unavailable or could not be verified.');}}
export default function ChurchVolunteerPrivateCalendar({disabled}:{disabled:boolean}){
 const [state,setState]=useState<State|null>(null),[feed,setFeed]=useState<Feed|null>(null),[days,setDays]=useState<7|30>(7),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[pending,setPending]=useState<Command|null>(null);
 const [opened,setOpened]=useState(false),openRef=useRef(false);
 const [changes,setChanges]=useState<{added:number;removed:number;changed:number}|null>(null);
 const lastVerified=useRef<Feed|null>(null);
 const running=useRef<AbortController|null>(null),identity=useRef<string|null>(null),scope=useRef<string|null>(null),stateRef=useRef<State|null>(null);stateRef.current=state;
 const reset=useCallback(()=>{running.current?.abort();running.current=null;identity.current=null;scope.current=null;setState(null);setFeed(null);lastVerified.current=null;setChanges(null);setChecked(false);setBusy(false);setNotice('');setPending(null);},[]);
 const run=useCallback(async(action?:Command,receiptOnly=false,download=false)=>{
  const tenant=getActiveTenantId();if(!openRef.current||!tenant||running.current||document.visibilityState!=='visible'||!navigator.onLine)return;
  if(scope.current&&scope.current!==tenant)reset();scope.current=tenant;
  const c=new AbortController();running.current=c;setBusy(true);setNotice('');if(!download)setFeed(null);
  const current=()=>openRef.current&&!c.signal.aborted&&getActiveTenantId()===tenant&&document.visibilityState==='visible'&&navigator.onLine;
  async function response(path='',body?:Command){if(!current())throw Error();const r=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant!,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error();if(!r.ok)throw new RequestError(r.status);return r;}
  async function readState(){const s:State=await (await response()).json();if(!current()||s.enabled!==true||s.tenantId!==tenant||!uuid(s.actorId)||(s.grant!==null&&(!validGrant(s.grant)||s.grant.status!=='active'))||identity.current&&identity.current!==s.actorId)throw Error();identity.current=s.actorId;setState(s);return s;}
  try{
   let s=await readState();
   if(action){let g:Grant|undefined;try{if(!receiptOnly)g=(await (await response('',action)).json()).grant;}catch{/* signed read-only recovery, never silently repeat a write */}
    const matches=(v:Grant|undefined)=>!!v&&validGrant(v)&&(action.action==='enable'?v.requestId===action.requestId&&v.days===action.days:v.id===action.grantId&&v.version===action.expectedVersion+1&&v.revokeRequestId===action.requestId&&v.status==='revoked');
    if(!matches(g))try{g=(await(await response('/receipt/'+action.requestId)).json()).grant;}catch{/* unconfirmed */}
    s=await readState();if(!current())throw Error();if(!matches(g)){setNotice('The original command is unconfirmed. Check its receipt before trying another change.');return;}
    setPending(null);setChecked(false);setNotice(action.action==='enable'?'Private calendar enabled for this account.':'Private calendar revoked. Previously downloaded files are not remotely erased.');
   }
   if(!s.grant){lastVerified.current=null;setChanges(null);return;}const route='/feed/'+s.grant.id;
   if(download){const r=await response(route+'?format=ics');if(!r.headers.get('content-type')?.startsWith('text/calendar'))throw Error();const blob=await r.blob();const after=await readState();if(!current()||after.grant?.id!==s.grant.id)throw Error();const u=URL.createObjectURL(blob);try{const a=document.createElement('a');a.href=u;a.download='private-volunteer-schedule.ics';a.click();}finally{URL.revokeObjectURL(u);}setNotice('Downloaded a local snapshot. The live calendar is available only inside your signed-in account.');}
   const f:Feed=await (await response(route)).json();const latest=await readState();if(!current()||latest.grant?.id!==s.grant.id||f.tenantId!==tenant||f.actorId!==identity.current||!validGrant(f.grant)||f.grant.id!==s.grant.id||!Array.isArray(f.events)||f.events.length>200||f.events.some(e=>!validEvent(e))||!Number.isInteger(f.withheld)||f.withheld<0||!Number.isFinite(Date.parse(f.checkedAt)))throw Error();
   const previous=lastVerified.current;
   if(previous&&previous.tenantId===f.tenantId&&previous.actorId===f.actorId&&previous.grant.id===f.grant.id){
    const prior=new Map(previous.events.map(e=>[e.uid,e])),currentEvents=new Map(f.events.map(e=>[e.uid,e]));
    const delta={added:f.events.filter(e=>!prior.has(e.uid)).length,removed:previous.events.filter(e=>!currentEvents.has(e.uid)).length,
     changed:f.events.filter(e=>{const p=prior.get(e.uid);return p&&(p.startUtc!==e.startUtc||p.endUtc!==e.endUtc||p.sequence!==e.sequence);}).length};
    if(delta.added||delta.removed||delta.changed)setChanges(delta);
   }else setChanges(null);
   lastVerified.current=f;setFeed(f);
  }catch(e){if(current()){const wasKnown=!!identity.current||!!stateRef.current||!!action;setFeed(null);setState(null);lastVerified.current=null;setChanges(null);identity.current=null;setNotice(e instanceof RequestError&&e.status===404?'Private calendar is not available for this account.':wasKnown?'Private calendar authorization or freshness could not be verified.':'Private calendar access could not be verified.');}}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 },[reset]);
 // A volunteer using another feature never requests this separate private feed.
 // Opening is the explicit consent to load its status for the current account;
 // closing or changing organization aborts reads and clears local evidence.
 const close=useCallback(()=>{openRef.current=false;setOpened(false);reset();},[reset]);
 useEffect(()=>{
  if(!opened)return;
  void run();
  const visibility=()=>{if(document.visibilityState==='visible')void run();else reset();};
  const changed=()=>close();
  const online=()=>{if(openRef.current)void run();};
  window.addEventListener('storage',changed);window.addEventListener('offline',reset);window.addEventListener('online',online);
  document.addEventListener('visibilitychange',visibility);
  const timer=window.setInterval(()=>{if(openRef.current&&stateRef.current?.grant)void run();},60_000);
  return()=>{running.current?.abort();running.current=null;window.clearInterval(timer);window.removeEventListener('storage',changed);
    window.removeEventListener('offline',reset);window.removeEventListener('online',online);document.removeEventListener('visibilitychange',visibility);};
 },[opened,close,reset,run]);
 function submit(){if(disabled||busy||pending||!checked||!state)return;const cmd:Command=state.grant?{action:'revoke',grantId:state.grant.id,expectedVersion:state.grant.version,requestId:crypto.randomUUID(),confirmed:true}:{action:'enable',days,requestId:crypto.randomUUID(),confirmed:true};setPending(cmd);void run(cmd);}
 if(!opened)return <section aria-label="Private volunteer calendar" style={panel}><h2>Live private volunteer calendar</h2><p>Open your signed-in, time-limited volunteer calendar to check availability. Nothing is loaded until you open it.</p><button type="button" style={button} disabled={disabled} onClick={()=>{openRef.current=true;setOpened(true);}}>Open private calendar</button></section>;
 return <section aria-label="Private volunteer calendar" style={panel}><h2>Live private volunteer calendar</h2><button type="button" style={button} onClick={close}>Close private calendar</button>{busy&&!state&&<p role="status">Checking private calendar access.</p>}<p>Only your currently accepted, verified upcoming service dates and times. No names, roles, locations, contacts or other volunteers. The signed-in calendar refreshes every minute while visible; it is not a public or external calendar link.</p>
  {state?.grant?<><p>Active until {label(state.grant.expiresAt)} ({state.grant.days} days). Times display in your device's local zone.</p><button type="button" style={button} disabled={disabled||busy||!!pending} onClick={()=>void run()}>Refresh private calendar now</button><button type="button" style={button} disabled={disabled||busy||!!pending||!feed} onClick={()=>void run(undefined,false,true)}>Download current schedule snapshot</button></>:state&&<><label>Access duration <select style={field} value={days} disabled={disabled||busy||!!pending} onChange={e=>{setDays(Number(e.target.value) as 7|30);setChecked(false);}}><option value={7}>7 days</option><option value={30}>30 days</option></select></label></>}
  {state&&!pending&&<><label><input type="checkbox" checked={checked} disabled={disabled||busy} onChange={e=>setChecked(e.target.checked)}/> {state.grant?'Revoke this exact subscription and stop future reads.':'Enable a time-limited private subscription for this signed-in account.'}</label><button style={buttonStyles.primary} type="button" disabled={!checked||busy||disabled} onClick={submit}>{state.grant?'Revoke private calendar':'Enable private calendar'}</button></>}
  {pending&&<><p>Original command awaits verification.</p><button style={button} type="button" disabled={disabled||busy} onClick={()=>void run(pending,true)}>Check original calendar command</button></>}
  {feed&&<>{changes&&<section aria-label="Calendar changes since verified refresh" style={panel}><strong>Schedule changed since the preceding verified view</strong><span>{changes.added} added · {changes.changed} revised · {changes.removed} no longer visible (may be withheld, expired or changed, not proof of cancellation).</span><button type="button" style={button} onClick={()=>setChanges(null)}>Acknowledge calendar change summary</button></section>}<p>Last verified {label(feed.checkedAt)}. {feed.withheld?`${feed.withheld} assignment(s) withheld because current authority or exact timing could not be verified.`:''}</p>{!feed.events.length?<p>No current verified upcoming service windows for the next 90 days.</p>:<div style={{display:'grid',gap:8}}>{feed.events.map(e=><article key={e.uid} style={panel}><strong>Volunteer service</strong><span>{label(e.startUtc)} to {label(e.endUtc)}</span></article>)}</div>}</>}
  {!state&&notice&&!pending&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>void run()}>Recheck private calendar</button>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
