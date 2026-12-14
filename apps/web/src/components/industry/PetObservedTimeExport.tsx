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
export function PetObservedTimeExport({store,from,through,worker,canWrite}:{store:Store;from:string;through:string;worker:string;canWrite:boolean}){
  const [pending,setPending]=useState<string|null>(null);
  const receipts=store.records.filter(row=>row.kind==='visit_time_export_review'&&row.data.workerId===worker&&row.data.from===from&&row.data.through===through);
  async function save(){
    if(!worker||!from||!through)return;
    const intent=pending??reviewId();setPending(intent);
    try{
      await store.create({kind:'visit_time_export_review',title:'Operational visit-time snapshot',status:'recorded',
        data:{workerId:worker,from,through,reviewIntentId:intent}});
      setPending(null);
    }catch{/* The shared action reports failure; preserve the submission intent. */}
  }
  return <section aria-label="Operational visit-time export" style={css.panel}>
    <strong>Review and export observed visit time</strong>
    <p style={css.quiet}>Select one recorded worker and up to 14 service dates above. Exports contain verified visit counts, observed minutes, and exclusions. Not payroll or total shift time.</p>
    {canWrite&&<div><button type="button" style={buttonStyles.primary} disabled={!worker||!from||!through||from>through||store.loading||store.working||store.refreshRequired}
      onClick={()=>void save()}>Save time evidence snapshot</button></div>}
    {receipts.slice(0,8).map(receipt=><Saved key={receipt.id} receipt={receipt} canDownload={store.canManage&&!store.loading&&!store.error&&!store.refreshRequired}/>)}
    {receipts.length>8&&<p style={css.quiet}>Showing the newest eight saved reviews for these exact dates and worker.</p>}
  </section>;
}
