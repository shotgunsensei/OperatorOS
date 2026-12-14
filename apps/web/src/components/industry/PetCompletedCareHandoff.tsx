'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/completed-care-handoff';
const states={not_opened:'No handoff open',awaiting_worker:'Awaiting assigned worker acknowledgment',acknowledged:'Assigned worker acknowledged'};
const facts={water:'Water checklist marked for follow-up.',condition:'End-of-visit checklist marked for follow-up.',
  water_and_condition:'Water and end-of-visit checklist marked for follow-up.'};
type View={visitVersion:number;date:string;observation:keyof typeof facts;state:keyof typeof states;handoffId:string|null;
  acknowledgedAt:string|null;canOpen:boolean;canAcknowledge:boolean};
type Action='open'|'acknowledge';

export function PetCompletedCareHandoff({tenantId,visitId,version,ready}:{
  tenantId:string;visitId:string;version:number;ready:boolean;
}){
  const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const inFlight=useRef<AbortController|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);
  async function run(action?:Action){
    if(!ready||inFlight.current||getActiveTenantId()!==tenantId)return;
    if(action==='open'&&!view?.canOpen||action==='acknowledge'&&(!view?.canAcknowledge||!view.handoffId))return;
    const controller=new AbortController();inFlight.current=controller;
    setBusy(true);setError('');setView(null);
    const input={visitId,expectedVersion:version};
    const query='?'+new URLSearchParams({visitId,expectedVersion:String(version)});
    try{
      const res=await fetch(endpoint+(action?'':query),{method:action?'POST':'GET',credentials:'same-origin',cache:'no-store',
        signal:controller.signal,headers:{'X-Tenant-Id':tenantId,...(action?{'Content-Type':'application/json'}:{})},
        ...(action?{body:JSON.stringify({...input,action,...(action==='acknowledge'?{handoffId:view?.handoffId}:{})})}:{})});
      if(!res.ok)throw new Error('Could not load the current handoff. Refresh before retrying.');
      const next=await res.json() as View;
      if(next?.visitVersion!==version||!Object.hasOwn(states,next.state)||!Object.hasOwn(facts,next.observation)||
        typeof next.canOpen!=='boolean'||typeof next.canAcknowledge!=='boolean')throw new Error('Could not verify the handoff response.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not load the handoff.');}
    finally{if(!controller.signal.aborted){inFlight.current=null;setBusy(false);}}
  }
  return <section aria-label="Internal completed-care handoff" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Completed care handoff</strong>
    <p style={{color:semantic.textMuted}}>A separate manager can open a handoff for the assigned worker. Acknowledgment records review, not resolved care. Nothing is sent or shared with the household.</p>
    <button type="button" disabled={!ready||busy} style={buttonStyles.secondary} onClick={()=>void run()}>Check handoff status</button>
    {error&&<p role="alert">{error}</p>}
    {view&&<><p role="status">{states[view.state]}</p><p>{facts[view.observation]}</p>
      {view.canOpen&&<button type="button" disabled={!ready||busy} style={buttonStyles.primary} onClick={()=>void run('open')}>Open staff handoff</button>}
      {view.canAcknowledge&&<button type="button" disabled={!ready||busy} style={buttonStyles.primary} onClick={()=>void run('acknowledge')}>Acknowledge staff review</button>}
    </>}
  </section>;
}
