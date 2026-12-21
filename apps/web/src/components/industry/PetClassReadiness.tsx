'use client';

import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {filterPetReadiness,petReadinessReasonCounts,petReadinessReasonLabels,
  type ReadinessEntry as Entry,type ReadinessReason} from './pet-class-readiness-filter';

const reasons:Record<ReadinessReason,string>={
  eligibility_not_clear:'Dated service eligibility or required intake is not clear.',
  prior_attendance_missing:'No attended record for the required earlier class.',
  prior_class_unverified:'Required earlier class could not be verified.',
  pet_record_unverified:'This reservation’s pet record could not be verified.',
};
const verdict={blocked:'Blocked by these checks',unknown:'Readiness unknown',checks_passed:'Recorded checks passed'};
type Filter='all'|keyof typeof verdict;
type Result={state:'checked';classId:string;version:number;time:{date:string;localTime:string;timeZone:string|null};entries:Entry[]}|
  {state:'unverified';classId:string;version:number;reason:'occurrence_time'|'roster_size'};
type OccurrenceTime={date:unknown;localTime:unknown;timeZone:unknown};
const object=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const boundedText=(value:unknown,limit:number):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=limit;
const validDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
function sameZone(actual:unknown,saved:unknown) {
  if(saved===undefined||saved===null)return actual===null;
  if(!boundedText(actual,100)||!boundedText(saved,100))return false;
  try{
    const normalized=(timeZone:string)=>new Intl.DateTimeFormat('en-US',{timeZone}).resolvedOptions().timeZone;
    return normalized(actual)===normalized(saved);
  }catch{return false;}
}
function provenReadiness(result:unknown,classId:string,version:number,expected:OccurrenceTime):result is Result {
  if(!object(result)||result.classId!==classId||result.version!==version)return false;
  if(result.state==='unverified')return result.reason==='occurrence_time'||result.reason==='roster_size';
  if(result.state!=='checked'||!object(result.time)||!validDate(result.time.date)||
    result.time.date!==expected.date||!boundedText(result.time.localTime,5)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(result.time.localTime)||
    result.time.localTime!==expected.localTime||!sameZone(result.time.timeZone,expected.timeZone)||
    !Array.isArray(result.entries)||result.entries.length>20)return false;
  const seen=new Set<string>();
  return result.entries.every((entry:unknown)=>{
    if(!object(entry)||!boundedText(entry.reservationId,128)||seen.has(entry.reservationId)||
      typeof entry.reservationVersion!=='number'||!Number.isSafeInteger(entry.reservationVersion)||entry.reservationVersion<1||
      !boundedText(entry.pet,160)||!Array.isArray(entry.reasons)||entry.reasons.length>Object.keys(reasons).length||
      new Set(entry.reasons).size!==entry.reasons.length||
      entry.reasons.some((reason:unknown)=>typeof reason!=='string'||!Object.hasOwn(reasons,reason)))return false;
    seen.add(entry.reservationId);
    const blocked=entry.reasons.includes('eligibility_not_clear')||entry.reasons.includes('prior_attendance_missing');
    return entry.verdict===(blocked?'blocked':entry.reasons.length?'unknown':'checks_passed');
  });
}
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'},
  quiet:{margin:0,color:semantic.textMuted},
  field:{display:'grid',gap:4,maxWidth:300},
  input:{minHeight:44,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;

type Props={classId:string;version:number;tenantId:string;expectedTime:OccurrenceTime;ready:boolean;
  canReview?:(id:string,version:number)=>boolean;onReview?:(id:string,version:number)=>void};

export function PetClassReadiness(props:Props){
  const {classId,version,tenantId,expectedTime,ready}=props;
  if(!ready||getActiveTenantId()!==tenantId)return <section aria-label="Pre-class roster readiness" style={css.panel}>
    <strong>Pre-class roster readiness</strong>
    <p role="status" style={css.quiet}>Reload the current roster before checking readiness.</p>
  </section>;
  const scope=JSON.stringify([tenantId,classId,version,expectedTime.date,expectedTime.localTime,expectedTime.timeZone]);
  return <ReadinessCheck key={scope} {...props}/>;
}

function ReadinessCheck({classId,version,tenantId,expectedTime,canReview,onReview}:Props){
  const [result,setResult]=useState<Result|null>(null),[working,setWorking]=useState(false),[error,setError]=useState('');
  const [filter,setFilter]=useState<Filter>('all');
  const [reasonFilter,setReasonFilter]=useState<ReadinessReason|'all'>('all');
  const [find,setFind]=useState('');
  const entries=result?.state==='checked'?result.entries:[];
  const counts=entries.reduce((total,entry)=>({...total,[entry.verdict]:total[entry.verdict]+1}),
    {blocked:0,unknown:0,checks_passed:0});
  const reasonCounts=petReadinessReasonCounts(entries);
  const visible=filterPetReadiness(entries,filter,reasonFilter,find);
  const filtered=filter!=='all'||reasonFilter!=='all'||find.trim()!=='';
  function clearFilters(){setFilter('all');setReasonFilter('all');setFind('');}
  const operation=useRef<AbortController|null>(null);
  useEffect(()=>()=>operation.current?.abort(),[]);
  async function scan(){
    if(operation.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();operation.current=controller;
    setWorking(true);setError('');setResult(null);clearFilters();
    try{
      const params=new URLSearchParams({classId,expectedVersion:String(version)});
      const response=await fetch('/api/modules/pet-service-manager/industry-operations/class-readiness?'+params,
        {credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},cache:'no-store',redirect:'error',signal:controller.signal});
      if(response.status===409)throw new Error('This occurrence changed or closed. Reload the roster.');
      if(!response.ok)throw new Error('Could not verify the selected roster.');
      const next:unknown=await response.json().catch(()=>null);
      if(getActiveTenantId()!==tenantId||!provenReadiness(next,classId,version,expectedTime))throw new Error('Could not verify the selected roster.');
      if(!controller.signal.aborted)setResult(next);
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not verify the selected roster.');}
    finally{if(!controller.signal.aborted){operation.current=null;setWorking(false);}}
  }
  return <section aria-label="Pre-class roster readiness" style={css.panel}>
    <strong>Pre-class roster readiness</strong>
    <p style={css.quiet}>Checks saved reservations for dated eligibility, required intake, and prior class attendance. This is a point-in-time check, not attendance, enrollment, or confirmed availability.</p>
    <div><button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void scan()}>
      {working?'Checking roster…':'Check reserved roster'}</button></div>
    {error&&<p role="alert">{error}</p>}
    {result?.state==='unverified'&&<p role="status">{result.reason==='occurrence_time'
      ?'Readiness unknown: the recorded occurrence date or time could not be verified.'
      :'Readiness unknown: more reservations are saved than the supported roster limit.'}</p>}
    {result?.state==='checked'&&<>
      <p style={css.quiet}>{result.time.date} · {result.time.localTime} {result.time.timeZone??'recorded local time'} · occurrence version {result.version}</p>
      {!result.entries.length&&<p role="status">No reserved pets to check.</p>}
      {!!result.entries.length&&<>
      <label style={css.field}>Filter readiness results
        <select value={filter} style={css.input} onChange={event=>setFilter(event.target.value as Filter)}>
          <option value="all">All reservations ({entries.length})</option>
          <option value="blocked">Blocked ({counts.blocked})</option>
          <option value="unknown">Readiness unknown ({counts.unknown})</option>
          <option value="checks_passed">Recorded checks passed ({counts.checks_passed})</option>
        </select>
      </label>
      <details>
        <summary style={{minHeight:44,alignContent:'center',cursor:'pointer'}}>Find pet or filter by reason</summary>
        <div style={{display:'grid',gap:8}}>
          <label style={css.field}>Filter by readiness reason
            <select value={reasonFilter} style={css.input} onChange={event=>setReasonFilter(event.target.value as ReadinessReason|'all')}>
              <option value="all">Any recorded reason or no issues</option>
              {(Object.keys(petReadinessReasonLabels) as ReadinessReason[]).map(key=><option value={key} key={key}>
                {petReadinessReasonLabels[key]} ({reasonCounts[key]})
              </option>)}
            </select>
          </label>
          <label style={css.field}>Find a pet in these checks
            <input type="search" style={css.input} value={find} maxLength={100} onChange={event=>setFind(event.target.value)}/>
          </label>
        </div>
      </details>
      {filtered&&<div><button type="button" style={buttonStyles.secondary} onClick={clearFilters}>Clear readiness filters</button></div>}
      {filtered&&!!visible.length&&<p aria-live="polite" style={css.quiet}>Showing {visible.length} of {entries.length} checked reservations.</p>}
      </>}
      {!!result.entries.length&&!visible.length&&<p role="status">No reservations match this filter.</p>}
      {visible.map(item=><article key={item.reservationId} style={css.panel} aria-label={item.pet+' readiness'}>
        <strong>{item.pet} · {verdict[item.verdict]}</strong>
        <small>Reservation version {item.reservationVersion}</small>
        {item.reasons.length>0&&<ul style={{marginBlock:0,paddingInlineStart:20}}>{item.reasons.map(reason=><li key={reason}>{reasons[reason]}</li>)}</ul>}
        {item.verdict==='blocked'&&
          canReview?.(item.reservationId,item.reservationVersion)&&
          <button type="button" disabled={working} style={buttonStyles.secondary}
            onClick={()=>{if(getActiveTenantId()===tenantId)onReview?.(item.reservationId,item.reservationVersion);}}>Review blocked reservation</button>}
      </article>)}
    </>}
  </section>;
}
