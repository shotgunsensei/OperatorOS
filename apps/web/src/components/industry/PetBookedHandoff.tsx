'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/booked-handoff';
type View={visitId:string;version:number;state:'acknowledged'|'not_acknowledged';canAcknowledge:boolean;acknowledgedAt:string|null};

export function PetBookedHandoff({tenantId,id,version,ready}:{tenantId:string;id:string;version:number;ready:boolean}){
  const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function check(write=false){
    if(!ready||pending.current||getActiveTenantId()!==tenantId||(write&&!view?.canAcknowledge))return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError(false);setView(null);
    try{
      const query=new URLSearchParams({visitId:id,expectedVersion:String(version)});
      const reply=await fetch(endpoint+(write?'':'?'+query),{method:write?'POST':'GET',cache:'no-store',credentials:'same-origin',
        headers:{'X-Tenant-Id':tenantId,...(write?{'Content-Type':'application/json'}:{})},signal:controller.signal,
        ...(write?{body:JSON.stringify({visitId:id,expectedVersion:version,reviewed:true})}:{})});
      if(!reply.ok)throw new Error();
      const next=await reply.json() as View;
      if(next.visitId!==id||next.version!==version||typeof next.canAcknowledge!=='boolean'||(next.state==='acknowledged'?
        (typeof next.acknowledgedAt!=='string'||!Number.isFinite(Date.parse(next.acknowledgedAt))||next.canAcknowledge):
        next.state!=='not_acknowledged'||next.acknowledgedAt!==null||write))throw new Error();
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch{if(!controller.signal.aborted)setError(true);}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  function acknowledge(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(new FormData(event.currentTarget).has('reviewed'))void check(true);
  }
  return <section aria-label="Appointment handoff acknowledgement">
    <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void check()}>Check appointment handoff</button>
    {error&&<p role="alert">The handoff response could not be verified. Check this appointment again before recording.</p>}
    {view&&<p role="status">{view.state==='acknowledged'?'Assigned worker read this appointment handoff. No visit change recorded.':
      'No acknowledgement for this exact appointment version.'}</p>}
    {view?.canAcknowledge&&<form onSubmit={acknowledge} aria-label="Acknowledge this exact appointment handoff">
      <label><input type="checkbox" name="reviewed" required/> I read the service handoff for this appointment.</label>
      <div><button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Record handoff acknowledgement</button></div>
    </form>}
  </section>;
}
