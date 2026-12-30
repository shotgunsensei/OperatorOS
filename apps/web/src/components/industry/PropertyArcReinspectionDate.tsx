'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Condition={id:string;sourceHash:string;digest:string;nextDue:string;count:number};
type Attempt={id:string;receiptHash:string;inspectedOn:string};
type Command={expectedCount:number;attemptId:string;attemptHash:string;snapshotDigest:string;oldDueOn:string;newDueOn:string;reason:string;internalOnlyConfirmed:true};
type Pending={requestId:string;body:Command};
type Receipt=Omit<Command,'internalOnlyConfirmed'>&{conditionId:string;requestId:string;sourceHash:string;newDigest:string;sequence:number};
const box={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:10} as const;
export default function PropertyArcReinspectionDate({tenantId,condition,attempt,disabled,onChanged}:{tenantId:string;condition:Condition;attempt:Attempt;disabled:boolean;onChanged:()=>void}){
 const [busy,setBusy]=useState(false),[pending,setPending]=useState<Pending|null>(null),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,condition.id,condition.digest]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setBusy(false);setPending(null);setMessage('');};clear();
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[scope]);
 async function save(command:Pending,recover=false){
  if(active.current||disabled||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const c=new AbortController(),live=()=>!c.signal.aborted&&latest.current===scope&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=c;setBusy(true);setPending(command);setMessage('');
  async function call(readOnly:boolean){
   if(!live())throw Error();const r=await fetch('/api/modules/hoa-property-management/architectural-conditions/'+encodeURIComponent(condition.id)+'/reinspection-date/'+encodeURIComponent(command.requestId)+(readOnly?'/recover':''),{
    method:readOnly?'POST':'PUT',cache:'no-store',redirect:'error',credentials:'same-origin',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command.body)});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json() as Promise<Receipt>;
  }
  try{
   let r:Receipt;try{r=await call(recover);}catch{if(recover||!live())throw Error();r=await call(true);}
   if(r.conditionId!==condition.id||r.requestId!==command.requestId||r.sourceHash!==condition.sourceHash||!/^[a-f0-9]{64}$/.test(r.newDigest)||
     Object.keys(command.body).some(k=>k!=='internalOnlyConfirmed'&&command.body[k as keyof Command]!==r[k as keyof Receipt]))throw Error();
   if(live()){setPending(null);setMessage('Exact internal reinspection date revised. Original failed finding and recommendation retained.');onChanged();}
  }catch{if(live())setMessage('The original date revision is unconfirmed. Check its exact saved reference before another change.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(pending||busy||disabled)return;const f=new FormData(e.currentTarget),newDueOn=String(f.get('due')??'');
  if(f.get('confirmed')!=='on'||newDueOn===condition.nextDue||newDueOn<=attempt.inspectedOn)return;
  void save({requestId:crypto.randomUUID(),body:{expectedCount:condition.count,attemptId:attempt.id,attemptHash:attempt.receiptHash,snapshotDigest:condition.digest,
   oldDueOn:condition.nextDue,newDueOn,reason:String(f.get('reason')??'').trim(),internalOnlyConfirmed:true}});
 }
 return <section aria-label="Revise internal architectural reinspection date" style={box}>
  <h4>Revise scheduled reinspection date</h4><p>Current internal date: {condition.nextDue}. The original failed finding, first due date, recommendation and independent inspector remain unchanged. No legal deadline or notification.</p>
  {!pending&&<form style={box} onSubmit={submit}>
   <label>New internal reinspection date<input name="due" type="date" min={new Date().toISOString().slice(0,10)} max="2099-12-31" required disabled={busy||disabled}/></label>
   <label>Reinspection rescheduling reason<textarea name="reason" minLength={8} maxLength={500} rows={2} required disabled={busy||disabled}/></label>
   <label><input name="confirmed" type="checkbox" required disabled={busy||disabled}/> I verified this is only a change to the internal team's reinspection schedule.</label>
   <button style={buttonStyles.primary} disabled={busy||disabled}>Save exact reinspection date revision</button>
  </form>}
  {pending&&<><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void save(pending,true)}>Check saved date revision</button><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>{setPending(null);onChanged();}}>Discard local recovery and reopen condition</button></>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
