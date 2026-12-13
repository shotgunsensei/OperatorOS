'use client';

import {useState,type FormEvent,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
type Store=ReturnType<typeof useIndustryRecords>;
const paths={
  schedule_conflict:'Pet or staff visit overlaps',eligibility_blocked:'Eligibility or intake blocks this date',
  worker_blocked:'Worker is not qualified or has time off',room_blocked:'Managed room or turnaround blocks this slot',
  package_blocked:'Package terms or freeze block this date',class_conflict:'Pet overlaps a group class or recorded class drop-in',
  named_worker_only:'No verified assigned worker account',unmanaged_location:'No managed room to verify',
  missing_record:'Required saved evidence could not be verified',
};
type Result={time:string;verdict:'recorded_checks_passed'|'blocked'|'unknown';blocked:string[];unknown:string[]};
function results(value:unknown):Result[]{
  if(typeof value!=='string')return [];
  try{
    const rows:unknown=JSON.parse(value);
    return Array.isArray(rows)&&rows.length<=2?rows.filter(row=>row&&typeof row.time==='string'&&
      ['recorded_checks_passed','blocked','unknown'].includes(row.verdict)&&Array.isArray(row.blocked)&&Array.isArray(row.unknown)):[];
  }catch{return [];}
}
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 16px)',display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'},
  cols:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8},
  label:{display:'grid',gap:4},
  input:{minHeight:40,minWidth:0,width:'100%',boxSizing:'border-box',padding:'4px 7px',border:'1px solid '+semantic.border,
    color:semantic.text,background:semantic.bg,borderRadius:7},
  quiet:{margin:0,color:semantic.textMuted},
} satisfies Record<string,CSSProperties>;
function newReviewId(){
  if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}
const label=(value:string)=>Object.hasOwn(paths,value)?paths[value as keyof typeof paths]:'Recorded evidence could not be verified';

export function PetRequestSlotReview({request,store,current,canWrite}:{request:IndustryRecord;store:Store;current:boolean;canWrite:boolean}){
  const [intent,setIntent]=useState<{id:string;first:string;second:string}|null>(null);
  const receipts=store.records.filter(row=>row.kind==='request_slot_review'&&row.status==='recorded'&&row.data.requestId===request.id);
  const dated=receipts.flatMap(row=>{
    const value=row.data.checkedAt;
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return [];
    const checked=Date.parse(value);
    if(!Number.isFinite(checked)||new Date(checked).toISOString()!==(value.includes('.')?value:value.replace('Z','.000Z')))return [];
    return [{row,checked}];
  });
  const newest=dated.reduce((best,{checked})=>Math.max(best,checked),Number.NEGATIVE_INFINITY);
  const latest=dated.filter(({checked})=>checked===newest).sort((a,b)=>a.row.id.localeCompare(b.row.id));
  async function run(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget), first=String(f.get('first')??''),second=String(f.get('second')??'');
    const same=intent?.first===first&&intent.second===second;
    const id=same?intent.id:newReviewId();
    setIntent({id,first,second});
    try{
      await store.create({kind:'request_slot_review',title:'Recorded candidate times check',status:'recorded',
        data:{requestId:request.id,requestVersion:request.version,reviewIntentId:id,firstTime:first,secondTime:second||null}});
      setIntent(null);
    }catch{/* Preserve exact intent for a retry after an uncertain response. */}
  }
  return <section aria-label="Check requested timing alternatives" style={css.panel}>
    <strong>Check candidate times</strong>
    <p style={css.quiet}>Checks recorded constraints on {request.data.preferredDate} in the requested {request.data.preferredWindow} window. It does not reserve or confirm a time.</p>
    {current&&request.status==='pending'&&canWrite&&<form aria-label="Review candidate times" onSubmit={event=>void run(event)} style={css.cols}>
      <label style={css.label}>First candidate time<input name="first" type="time" required style={css.input}/></label>
      <label style={css.label}>Second candidate time (optional)<input name="second" type="time" style={css.input}/></label>
      <div style={{alignSelf:'end'}}><button type="submit" style={buttonStyles.secondary}
        disabled={store.loading||store.working||store.refreshRequired}>Record slot check</button></div>
    </form>}
    {(!current||request.status!=='pending')&&<p style={css.quiet}>The request is no longer current and pending. Previous checks are historical only.</p>}
    {dated.length<receipts.length&&<p role="status">Some saved checks are missing a verified time. Recheck before acting.</p>}
    {latest.length>1&&<p role="status">{latest.length} checks share the most recent recorded time; their order is unknown.</p>}
    {latest.slice(0,2).map(({row})=><div key={row.id} aria-label="Latest recorded slot check">
      <p>Prior check saved {String(row.data.checkedAt)} · exact booking version {row.data.visitVersion}. Recheck before acting.</p>
      {results(row.data.results).map(item=><article key={item.time} style={css.panel} aria-label={item.time+' candidate'}>
        <strong>{item.time} · {item.verdict==='blocked'?'Blocked':item.verdict==='unknown'?'Unknown':'Recorded checks passed'}</strong>
        {[...item.blocked,...item.unknown].map(code=><p style={css.quiet} key={code}>{label(code)}</p>)}
      </article>)}
    </div>)}
  </section>;
}
