'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {cardStyle,buttonStyles} from '@/lib/design-tokens';
const endpoint='/api/modules/pet-service-manager/industry-operations/active-care-support';
const reasons={access_logistics:'Access or site logistics',equipment_unavailable:'Equipment unavailable',schedule_conflict:'Schedule conflict',procedure_clarification:'Procedure clarification'} as const;
const outcomes={operational_support_arranged:'Operational support arranged',additional_review_needed:'Additional review needed',existing_completion_workflow:'Use existing visit completion workflow'} as const;
type Reason=keyof typeof reasons;type Outcome=keyof typeof outcomes;
type Entry={id:string;commandId:string;reason:Reason;recordedAt:string;response:{id:string;commandId:string;outcome:Outcome;recordedAt:string}|null;acknowledgment:{id:string;commandId:string;recordedAt:string}|null};
type View={tenantId:string;visitId:string;visitVersion:number;visitStatus:string;canRequest:boolean;canRespond:boolean;canAcknowledge:boolean;requests:Entry[]};
type Command={visitId:string;visitVersion:number;commandId:string;confirmed:true}&({action:'request';reason:Reason}|{action:'respond';requestId:string;outcome:Outcome}|{action:'acknowledge';requestId:string;responseId:string});
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const,button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v),recorded=(v:{id:string;commandId:string;recordedAt:string})=>uuid(v.id)&&uuid(v.commandId)&&Number.isFinite(Date.parse(v.recordedAt));
export function PetActiveCareSupport({tenantId,visitId,version,status,ready}:{tenantId:string;visitId:string;version:number;status:string;ready:boolean}){
 const {user,captureIdentity}=useAuth(),[view,setView]=useState<View|null>(null),[reason,setReason]=useState<Reason|''>(''),[outcome,setOutcome]=useState<Outcome|''>(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantId,user?.id,visitId,version,status,ready]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setView(null);setReason('');setOutcome('');setChecked(false);setBusy(false);setAttempt(null);setNotice('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const last=view?.requests.at(-1),pin={visitId,visitVersion:version};
 async function run(action?:'request'|'respond'|'acknowledge'|'recover'){
  if(!user||!ready||pending.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible'||action==='recover'&&!attempt||action&&action!=='recover'&&(!!attempt||!checked)||!action&&!!attempt)return;
  let cmd:Command|null=null;const shared={...pin,commandId:crypto.randomUUID(),confirmed:true as const};
  if(action==='request'){if(!view?.canRequest||!reason)return;cmd={...shared,action,reason};}if(action==='respond'){if(!view?.canRespond||!last||!outcome)return;cmd={...shared,action,requestId:last.id,outcome};}if(action==='acknowledge'){if(!view?.canAcknowledge||!last?.response)return;cmd={...shared,action,requestId:last.id,responseId:last.response.id};}if(action==='recover')cmd=attempt;
  const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';pending.current=c;setBusy(true);setChecked(false);setNotice('');if(cmd)setAttempt(cmd);
  async function call(body?:object){const r=await fetch(endpoint+(body?'':'?'+new URLSearchParams({visitId,visitVersion:String(version)})),{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<View>;}
  try{if(cmd&&action!=='recover')try{await call(cmd);}catch{/* read exact receipt only */}const data=await call();
   if(data.tenantId!==tenantId||data.visitId!==visitId||data.visitVersion!==version||data.visitStatus!==status||!Array.isArray(data.requests)||data.requests.length>6||new Set(data.requests.map(r=>r.id)).size!==data.requests.length||[data.canRequest,data.canRespond,data.canAcknowledge].some(v=>typeof v!=='boolean')||data.requests.some(r=>!recorded(r)||!Object.hasOwn(reasons,r.reason)||r.response&&(!recorded(r.response)||!Object.hasOwn(outcomes,r.response.outcome))||r.acknowledgment&&(!r.response||!recorded(r.acknowledgment))))throw Error();
   if(cmd&&!data.requests.some(r=>cmd!.action==='request'?r.commandId===cmd!.commandId&&r.reason===cmd!.reason:cmd!.action==='respond'?r.id===cmd!.requestId&&r.response?.commandId===cmd!.commandId&&r.response.outcome===cmd!.outcome:r.id===cmd!.requestId&&r.response?.id===cmd!.responseId&&r.acknowledgment?.commandId===cmd!.commandId))throw Error();
   if(live()){setView(data);setAttempt(null);setReason('');setOutcome('');if(cmd)setNotice('Exact internal support action recorded. Visit and owner report remain unchanged.');}
  }catch{if(live())setNotice(cmd?'Support action not confirmed. Recheck the exact saved action; do not submit a duplicate.':'Current exact operational support unavailable.');}finally{if(pending.current===c){pending.current=null;setBusy(false);}}
 }
 if(!user||getActiveTenantId()!==tenantId)return null;
 const locked=busy||!ready||!!attempt;
 return <details aria-label="In-service operational support" style={panel}><summary>In-service operational support</summary><p>Internal operational request, manager response and worker acknowledgment. No personal or clinical details, outside messages, automatic care decisions or visit updates. Use normal emergency procedures if immediate safety is involved.</p><button type="button" style={button} disabled={locked} onClick={()=>void run()}>Review exact support state</button>
 {view&&<>{view.requests.map(r=><article key={r.id} style={panel}><strong>{reasons[r.reason]}</strong><small>{new Date(r.recordedAt).toLocaleString()}</small><p>{r.response?outcomes[r.response.outcome]:'Awaiting independent manager review'}</p>{r.acknowledgment&&<p>Worker acknowledged response.</p>}</article>)}
 {view.canRequest&&<div role="group" aria-label="Operational support reason">{Object.entries(reasons).map(([k,v])=><button key={k} type="button" style={button} disabled={locked} aria-pressed={reason===k} onClick={()=>{setReason(k as Reason);setChecked(false);}}>{v}</button>)}</div>}
 {view.canRespond&&<div role="group" aria-label="Manager support response">{Object.entries(outcomes).map(([k,v])=><button key={k} type="button" style={button} disabled={locked} aria-pressed={outcome===k} onClick={()=>{setOutcome(k as Outcome);setChecked(false);}}>{v}</button>)}</div>}
 {(view.canRequest||view.canRespond||view.canAcknowledge)&&<label><input type="checkbox" checked={checked} disabled={locked||view.canRequest&&!reason||view.canRespond&&!outcome} onChange={e=>setChecked(e.target.checked)}/> Confirm this exact operational action or acknowledgment, with no clinical inference.</label>}
 {view.canRequest&&<button type="button" style={buttonStyles.primary} disabled={locked||!reason||!checked} onClick={()=>void run('request')}>Request internal operational support</button>}
 {view.canRespond&&<button type="button" style={buttonStyles.primary} disabled={locked||!outcome||!checked} onClick={()=>void run('respond')}>Record exact manager support response</button>}
 {view.canAcknowledge&&<button type="button" style={buttonStyles.primary} disabled={locked||!checked} onClick={()=>void run('acknowledge')}>Acknowledge exact support response</button>}</>}
 {attempt&&<button type="button" style={button} disabled={busy||!ready} onClick={()=>void run('recover')}>Recheck exact support action</button>}{notice&&<p role="status">{notice}</p>}
 </details>;
}
