'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/worker-dispatch';
const reasons={running_late:'I expect to arrive late',unable_to_arrive_as_scheduled:'I cannot arrive as scheduled'} as const;
type Reason=keyof typeof reasons;
type View={tenantId:string;visitId:string;visitVersion:number;canReport:boolean;managerIncidentOpen:boolean;report:{id:string;reason:Reason;recordedAt:string;dispatchStatus:'open'|'closed_no_change'}|null};
const panel={...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export function PetWorkerDispatch({tenantId,visitId,visitVersion,ready}:{tenantId:string;visitId:string;visitVersion:number;ready:boolean}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[reason,setReason]=useState<Reason|''>(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,visitId,visitVersion,ready]),latest=useRef(scope);latest.current=scope;const pending=useRef<AbortController|null>(null);
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setReason('');setConfirmed(false);setMessage('');setBusy(false);};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 async function run(write=false){
  if(!user||!ready||pending.current||!navigator.onLine||getActiveTenantId()!==tenantId||write&&(!view?.canReport||!reason||!confirmed))return;
  const pin={visitId,visitVersion},ctl=new AbortController(),identity=captureIdentity(user),live=()=>identity()&&!ctl.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=ctl;setBusy(true);setView(null);setConfirmed(false);setMessage('');
  async function call(body?:object){if(!live())throw Error();const response=await fetch(endpoint+(body?'':'?'+new URLSearchParams({visitId,visitVersion:String(visitVersion)})),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return response.json() as Promise<View>;}
  try{if(write)try{await call({...pin,reason,confirmed:true});}catch{/* Only current exact read recovers; never automatically repeat. */}
   const v=await call();if(v.tenantId!==tenantId||v.visitId!==visitId||v.visitVersion!==visitVersion||typeof v.canReport!=='boolean'||typeof v.managerIncidentOpen!=='boolean'||v.report!==null&&(!uuid(v.report?.id)||!Object.hasOwn(reasons,v.report.reason)||!Number.isFinite(Date.parse(v.report.recordedAt))||!['open','closed_no_change'].includes(v.report.dispatchStatus))||v.canReport&&(v.report!==null||v.managerIncidentOpen)||v.report?.dispatchStatus==='open'&&!v.managerIncidentOpen)throw Error();
   if(live()){setView(v);setReason('');if(write)setMessage(v.report?.reason===reason?'Exact delay report is recorded in manager dispatch. Appointment remains unchanged.':'Delay report not confirmed. Reopen this exact appointment before trying again.');}
  }catch{if(live())setMessage('Current assigned appointment dispatch unavailable. Refresh before trying again.');}finally{if(pending.current===ctl){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 return <details style={panel} aria-label="Assigned worker delay report"><summary>Report a delay to dispatch</summary><p>Tell the manager if you expect late arrival or cannot arrive as scheduled. This opens a native manager dispatch incident without changing the appointment, assignment, credit or sending any external message. Use the separate access-blocker action when you cannot safely start service.</p>
  <button type="button" disabled={!ready||busy} style={button} onClick={()=>void run()}>Check exact appointment dispatch</button>
  {view&&<>{view.report?<><strong>{reasons[view.report.reason]}</strong><p>{view.report.dispatchStatus==='open'?'In manager dispatch review':'Manager closed the recorded incident without changing the appointment'} | {new Date(view.report.recordedAt).toLocaleString()}</p></>:view.managerIncidentOpen?<p>Manager dispatch already has an open incident. No second report can be opened.</p>:<p>No open manager dispatch incident for this appointment.</p>}
   {view.canReport&&<><label>Actual arrival expectation<select aria-label="Actual arrival expectation" style={{width:'100%',minHeight:44,boxSizing:'border-box'}} value={reason} onChange={e=>{setReason(e.target.value as Reason|'');setConfirmed(false);}}><option value="">Choose actual circumstance</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I personally confirm this arrival expectation for the exact appointment.</label><button type="button" style={button} disabled={!ready||busy||!reason||!confirmed} onClick={()=>void run(true)}>Record delay for manager dispatch</button></>}
  </>}{message&&<p role="status">{message}</p>}</details>;
}
