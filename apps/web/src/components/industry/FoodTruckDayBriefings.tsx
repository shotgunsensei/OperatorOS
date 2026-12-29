'use client';
import {useState} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
const touch={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
type Review={stopId:string;stopVersion:number;briefId:string;version:number};
export default function FoodTruckDayBriefings({tenant,today,records,store,disabled}:{tenant:string;today:string;records:IndustryRecord[];store:ReturnType<typeof useIndustryRecords>;disabled:boolean}){
 const [review,setReview]=useState<Review|null>(null),[checked,setChecked]=useState(false),[notice,setNotice]=useState('');
 const rows=records.filter(r=>r.kind==='service_event'&&['planned','prepping','serving'].includes(r.status)&&String(r.data.date)<=today)
  .sort((a,b)=>(String(a.data.date)+String(a.data.startTime)).localeCompare(String(b.data.date)+String(b.data.startTime)))
  .map(stop=>{const brief=records.filter(r=>r.kind==='crew_brief'&&r.data.eventId===stop.id&&r.status==='published').sort((a,b)=>Number(b.data.revision)-Number(a.data.revision))[0];
   const acknowledged=!!brief&&records.some(r=>r.kind==='crew_ack'&&r.data.briefId===brief.id&&r.data.acknowledgedByMe===true);
   return {stop,brief,acknowledged};});
 const selected=review?rows.find(r=>r.stop.id===review.stopId):null,brief=selected?.brief;
 const exact=!!review&&!!selected&&!!brief&&selected.stop.version===review.stopVersion&&brief.id===review.briefId&&brief.version===review.version;
 function start(stop:IndustryRecord,b:IndustryRecord){setReview({stopId:stop.id,stopVersion:stop.version,briefId:b.id,version:b.version});setChecked(false);setNotice('');}
 async function acknowledge(){
  if(!exact||!selected||!brief||selected.acknowledged||!checked||disabled||store.refreshRequired||getActiveTenantId()!==tenant)return;
  try{await store.create({kind:'crew_ack',title:'Crew acknowledgement',data:{briefId:brief.id}},saved=>saved.kind==='crew_ack'&&saved.status==='acknowledged'&&saved.data.briefId===brief.id&&saved.data.acknowledgedByMe===true);
   setNotice(selected.stop.title+' — your acknowledgement of edition '+String(brief.data.revision)+' was recorded.');setReview(null);setChecked(false);
  }catch{setNotice('The original acknowledgement was not confirmed. Refresh and check your current edition before continuing.');}
 }
 return <details><summary>Today's crew briefings</summary><section aria-label="Crew briefing workday" style={{...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Read the current published instructions for each assigned service location and acknowledge each exact edition for yourself. New editions require a new review; no acknowledgement is made for someone else.</p>
  <strong>{rows.filter(r=>r.brief&&!r.acknowledged).length} editions awaiting your acknowledgement</strong>
  {notice&&<p role="status">{notice}</p>}{!rows.length&&<p>No active stops for today or earlier.</p>}
  {rows.map(({stop,brief:b,acknowledged})=><article key={stop.id} style={{...cardStyle,padding:8}}>
   <strong>{stop.title}</strong><p>{String(stop.data.date)} · {String(stop.data.startTime)} local · {String(stop.data.location)}</p>
   <p>{!b?'No published instructions':acknowledged?'Edition '+String(b.data.revision)+' acknowledged by you':'Edition '+String(b.data.revision)+' needs your review'}</p>
   {b&&<button type="button" style={touch} disabled={disabled||!!review} onClick={()=>start(stop,b)}>Read current briefing for {stop.title}</button>}
  </article>)}
  {review&&<section aria-label="Exact current crew briefing" style={{...cardStyle,padding:10}}>
    {!exact||!selected||!brief?<p role="alert">The stop or briefing edition changed. Return and review the latest current edition.</p>:<>
     <strong>{selected.stop.title} · Edition {String(brief.data.revision)}</strong><p style={{whiteSpace:'pre-wrap'}}>{String(brief.data.instructions)}</p>
     {selected.acknowledged?<p>You already acknowledged this exact edition.</p>:<>
      <label style={{display:'block'}}><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I read these actual instructions for this exact stop and edition.</label>
      <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled||!checked} onClick={()=>void acknowledge()}>Acknowledge exact edition as me</button>
     </>}
    </>}
    <button type="button" style={touch} disabled={store.working} onClick={()=>{setReview(null);setChecked(false);}}>Return to today's briefings</button>
  </section>}
 </section></details>;
}
