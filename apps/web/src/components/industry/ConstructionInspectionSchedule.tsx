'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Authority={id:string;date:string;reference:string;outcome:string};
type State={id:string;version:number;permitVersion:number;date:string;status:string;authorityRecord:Authority|null;canMove:boolean};
type Move={id:string;sha256:string;originalDate:string;newDate:string;reason:string;inspectionVersionBefore:number;inspectionVersionAfter:number;
  movedAt:string;authorityRecord:Authority|null;authorityBookingRecorded:false};
type Report={current:State;history:Move[]};
export function ConstructionInspectionSchedule({tenantId,projectId,inspectionId,canWrite,sourceRevision,restoreNotice,onSaved,onClose}:{
  tenantId:string;projectId:string;inspectionId:string;canWrite:boolean;sourceRevision:string;restoreNotice?:string;
  onSaved:(confirmation:{version:number;notice:string})=>void;onClose:()=>void;
}){
  const [opened,setOpened]=useState(Boolean(restoreNotice)),[report,setReport]=useState<Report>(),[rev,setRev]=useState(0);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(restoreNotice??'');
  const busy=useRef(false),pending=useRef<{id:string;key:string}>();
  const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspections/'+encodeURIComponent(inspectionId)+'/schedule-moves';
  async function api<T>(ops:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this inspection.');
    const r=await fetch(path,{...ops,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await r.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this inspection.');
    if(!r.ok)throw new Error(typeof body.error==='string'?body.error:'The inspection move could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    if(!opened)return;
    const c=new AbortController();
    setReport(undefined);setError('');
    void api<Report>({signal:c.signal}).then(x=>{if(!c.signal.aborted)setReport(x);})
      .catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'The schedule history did not load.');});
    return ()=>c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[path,tenantId,sourceRevision,opened,rev]);
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!canWrite||!report?.current.canMove||busy.current)return;
    const form=e.currentTarget,f=new FormData(form),state=report.current;
    const input={expectedVersion:state.version,expectedPermitVersion:state.permitVersion,expectedDate:state.date,
      expectedAuthorityAttemptId:state.authorityRecord?.id??null,newDate:String(f.get('next')??''),reason:String(f.get('reason')??'').trim()};
    const key=JSON.stringify(input);if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{
      const saved=await api<{move:Move}>({method:'POST',body:JSON.stringify({...input,requestId:pending.current.id})});
      const confirmedNotice='Internal slot moved to '+saved.move.newDate+'. No authority booking or notice was created.';
      pending.current=undefined;form.reset();setNotice(confirmedNotice);
      onSaved({version:saved.move.inspectionVersionAfter,notice:confirmedNotice});
    }catch(e){setError(e instanceof Error?e.message:'Reload or retry the exact same move.');}
    finally{setWorking(false);busy.current=false;}
  }
  return <details open={opened} style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}} onToggle={e=>{
    const next=e.currentTarget.open;setOpened(next);
    if(!next){setNotice('');onClose();}
  }}>
    <summary>Internal inspection schedule and move history</summary>
    <p>Move the job’s internal planning date. This does not book, cancel, or confirm an authority visit.</p>
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>setRev(n=>n+1)}>Reload inspection schedule</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {opened&&!error&&!report&&<p>Checking the exact current date and prior authority record…</p>}
    {report&&<>
      <p><strong>Current internal date: {report.current.date}</strong> · Inspection version {report.current.version}</p>
      {report.current.authorityRecord?<p>Most recent authority attempt already on file:
        {' '}{report.current.authorityRecord.date} · {report.current.authorityRecord.reference} · {report.current.authorityRecord.outcome.replaceAll('_',' ')}.</p>
        :<p>No authority attempt reference is recorded on this inspection.</p>}
      {canWrite&&report.current.canMove&&<form key={report.current.version} style={{display:'grid',gap:space.sm,maxWidth:'34rem'}} onSubmit={e=>void save(e)}>
        <label>New internal inspection date <input name="next" type="date" required/></label>
        <label>Reason for moving the slot <textarea name="reason" required minLength={6} maxLength={750}/></label>
        <label><input type="checkbox" required/> I reviewed the existing date and authority reference. The new date is internal only.</label>
        <button style={buttonStyles.primary} disabled={working}>Move internal inspection slot</button>
      </form>}
      {!report.current.canMove&&<p>This slot cannot be moved because it is no longer an eligible scheduled visit.</p>}
      {!!report.history.length&&<ol>{report.history.map(m=><li key={m.id}>
        {m.originalDate} replaced by {m.newDate} · v{m.inspectionVersionBefore} → v{m.inspectionVersionAfter} · {m.movedAt}
        <p>{m.reason}</p>
        {m.authorityRecord&&<p>Preserved authority record: {m.authorityRecord.reference} · {m.authorityRecord.date}</p>}
      </li>)}</ol>}
    </>}
  </details>;
}
