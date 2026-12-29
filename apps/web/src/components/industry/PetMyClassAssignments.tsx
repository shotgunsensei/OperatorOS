'use client';
import {PetClassArrivalDesk} from './PetClassArrivalDesk';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/class-staffing/mine';
const decisions={acknowledged:'I can cover this class',unavailable:'I am unavailable',clarification_needed:'Clarification needed'} as const;
type Decision=keyof typeof decisions;
type Assignment={classId:string;classVersion:number;staffingId:string;title:string;date:string;time:string;timeZone:string;duration:number;responseOpen:boolean;arrivalWindow:boolean;response:{decision:Decision;recordedAt:string}|null};
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export function PetMyClassAssignments({tenantId,defaultDay,ready}:{tenantId:string;defaultDay:string;ready:boolean}){
 const {user,captureIdentity}=useAuth(),[date,setDate]=useState(defaultDay),[assignments,setAssignments]=useState<Assignment[]|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const [selected,setSelected]=useState<{staffingId:string;decision:Decision}|null>(null);
 const pending=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,date,ready]),current=useRef(scope);current.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setAssignments(null);setSelected(null);setBusy(false);setMessage('');};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
 async function run(row?:Assignment,decision?:Decision){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||row&&(!row.responseOpen||row.response))return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&current.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  pending.current=ctl;setBusy(true);setMessage('');setAssignments(null);setSelected(null);
  const call=async(body?:object)=>{if(!live())throw Error('Workspace changed.');const r=await fetch(endpoint+(body?'':'?date='+encodeURIComponent(date)),{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error('Current class assignment not verified.');const v=await r.json() as {tenantId:string;assignments:Assignment[]};if(v.tenantId!==tenantId||!Array.isArray(v.assignments)||v.assignments.length>50||v.assignments.some(a=>!uuid(a.classId)||!uuid(a.staffingId)||!Number.isSafeInteger(a.classVersion)||a.date!==date||typeof a.title!=='string'||typeof a.time!=='string'||typeof a.timeZone!=='string'||typeof a.responseOpen!=='boolean'||typeof a.arrivalWindow!=='boolean'||a.response&&(!Object.hasOwn(decisions,a.response.decision)||!Number.isFinite(Date.parse(a.response.recordedAt)))))throw Error('Exact assignment response not verified.');return v.assignments;};
  try{if(row&&decision){try{await call({classId:row.classId,classVersion:row.classVersion,staffingId:row.staffingId,decision,confirmed:true});}catch{/* Recover only via current signed read. */}}
   const all=await call();if(!live())return;setAssignments(all);if(row&&decision){const exact=all.find(a=>a.staffingId===row.staffingId&&a.classVersion===row.classVersion&&a.classId===row.classId);setMessage(exact?.response?.decision===decision?'Exact class assignment response recorded.':'Response not confirmed. Reopen the current assignment before retrying.');}
  }catch(e){if(live())setMessage(e instanceof Error?e.message:'Class assignment unavailable.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details aria-label="My assigned classes" style={panel}><summary>My assigned classes</summary><p>Review your confirmed class coverage and respond before class starts. Open the exact class arrival desk from here during its arrival window. A concern does not cancel the class, change seats, or release your assignment; a manager must review it.</p>
 <label>My class service date<input type="date" style={{width:'100%',minHeight:44,boxSizing:'border-box'}} value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/></label>
 <button type="button" style={button} disabled={!ready||busy||!date} onClick={()=>void run()}>Load my class assignments</button>
 {assignments?.length===0&&<p>No verified upcoming or in-progress class assignments on this date.</p>}
 {assignments?.map(a=><article key={a.staffingId} style={panel}><strong>{a.title}</strong><p>{a.date} at {a.time} ({a.timeZone}) · {a.duration} min</p>
 {a.response?<p>{decisions[a.response.decision]} — response recorded</p>:!a.responseOpen?<p>Class started without a recorded response. Contact the manager; arrival recording remains unavailable.</p>:<><label>Class coverage response<select style={{width:'100%',minHeight:44}} value={selected?.staffingId===a.staffingId?selected.decision:''} onChange={e=>setSelected(e.target.value?{staffingId:a.staffingId,decision:e.target.value as Decision}:null)}><option value="">Choose your response</option>{Object.entries(decisions).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><button type="button" style={button} disabled={busy||!ready||selected?.staffingId!==a.staffingId} onClick={()=>void run(a,selected?.decision)}>Record exact class coverage response</button></>}{a.arrivalWindow&&a.response?.decision==='acknowledged'&&<PetClassArrivalDesk key={a.staffingId} tenantId={tenantId} session={{id:a.classId,version:a.classVersion}} expectedStaffingId={a.staffingId} records={[]} ready={ready&&!busy}/>}</article>)}
 {message&&<p role="status">{message}</p>}</details>;
}
