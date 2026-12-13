'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';

const endpoint='/api/modules/pet-service-manager/industry-operations/class-staffing';
const states={
  unverified_time:'Trainer readiness unknown: this occurrence has no verified time zone.',
  unconfirmed:'No trainer confirmed.',
  past_unconfirmed:'The class began without a trainer confirmation recorded.',
  confirmed:'Trainer confirmed for the recorded schedule.',
  needs_review:'Previously confirmed staffing needs review.',
};
type View={classVersion:number;state:keyof typeof states;staffingId?:string|null;qualificationId?:string|null;
  localDate?:string;localTime?:string;timeZone?:string};
export function PetClassStaffing({tenantId,session,qualified,ready}:{
  tenantId:string;session:IndustryRecord;qualified:IndustryRecord[];ready:boolean;
}){
  const [view,setView]=useState<View|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function run(action?:'confirm'|'release'){
    const chosen=qualified.find(row=>row.id===selected&&row.tenantId===tenantId);
    if(!ready||pending.current||getActiveTenantId()!==tenantId||
      action==='confirm'&&(!chosen||view?.state!=='unconfirmed')||action==='release'&&!view?.staffingId)return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');setView(null);
    try{
      const input={classId:session.id,classVersion:session.version};
      const url=action?endpoint:endpoint+'?'+new URLSearchParams({classId:session.id,classVersion:String(session.version)});
      const res=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:controller.signal,method:action?'POST':'GET',
        headers:{'X-Tenant-Id':tenantId,...(action?{'Content-Type':'application/json'}:{})},
        ...(action?{body:JSON.stringify({...input,action,...(action==='confirm'?{qualificationId:chosen?.id,
          qualificationVersion:chosen?.version}:{staffingId:view?.staffingId})})}:{})});
      if(!res.ok)throw new Error('The staffing decision was not confirmed. Check the current class, worker qualification and schedule.');
      const next=await res.json() as View;
      if(next?.classVersion!==session.version||!Object.hasOwn(states,next.state))throw new Error('Could not verify trainer staffing.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setView(next);
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not verify trainer staffing.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  const assigned=qualified.find(row=>row.id===view?.qualificationId);
  return <section aria-label="Class trainer staffing" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Trainer staffing</strong>
    <p style={{color:semantic.textMuted}}>Confirm a qualified trainer against recorded time off, confirmed classes and private visits on the service date. This is not attendance and doesn’t hold seats or send messages.</p>
    <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void run()}>Check trainer staffing</button>
    {error&&<p role="alert">{error}</p>}
    {view&&<>
      <p role="status">{states[view.state]}{view.state==='confirmed'&&assigned?' '+assigned.title+'.':''}</p>
      {view.state==='unconfirmed'&&qualified.length>0&&<form onSubmit={(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();void run('confirm');}}>
        <label>Trainer qualification <select required value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">Choose a dated qualification</option>
          {qualified.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>{' '}
        <button style={buttonStyles.primary} disabled={!ready||busy||!selected}>Confirm trainer</button>
      </form>}
      {view.staffingId&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void run('release')}>Release trainer staffing</button>}
    </>}
  </section>;
}
