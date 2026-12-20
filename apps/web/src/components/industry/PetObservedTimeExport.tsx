'use client';

import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {timeSnapshotCsv,timeSnapshotDays,cleanVisitDurationHandoffCsv,verifyFrozenVisitTimeExport} from './pet-observed-time-csv';
import {getActiveTenantId} from '@/lib/auth';

type Store=ReturnType<typeof useIndustryRecords>;
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 18px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'},
  quiet:{color:semantic.textMuted,margin:0},
} satisfies Record<string,CSSProperties>;
// Count calendar dates inclusively, independently of local DST and browser time zone.
function serviceDateValue(value:string){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
  const ms=Date.parse(value+'T00:00:00.000Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value?ms:NaN;
}
function reviewId(){
  if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}
function Saved({receipt,canDownload}:{receipt:IndustryRecord;canDownload:boolean}){
  const data=receipt.data, csv=data.state==='recorded'?timeSnapshotCsv(data.snapshotJson):null;
  const grouped=timeSnapshotDays(data.snapshotJson);
  const handoff=cleanVisitDurationHandoffCsv(data);
  const [busy,setBusy]=useState(false),[downloadError,setDownloadError]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>{setBusy(false);return ()=>{pending.current?.abort();pending.current=null;};},[canDownload,receipt.id,receipt.version]);
  async function download(clean:boolean,prefix:string){
    if(!(clean?handoff:csv)||!canDownload||pending.current||getActiveTenantId()!==receipt.tenantId)return;
    const controller=new AbortController();pending.current=controller;setBusy(true);setDownloadError('');
    try{
      const query=new URLSearchParams({id:receipt.id,expectedVersion:String(receipt.version),workerId:String(data.workerId),
        from:String(data.from),through:String(data.through)});
      const res=await fetch('/api/modules/pet-service-manager/industry-operations/visit-time-export-scope?'+query,
        {headers:{'X-Tenant-Id':receipt.tenantId},credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!res.ok)throw new Error();
      const contents=verifyFrozenVisitTimeExport(receipt,await res.json(),clean);
      if(!contents)throw new Error();
      if(controller.signal.aborted||getActiveTenantId()!==receipt.tenantId)return;
      const url=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download=prefix+data.from+'-to-'+data.through+'.csv';
      link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch{
      if(!controller.signal.aborted)setDownloadError('The exact snapshot or manager access could not be verified. No file was downloaded.');
    }finally{
      if(pending.current===controller){pending.current=null;setBusy(false);}
    }
  }
  return <article aria-label="Saved operational time snapshot" style={css.panel}>
    <strong>{data.from} to {data.through} · {data.state==='recorded'?'Recorded evidence':'No verified time to export'}</strong>
    <p style={css.quiet}>Frozen when reviewed: {data.reviewedAt}. Later source changes will not update this snapshot.</p>
    {data.state==='empty'&&<p>No recorded check-in or finish evidence in these service dates.</p>}
    {data.state==='unknown'&&<p>Visit time could not be verified for this selection. Excluded intervals are not counted.</p>}
    {data.state==='unknown_limit'&&<p>There are too many source records to verify as one bounded snapshot.</p>}
    {typeof data.unplaced==='number'&&data.unplaced>0&&<p>Cannot group {data.unplaced} record(s) by service date. They are excluded from the file.</p>}
    {grouped?.map(([date,count,ms,excluded])=><p style={{margin:0}} key={date}>{date} · {count} verified visit(s) ·
      {' '+Math.floor(ms/60000)+' whole observed minute(s)'}{ms%60000?' + '+ms%60000+' ms':''} · {excluded} excluded</p>)}
    {downloadError&&<p role="alert">{downloadError}</p>}
    {csv&&<div><button type="button" style={buttonStyles.secondary} disabled={!canDownload||busy}
      onClick={()=>void download(false,'pet-visit-time-')}>Download verified-time CSV</button></div>}
    {handoff?<div>
      <button type="button" style={buttonStyles.secondary} disabled={!canDownload||busy}
        onClick={()=>void download(true,'pet-verified-visit-duration-')}>Download clean duration handoff CSV</button>
      <p style={css.quiet}>Exact verified visit duration only. No names, pay rates, shift totals, or payroll instructions.</p>
    </div>:data.state==='recorded'&&<p style={css.quiet}>A clean duration handoff needs a verified snapshot with no exclusions or unplaced records. Review the exceptions before sharing time evidence.</p>}
  </article>;
}
type SnapshotAttempt={id:string;tenant:string;worker:string;from:string;through:string;
  state:'saving'|'uncertain'|'checking'|'not_found'|'found'|'unverified'};
function matchesSnapshot(row:IndustryRecord,current:SnapshotAttempt){
  return row.tenantId===current.tenant&&row.kind==='visit_time_export_review'&&row.status==='recorded'&&row.version===1&&
    row.data.workerId===current.worker&&row.data.from===current.from&&row.data.through===current.through&&
    row.data.reviewIntentId===current.id;
}

export function PetObservedTimeExport({store,from,through,worker,canWrite,tenantId}:{store:Store;from:string;through:string;worker:string;canWrite:boolean;tenantId:string}){
  const [attempt,setAttempt]=useState<SnapshotAttempt|null>(null);
  const active=attempt?.tenant===tenantId&&attempt.worker===worker&&attempt.from===from&&attempt.through===through?attempt:null;
  const currentWorkspace=store.canManage&&!store.loading&&!store.error&&!store.refreshRequired&&getActiveTenantId()===tenantId;
  const receipts=currentWorkspace?store.records.filter(row=>row.tenantId===tenantId&&row.kind==='visit_time_export_review'&&
    row.status==='recorded'&&row.version===1&&row.data.workerId===worker&&row.data.from===from&&row.data.through===through&&
    (row.data.reviewIntentId!==active?.id||!active||active.state==='found')):[];
  if(active?.state==='found'){
    const index=receipts.findIndex(row=>row.data.reviewIntentId===active.id);
    if(index>0)receipts.unshift(...receipts.splice(index,1));
  }
  useEffect(()=>{
    if(attempt?.state!=='checking'||store.loading)return;
    if(getActiveTenantId()!==tenantId||!store.canManage||!canWrite||store.error||store.refreshRequired){
      setAttempt({...attempt,state:'unverified'});return;
    }
    const matches=store.records.filter(row=>row.tenantId===tenantId&&row.kind==='visit_time_export_review'&&row.data.reviewIntentId===attempt.id);
    const exact=matches.length===1&&matchesSnapshot(matches[0],attempt);
    setAttempt({...attempt,state:exact?'found':!matches.length?'not_found':'unverified'});
  },[attempt,tenantId,canWrite,store.canManage,store.error,store.loading,store.records,store.refreshRequired]);
  const selectedDays=(serviceDateValue(through)-serviceDateValue(from))/86400000+1;
  const validSnapshotRange=Number.isInteger(selectedDays)&&selectedDays>=1&&selectedDays<=14;
  const ready=canWrite&&store.canManage&&!store.loading&&!store.working&&!store.error;
  const unresolved=Boolean(attempt&&attempt.state!=='found');
  async function save(){
    if(!ready||store.refreshRequired||!worker||!validSnapshotRange||getActiveTenantId()!==tenantId||
      (unresolved&&active?.state!=='not_found'))return;
    const current:SnapshotAttempt={tenant:tenantId,worker,from,through,id:active?.state==='not_found'?active.id:reviewId(),state:'saving'};
    setAttempt(current);
    try{
      // Validate before the shared record store can cache or display any receipt.
      await store.create({kind:'visit_time_export_review',title:'Operational visit-time snapshot',status:'recorded',
        data:{workerId:worker,from,through,reviewIntentId:current.id}},saved=>matchesSnapshot(saved,current));
      setAttempt(null);
    }catch(error){
      const cause=error instanceof Error?error.cause:undefined;
      const status=cause&&typeof cause==='object'&&'status' in cause?cause.status:undefined;
      // A validation denial is not a save. A lost response or duplicate-intent conflict requires a fresh read.
      setAttempt(typeof status==='number'&&status>=400&&status<500&&![400,408,409,425,429].includes(status)?
        null:{...current,state:'uncertain'});
    }
  }
  return <section aria-label={store.canManage?'Operational visit-time export':undefined} style={css.panel}>
    <strong>Review and export observed visit time</strong>
    <p style={css.quiet}>Select one recorded worker and up to 14 service dates above. Exports contain verified visit counts, observed minutes, and exclusions. Not payroll or total shift time.</p>
    {selectedDays>14&&<p role="status" style={css.quiet}>Choose 14 service dates or fewer to save a snapshot. The longer on-screen review is still available.</p>}
    {canWrite&&(!unresolved||active?.state==='not_found')&&<div>
      <button type="button" style={buttonStyles.primary} disabled={!ready||store.refreshRequired||!worker||!validSnapshotRange}
        onClick={()=>void save()}>{active?.state==='not_found'?'Retry original snapshot save':'Save time evidence snapshot'}</button>
    </div>}
    {canWrite&&unresolved&&!active&&<p style={css.quiet}>Return to the original worker and date filters to resolve the pending snapshot before saving another.</p>}
    {active?.state==='saving'&&<p role="status">Saving time evidence snapshot…</p>}
    {active?.state==='checking'&&<p role="status">Checking the original snapshot…</p>}
    {active?.state==='found'&&<p role="status">Original time evidence snapshot found. Nothing was resubmitted.</p>}
    {active?.state==='not_found'&&<p role="status">No matching snapshot found. You can retry the original save without creating a second review.</p>}
    {active&&['uncertain','unverified'].includes(active.state)&&<>
      <p style={css.quiet}>{active.state==='uncertain'?'Save not confirmed. Check for the original snapshot before retrying.':
        'The original snapshot could not be verified. Nothing was resubmitted.'}</p>
      {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={store.loading||store.working}
        onClick={()=>{setAttempt({...active,state:'checking'});store.reload();}}>Check for saved snapshot</button>}
    </>}
    {receipts.slice(0,8).map(receipt=><Saved key={receipt.id} receipt={receipt} canDownload={store.canManage&&!store.loading&&!store.error&&!store.refreshRequired}/>)}
    {receipts.length>8&&<p style={css.quiet}>Showing the newest eight saved reviews for these exact dates and worker.</p>}
  </section>;
}
