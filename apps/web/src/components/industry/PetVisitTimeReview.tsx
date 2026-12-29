'use client';

import {useMemo,useState,type CSSProperties} from 'react';
import {cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {PetObservedTimeExport} from './PetObservedTimeExport';
import {PetWorkerPeriodDesk} from './PetWorkerPeriod';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Row=IndustryRecord;
type Store=ReturnType<typeof useIndustryRecords>;
type Evidence={visit:Row;worker:string;start:number;end:number;issue:string};
const styles={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'flex',flexWrap:'wrap',gap:12},
  label:{display:'grid',gap:4},
  input:{minHeight:40,boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    border:'1px solid '+semantic.border,borderRadius:7},
  note:{color:semantic.textMuted,overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
function observedTime(raw:unknown){
  if(typeof raw!=='string')return NaN;
  const ms=Date.parse(raw);
  return Number.isFinite(ms)&&new Date(ms).toISOString()===raw?ms:NaN;
}
const serviceDay=(raw:string)=>/^\d{4}-\d{2}-\d{2}$/.test(raw)&&Number.isFinite(observedTime(raw+'T00:00:00.000Z'));
export function analyzePetVisitTime(records:Row[]):Evidence[]{
  const workers=new Map(records.filter(row=>row.kind==='worker_qualification').map(row=>[row.id,String(row.data.workerId)]));
  const candidates=records.filter(row=>row.kind==='service_booking'&&row.data.workerQualificationId&&['arrived','completed'].includes(row.status));
  const items=candidates.map(visit=>{
    const {actualArrivedAt,actualCompletedAt,actualArrivalWorkerId,actualCompletionWorkerId,workerQualificationId}=visit.data;
    const worker=workers.get(String(workerQualificationId))??'',start=observedTime(actualArrivedAt),end=observedTime(actualCompletedAt);
    let issue='';
    if(!Number.isFinite(start)||!actualArrivalWorkerId)issue='Missing verified check-in';
    else if(!Number.isFinite(end)||!actualCompletionWorkerId)issue=visit.status==='arrived'?'Finish not recorded':'Missing verified finish';
    else if(visit.status!=='completed')issue='Visit is still checked in';
    else if(!worker||actualArrivalWorkerId!==worker||actualCompletionWorkerId!==worker)issue='Worker evidence does not match the assignment';
    else if(end<start)issue='Finish precedes check-in';
    else if(end-start>86400000)issue='Recorded visit exceeds 24 hours';
    return {visit,worker,start,end,issue};
  });
  const byWorker=new Map<string,Evidence[]>();
  for(const item of items){
    if(item.issue)continue;
    const group=byWorker.get(item.worker)??[];
    group.push(item);
    byWorker.set(item.worker,group);
  }
  for(const group of byWorker.values()){
    group.sort((a,b)=>a.start-b.start);
    let cluster:Evidence[]=[];
    let end=-Infinity;
    for(const item of group){
      // Use half-open ranges; exact touches and zero-length spans do not overlap.
      if(item.start===item.end)continue;
      if(item.start<end){
        item.issue='Overlapping observed visits for this worker';
        for(const prior of cluster)prior.issue=item.issue;
        cluster.push(item);
        end=Math.max(end,item.end);
      }else{
        cluster=[item];
        end=item.end;
      }
    }
  }
  return items;
}
function elapsed(ms:number){
  const whole=Math.floor(ms/1000),seconds=whole%60,minutes=Math.floor(whole/60)%60,hours=Math.floor(whole/3600);
  return hours+'h '+minutes+'m '+seconds+'s';
}
export function PetVisitTimeReview({store,defaultDay,canWrite,tenantId}:{store:Store;defaultDay:string;canWrite:boolean;tenantId:string}){
  const [from,setFrom]=useState(defaultDay),[through,setThrough]=useState(defaultDay);
  const [worker,setWorker]=useState('');
  const [reason,setReason]=useState('');
  const inTenant=getActiveTenantId()===tenantId;
  const current=store.canManage&&!store.loading&&!store.error&&!store.refreshRequired&&inTenant;
  const rows=useMemo(()=>current?store.records.filter(row=>row.tenantId===tenantId):[],[current,store.records,tenantId]);
  const evidence=useMemo(()=>analyzePetVisitTime(rows),[rows]);
  if(!store.canManage&&!store.loading&&!store.error)return null;
  const dateIssue=!serviceDay(from)||!serviceDay(through)?'Enter both service dates to view observed time.':
    from>through?'Select a review through date on or after the start date.':'';
  const qualifications=rows.filter(row=>row.kind==='worker_qualification'&&typeof row.data.workerId==='string');
  const workers=[...new Map([...qualifications.map(row=>[String(row.data.workerId),row.title] as const),
    ...evidence.filter(item=>item.worker).map(item=>[item.worker,String(item.visit.data.staff)] as const)]).entries()];
  const workerIssue=worker&&!workers.some(([id])=>id===worker)?'Select a current assigned worker to view observed time.':'';
  const issue=!current?'Observed time is unavailable until this workspace is current.':dateIssue||workerIssue;
  const visible=issue?[]:evidence.filter(item=>String(item.visit.data.date)>=from&&String(item.visit.data.date)<=through&&(!worker||item.worker===worker));
  const review=visible.filter(item=>Boolean(item.issue));
  const reasonCounts=new Map<string,number>();
  for(const {issue} of review)reasonCounts.set(issue,(reasonCounts.get(issue)??0)+1);
  const selectedReason=reasonCounts.has(reason)?reason:'';
  const visibleReview=selectedReason?review.filter(item=>item.issue===selectedReason):review;
  const verified=visible.filter(item=>!item.issue);
  const total=verified.reduce((sum,item)=>sum+item.end-item.start,0);
  const detail=(item:Evidence)=><span>{item.visit.data.date} · {item.visit.data.staff} · {item.visit.title}</span>;
  return <details hidden={!store.canManage} aria-label={store.canManage?'Private assigned visit time':undefined} style={styles.panel}>
    <summary>Assigned visit time review</summary>
    <p style={styles.note}>Preliminary recorded check-in and finish only. Signed current export separately checks worker clock disputes. Not payroll or total shift hours. The date filter uses the service date; observed timestamps are UTC. Legacy named visits are not included.</p>
    <div style={styles.fields}>
      <label style={styles.label}>Review from<input type="date" value={from} onChange={event=>{setFrom(event.target.value);setReason('');}} style={styles.input}/></label>
      <label style={styles.label}>Review through<input type="date" value={through} onChange={event=>{setThrough(event.target.value);setReason('');}} style={styles.input}/></label>
      <label style={styles.label}>Review worker<select value={worker} onChange={event=>{setWorker(event.target.value);setReason('');}} style={styles.input}>
        <option value="">All assigned workers</option>{workers.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    </div>
    {/* The export desk owns its recovery state; stale preview data must not hide its read-only check. */}
    <div hidden={!inTenant||!store.canManage||Boolean(dateIssue)||(current&&Boolean(workerIssue))}>
      <PetObservedTimeExport tenantId={tenantId} store={store} canWrite={canWrite} from={from} through={through} worker={worker}/>
      {canWrite&&<PetWorkerPeriodDesk tenantId={tenantId} worker={worker} from={from} through={through} ready={current&&!store.working}/> }
    </div>
    {issue?<p role="status">{issue}</p>:<>
    <h3>Observed total: {elapsed(total)}</h3><p>{verified.length} locally complete · {review.length} need review</p>
    <section aria-label="Visit evidence needing review">
      <h4>Needs review</h4>
      {review.length>0?<>
        <label style={{...styles.label,justifyItems:'start'}}>Review reason<select value={selectedReason} onChange={event=>setReason(event.target.value)}
          style={{...styles.input,maxWidth:'100%'}}>
          <option value="">All reasons ({review.length})</option>
          {[...reasonCounts].map(([issue,count])=><option key={issue} value={issue}>{issue} ({count})</option>)}
        </select></label>
        {selectedReason==='Overlapping observed visits for this worker'&&<p style={styles.note}>Compare these intervals with the other recorded visits for this worker before using any of them as time evidence.</p>}
        {selectedReason==='Finish not recorded'&&<p style={styles.note}>Confirm whether the visit is still in progress with the assigned worker. Do not replace a missing finish with the scheduled time.</p>}
        <ul>{visibleReview.map(item=><li key={item.visit.id}>{detail(item)}: <span>{item.issue}</span><br/>
          <small style={styles.note}>{Number.isFinite(item.start)?new Date(item.start).toISOString():'Not recorded'} to {Number.isFinite(item.end)?new Date(item.end).toISOString():'Not recorded'}</small>
        </li>)}</ul>
      </>:<p>No local clock discrepancies in this range; current signed evidence may still contain a dispute.</p>}
    </section>
    <section aria-label="Locally complete visit intervals">
      <h4>Locally complete visit intervals</h4>
      {verified.length>0?<ul>{verified.map(item=><li key={item.visit.id}>{detail(item)}: {elapsed(item.end-item.start)}<br/>
        <small>{item.visit.data.actualArrivedAt} to {item.visit.data.actualCompletedAt}</small></li>)}</ul>:<p>No locally complete time in this range.</p>}
    </section>
    </>}
  </details>;
}
