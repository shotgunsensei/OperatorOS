'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
export type TrackingEvent={followId:string;sourceDigest:string;checkpointDigest:string;directionDigest:string;requestId:string;sequence:number;previousDigest:string|null;priorDueOn:string;targetDueOn:string;reason:string;digest:string};
type Pin={sourceDigest:string;checkpointDigest:string;directionDigest:string;requestId:string;previousDigest:string|null;priorDueOn:string;targetDueOn:string;reason:string;confirmed:true};
export default function PropertyBoardTrackingTarget({tenantId,followId,sourceDigest,originalDue,history,checkpointDigest,directionDigest,canRevise,disabled,onChanged}:{tenantId:string;followId:string;sourceDigest:string;originalDue:string;history:TrackingEvent[];checkpointDigest?:string;directionDigest?:string;canRevise:boolean;disabled:boolean;onChanged:()=>void}){
  const [pending,setPending]=useState<Pin|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const target=history.at(-1),current=target?.targetDueOn??originalDue;
  async function save(command:Pin,recover=false){
    if(disabled||active.current||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setPending(command);setMessage('');
    try{
      const response=await fetch('/api/modules/hoa-property-management/board-followthrough/'+encodeURIComponent(followId)+'/progress/target'+(recover?'/recover':''),{method:recover?'POST':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;if(!response.ok){if([401,403,404].includes(response.status)||!pending&&!recover&&[400,409].includes(response.status))setPending(null);throw Error();}
      const event:TrackingEvent=await response.json();
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(event.followId!==followId||event.sourceDigest!==sourceDigest||event.requestId!==command.requestId||event.checkpointDigest!==command.checkpointDigest||event.directionDigest!==command.directionDigest||event.previousDigest!==command.previousDigest||event.priorDueOn!==command.priorDueOn||event.targetDueOn!==command.targetDueOn||event.reason!==command.reason||!/^[a-f0-9]{64}$/.test(event.digest))throw Error();
      setPending(null);setMessage('Exact internal tracking target recorded or recovered. Original signed and assignment dates and independent completion review remain intact.');onChanged();
    }catch{if(!ctl.signal.aborted)setMessage('The exact tracking target was not confirmed. Check the original before repeating the action.');}
    finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!canRevise||!checkpointDigest||!directionDigest||pending)return;const form=new FormData(event.currentTarget);
    if(form.get('confirm')!=='on')return;void save({sourceDigest,checkpointDigest,directionDigest,requestId:crypto.randomUUID(),previousDigest:target?.digest??null,priorDueOn:current,targetDueOn:String(form.get('date')),reason:String(form.get('reason')).trim(),confirmed:true});
  }
  return <section style={{...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'}}>
    <h4>Operational tracking target</h4><p>Original assigned due: {originalDue}. Current internal target: {current}. Only the internal work queue date changes; signed minutes and the original assignment are preserved.</p>
    {history.map(r=><p key={r.digest}>{r.priorDueOn} → {r.targetDueOn}: {r.reason}</p>)}
    {message&&<p role="status">{message}</p>}
    {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void save(pending,true)}>Check original target revision</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void save(pending)}>Retry exact target revision</button></>:canRevise&&<form onSubmit={submit} style={{display:'grid',gap:8}}>
      <label>New internal target date <input name="date" type="date" required disabled={busy||disabled}/></label>
      <label>Reason after current manager direction <textarea name="reason" minLength={5} maxLength={600} required rows={3} disabled={busy||disabled}/></label>
      <label><input name="confirm" type="checkbox" required disabled={busy||disabled}/> I reviewed the exact blocker and issued direction; revise internal tracking only.</label>
      <button style={buttonStyles.primary} disabled={busy||disabled}>Revise internal target date</button>
    </form>}
  </section>;
}
