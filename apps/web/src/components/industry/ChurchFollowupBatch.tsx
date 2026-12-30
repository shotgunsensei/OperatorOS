'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Line={title:string;team:string;due:string;task:string;ownerEmail:string};
type ReviewRow=Omit<Line,'ownerEmail'>&{ownerId:string;ownerName:string};
type Review={tenantId:string;serviceId:string;archiveId:string;digest:string;rows:ReviewRow[]};
type Command={archiveId:string;lines:Line[];requestId:string;digest:string;confirmed:true};
type Receipt={tenantId:string;serviceId:string;archiveId:string;requestId:string;digest:string;rows:Array<Omit<ReviewRow,'task'>&{id:string;version:1}>};
const empty=():Line=>({title:'',team:'',due:'',task:'',ownerEmail:''});
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const date=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);
const button={...buttonStyles.secondary,minHeight:44};
export default function ChurchFollowupBatch({tenantId,serviceId,archiveId,disabled,onSaved}:{tenantId:string;serviceId:string;archiveId:string;disabled:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[lines,setLines]=useState<Line[]>([empty(),empty()]),[review,setReview]=useState<Review|null>(null);
 const [confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null),[requestId,setRequestId]=useState('');
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null),key=JSON.stringify([tenantId,serviceId,archiveId,user?.id]),scope=useRef(key);scope.current=key;
 const normalized=lines.map(l=>({title:l.title.trim(),team:l.team.trim(),due:l.due,task:l.task.trim(),ownerEmail:l.ownerEmail.trim().toLowerCase()}));
 const valid=normalized.length>=2&&normalized.length<=8&&normalized.every(l=>l.title.length>=2&&l.title.length<=160&&l.team.length>=1&&l.team.length<=90&&date(l.due)&&l.task.length>=2&&l.task.length<=450&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(l.ownerEmail));
 function clear(){setReview(null);setConfirmed(false);setNotice('');}
 useEffect(()=>{const reset=()=>{active.current?.abort();active.current=null;setBusy(false);clear();setLines([empty(),empty()]);setPending(null);setRequestId('');};
  const suspend=()=>{active.current?.abort();active.current=null;setBusy(false);clear();setLines([empty(),empty()]);};
  const hide=()=>{if(document.visibilityState!=='visible')suspend();};
  reset();window.addEventListener('storage',reset);window.addEventListener('offline',suspend);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',reset);window.removeEventListener('offline',suspend);document.removeEventListener('visibilitychange',hide);};
 },[key]);
 const base='/api/modules/church-ops/industry-operations/service-followups/manager/'+encodeURIComponent(serviceId)+'/batch';
 async function run(fn:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
  if(disabled||!user||active.current||!navigator.onLine||getActiveTenantId()!==tenantId||document.visibilityState!=='visible')return;
  const c=new AbortController(),identity=captureIdentity(user);active.current=c;setBusy(true);setNotice('');
  const current=()=>identity()&&!c.signal.aborted&&scope.current===key&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  try{await fn(c.signal,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Could not confirm after-action task batch.');}
  finally{if(active.current===c){active.current=null;setBusy(false);}}
 }
 async function api(suffix:string,signal:AbortSignal,body?:unknown){
  const r=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const v=await r.json();if(!r.ok)throw Object.assign(Error(typeof v?.error==='string'?v.error:'Current after-action task batch could not be verified.'),{status:r.status});return v;
 }
 async function preview(){if(!valid)return;setReview(null);setConfirmed(false);
  await run(async(signal,current)=>{const v=await api('/review',signal,{archiveId,lines:normalized}) as Review;if(!current())return;
   if(v.tenantId!==tenantId||v.serviceId!==serviceId||v.archiveId!==archiveId||!hash(v.digest)||!Array.isArray(v.rows)||v.rows.length!==normalized.length||!v.rows.every((r,i)=>id(r.ownerId)&&!!r.ownerName&&r.title===normalized[i].title&&r.team===normalized[i].team&&r.due===normalized[i].due&&r.task===normalized[i].task))throw Error('Reviewed tasks did not match the exact original entries.');
   setReview(v);
  });
 }
 function matches(r:Receipt,k:string,c?:Command){return r?.tenantId===tenantId&&r.serviceId===serviceId&&r.archiveId===archiveId&&r.requestId===k&&hash(r.digest)&&Array.isArray(r.rows)&&r.rows.length>=2&&r.rows.length<=8&&new Set(r.rows.map(x=>x.id)).size===r.rows.length&&r.rows.every(x=>id(x.id)&&id(x.ownerId)&&x.version===1&&date(x.due)&&typeof x.ownerName==='string')&&(!c||c.digest===r.digest&&r.rows.length===c.lines.length&&r.rows.every((x,i)=>x.title===c.lines[i].title&&x.team===c.lines[i].team&&x.due===c.lines[i].due));}
 function accept(r:Receipt){setPending(null);setReview(null);setConfirmed(false);setLines([empty(),empty()]);setRequestId(r.requestId);setNotice('Recorded '+r.rows.length+' native assigned after-action tasks. No notifications were sent.');onSaved();}
 function commit(){if(!valid||!review||!confirmed||pending)return;
  const c:Command={archiveId,lines:normalized,requestId:crypto.randomUUID(),digest:review.digest,confirmed:true};
  void run(async(signal,current)=>{setPending(c);setRequestId(c.requestId);try{const v=await api('/confirm',signal,c) as Receipt;if(!current())return;if(!matches(v,c.requestId,c))throw Error();accept(v);}
   catch(e){if(!current())return;const status=(e as {status?:number})?.status;if(status&&status>=400&&status<500&&status!==408){setPending(null);setReview(null);setConfirmed(false);setNotice((e as Error).message);}else setNotice('Original save is unconfirmed. Check its exact receipt before trying another batch.');}});
 }
 function recover(){const k=pending?.requestId??requestId.trim();if(!id(k))return;
  void run(async(signal,current)=>{const v=await api('/receipt/'+encodeURIComponent(k),signal) as Receipt;if(!current())return;if(!matches(v,k,pending??undefined))throw Error('The retained batch does not match the original command.');accept(v);});
 }
 const edit=(i:number,field:keyof Line,value:string)=>{setLines(prev=>prev.map((x,n)=>n===i?{...x,[field]:value}:x));clear();};
 return <details style={{...cardStyle,padding:space.md}}><summary style={{minHeight:44}}>Assign several after-action tasks</summary><section aria-label="After-action task batch" style={{display:'grid',gap:space.sm,minWidth:0}}>
  <p>Enter 2–8 operational tasks for this archived service. Exact active work emails are resolved privately. All assignments save together or none; no notifications or new access.</p>
  {!pending&&<>{lines.map((l,i)=><fieldset key={i} disabled={disabled||busy} style={{display:'grid',gap:6,minWidth:0}}><legend>Task {i+1}</legend>
   <label>Task title<input value={l.title} maxLength={160} onChange={e=>edit(i,'title',e.target.value)}/></label>
   <label>Team<input value={l.team} maxLength={90} onChange={e=>edit(i,'team',e.target.value)}/></label>
   <label>Owner work email<input type="email" value={l.ownerEmail} maxLength={254} onChange={e=>edit(i,'ownerEmail',e.target.value)}/></label>
   <label>Internal due date<input type="date" value={l.due} onChange={e=>edit(i,'due',e.target.value)}/></label>
   <label>Operational instructions<textarea value={l.task} maxLength={450} onChange={e=>edit(i,'task',e.target.value)}/></label>
   <button type="button" style={button} disabled={lines.length<=2} onClick={()=>{setLines(p=>p.filter((_,n)=>n!==i));clear();}}>Remove task {i+1}</button></fieldset>)}
   <button type="button" style={button} disabled={disabled||busy||lines.length>=8} onClick={()=>{setLines(p=>[...p,empty()]);clear();}}>Add another task</button>
   <button type="button" style={button} disabled={disabled||busy||!valid} onClick={()=>void preview()}>Review owners and task details</button>
   {review&&<><ol>{review.rows.map((r,i)=><li key={i}><b>{r.title}</b> · {r.team} · {r.ownerName} · {r.due}<p>{r.task}</p></li>)}</ol>
    <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed all exact owners and tasks.</label><button type="button" style={buttonStyles.primary} disabled={disabled||busy||!confirmed} onClick={commit}>Assign all reviewed tasks</button></>}
  </>}
  <label>Original task batch request ID<input value={pending?.requestId??requestId} disabled={!!pending||busy} onChange={e=>setRequestId(e.target.value)}/></label>
  <button type="button" style={button} disabled={disabled||busy||!id(pending?.requestId??requestId)} onClick={recover}>Check original task batch receipt</button>
  {notice&&<p role="status">{notice}</p>}
 </section></details>;
}
