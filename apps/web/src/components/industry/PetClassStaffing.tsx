'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {matchesPetClassStaffingReceipt} from './pet-class-staffing-receipt';

const endpoint='/api/modules/pet-service-manager/industry-operations/class-staffing';
const states={
  unverified_time:'Trainer readiness unknown: this occurrence has no verified time zone.',
  unconfirmed:'No trainer confirmed.',
  past_unconfirmed:'The class began without a trainer confirmation recorded.',
  confirmed:'Trainer confirmed for the recorded schedule.',
  needs_review:'Previously confirmed staffing needs review.',
};
type View={classVersion:number;state:keyof typeof states;staffingId?:string|null;qualificationId?:string|null;
  localDate?:string;localTime?:string;timeZone?:string;canReplace?:boolean;response?:{decision:'acknowledged'|'unavailable'|'clarification_needed';recordedAt:string}};
type Props={tenantId:string;session:IndustryRecord;qualified:IndustryRecord[];ready:boolean};
export function PetClassStaffing(props:Props){
  if(!props.ready)return <section aria-label="Class trainer staffing" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Trainer staffing</strong>
    <p role="status">Reload the current roster before checking trainer staffing.</p>
  </section>;
  // Unmounting the current check clears its receipt and aborts any pending read.
  return <CurrentTrainerStaffing {...props}/>;
}
function CurrentTrainerStaffing({tenantId,session,qualified,ready}:Props){
  const [view,setView]=useState<View|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [replacing,setReplacing]=useState(false),[replacementReason,setReplacementReason]=useState('trainer_unavailable'),
    [notice,setNotice]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function run(action?:'confirm'|'release'|'replace'){
    const chosen=qualified.find(row=>row.id===selected&&row.tenantId===tenantId);
    if(!ready||pending.current||getActiveTenantId()!==tenantId||
      action==='confirm'&&(!chosen||view?.state!=='unconfirmed')||action==='release'&&!view?.staffingId||
      action==='replace'&&(!chosen||!view?.staffingId||!view.canReplace||chosen.id===view.qualificationId))return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');setNotice('');setView(null);
    try{
      const input={classId:session.id,classVersion:session.version};
      const url=action?endpoint:endpoint+'?'+new URLSearchParams({classId:session.id,classVersion:String(session.version)});
      const res=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:controller.signal,method:action?'POST':'GET',
        headers:{'X-Tenant-Id':tenantId,...(action?{'Content-Type':'application/json'}:{})},
        ...(action?{body:JSON.stringify({...input,action,...(action==='release'?{staffingId:view?.staffingId}:{qualificationId:chosen?.id,qualificationVersion:chosen?.version,
          ...(action==='replace'?{staffingId:view?.staffingId,reason:replacementReason}:{})})})}:{})});
      if(!res.ok)throw new Error('The staffing decision was not confirmed. Check the current class, worker qualification and schedule.');
      const next=await res.json() as View;
      const slot={...input,localDate:session.data.date,localTime:session.data.startTime,timeZone:session.data.timeZone};
      const intent=action?{action,qualificationId:chosen?.id,priorStaffingId:view?.staffingId} as const:{action:'read'} as const;
      if(!matchesPetClassStaffingReceipt(next,slot,intent))
        throw new Error(action?'No staffing change could be confirmed. Check trainer staffing before trying again.':'Could not verify trainer staffing for this exact class.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId){
        setView(next);setReplacing(false);setSelected('');
        if(action==='replace')setNotice('Trainer replaced. Seats, attendance and class time did not change.');
      }
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not verify trainer staffing.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  const assigned=qualified.find(row=>row.id===view?.qualificationId);
  return <section aria-label="Class trainer staffing" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Trainer staffing</strong>
    <p style={{color:semantic.textMuted}}>Confirm a qualified trainer against recorded time off, confirmed classes and private visits on the service date. This is not attendance and doesn’t hold seats or send messages.</p>
    <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void run()}>Check trainer staffing</button>
    {error&&<p role="alert">{error}</p>}
    {notice&&<p>{notice}</p>}
    {view&&<>
      <p role="status">{states[view.state]}{view.state==='confirmed'&&assigned?' '+assigned.title+'.':''}</p>
      {view.response&&<p>Assigned trainer response: {view.response.decision==='acknowledged'?'Can cover this class':view.response.decision==='unavailable'?'Unavailable - review replacement':'Clarification needed'}.</p>}
      {view.state==='unconfirmed'&&qualified.length>0&&<form onSubmit={(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();void run('confirm');}}>
        <label>Trainer qualification <select required value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">Choose a dated qualification</option>
          {qualified.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>{' '}
        <button style={buttonStyles.primary} disabled={!ready||busy||!selected}>Confirm trainer</button>
      </form>}
      {view.canReplace&&qualified.some(row=>row.id!==view.qualificationId)&&
        <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} aria-expanded={replacing}
          onClick={()=>{setReplacing(!replacing);setSelected('');}}>Choose replacement trainer</button>}
      {replacing&&view.canReplace&&<form aria-label="Replace trainer staffing"
        onSubmit={(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();void run('replace');}}>
        <p>The original trainer remains scheduled unless the new trainer passes verification.</p>
        <label>Replacement qualification <select required value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">Choose a different qualification</option>
          {qualified.filter(row=>row.id!==view.qualificationId).map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>{' '}
        <label>Replacement reason <select value={replacementReason} onChange={event=>setReplacementReason(event.target.value)}>
          <option value="trainer_unavailable">Original trainer unavailable</option>
          <option value="schedule_change">Scheduling change</option>
          <option value="qualification_change">Qualification change</option>
        </select></label>{' '}
        <button style={buttonStyles.primary} disabled={!ready||busy||!selected}>Confirm trainer replacement</button>
      </form>}
      {view.staffingId&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void run('release')}>Release trainer staffing</button>}
    </>}
  </section>;
}
