'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
type Source={id:string;version:number;requestedDigest:string};
type Target={sequence:number;dueOn:string};
type Command={expectedVersion:number;documentDigest:string;expectedSequence:number;dueOn:string;reason:string;internalTargetConfirmed:true};
const pane={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
export default function PropertyPolicyPreparationTarget({tenantId,source,target,disabled,onChanged}:{tenantId:string;source:Source;target?:Target;disabled:boolean;onChanged:()=>void}){
 const {user,captureIdentity}=useAuth();const running=useRef<AbortController|null>(null);
 const [pending,setPending]=useState<{id:string;body:Command}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{const clear=()=>{running.current?.abort();running.current=null;setPending(null);setBusy(false);setMessage('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{running.current?.abort();running.current=null;document.removeEventListener('visibilitychange',hide);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);};},[tenantId,user,source.id,source.version,target?.sequence]);
 function save(cmd:{id:string;body:Command}){
  if(!user||disabled||running.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  const c=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';running.current=c;setBusy(true);setPending(cmd);setMessage('');
  void(async()=>{try{const r=await fetch('/api/modules/hoa-property-management/policy-records/requests/'+encodeURIComponent(source.id)+'/preparation-targets/'+encodeURIComponent(cmd.id),{method:'PUT',signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(cmd.body)});
   if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error();
   if(!r.ok){if([400,403,404,409].includes(r.status))setPending(null);throw Error();}
   const d=await r.json(),b=cmd.body;
   if(!current()||d.requestId!==source.id||d.eventId!==cmd.id||d.requestVersion!==b.expectedVersion||d.documentDigest!==b.documentDigest||d.sequence!==b.expectedSequence+1||d.dueOn!==b.dueOn||d.reason!==b.reason||!Number.isFinite(Date.parse(d.recordedAt)))throw Error();
   setPending(null);setMessage('Internal preparation target recorded. No release, notice or legal deadline changed.');onChanged();
  }catch{if(current())setMessage('Target not confirmed. Refresh current request or retry the exact original target.');}finally{if(running.current===c){running.current=null;setBusy(false);}}})();
 }
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(pending||busy||disabled)return;const f=new FormData(e.currentTarget);if(f.get('confirmed')!=='on')return;save({id:crypto.randomUUID(),body:{expectedVersion:source.version,documentDigest:source.requestedDigest,expectedSequence:target?.sequence??0,dueOn:String(f.get('due')),reason:String(f.get('reason')).trim(),internalTargetConfirmed:true}});}
 if(!user)return null;
 return <form style={pane} aria-label="Set internal preparation target" onSubmit={submit}>
 <h4>{target?'Revise internal preparation target':'Set an internal preparation target'}</h4><p>The assigned officer sees this operational target for the exact request. Previous target entries are preserved. No external release, legal deadline or notice.</p>
 <label>Internal target date<input name="due" type="date" min={new Date().toISOString().slice(0,10)} max="2099-12-31" required disabled={disabled||busy||!!pending}/></label>
 <label>Operational reason<textarea name="reason" minLength={8} maxLength={300} rows={2} required disabled={disabled||busy||!!pending} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <label><input name="confirmed" type="checkbox" required disabled={disabled||busy||!!pending}/> I reviewed this exact preparation request and confirm its internal target only.</label>
 {pending?<button type="button" disabled={disabled||busy} onClick={()=>save(pending)}>Retry same exact target receipt</button>:<button disabled={disabled||busy}>Save internal target</button>}
 {message&&<p role="status">{message}</p>}
 </form>;
}
