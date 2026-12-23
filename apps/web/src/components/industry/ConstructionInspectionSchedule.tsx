'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {inspectionDateShortcuts,inspectionReasonShortcut} from './permit-inspection-quick-picks';
import {makePendingInspectionMove,exactInspectionMoveResult,inspectionMoveScopeMatches,type PendingInspectionMove} from './permit-exact-inspection-move';
type Authority={id:string;version:number;date:string;reference:string;outcome:string};
type State={id:string;version:number;permitVersion:number;date:string;status:string;authorityRecord:Authority|null;canMove:boolean};
type Move={id:string;sha256:string;projectId:string;inspectionId:string;permitVersion:number;originalDate:string;newDate:string;reason:string;inspectionVersionBefore:number;inspectionVersionAfter:number;
  movedAt:string;authorityRecord:Authority|null;authorityBookingRecorded:false};
type Report={current:State;history:Move[]};
type CapacityScope={projectId:string;inspectionId:string;assigneeId:string;inspectionVersion:number;permitVersion:number;
  authorityAttemptId:string|null;authorityAttemptVersion:number|null};
type Window={startsAt:string|null;endsAt:string|null};
const dateLabel=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'});
type Capacity={checkedAt:string;currentDate:string;authorityBookingVerified:false;holdsCreated:0;scope:CapacityScope;
  windows:{startsAt:string;endsAt:string;crew:number;warranty:number;unknown:boolean;status:'overlap'|'unknown'|'no_recorded_overlap'}[]};
function matchesCapacity(result:Capacity,scope:CapacityScope,date:string,windows:Window[]){
  if(!result?.scope||Object.keys(scope).some(key=>result.scope[key as keyof CapacityScope]!==scope[key as keyof CapacityScope])||
    result.currentDate!==date||result.holdsCreated!==0||result.authorityBookingVerified!==false||
    typeof result.checkedAt!=='string'||!Number.isFinite(Date.parse(result.checkedAt))||
    new Date(result.checkedAt).toISOString()!==result.checkedAt||
    !Array.isArray(result.windows)||result.windows.length!==windows.length)return false;
  return result.windows.every((row,i)=>Boolean(row&&row.startsAt===windows[i].startsAt&&row.endsAt===windows[i].endsAt&&
    Number.isSafeInteger(row.crew)&&Number.isSafeInteger(row.warranty)&&row.crew>=0&&row.warranty>=0&&row.crew+row.warranty<=300&&
    typeof row.unknown==='boolean'&&row.status===(row.crew||row.warranty?'overlap':row.unknown?'unknown':'no_recorded_overlap')));
}
type Worker={id:string;name:string};
const validVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const validDay=(value:unknown):value is string=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const stamp=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
};
const hasText=(v:unknown):v is string=>typeof v==='string'&&Boolean(v.trim());
function verifiedTeam(value:unknown):Worker[]{
  if(!Array.isArray(value))throw Error('The Permit team response could not be verified.');
  const seen=new Set<string>();
  const result:Worker[]=[];
  for(const row of value){
    if(!row||!hasText(row.id)||!hasText(row.name)||seen.has(row.id))throw Error('The Permit team response could not be verified.');
    seen.add(row.id);result.push({id:row.id,name:row.name});
  }
  return result;
}
const validAuthority=(row:Authority|null)=>row===null||Boolean(row&&hasText(row.id)&&validVersion(row.version)&&
  validDay(row.date)&&hasText(row.reference)&&hasText(row.outcome));
function scopedMove(move:Move|undefined,projectId:string,inspectionId:string):move is Move{
  return Boolean(move&&move.projectId===projectId&&move.inspectionId===inspectionId&&hasText(move.id)&&
    typeof move.sha256==='string'&&/^[a-f0-9]{64}$/.test(move.sha256)&&validVersion(move.permitVersion)&&
    validVersion(move.inspectionVersionBefore)&&move.inspectionVersionAfter===move.inspectionVersionBefore+1&&
    validDay(move.originalDate)&&validDay(move.newDate)&&move.newDate!==move.originalDate&&hasText(move.reason)&&
    typeof move.movedAt==='string'&&Number.isFinite(Date.parse(move.movedAt))&&move.authorityBookingRecorded===false&&validAuthority(move.authorityRecord));
}

export function ConstructionInspectionSchedule({tenantId,projectId,inspectionId,canWrite,sourceRevision,restoreNotice,onSaved,onClose}:{
  tenantId:string;projectId:string;inspectionId:string;canWrite:boolean;sourceRevision:string;restoreNotice?:string;
  onSaved:(confirmation:{version:number;notice:string})=>void;onClose:()=>void;
}){
  const [opened,setOpened]=useState(Boolean(restoreNotice)),[report,setReport]=useState<Report>(),[rev,setRev]=useState(0);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(restoreNotice??'');
  const [team,setTeam]=useState<Worker[]>([]),[capacity,setCapacity]=useState<Capacity>(),[capacityError,setCapacityError]=useState(''),[checking,setChecking]=useState(false);
  const compareRequest=useRef<AbortController>();
  const moveDate=useRef<HTMLInputElement>(null), moveReview=useRef<HTMLInputElement>(null), moveReason=useRef<HTMLTextAreaElement>(null);
  const [unconfirmed,setUnconfirmed]=useState(false);
  function clearComparison(){
    compareRequest.current?.abort();compareRequest.current=undefined;setCapacity(undefined);setCapacityError('');setChecking(false);
  }
  const busy=useRef(false),pending=useRef<PendingInspectionMove>();
  const activeScope=useRef({tenantId,projectId,inspectionId});activeScope.current={tenantId,projectId,inspectionId};
  useEffect(()=>{if(pending.current&&!inspectionMoveScopeMatches(pending.current,{tenantId,projectId,inspectionId})){
    pending.current=undefined;setUnconfirmed(false);setReport(undefined);setNotice('');
  }},[tenantId,projectId,inspectionId]);
  const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspections/'+encodeURIComponent(inspectionId)+'/schedule-moves';
  class MoveRequestError extends Error{constructor(readonly status:number,message:string){super(message);}}
  async function api<T>(ops:RequestInit={},target=path):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this inspection.');
    const r=await fetch(target,{...ops,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await r.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this inspection.');
    if(!r.ok)throw new MoveRequestError(r.status,typeof body?.error==='string'?body.error:'The inspection move could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();
    setReport(undefined);setError('');clearComparison();setTeam([]);
    if(canWrite)void api<{team:unknown}>({signal:c.signal},'/api/modules/permit-warranty/inspection-corrections/team')
      .then(x=>{
        if(c.signal.aborted)return;
        const verified=verifiedTeam(x?.team);
        setTeam(verified);
      })
      .catch(()=>{if(!c.signal.aborted)setCapacityError('The Permit team could not be verified. Reload this schedule.');});
    void api<Report>({signal:c.signal}).then(x=>{
      if(c.signal.aborted)return;
      const current=x?.current;
      if(current?.id!==inspectionId||!validVersion(current.version)||!validVersion(current.permitVersion)||!validDay(current.date)||
        typeof current.canMove!=='boolean'||(current.canMove&&current.status!=='scheduled')||!validAuthority(current.authorityRecord)||
        !Array.isArray(x.history)||x.history.length>50||x.history.some(move=>!scopedMove(move,projectId,inspectionId)||
          move.inspectionVersionAfter>current.version))throw Error('This history does not match the selected inspection.');
      setReport(x);
    })
      .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'The schedule history did not load.');});
    return ()=>{c.abort();compareRequest.current?.abort();};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[path,tenantId,sourceRevision,opened,rev,canWrite]);
  function setWindowDuration(form:HTMLFormElement|null,index:1|2,minutes:30|60){
    if(!form||!canWrite||!report?.current.canMove||working||checking||unconfirmed)return;
    clearComparison();
    const start=form.elements.namedItem('start'+index),end=form.elements.namedItem('end'+index);
    if(!(start instanceof HTMLInputElement)||!(end instanceof HTMLInputElement))return;
    const startTime=Date.parse(start.value+'Z');
    const label=index===1?'first':'second';
    if(!Number.isFinite(startTime)){
      setCapacityError('Choose the '+label+' UTC start before setting a duration.');
      start.focus();return;
    }
    const endValue=new Date(startTime+minutes*60_000).toISOString().slice(0,16);
    if(endValue.slice(0,10)!==start.value.slice(0,10)){
      setCapacityError('This duration crosses UTC midnight. Choose a shorter window or an earlier start.');
      start.focus();return;
    }
    end.value=endValue;end.focus();
  }
  async function compare(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canWrite||!report?.current.canMove||working||unconfirmed)return;
    clearComparison();
    const ctrl=new AbortController();compareRequest.current=ctrl;setChecking(true);
    const f=new FormData(e.currentTarget),state=report.current;
    const time=(name:string)=>{const v=String(f.get(name)??'');return v?new Date(v+'Z').toISOString():null;};
    try{
      const first={startsAt:time('start1'),endsAt:time('end1')},second={startsAt:time('start2'),endsAt:time('end2')};
      if(!first.startsAt||!first.endsAt||Boolean(second.startsAt)!==Boolean(second.endsAt))throw new Error('Enter both times for each alternative.');
      const assigneeId=String(f.get('worker')??'');
      if(!team.some(worker=>worker.id===assigneeId))throw new Error('Choose a listed Permit worker.');
      const windows=second.startsAt?[first,second]:[first];
      for(const [i,window] of windows.entries()){
        const label=i===0?'First':'Second';
        const duration=Date.parse(window.endsAt!)-Date.parse(window.startsAt!);
        let issue='';
        if(duration<=0)issue=label+' window must end after it starts.';
        else if(window.startsAt!.slice(0,10)!==window.endsAt!.slice(0,10)||duration>16*3_600_000)
          issue=label+' window must stay on one UTC date and last at most 16 hours.';
        if(issue){
          const end=e.currentTarget.elements.namedItem('end'+(i+1));
          if(end instanceof HTMLInputElement)end.focus();
          throw new Error(issue);
        }
      }
      if(second.startsAt&&first.startsAt===second.startsAt&&first.endsAt===second.endsAt)
        throw new Error('Enter two distinct UTC windows, or leave the second one blank.');
      const scope={projectId,inspectionId,assigneeId,inspectionVersion:state.version,permitVersion:state.permitVersion,
        authorityAttemptId:state.authorityRecord?.id??null,authorityAttemptVersion:state.authorityRecord?.version??null};
      const result=await api<Capacity>({signal:ctrl.signal,method:'POST',body:JSON.stringify({
        assigneeId,expectedVersion:scope.inspectionVersion,expectedPermitVersion:scope.permitVersion,expectedDate:state.date,
        expectedAuthorityAttemptId:scope.authorityAttemptId,expectedAuthorityAttemptVersion:scope.authorityAttemptVersion,windows,
      })},path+'/compare');
      if(ctrl.signal.aborted)return;
      if(!matchesCapacity(result,scope,state.date,windows))
        throw new Error('Could not verify this comparison for the selected worker and windows. Compare again.');
      setCapacity(result);
    }catch(e){if(!ctrl.signal.aborted)setCapacityError(e instanceof Error?e.message:'Comparison unavailable.');}
    finally{if(!ctrl.signal.aborted)setChecking(false);}
  }
  async function submitPending(command:PendingInspectionMove){
    if(!canWrite||busy.current||pending.current!==command||getActiveTenantId()!==tenantId||
      !inspectionMoveScopeMatches(command,{tenantId,projectId,inspectionId}))return;
    clearComparison();busy.current=true;setWorking(true);setUnconfirmed(true);setError('');setNotice('');
    try{
      const saved=await api<{move:Move}>({method:'POST',body:JSON.stringify(command.input)});
      if(!inspectionMoveScopeMatches(command,activeScope.current)||getActiveTenantId()!==tenantId)return;
      const move=saved?.move;
      if(!scopedMove(move,projectId,inspectionId)||!exactInspectionMoveResult(move,command))
        throw Error('Could not verify the exact move receipt. Retry the same move or reload the inspection.');
      const confirmedNotice='Internal slot moved to '+move.newDate+'. No authority booking or notice was created.';
      pending.current=undefined;setUnconfirmed(false);setReport(undefined);setNotice(confirmedNotice);
      onSaved({version:move.inspectionVersionAfter,notice:confirmedNotice});
    }catch(e){
      if(!inspectionMoveScopeMatches(command,activeScope.current)||getActiveTenantId()!==tenantId)return;
      if(e instanceof MoveRequestError&&[400,409].includes(e.status)){
        pending.current=undefined;setUnconfirmed(false);setReport(undefined);
        setNotice('The request was rejected or the schedule changed. Rechecking the current schedule and move history before another draft. This does not establish whether an earlier move was recorded.');
        setRev(n=>n+1);
      }else setError(e instanceof Error?e.message:'Reload or retry the exact same move.');
    }finally{setWorking(false);busy.current=false;}
  }
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canWrite||!report?.current.canMove||busy.current||unconfirmed||pending.current||!moveReview.current?.checked)return;
    const f=new FormData(e.currentTarget);
    const command=makePendingInspectionMove({tenantId,projectId,inspectionId},report.current,String(f.get('next')??''),String(f.get('reason')??''),crypto.randomUUID());
    if(!command){setError('Choose a different valid internal date and enter the reason before recording.');return;}
    pending.current=command;
    await submitPending(command);
  }
  const canCarryDate=canWrite&&report?.current.canMove&&capacity?.scope.inspectionVersion===report.current.version
    &&capacity.scope.permitVersion===report.current.permitVersion&&capacity.currentDate===report.current.date;
  const carryDates=canCarryDate?[...new Set(capacity.windows
    .filter(row=>row.status==='no_recorded_overlap'&&!row.unknown)
    .map(row=>row.startsAt.slice(0,10)).filter(day=>validDay(day)&&day!==report.current.date))]:[];
  function clearMoveReview(){
    if(moveReview.current)moveReview.current.checked=false;
  }
  function carryDate(day:string){
    if(working||checking||unconfirmed||getActiveTenantId()!==tenantId||!carryDates.includes(day)||!moveDate.current)return;
    moveDate.current.value=day;
    clearMoveReview();
    moveDate.current.focus();
  }
  const quickDates=report?inspectionDateShortcuts(report.current.date):null;
  function chooseDate(day:string){
    if(working||checking||unconfirmed||getActiveTenantId()!==tenantId||!moveDate.current)return;
    moveDate.current.value=day;clearMoveReview();moveDate.current.focus();
  }
  function chooseReason(reason:string){
    if(working||unconfirmed||getActiveTenantId()!==tenantId||!moveReason.current)return;
    const next=inspectionReasonShortcut(moveReason.current.value,reason);
    if(next!==moveReason.current.value){moveReason.current.value=next;clearMoveReview();}
    moveReason.current.focus();
  }
  return <details open={opened} style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>{
    const next=e.currentTarget.open;if(!next&&(working||unconfirmed)){e.currentTarget.open=true;setOpened(true);return;}setOpened(next);
    if(!next){setNotice('');onClose();}
  }}>
    <summary>Internal inspection schedule and move history</summary>
    <p>Move the job’s internal planning date. This does not book, cancel, or confirm an authority visit.</p>
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>{pending.current=undefined;setUnconfirmed(false);setReport(undefined);setNotice('');setRev(n=>n+1);}}>Reload inspection schedule</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {opened&&!error&&!report&&<p>Checking the exact current date and prior authority record…</p>}
    {report&&<>
      <p><strong>Current internal date: {report.current.date}</strong> · Inspection version {report.current.version}</p>
      {report.current.authorityRecord?<p>Most recent authority attempt already on file:
        {' '}{report.current.authorityRecord.date} · {report.current.authorityRecord.reference} · {report.current.authorityRecord.outcome.replaceAll('_',' ')}.</p>
        :<p>No authority attempt reference is recorded on this inspection.</p>}
      {canWrite&&report.current.canMove&&<form key={report.current.version} style={{display:'grid',gap:space.sm,maxWidth:'34rem'}} onSubmit={e=>void save(e)}>
        <label>New internal inspection date <input ref={moveDate} name="next" type="date" required readOnly={working||unconfirmed} onChange={clearMoveReview}/></label>
        {quickDates&&<div role="group" aria-label="Internal inspection date shortcuts" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||checking||unconfirmed} onClick={()=>chooseDate(quickDates.nextWeekday)}>Next weekday</button>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={working||checking||unconfirmed} onClick={()=>chooseDate(quickDates.oneWeek)}>One week later</button>
          <small>Based on the recorded internal date; holidays and actual availability still need checking.</small>
        </div>}
        <label>Reason for moving the slot <textarea ref={moveReason} name="reason" required minLength={6} maxLength={750} readOnly={working||unconfirmed} onChange={clearMoveReview}/></label>
        <div role="group" aria-label="Optional move reason shortcuts" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
          {['Crew availability','Site readiness','Weather or site conditions','Scheduling conflict'].map(reason=><button key={reason} type="button" style={{...buttonStyles.secondary,minHeight:44}}
            disabled={working||unconfirmed} onClick={()=>chooseReason(reason)}>{reason}</button>)}
          <small>Only fills an empty reason; your own notes stay intact.</small>
        </div>
        <label><input ref={moveReview} type="checkbox" required disabled={working||unconfirmed}/> I reviewed the existing date and authority reference. The new date is internal only.</label>
        <button style={buttonStyles.primary} disabled={working||unconfirmed}>Move internal inspection slot</button>
      </form>}
      {unconfirmed&&pending.current&&inspectionMoveScopeMatches(pending.current,{tenantId,projectId,inspectionId})&&<section aria-label="Recover unconfirmed inspection move" style={{...cardStyle,padding:space.sm}}>
        <p role="status">The original move is unconfirmed. Retry the same reviewed move or reload the schedule before changing it.</p>
        <p>{pending.current.input.expectedDate} → {pending.current.input.newDate} · {pending.current.input.reason}</p>
        <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={working||!canWrite}
          onClick={()=>{if(pending.current)void submitPending(pending.current);}}>Retry same inspection move</button>
      </section>}
      {canWrite&&report.current.canMove&&!unconfirmed&&<section aria-label="Compare internal inspection windows">
        <h4>Compare internal inspection windows</h4>
        <p>Check one or two alternatives against a named worker’s recorded crew and warranty work. Times are UTC. Nothing is held or booked, and authority availability is not checked.</p>
        {capacityError&&<p role="alert">{capacityError}</p>}
        {!!team.length&&<form style={{display:'grid',gap:space.sm,maxWidth:'34rem'}} onChange={clearComparison} onSubmit={e=>void compare(e)}>
          <label>Permit worker <select name="worker" required defaultValue=""><option value="" disabled>Choose a worker</option>
            {team.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          <label>First window start (UTC) <input name="start1" type="datetime-local" required/></label>
          <label>First window end (UTC) <input name="end1" type="datetime-local" required/></label>
          <div role="group" aria-label="First window duration" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
            {([30,60] as const).map(minutes=><button key={minutes} type="button" style={{...buttonStyles.secondary,minHeight:44}}
              aria-label={'Set first window to '+minutes+' minutes'} disabled={working||checking||unconfirmed}
              onClick={event=>setWindowDuration(event.currentTarget.form,1,minutes)}>{minutes} min</button>)}
          </div>
          <label>Second window start (UTC, optional) <input name="start2" type="datetime-local"/></label>
          <label>Second window end (UTC, optional) <input name="end2" type="datetime-local"/></label>
          <div role="group" aria-label="Second window duration" style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>
            {([30,60] as const).map(minutes=><button key={minutes} type="button" style={{...buttonStyles.secondary,minHeight:44}}
              aria-label={'Set second window to '+minutes+' minutes'} disabled={working||checking||unconfirmed}
              onClick={event=>setWindowDuration(event.currentTarget.form,2,minutes)}>{minutes} min</button>)}
          </div>
          <button style={buttonStyles.secondary} disabled={checking||working||unconfirmed}>{checking?'Checking recorded work…':'Compare windows'}</button>
        </form>}
        {capacity&&<div role="status"><p>Checked at {capacity.checkedAt}. No hold or authority booking. Compare again before using any result.</p>
          <ol>{capacity.windows.map(w=><li key={w.startsAt+':'+w.endsAt}>{w.startsAt} to {w.endsAt} · {w.status==='overlap'?
            'Recorded overlap: '+w.crew+' crew, '+w.warranty+' warranty':w.status==='unknown'?'Some assignment times could not be verified':'No overlap found in recorded internal work'}
            {w.status==='overlap'&&w.unknown?' (some other assignment times could not be verified)':''}</li>)}</ol></div>}
        {!!carryDates.length&&<div style={{display:'grid',gap:space.sm}}>
          <small>Copy only a checked date into the internal move draft. This does not assign the worker, reserve the window, or move the slot.</small>
          {carryDates.map(day=><button key={day} type="button" style={buttonStyles.secondary} disabled={working||checking||unconfirmed} onClick={()=>carryDate(day)}>
            Use {dateLabel.format(new Date(day+'T00:00:00Z'))} in move draft
          </button>)}
        </div>}
      </section>}
      {!report.current.canMove&&<p>This slot cannot be moved because it is no longer an eligible scheduled visit.</p>}
      {!!report.history.length&&<ol>{report.history.map(m=><li key={m.id}>
        {m.originalDate} replaced by {m.newDate} · v{m.inspectionVersionBefore} → v{m.inspectionVersionAfter} · {m.movedAt}
        <p>{m.reason}</p>
        {m.authorityRecord&&<p>Preserved authority record: {m.authorityRecord.reference} · {m.authorityRecord.date}</p>}
      </li>)}</ol>}
    </>}
  </details>;
}
