'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Focus={id:string;projectId:string;version:number;status:string;assigneeId:string;openBlockerId?:string|null;blockerReason?:string|null;canResolveBlocker?:boolean};
type Row=Record<string,unknown>;
type Command={action:'resolve_blocker';expectedVersion:number;expectedBlockerId:string;reason:string};
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown)=>typeof v==='string'?v:'';
const root='/api/modules/permit-warranty';
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionPunchBlockerResolution({tenantId,focus,canWrite,onPending,onOriginal}:{tenantId:string;focus:Focus;canWrite:boolean;onPending:(pending:boolean)=>void;onOriginal:()=>void}){
 const [loaded,setLoaded]=useState<Row>(),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[receipt,setReceipt]=useState('');
 const active=useRef<AbortController|null>(null),write=useRef(canWrite);write.current=canWrite;
 const path=root+'/projects/'+encodeURIComponent(focus.projectId)+'/punch-list';
 useEffect(()=>()=>active.current?.abort(),[]);
 useEffect(()=>{onPending(busy||!!pending||!!reason.trim());},[busy,pending,reason,onPending]);
 useEffect(()=>()=>onPending(false),[onPending]);
 async function req(signal:AbortSignal,url:string,cmd?:Command){
  if(signal.aborted||getActiveTenantId()!==tenantId||cmd&&!write.current)throw Error('The organization or write access changed.');
  const r=await fetch(url,{method:cmd?'PATCH':'GET',signal,cache:'no-store',redirect:'error',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(cmd?{body:JSON.stringify(cmd)}:{})});
  const d:unknown=await r.json();if(signal.aborted||getActiveTenantId()!==tenantId||!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!object(d))throw Error('The exact private blocker response could not be verified.');return d;
 }
 async function read(signal:AbortSignal,version:number){
  const packet=await req(signal,path);
  if(!Array.isArray(packet.records)||packet.records.length>200)throw Error('Original job punch history could not be verified.');
  const matches=packet.records.filter(r=>object(r)&&r.id===focus.id);
  const r=matches[0];if(matches.length!==1||!object(r)||r.version!==version||r.status!==focus.status||!object(r.data)||r.data.projectId!==focus.projectId||r.data.assigneeId!==focus.assigneeId)throw Error('Original assignment changed. Inspect the native item before deciding.');
  return r;
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  void fn(c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Independent blocker review unavailable.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 function eligible(r:Row){return r.canResolveBlocker===true&&object(r.data)&&r.data.openBlockerId===focus.openBlockerId&&r.data.blockerReason===focus.blockerReason;}
 function load(){run(async signal=>{const r=await read(signal,focus.version);if(!eligible(r))throw Error('The current independent blocker no longer matches.');setLoaded(r);});}
 async function verify(signal:AbortSignal,cmd:Command,direct?:unknown){
  const r=await read(signal,cmd.expectedVersion+1),d=r.data;
  if(!object(d)||d.openBlockerId!=null||!text(d.lastBlockerResolutionId)||d.blockerResolution!==cmd.reason||r.canResolveBlocker!==false)throw Error('Resolution is not confirmed. Read the original item before any separate action.');
  const exact=object(direct)&&direct.id===focus.id&&direct.version===r.version&&direct.status===focus.status&&object(direct.data)&&direct.data.projectId===focus.projectId&&direct.data.assigneeId===focus.assigneeId&&direct.data.lastBlockerResolutionId===d.lastBlockerResolutionId&&direct.data.blockerResolution===cmd.reason;
  setReceipt(text(d.lastBlockerResolutionId));setLoaded(undefined);setPending(undefined);setReason('');setConfirmed(false);
  setNotice(exact?'Exact independent blocker resolution recorded. Worker still needs separate completion evidence.':'Current saved blocker resolution confirmed; original submission identity is not inferred. No action was repeated.');
 }
 function save(e:FormEvent){e.preventDefault();if(!loaded||!confirmed||!canWrite||busy||active.current||pending||receipt||reason.trim().length<4||!focus.openBlockerId)return;
  const cmd:Command={action:'resolve_blocker',expectedVersion:focus.version,expectedBlockerId:focus.openBlockerId,reason:reason.trim()};
  run(async signal=>{const fresh=await read(signal,focus.version);if(!eligible(fresh)||!write.current)throw Error('The exact current blocker is no longer independently reviewable.');setPending(cmd);
   let direct:unknown;try{const reply=await req(signal,path+'/'+encodeURIComponent(focus.id),cmd);direct=reply.record;}catch{/* Never blindly repeat a resolution. */}
   await verify(signal,cmd,direct);
  });
 }
 return <section aria-label="Independent punch blocker resolution" style={{...cardStyle,...stack,padding:space.sm}}>
  <strong>Resolve the actual blocker</strong><p>This is an internal manager decision on the exact reported blocker, not acceptance of repaired work.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||!!receipt||!!reason.trim()} onClick={load}>Load exact original blocker</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {loaded&&<p>Original recorded blocker: {focus.blockerReason}<br/>Reference: {focus.openBlockerId} / revision {focus.version}</p>}
  {loaded&&canWrite&&!pending&&!receipt&&<form onSubmit={save} style={stack}><label>Actual blocker resolution<textarea value={reason} maxLength={750} minLength={4} required disabled={busy} style={{width:'100%',minHeight:70,boxSizing:'border-box'}} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed the actual blocker and recorded its resolution.</label><button type="submit" style={buttonStyles.primary} disabled={busy||!confirmed||reason.trim().length<4}>Record exact blocker resolution</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setReason('');setConfirmed(false);}}>Discard unsaved resolution</button></form>}
  {pending&&<><p>Original resolution unconfirmed. No repeat action will be sent.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>run(signal=>verify(signal,pending))}>Recheck original saved resolution</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={onOriginal}>Inspect original punch history without repeating</button></>}
  {receipt&&<p>Recorded resolution reference: {receipt}. Completion is not accepted.</p>}
 </section>;
}
