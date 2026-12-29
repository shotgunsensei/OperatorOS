'use client';
import {useState,type FormEvent} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
const touch={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
type Review={id:string;version:number;status:string;prepBasis:string};
const basis=(items:IndustryRecord[])=>JSON.stringify(items.map(r=>[r.id,r.version,r.status]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
export default function FoodTruckServiceDay({tenant,today,records,store,disabled}:{tenant:string;today:string;records:IndustryRecord[];store:ReturnType<typeof useIndustryRecords>;disabled:boolean}){
 const [includeUpcoming,setIncludeUpcoming]=useState(false);
 const [review,setReview]=useState<Review|null>(null),[count,setCount]=useState(''),[note,setNote]=useState(''),[checked,setChecked]=useState(false),[notice,setNotice]=useState('');
 const stops=records.filter(r=>r.kind==='service_event'&&['planned','prepping','serving'].includes(r.status)&&(String(r.data.date)<=today||(includeUpcoming&&['planned','prepping'].includes(r.status))))
  .sort((a,b)=>(String(a.data.date)+String(a.data.startTime)).localeCompare(String(b.data.date)+String(b.data.startTime)));
 const prep=(stop:IndustryRecord)=>records.filter(r=>r.kind==='prep_item'&&r.data.eventId===stop.id);
 const row=review?stops.find(r=>r.id===review.id):null,items=row?prep(row):[];
 const starting=review?.status==='planned',opening=review?.status==='prepping',validCount=/^\d+$/.test(count)&&Number.isSafeInteger(Number(count))&&Number(count)>=0&&Number(count)<=1000000;
 const exact=!!review&&!!row&&row.version===review.version&&row.status===review.status&&((!opening&&!starting)||basis(items)===review.prepBasis);
 const permitted=exact&&checked&&(starting?true:opening?!!row&&String(row.data.date)<=today&&items.length>0&&items.every(r=>r.status==='ready'):validCount&&!!note.trim());
 function begin(r:IndustryRecord){setReview({id:r.id,version:r.version,status:r.status,prepBasis:basis(prep(r))});setCount('');setNote('');setChecked(false);setNotice('');}
 async function save(e:FormEvent){
  e.preventDefault();if(!row||!permitted||disabled||store.refreshRequired||getActiveTenantId()!==tenant)return;
  const status=starting?'prepping':opening?'serving':'closed',data=starting||opening?row.data:{...row.data,ordersServed:Number(count),closeout:note.trim()};
  try{await store.update(row,{status,data},saved=>saved.id===row.id&&saved.kind==='service_event'&&saved.title===row.title&&saved.version===row.version+1&&saved.status===status&&Object.entries(data).every(([k,v])=>saved.data[k]===v));
   setNotice(row.title+(starting?' — prep started.':opening?' — service opened.':' — original stop closed with '+count+' crew-reported orders.'));setReview(null);setChecked(false);
  }catch{setNotice('The exact outcome was not confirmed. Refresh the run sheet before taking another action.');}
 }
 return <details><summary>Start prep, open and close service stops</summary><section aria-label="Service day opening and closeout" style={{...cardStyle,padding:10,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Run today's and overdue stops from one place. Start actual preparation, verify opening readiness or record the actual crew closeout on the original stop. The order count is reported by the crew, not an inferred sale or drawer settlement.</p>
  <label><input type="checkbox" checked={includeUpcoming} disabled={!!review||disabled} onChange={e=>setIncludeUpcoming(e.target.checked)}/> Include future planned or preparing stops for early preparation</label>
  {notice&&<p role="status">{notice}</p>}{!stops.length&&<p>No service stops currently planned, preparing or serving for this scope.</p>}
  {stops.map(r=>{const task=prep(r),ready=task.filter(x=>x.status==='ready').length;return <article key={r.id} style={{...cardStyle,padding:8}}>
   <strong>{r.title}</strong><p>{String(r.data.date)} · {String(r.data.startTime)} local · {String(r.data.location)} · {String(r.data.lead)}</p>
   <p>{r.status==='serving'?'Serving':r.status==='planned'?'Planned · '+task.length+' prep tasks':ready+'/'+task.length+' physically ready'+(String(r.data.date)>today?' · opens on service day':'')}</p>
   <button type="button" style={touch} disabled={disabled||!!review||(r.status==='prepping'&&(String(r.data.date)>today||!task.length||ready!==task.length))} onClick={()=>begin(r)}>{r.status==='serving'?'Review closeout for ':r.status==='planned'?'Review start prep for ':'Review opening for '}{r.title}</button>
  </article>;})}
  {review&&<section aria-label="Exact service day review" style={{...cardStyle,padding:10}}>
   {!exact||!row?<p role="alert">The selected stop or opening readiness changed. Return to the service day and review the current evidence.</p>:<form onSubmit={e=>void save(e)} style={{display:'grid',gap:8}}>
    <strong>{row.title} · {String(row.data.location)}</strong>
    {starting?<><p>Confirm crew preparation has actually begun for this exact service date and location. The current prep task list is retained; no task is marked ready and service does not open.</p>{items.length===0?<p>No prep tasks are planned yet. Add them to the original stop before opening service.</p>:items.map(r=><p key={r.id}>{r.title} · {String(r.data.quantity)} {String(r.data.unit)} · {r.status}</p>)}</>:opening?<><p>Every current prep item is ready. Check the physical service setup at this exact location before opening.</p>{items.map(r=><p key={r.id}>{r.title} · {String(r.data.quantity)} {String(r.data.unit)}</p>)}</>:<>
     <label>Crew-reported actual orders<input type="number" min={0} max={1000000} step={1} inputMode="numeric" value={count} onChange={e=>{setCount(e.target.value);setChecked(false);}} required style={{display:'block',minHeight:44,width:'100%',boxSizing:'border-box'}}/></label>
     <div style={{display:'flex',flexWrap:'wrap',gap:6}}>{[0,1,5,10,25,-1].map(v=><button key={v} type="button" style={touch} onClick={()=>{setCount(String(v===0?0:Math.min(1000000,Math.max(0,(validCount?Number(count):0)+v))));setChecked(false);}}>{v===0?'Zero actual orders':v>0?'+'+v:String(v)}</button>)}</div>
     <label>Actual crew closeout note<textarea required value={note} maxLength={700} onChange={e=>{setNote(e.target.value);setChecked(false);}} style={{display:'block',width:'100%',minHeight:64,boxSizing:'border-box'}}/></label>
    </>}
    <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> {starting?'I checked the service date and crew have started actual preparation for this stop.':opening?'I physically verified this exact stop is ready to serve.':'I verified the actual order tally and crew closeout at this exact stop.'}</label>
    <button disabled={!permitted||disabled} style={{...buttonStyles.primary,minHeight:46}}>{starting?'Start exact stop prep':opening?'Open exact service stop':'Close exact service stop'}</button>
   </form>}
   <button type="button" disabled={store.working} style={touch} onClick={()=>{setReview(null);setChecked(false);}}>Return to service day</button>
  </section>}
 </section></details>;
}
