'use client';

import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const reasons={
  eligibility_not_clear:'Dated service eligibility or required intake is not clear.',
  prior_attendance_missing:'No attended record for the required earlier class.',
  prior_class_unverified:'Required earlier class could not be verified.',
  pet_record_unverified:'This reservation’s pet record could not be verified.',
};
const verdict={blocked:'Blocked by these checks',unknown:'Readiness unknown',checks_passed:'Recorded checks passed'};
type Entry={reservationId:string;reservationVersion:number;pet:string;verdict:keyof typeof verdict;reasons:(keyof typeof reasons)[]};
type Filter='all'|keyof typeof verdict;
type Result={state:'checked';classId:string;version:number;time:{date:string;localTime:string;timeZone:string|null};entries:Entry[]}|
  {state:'unverified';classId:string;version:number;reason:'occurrence_time'|'roster_size'};
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'},
  quiet:{margin:0,color:semantic.textMuted},
  field:{display:'grid',gap:4,maxWidth:300},
  input:{minHeight:44,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;

export function PetClassReadiness({classId,version,tenantId,ready,canReview,onReview}:{classId:string;version:number;tenantId:string;ready:boolean;
  canReview?:(id:string,version:number)=>boolean;onReview?:(id:string,version:number)=>void}){
  const [result,setResult]=useState<Result|null>(null),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [filter,setFilter]=useState<Filter>('all');
  const visible=result?.state==='checked'?result.entries.filter(entry=>filter==='all'||entry.verdict===filter):[];
  const operation=useRef<AbortController|null>(null);
  useEffect(()=>()=>operation.current?.abort(),[]);
  async function scan(){
    if(operation.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();operation.current=controller;
    setWorking(true);setError('');setResult(null);setFilter('all');
    try{
      const params=new URLSearchParams({classId,expectedVersion:String(version)});
      const response=await fetch('/api/modules/pet-service-manager/industry-operations/class-readiness?'+params,
        {credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},cache:'no-store',signal:controller.signal});
      if(response.status===409)throw new Error('This occurrence changed or closed. Reload the roster.');
      if(!response.ok)throw new Error('Could not verify the selected roster.');
      const next=await response.json() as Result;
      if(!next||next.classId!==classId||next.version!==version||(next.state!=='checked'&&next.state!=='unverified'))throw new Error('Could not verify the selected roster.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setResult(next);
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not verify the selected roster.');}
    finally{if(!controller.signal.aborted){operation.current=null;setWorking(false);}}
  }
  return <section aria-label="Pre-class roster readiness" style={css.panel}>
    <strong>Pre-class roster readiness</strong>
    <p style={css.quiet}>Checks saved reservations for dated eligibility, required intake, and prior class attendance. This is a point-in-time check, not attendance, enrollment, or confirmed availability.</p>
    <div><button type="button" disabled={!ready||working} style={buttonStyles.secondary} onClick={()=>void scan()}>
      {working?'Checking roster…':'Check reserved roster'}</button></div>
    {error&&<p role="alert">{error}</p>}
    {result?.state==='unverified'&&<p role="status">{result.reason==='occurrence_time'
      ?'Readiness unknown: the recorded occurrence date or time could not be verified.'
      :'Readiness unknown: more reservations are saved than the supported roster limit.'}</p>}
    {result?.state==='checked'&&<>
      <p style={css.quiet}>{result.time.date} · {result.time.localTime} {result.time.timeZone??'recorded local time'} · occurrence version {result.version}</p>
      {!result.entries.length&&<p role="status">No reserved pets to check.</p>}
      {!!result.entries.length&&<label style={css.field}>Filter readiness results
        <select value={filter} style={css.input} onChange={event=>setFilter(event.target.value as Filter)}>
          <option value="all">All reservations</option>
          <option value="blocked">Blocked</option>
          <option value="unknown">Readiness unknown</option>
          <option value="checks_passed">Recorded checks passed</option>
        </select>
      </label>}
      {!!result.entries.length&&!visible.length&&<p role="status">No reservations match this filter.</p>}
      {visible.map(item=><article key={item.reservationId} style={css.panel} aria-label={item.pet+' readiness'}>
        <strong>{item.pet} · {verdict[item.verdict]}</strong>
        <small>Reservation version {item.reservationVersion}</small>
        {item.reasons.length>0&&<ul style={{marginBlock:0,paddingInlineStart:20}}>{item.reasons.map(reason=><li key={reason}>{reasons[reason]}</li>)}</ul>}
        {item.verdict==='blocked'&&result.entries.filter(entry=>entry.reservationId===item.reservationId).length===1&&
          canReview?.(item.reservationId,item.reservationVersion)&&
          <button type="button" disabled={!ready||working} style={buttonStyles.secondary}
            onClick={()=>onReview?.(item.reservationId,item.reservationVersion)}>Review blocked reservation</button>}
      </article>)}
    </>}
  </section>;
}
