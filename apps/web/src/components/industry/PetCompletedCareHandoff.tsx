'use client';

import {useEffect,useRef,useState} from 'react';
import {PetCareFollowThrough} from './PetCareFollowThrough';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/completed-care-handoff';
const states={not_opened:'No handoff open',awaiting_worker:'Awaiting assigned worker acknowledgment',acknowledged:'Assigned worker acknowledged'};
const facts={water:'Water checklist marked for follow-up.',condition:'End-of-visit checklist marked for follow-up.',
  water_and_condition:'Water and end-of-visit checklist marked for follow-up.'};
type View={visitId:string;visitVersion:number;date:string;observation:keyof typeof facts;state:keyof typeof states;handoffId:string|null;
  acknowledgedAt:string|null;canOpen:boolean;canAcknowledge:boolean};
type Action='open'|'acknowledge';
type Evidence={date:string;observation:keyof typeof facts};
export function completedCareHandoffEvidence(date:unknown,water:unknown,condition:unknown):Evidence|null{
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return null;
  const instant=new Date(date+'T00:00:00Z');
  if(!Number.isFinite(+instant)||instant.toISOString().slice(0,10)!==date)return null;
  const observation=water==='needs_followup'?(condition==='needs_followup'?'water_and_condition':'water'):
    condition==='needs_followup'?'condition':null;
  return observation?{date,observation}:null;
}

export function PetCompletedCareHandoff({tenantId,visitId,version,evidence,ready}:{
  tenantId:string;visitId:string;version:number;evidence:Evidence|null;ready:boolean;
}){
  const [response,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const view=evidence&&response?.visitId===visitId&&response.visitVersion===version&&response.date===evidence.date&&
    response.observation===evidence.observation?response:null;
  const inFlight=useRef<AbortController|null>(null);
  useEffect(()=>()=>inFlight.current?.abort(),[]);
  async function run(action?:Action){
    if(!ready||!evidence||inFlight.current||getActiveTenantId()!==tenantId)return;
    if(action==='open'&&!view?.canOpen||action==='acknowledge'&&(!view?.canAcknowledge||!view.handoffId))return;
    const controller=new AbortController();inFlight.current=controller;
    setBusy(true);setError('');setView(null);
    const {date,observation}=evidence;
    const input={visitId,expectedVersion:version};
    const query='?'+new URLSearchParams({visitId,expectedVersion:String(version)});
    const expectedHandoff=view?.handoffId;
    let uncertain=Boolean(action);
    const current=()=>!controller.signal.aborted&&getActiveTenantId()===tenantId;
    const matchesAction=(next:View)=>action==='open'?next.state!=='not_opened':
      action==='acknowledge'?next.state==='acknowledged'&&next.handoffId===expectedHandoff:true;
    async function read(mutation?:Action){
      const res=await fetch(endpoint+(mutation?'':query),{method:mutation?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
        signal:controller.signal,headers:{'X-Tenant-Id':tenantId,...(mutation?{'Content-Type':'application/json'}:{})},
        ...(mutation?{body:JSON.stringify({...input,action:mutation,...(mutation==='acknowledge'?{handoffId:expectedHandoff}:{})})}:{})});
      if(!res.ok){
        if(mutation&&res.status>=400&&res.status<500&&res.status!==408)uncertain=false;
        throw new Error();
      }
      const next=await res.json() as View;
      if(next?.visitId!==visitId||next.visitVersion!==version||next.date!==date||next.observation!==observation||!Object.hasOwn(states,next.state)||!Object.hasOwn(facts,next.observation)||
        typeof next.canOpen!=='boolean'||typeof next.canAcknowledge!=='boolean'||
        (next.canOpen&&next.state!=='not_opened')||(next.canAcknowledge&&next.state!=='awaiting_worker')||
        (next.state==='not_opened'?next.handoffId!==null:typeof next.handoffId!=='string'||!next.handoffId)||
        (next.state==='acknowledged'?typeof next.acknowledgedAt!=='string'||!Number.isFinite(Date.parse(next.acknowledgedAt)):next.acknowledgedAt!==null)||
        (mutation&&!matchesAction(next)))throw new Error();
      return next;
    }
    try{
      const next=await read(action);
      if(current())setView(next);
    }catch{
      if(!current())return;
      if(uncertain){
        try{
          const next=await read();
          if(!current())return;
          if(matchesAction(next)){setView(next);return;}
        }catch{/* An unavailable or different receipt cannot confirm the action. */}
      }
      if(current())setError('Could not verify the handoff response. Check this visit again before taking another action.');
    }
    finally{if(!controller.signal.aborted){inFlight.current=null;setBusy(false);}}
  }
  return <section aria-label="Internal completed-care handoff" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Completed care handoff</strong>
    <p style={{color:semantic.textMuted}}>A separate manager can open a handoff for the assigned worker. Acknowledgment records review, not resolved care. Nothing is sent or shared with the household.</p>
    <button type="button" disabled={!ready||!evidence||busy} style={buttonStyles.secondary} onClick={()=>void run()}>Check handoff status</button>
    {error&&<p role="alert">{error}</p>}
    {view&&<><p role="status">{states[view.state]}</p><p>{facts[view.observation]}</p>
      {view.canOpen&&<button type="button" disabled={!ready||!evidence||busy} style={buttonStyles.primary} onClick={()=>void run('open')}>Open staff handoff</button>}
      {view.state==='acknowledged'&&view.handoffId&&view.acknowledgedAt&&<PetCareFollowThrough key={view.handoffId}
        tenantId={tenantId} visitId={visitId} version={version} handoffId={view.handoffId} acknowledgedAt={view.acknowledgedAt}
        date={view.date} observation={view.observation} ready={ready}/>}
      {view.canAcknowledge&&<button type="button" disabled={!ready||!evidence||busy} style={buttonStyles.primary} onClick={()=>void run('acknowledge')}>Acknowledge staff review</button>}
    </>}
  </section>;
}
