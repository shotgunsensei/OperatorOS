'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const base='/api/modules/church-ops/industry-operations/campus-schedule/batch';
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12} as const;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:7,boxSizing:'border-box'} as const;
type Selection={seriesIds:string[];from:string;through:string};
type Pair={seriesId:string;date:string};
type DateReview=Pair&{campusId:string;campus:string;title:string;timeZone:string;time:string;location:string;durationMinutes:string;versionId:string;versionEffectiveFrom:string;exceptionId:string|null;digest:string};
type Occurrence=Pair&{campusId:string;campus:string;seriesTitle:string;timeZone:string;reason:string|null;review:DateReview|null;existingServiceId:string|null};
type Review=Selection&{occurrences:Occurrence[];digest:string};
type Entry=Pair&{serviceId:string;campusId:string;versionId:string;exceptionId:string|null;time:string;digest:string;title:string;campus:string;timeZone:string;currentStatus:string;currentVersion:number|null};
type ClosureEntry=Pair&{exceptionId:string;campusId:string;versionId:string;time:string;digest:string;title:string;campus:string;timeZone:string;currentStatus:string};
type ClosureReceipt=Selection&{id:string;requestId:string;digest:string;recordedAt:string;entries:ClosureEntry[]};
type Receipt=Selection&{id:string;requestId:string;digest:string;recordedAt:string;entries:Entry[]};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const validDigest=(d:unknown)=>typeof d==='string'&&/^[a-f0-9]{64}$/.test(d),day=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v),key=(o:Pair)=>o.seriesId+':'+o.date;
const keys=(v:Pair[])=>v.map(key).sort().join(),ids=(v:string[])=>v.slice().sort().join();
function validReceipt(v:Receipt){return !!v&&uuid(v.id)&&uuid(v.requestId)&&validDigest(v.digest)&&Array.isArray(v.entries)&&v.entries.length>0&&v.entries.length<=24&&v.entries.every(e=>uuid(e.serviceId)&&uuid(e.seriesId)&&uuid(e.campusId)&&uuid(e.versionId)&&day(e.date)&&validDigest(e.digest)&&typeof e.currentStatus==='string');}
function matches(v:Receipt,r:Review,requestId:string,chosen:Pair[]){return validReceipt(v)&&v.requestId===requestId&&v.digest===r.digest&&ids(v.seriesIds)===ids(r.seriesIds)&&v.from===r.from&&v.through===r.through&&keys(v.entries)===keys(chosen)&&v.entries.every(e=>{const o=r.occurrences.find(o=>key(o)===key(e))?.review;return !!o&&e.campusId===o.campusId&&e.versionId===o.versionId&&e.exceptionId===o.exceptionId&&e.time===o.time&&e.digest===o.digest;});}
function validClosure(v:ClosureReceipt){return !!v&&uuid(v.id)&&uuid(v.requestId)&&validDigest(v.digest)&&Array.isArray(v.entries)&&v.entries.length>0&&v.entries.length<=24&&v.entries.every(e=>uuid(e.exceptionId)&&uuid(e.seriesId)&&uuid(e.campusId)&&uuid(e.versionId)&&day(e.date)&&validDigest(e.digest)&&typeof e.currentStatus==='string');}
function matchesClosure(v:ClosureReceipt,r:Review,requestId:string,chosen:Pair[]){return validClosure(v)&&v.requestId===requestId&&v.digest===r.digest&&ids(v.seriesIds)===ids(r.seriesIds)&&v.from===r.from&&v.through===r.through&&keys(v.entries)===keys(chosen)&&v.entries.every(e=>{const o=r.occurrences.find(o=>key(o)===key(e))?.review;return !!o&&!o.exceptionId&&e.campusId===o.campusId&&e.versionId===o.versionId&&e.time===o.time&&e.digest===o.digest;});}
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
type OverrideChoice=Pair&{time:string;location:string};
type OverrideEntry=OverrideChoice&{campus:string;campusId:string;timeZone:string;seriesTitle:string;title:string;priorTime:string;priorLocation:string;
  priorClockInstants:number;durationMinutes:string;versionId:string;exceptionId?:string};
type OverrideReview={entries:OverrideEntry[];digest:string};
function CampusOverrides({tenantId,series,campuses,disabled,onChanged}:{tenantId:string;series:IndustryRecord[];campuses:IndustryRecord[];disabled:boolean;onChanged?:()=>void}){
 const [draft,setDraft]=useState<OverrideChoice[]>([]),[seriesId,setSeriesId]=useState(''),[date,setDate]=useState(''),[time,setTime]=useState(''),[location,setLocation]=useState('');
 const [review,setReview]=useState<OverrideReview|null>(null),[pending,setPending]=useState<{requestId:string;digest:string;choices:OverrideChoice[]}|null>(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[receiptId,setReceiptId]=useState('');
 const guard=useRef(false),epoch=useRef(0);
 useEffect(()=>{const reset=()=>{epoch.current++;setDraft([]);setReview(null);setPending(null);setConfirmed(false);setNotice('');setReceiptId('');};
  const hide=()=>{if(document.visibilityState!=='visible')reset();};window.addEventListener('storage',reset);window.addEventListener('offline',reset);document.addEventListener('visibilitychange',hide);
  return()=>{epoch.current++;window.removeEventListener('storage',reset);window.removeEventListener('offline',reset);document.removeEventListener('visibilitychange',hide);};
 },[]);
 const clear=()=>{setReview(null);setConfirmed(false);setNotice('');setReceiptId('');};
 async function run(work:(post:<T>(path:string,payload:object)=>Promise<T>,current:()=>boolean)=>Promise<void>){
  if(disabled||guard.current||!navigator.onLine||getActiveTenantId()!==tenantId)return;
  guard.current=true;setBusy(true);setNotice('');const captured=epoch.current,current=()=>captured===epoch.current&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  async function post<T>(path:string,payload:object):Promise<T>{if(!current())throw Error('Organization changed.');
   const r=await fetch(base+'/override'+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(payload)});
   const v=await r.json();if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact signed response was not verified.');
   if(!r.ok)throw Error(v.error||'Could not verify the date overrides.');return v;}
  try{await work(post,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Could not confirm the exact schedule.');}
  finally{guard.current=false;setBusy(false);}
 }
 const match=(entries:OverrideEntry[],choices:OverrideChoice[])=>Array.isArray(entries)&&keys(entries)===keys(choices)&&entries.every(e=>choices.some(c=>key(c)===key(e)&&c.time===e.time&&c.location===e.location)&&series.some(x=>x.id===e.seriesId&&x.data.campusId===e.campusId));
 function prepare(){clear();void run(async(post,current)=>{const r=await post<OverrideReview>('/review',{choices:draft});
  if(!validDigest(r.digest)||!match(r.entries,draft))throw Error('Review did not match these exact campus-local date changes.');
  if(current())setReview(r);
 });}
 function save(){const cmd=pending??(review&&confirmed?{requestId:crypto.randomUUID(),digest:review.digest,choices:draft}:null);if(!cmd)return;
  setPending(cmd);void run(async(post,current)=>{const r=await post<{receiptId:string;requestId:string;digest:string;entries:OverrideEntry[]}>('/confirm',{...cmd,confirmed:true});
   if(!uuid(r.receiptId)||r.requestId!==cmd.requestId||r.digest!==cmd.digest||!match(r.entries,cmd.choices)||!r.entries.every(e=>uuid(e.exceptionId)))
    throw Error('Exact exception receipt not confirmed. Retry only the same request.');
   if(current()){setPending(null);setDraft([]);setReview(null);setConfirmed(false);setReceiptId(r.receiptId);setNotice(r.entries.length+' one-date time/location overrides recorded. No services or staffing changed.');onChanged?.();}
  });
 }
 const locked=disabled||busy||!!pending;
 return <details><summary>Review one-date schedule changes across campuses</summary><section aria-label="Multi-campus one-date overrides" style={panel}>
  <p>Change the local time or room/location for selected unmaterialized weekly dates only. Correct daylight-saving gaps/ambiguities by selecting a unique valid future local time. Existing services, exceptions and staffing remain unchanged.</p>
  {!pending&&<><form aria-label="Add one-date change" onSubmit={e=>{e.preventDefault();if(!seriesId||!date||!time||!location.trim()||draft.length>=12||draft.some(x=>x.seriesId===seriesId&&x.date===date))return;clear();setDraft(old=>[...old,{seriesId,date,time,location:location.trim()}]);}}>
    <label>Weekly series <select value={seriesId} required disabled={locked} style={field} onChange={e=>setSeriesId(e.target.value)}><option value="">Choose series</option>
     {series.map(s=><option key={s.id} value={s.id}>{s.title} - {campuses.find(c=>c.id===s.data.campusId)?.title}</option>)}</select></label>
    <label>One campus date <input type="date" required style={field} value={date} onChange={e=>setDate(e.target.value)}/></label>
    <label>Replacement local time <input type="time" required style={field} value={time} onChange={e=>setTime(e.target.value)}/></label>
    <label>Replacement location <input required maxLength={120} style={field} value={location} onChange={e=>setLocation(e.target.value)}/></label>
    <button type="submit" style={button} disabled={locked||draft.length>=12}>Add date change</button>
  </form>{draft.map(d=><p key={key(d)}>{series.find(s=>s.id===d.seriesId)?.title} - {d.date} {d.time} - {d.location} <button type="button" disabled={locked} onClick={()=>{clear();setDraft(old=>old.filter(x=>key(x)!==key(d)));}}>Remove date change</button></p>)}
  <button type="button" style={button} disabled={locked||!draft.length} onClick={prepare}>Review exact date overrides</button>
  {review&&<section aria-label="Reviewed one-date changes" style={panel}>{review.entries.map(e=><article key={key(e)}><strong>{e.campus} - {e.title} - {e.date}</strong>
   <p>{e.priorTime} {e.priorLocation} to {e.time} {e.location} ({e.timeZone})</p>{e.priorClockInstants!==1&&<p>Original local time was ambiguous or nonexistent; the replacement is uniquely verified.</p>}
   <p>Original service duration {e.durationMinutes||'not recorded'} unchanged.</p></article>)}
   <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> Confirm these exact one-date overrides, not new services.</label>
   <button type="button" style={buttonStyles.primary} disabled={locked||!confirmed} onClick={save}>Record reviewed date overrides</button></section>}</>}
  {pending&&<><p>Original request {pending.requestId} awaits verification.</p><button type="button" disabled={disabled||busy} onClick={save}>Retry exact override request</button>
   <button type="button" disabled={busy} onClick={()=>{setPending(null);clear();setDraft([]);onChanged?.();}}>Close uncertain review</button></>}
  {receiptId&&<p>Receipt {receiptId}</p>}{notice&&<p role="status">{notice}</p>}
 </section></details>;
}
export default function ChurchCampusBatch({tenantId,records,disabled,onCreated,onClosure}:{tenantId:string;records:IndustryRecord[];disabled:boolean;onCreated:(id:string)=>void;onClosure?:()=>void}){
 const [selected,setSelected]=useState<string[]>([]),[from,setFrom]=useState(''),[through,setThrough]=useState(''),[review,setReview]=useState<Review|null>(null),[chosen,setChosen]=useState<Pair[]>([]),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{review:Review;requestId:string;chosen:Pair[];mode:'plan'|'closure'}|null>(null),[history,setHistory]=useState<Receipt[]>([]),[truncated,setTruncated]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [mode,setMode]=useState<'plan'|'closure'>('plan'),[closureHistory,setClosureHistory]=useState<ClosureReceipt[]>([]);
 const controller=useRef<AbortController|null>(null);
 const campuses=records.filter(r=>r.kind==='church_campus'&&r.status==='active');const series=records.filter(r=>r.kind==='church_service_series'&&r.status==='active'&&campuses.some(c=>c.id===r.data.campusId));
 function clear(){setReview(null);setChosen([]);setConfirmed(false);setNotice('');}
 useEffect(()=>{const reset=()=>{controller.current?.abort();controller.current=null;setBusy(false);setReview(null);setChosen([]);setConfirmed(false);setHistory([]);setClosureHistory([]);setNotice('');};const hide=()=>{if(document.visibilityState!=='visible')reset();};window.addEventListener('offline',reset);window.addEventListener('storage',reset);document.addEventListener('visibilitychange',hide);return()=>{controller.current?.abort();window.removeEventListener('offline',reset);window.removeEventListener('storage',reset);document.removeEventListener('visibilitychange',hide);};},[]);
 async function run(task:(api:<T>(path:string,body?:unknown)=>Promise<T>,current:()=>boolean)=>Promise<void>){if(disabled||controller.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;const c=new AbortController();controller.current=c;setBusy(true);setNotice('');const current=()=>!c.signal.aborted&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  async function api<T>(path:string,body?:unknown):Promise<T>{if(!current())throw Error('Organization changed.');const r=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error('The current signed response could not be verified.');const v=await r.json();if(!r.ok)throw new Refusal(r.status,typeof v.error==='string'?v.error:'Could not verify schedule action.');return v;}
  try{await task(api,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'The exact schedule could not be verified.');}finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 function prepare(){clear();const d={seriesIds:selected,from,through};void run(async(api,current)=>{const {review:v}=await api<{review:Review}>('/review',d);if(!v||!validDigest(v.digest)||ids(v.seriesIds)!==ids(d.seriesIds)||v.from!==from||v.through!==through||!Array.isArray(v.occurrences)||v.occurrences.some(o=>!selected.includes(o.seriesId)||!day(o.date)||o.date<from||o.date>through||!series.some(s=>s.id===o.seriesId&&s.data.campusId===o.campusId)||o.review&&(!validDigest(o.review.digest)||key(o.review)!==key(o)||o.review.campusId!==o.campusId)))throw Error('Review does not match the selected campus series and date range.');if(current()){setReview(v);setChosen(v.occurrences.filter(o=>o.review&&!o.reason&&(mode==='plan'||!o.review.exceptionId)).slice(0,24).map(o=>({seriesId:o.seriesId,date:o.date})));}});}
 function save(receiptOnly=false){const cmd=pending??(review&&confirmed&&chosen.length?{review,requestId:crypto.randomUUID(),chosen,mode}:null);if(!cmd)return;setPending(cmd);void run(async(api,current)=>{const r=cmd.review;
  if(cmd.mode==='closure'){let received:ClosureReceipt|undefined;
   try{if(!receiptOnly)received=(await api<{receipt:ClosureReceipt}>('/closure/confirm',{seriesIds:r.seriesIds,from:r.from,through:r.through,requestId:cmd.requestId,digest:r.digest,selected:cmd.chosen,confirmed:true})).receipt;}catch(e){if(e instanceof Refusal&&e.status===409&&current()){setPending(null);clear();setNotice(e.message);return;}}
   if(!received||!matchesClosure(received,r,cmd.requestId,cmd.chosen))try{received=(await api<{receipt:ClosureReceipt}>('/closure/receipt/'+cmd.requestId)).receipt;}catch{/* unconfirmed */}
   if(!received||!matchesClosure(received,r,cmd.requestId,cmd.chosen)){if(current())setNotice('Original closure batch not confirmed. Check its receipt before another batch.');return;}
   if(current()){setPending(null);clear();setClosureHistory(prev=>[received!,...prev.filter(p=>p.id!==received!.id)]);setNotice(`${received.entries.length} one-date closure exceptions recorded. No saved services were cancelled.`);onClosure?.();}return;
  }
  let receipt:Receipt|undefined;
  try{if(!receiptOnly)receipt=(await api<{receipt:Receipt}>('/confirm',{seriesIds:r.seriesIds,from:r.from,through:r.through,requestId:cmd.requestId,digest:r.digest,selected:cmd.chosen,confirmed:true})).receipt;}catch(e){if(e instanceof Refusal&&e.status===409&&current()){setPending(null);clear();setNotice(e.message);return;}/* signed receipt recovery, no repeat write */}
  if(!receipt||!matches(receipt,r,cmd.requestId,cmd.chosen))try{receipt=(await api<{receipt:Receipt}>('/receipt/'+cmd.requestId)).receipt;}catch{/* unconfirmed */}
  if(!receipt||!matches(receipt,r,cmd.requestId,cmd.chosen)){if(current())setNotice('Original service batch not confirmed. Check its receipt or history before another batch.');return;}
  if(current()){setPending(null);clear();setHistory(prev=>[receipt!,...prev.filter(p=>p.id!==receipt!.id)]);setNotice(`${receipt.entries.length} planned services created. No room holds or volunteer assignments were created.`);onCreated(receipt.entries[0].serviceId);}
 });}
 function reopen(){void run(async(api,current)=>{const v=await api<{receipts:Receipt[];truncated:boolean}>('/history');if(!Array.isArray(v.receipts)||v.receipts.some(r=>!validReceipt(r)))throw Error('Batch history could not be verified.');if(current()){setHistory(v.receipts);setTruncated(v.truncated);if(pending?.mode==='plan'){const receipt=v.receipts.find(r=>matches(r,pending.review,pending.requestId,pending.chosen));if(receipt){setPending(null);clear();setNotice('Original saved batch recovered.');onCreated(receipt.entries[0].serviceId);}}}});}
 function reopenClosures(){void run(async(api,current)=>{const v=await api<{receipts:ClosureReceipt[];truncated:boolean}>('/closure/history');if(!Array.isArray(v.receipts)||v.receipts.some(r=>!validClosure(r)))throw Error('Closure history could not be verified.');if(current()){setClosureHistory(v.receipts);if(v.truncated)setNotice('Showing the newest 20 closure batches.');if(pending?.mode==='closure'){const receipt=v.receipts.find(r=>matchesClosure(r,pending.review,pending.requestId,pending.chosen));if(receipt){setPending(null);clear();setNotice('Original saved closure batch recovered.');onClosure?.();}}}});}
 const eligible=selected.length>0&&selected.every(id=>series.some(row=>row.id===id))&&!!from&&!!through&&Date.parse(through)>=Date.parse(from)&&Date.parse(through)-Date.parse(from)<28*86400000;
 return <details><summary>Plan multiple campuses and recurring services</summary><section aria-label="Multi-campus service planning" style={panel}><p>Choose up to six weekly series across any active campuses, within a 28-day date range. Review the exact version, local clock and exceptions for every occurrence, then create only selected available services. No saved service or staffing records are rewritten.</p>
 {!pending&&<><label>Schedule action <select style={field} value={mode} disabled={disabled||busy} onChange={e=>{clear();setMode(e.target.value==='closure'?'closure':'plan');}}><option value="plan">Create planned services</option><option value="closure">Record holiday or closure skips</option></select></label>{mode==='closure'&&<p>Skip selected ordinary future dates only. Existing services, overrides and prior skips stay unchanged. Individual skip exceptions can be withdrawn in the campus schedule.</p>}<fieldset disabled={disabled||busy} style={{minWidth:0,border:'0',padding:0}}><legend>Weekly series to plan</legend>{campuses.map(c=><article key={c.id} style={panel}><strong>{c.title} · {String(c.data.timeZone)}</strong>{series.filter(s=>s.data.campusId===c.id).map(s=><label key={s.id}><input type="checkbox" disabled={!selected.includes(s.id)&&selected.length>=6} checked={selected.includes(s.id)} onChange={e=>{clear();setSelected(prev=>e.target.checked?[...prev,s.id]:prev.filter(id=>id!==s.id));}}/> {s.title}</label>)}</article>)}</fieldset>
 <label>First campus date <input style={field} type="date" value={from} disabled={disabled||busy} onChange={e=>{clear();setFrom(e.target.value);}}/></label><label>Last campus date <input style={field} type="date" min={from} value={through} disabled={disabled||busy} onChange={e=>{clear();setThrough(e.target.value);}}/></label><button type="button" style={button} disabled={disabled||busy||!eligible} onClick={prepare}>Review selected series and range</button>
 {review&&<section aria-label="Reviewed campus occurrences" style={panel}>{!review.occurrences.length&&<p>No scheduled occurrence falls within those dates.</p>}{review.occurrences.map(o=><article style={panel} key={key(o)}><strong>{o.date} · {o.campus} · {o.seriesTitle}</strong>{o.reason?<><p>{o.reason}</p>{o.existingServiceId&&<button type="button" style={button} onClick={()=>onCreated(o.existingServiceId!)}>Open existing service</button>}</>:o.review&&<><p>{o.review.title} · {o.review.time} ({o.review.timeZone}) · {o.review.location}</p><p>Version effective {o.review.versionEffectiveFrom}; {o.review.exceptionId?'one-date override':'normal schedule'}; {o.review.durationMinutes||'no'} staffing duration{ o.review.durationMinutes?' minutes':''}.</p>{mode==='closure'&&o.review.exceptionId?<p>Existing override; excluded from closure.</p>:<label><input type="checkbox" checked={chosen.some(p=>key(p)===key(o))} disabled={disabled||busy||!chosen.some(p=>key(p)===key(o))&&chosen.length>=24} onChange={e=>{setConfirmed(false);setChosen(prev=>e.target.checked?[...prev,{seriesId:o.seriesId,date:o.date}]:prev.filter(p=>key(p)!==key(o)));}}/> {mode==='closure'?'Skip this occurrence':'Create this occurrence'}</label>}</>}</article>)}
 <label><input type="checkbox" disabled={disabled||busy||!chosen.length} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact selected {chosen.length} occurrence(s). {mode==='closure'?'Record one-date closure skips only.':'Create planned services only.'}</label><button type="button" style={buttonStyles.primary} disabled={disabled||busy||!confirmed||!chosen.length} onClick={()=>save()}>{mode==='closure'?'Record selected closure exceptions':'Create selected planned services'}</button></section>}</>}
 {pending&&<><p>Original batch awaits verification: {pending.requestId}</p><button type="button" style={button} disabled={disabled||busy} onClick={()=>save(true)}>Check original batch receipt</button></>}
 <button type="button" style={button} disabled={disabled||busy} onClick={reopen}>Open saved schedule batches</button><button type="button" style={button} disabled={disabled||busy} onClick={reopenClosures}>Open saved closure batches</button>{notice&&<p role="status">{notice}</p>}{truncated&&<p>Showing the newest 20 schedule batches.</p>}
 {closureHistory.map(r=><article key={r.id} style={panel}><strong>{r.from} through {r.through} - {r.entries.length} closure exception(s)</strong><small>Receipt {r.id}</small>{r.entries.map(e=><p key={e.exceptionId}>{e.date} {e.time} ({e.timeZone}) - {e.campus} - {e.title} - {e.currentStatus==='recorded'?'Skip recorded':e.currentStatus}</p>)}</article>)}
 {history.map(r=><article key={r.id} style={panel}><strong>{r.from} through {r.through} · {r.entries.length} saved service(s)</strong><small>Receipt {r.id}</small>{r.entries.map(e=><div key={e.serviceId}><p>{e.date} {e.time} ({e.timeZone}) · {e.campus} · {e.title} · {e.currentStatus}</p><button type="button" disabled={e.currentStatus==='unavailable'} style={button} onClick={()=>onCreated(e.serviceId)}>Open {e.campus} service for {e.date}</button></div>)}</article>)}
 <CampusOverrides key={'override:'+tenantId} tenantId={tenantId} series={series} campuses={campuses} disabled={disabled||busy||!!pending} onChanged={onClosure}/>
 </section></details>;
}
