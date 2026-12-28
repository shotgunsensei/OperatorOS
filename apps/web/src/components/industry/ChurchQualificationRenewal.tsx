'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const base='/api/modules/church-ops/industry-operations/qualification-renewal';
const pane={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const field={width:'100%',minHeight:44,color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6,padding:7,boxSizing:'border-box'} as const;
type Due={priorId:string;priorVersion:number;volunteerId:string;volunteerVersion:number;name:string;code:string;from:string;through:string;status:string;ambiguous:boolean};
type Queue={today:string;through:string;days:number;volunteerId:string|null;entries:Due[]};
type Draft={priorId:string;priorVersion:number;volunteerId:string;volunteerVersion:number;from:string;through:string;proofRef:string};
type Review=Draft&{name:string;code:string;oldFrom:string;oldThrough:string;gap:{from:string;through:string}|null;impacted:{serviceId:string;serviceVersion:number;coverageId:string;coverageVersion:number;role:string;service:string;campus:string;date:string;from:string|null;through:string|null;status:string;state:string}[];digest:string};
type Receipt={id:string;requestId:string;digest:string;priorId:string;priorVersion:number;volunteerId:string;volunteerVersion:number;newProofId:string;newProofVersion:number;name:string;code:string;oldFrom:string;oldThrough:string;from:string;through:string;currentStatus:string;gap?:Review['gap'];impacted?:Review['impacted']};
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const digest=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const day=(x:unknown)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x);
const exact=(r:Draft,d:Draft)=>r.priorId===d.priorId&&r.priorVersion===d.priorVersion&&r.volunteerId===d.volunteerId&&r.volunteerVersion===d.volunteerVersion&&r.from===d.from&&r.through===d.through&&r.proofRef===d.proofRef;
function validReceipt(r:Receipt){return !!r&&uuid(r.id)&&uuid(r.requestId)&&uuid(r.priorId)&&uuid(r.newProofId)&&r.newProofId!==r.priorId&&uuid(r.volunteerId)&&digest(r.digest)&&day(r.from)&&day(r.through)&&typeof r.currentStatus==='string';}
function matches(r:Receipt,cmd:{review:Review;requestId:string}){const v=cmd.review;return validReceipt(r)&&r.requestId===cmd.requestId&&r.digest===v.digest&&r.priorId===v.priorId&&r.priorVersion===v.priorVersion&&r.volunteerId===v.volunteerId&&r.volunteerVersion===v.volunteerVersion&&r.code===v.code&&r.from===v.from&&r.through===v.through&&r.oldFrom===v.oldFrom&&r.oldThrough===v.oldThrough;}
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const stateLabel:Record<string,string>={'already-covered':'Already covered by verified proof','covered-by-renewal':'New proof covers this complete window','still-uncovered':'Still uncovered - separate manager review needed','window-unverified':'Campus clock or duration unavailable; do not infer clearance'};
export default function ChurchQualificationRenewal({tenantId,records,disabled,reload}:{tenantId:string;records:readonly IndustryRecord[];disabled:boolean;reload:()=>void}){
 const [days,setDays]=useState<30|60|90>(30),[volunteer,setVolunteer]=useState(''),[queue,setQueue]=useState<Queue|null>(null),[selected,setSelected]=useState<Due|null>(null),[from,setFrom]=useState(''),[through,setThrough]=useState(''),[proof,setProof]=useState(''),[review,setReview]=useState<Review|null>(null),[adult,setAdult]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{review:Review;requestId:string}|null>(null),[history,setHistory]=useState<Receipt[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const inflight=useRef<AbortController|null>(null),roster=records.filter(r=>r.tenantId===tenantId&&r.kind==='volunteer'&&r.status==='active');
 const clearReview=()=>{setReview(null);setAdult(false);setConfirmed(false);setNotice('');};
 const clearSelection=()=>{setSelected(null);setFrom('');setThrough('');setProof('');clearReview();};
 useEffect(()=>{const wipe=()=>{inflight.current?.abort();inflight.current=null;setBusy(false);setQueue(null);setSelected(null);setReview(null);setAdult(false);setConfirmed(false);setHistory([]);setNotice('');};const hide=()=>{if(document.visibilityState!=='visible')wipe();};window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);return()=>{inflight.current?.abort();window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};},[]);
 async function run(task:(api:<T>(suffix:string,body?:unknown)=>Promise<T>,current:()=>boolean)=>Promise<void>){
  if(disabled||inflight.current||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const c=new AbortController();inflight.current=c;setBusy(true);setNotice('');
  const current=()=>!c.signal.aborted&&navigator.onLine&&document.visibilityState==='visible'&&getActiveTenantId()===tenantId;
  async function api<T>(suffix:string,body?:unknown):Promise<T>{if(!current())throw Error('Organization changed.');const r=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!current()||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Signed renewal response could not be verified.');const v=await r.json();if(!r.ok)throw new Refusal(r.status,typeof v.error==='string'?v.error:'Could not verify renewal action.');return v;}
  try{await task(api,current);}catch(e){if(current())setNotice(e instanceof Error?e.message:'Renewal could not be verified.');}finally{if(inflight.current===c){inflight.current=null;setBusy(false);}}
 }
 function load(){setQueue(null);clearSelection();const d={days,volunteerId:volunteer||null};void run(async(api,current)=>{const {queue:q}=await api<{queue:Queue}>('/queue',d);if(!q||q.days!==d.days||q.volunteerId!==d.volunteerId||!day(q.today)||!day(q.through)||!Array.isArray(q.entries)||q.entries.some(e=>!uuid(e.priorId)||!uuid(e.volunteerId)||d.volunteerId&&e.volunteerId!==d.volunteerId))throw Error('Renewal queue did not match the selected scope.');if(current())setQueue(q);});}
 function prepare(){clearReview();if(!selected)return;const d={priorId:selected.priorId,priorVersion:selected.priorVersion,volunteerId:selected.volunteerId,volunteerVersion:selected.volunteerVersion,from,through,proofRef:proof.trim().toUpperCase()};void run(async(api,current)=>{const {review:r}=await api<{review:Review}>('/review',d);if(!r||!exact(r,d)||!digest(r.digest)||r.code!==selected.code||r.oldThrough!==selected.through||!Array.isArray(r.impacted)||r.impacted.some(e=>!uuid(e.serviceId)||!uuid(e.coverageId)||!stateLabel[e.state]))throw Error('Renewal did not match the exact reviewed proof.');if(current())setReview(r);});}
 function save(receiptOnly=false){const cmd=pending??(review&&confirmed&&adult?{review,requestId:crypto.randomUUID()}:null);if(!cmd)return;setPending(cmd);void run(async(api,current)=>{const v=cmd.review;let receipt:Receipt|undefined;
  try{if(!receiptOnly)receipt=(await api<{receipt:Receipt}>('/confirm',{priorId:v.priorId,priorVersion:v.priorVersion,volunteerId:v.volunteerId,volunteerVersion:v.volunteerVersion,from:v.from,through:v.through,proofRef:v.proofRef,requestId:cmd.requestId,digest:v.digest,reviewedAdult:true,confirmed:true})).receipt;}catch(e){if(e instanceof Refusal&&e.status===409&&current()){setPending(null);clearReview();setNotice(e.message);return;}}
  if(!receipt||!matches(receipt,cmd))try{receipt=(await api<{receipt:Receipt}>('/receipt/'+cmd.requestId)).receipt;}catch{/* unconfirmed */}
  if(!receipt||!matches(receipt,cmd)){if(current())setNotice('Original proof renewal unconfirmed. Check its receipt before recording another proof.');return;}
  if(current()){setPending(null);setQueue(null);clearSelection();setHistory(prev=>[receipt!,...prev.filter(r=>r.id!==receipt!.id)]);setNotice('Distinct reviewed proof recorded. Previous proof and staffing assignments remain unchanged.');reload();}
 });}
 function reopen(){void run(async(api,current)=>{const v=await api<{receipts:Receipt[];truncated:boolean}>('/history');if(!Array.isArray(v.receipts)||v.receipts.some(r=>!validReceipt(r)))throw Error('Renewal history could not be verified.');if(current()){setHistory(v.receipts);if(v.truncated)setNotice('Showing newest 20 renewal receipts.');if(pending&&v.receipts.some(r=>matches(r,pending))){setPending(null);setQueue(null);clearSelection();setNotice('Original proof renewal receipt recovered.');reload();}}});}
 const blocked=disabled||busy,ready=!!selected&&day(from)&&day(through)&&/^QF-[A-Z0-9]{6,25}$/.test(proof.trim().toUpperCase());
 return <details><summary>Adult qualification renewal desk</summary><section aria-label="Qualification renewal desk" style={pane}><p>Review the latest exact adult operational role proofs due or expired within the selected period. Record a distinct reviewed reference for extended dates; the old proof and existing duties remain unchanged. This is not safeguarding or legal clearance.</p>
 {!pending&&<><label>Due within <select style={field} value={days} disabled={blocked} onChange={e=>{setDays(Number(e.target.value) as 30|60|90);setQueue(null);clearSelection();}}><option value={30}>30 days</option><option value={60}>60 days</option><option value={90}>90 days</option></select></label><label>Filter active adult <select style={field} value={volunteer} disabled={blocked} onChange={e=>{setVolunteer(e.target.value);setQueue(null);clearSelection();}}><option value="">All active roster adults</option>{roster.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label><button style={button} disabled={blocked} onClick={load}>Load upcoming qualification renewals</button>
 {queue&&<section aria-label="Due qualification proofs" style={pane}><p>Review as of {queue.today} (UTC date), through {queue.through}.</p>{!queue.entries.length&&<p>No unique latest verified adult proofs due in this scope.</p>}{queue.entries.map(e=><article key={e.priorId} style={pane}><strong>{e.name} - {e.code}</strong><p>{e.from} to {e.through} - {e.status}{e.ambiguous?' - several latest proofs; review native history first':''}</p><button type="button" style={button} disabled={blocked||e.ambiguous} onClick={()=>{clearSelection();setSelected(e);}}>Review renewal for {e.name} - {e.code}</button></article>)}</section>}
 {selected&&<section aria-label="Exact new proof draft" style={pane}><strong>{selected.name} - {selected.code} - existing proof through {selected.through}</strong><label>New proof reference <input style={field} value={proof} disabled={blocked} maxLength={28} placeholder="QF-NEW123" onChange={e=>{clearReview();setProof(e.target.value);}}/></label><label>New valid from <input style={field} type="date" value={from} disabled={blocked} onChange={e=>{clearReview();setFrom(e.target.value);}}/></label><label>New valid through <input style={field} type="date" value={through} disabled={blocked} onChange={e=>{clearReview();setThrough(e.target.value);}}/></label><button type="button" style={button} disabled={blocked||!ready} onClick={prepare}>Review renewal and affected duties</button></section>}
 {review&&<section aria-label="Reviewed qualification renewal" style={pane}><strong>{review.name} - {review.code}: {review.from} through {review.through}</strong>{review.gap&&<p>New proof starts after the prior expiry: {review.gap.from} through {review.gap.through}. This does not fill any proof gap.</p>}<p>{review.impacted.length} upcoming assigned or confirmed role(s) examined. No duties are changed.</p>{review.impacted.map(e=><article style={pane} key={e.coverageId}><strong>{e.service} - {e.role} - {e.campus}</strong><p>{e.date} ({e.status}) - {stateLabel[e.state]}</p></article>)}
 <label><input type="checkbox" checked={adult} disabled={blocked} onChange={e=>setAdult(e.target.checked)}/> I independently verified the adult and the new operational proof, not a copied prior proof.</label><label><input type="checkbox" checked={confirmed} disabled={blocked} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed upcoming duties and any uncovered dates. Record a distinct proof only.</label><button type="button" style={buttonStyles.primary} disabled={blocked||!adult||!confirmed} onClick={()=>save()}>Record exact qualification renewal</button></section>}</>}
 {pending&&<><p>Original renewal awaits verification: {pending.requestId}</p><button type="button" style={button} disabled={blocked} onClick={()=>save(true)}>Check original renewal receipt</button></>}
 <button type="button" style={button} disabled={blocked} onClick={reopen}>Open saved qualification renewals</button>{notice&&<p role="status">{notice}</p>}{history.map(r=><article key={r.id} style={pane}><strong>{r.name} - {r.code}</strong><p>Previous {r.oldFrom} through {r.oldThrough}; new {r.from} through {r.through} - {r.currentStatus}</p>{r.impacted&&<p>{r.impacted.length} duty window(s) reviewed when recorded; not a current staffing report.</p>}{r.gap&&<p>Recorded renewal-date gap: {r.gap.from} through {r.gap.through}.</p>}<small>Receipt {r.id}</small></article>)}
 <QualificationRenewalBatch tenantId={tenantId} disabled={blocked||!!pending} reload={reload}/>
 </section></details>;
}

type BatchReview={batchDigest:string;reviews:Review[]};
type BatchChoice={priorId:string;reviewDigest:string;requestId:string;reviewedAdult:true;confirmed:true};
type BatchCommand={requestId:string;batchDigest:string;drafts:Draft[];choices:BatchChoice[]};
type BatchReceipt={id:string;requestId:string;batchDigest:string;entries:Receipt[]};
function QualificationRenewalBatch({tenantId,disabled,reload}:{tenantId:string;disabled:boolean;reload:()=>void}){
 const [queue,setQueue]=useState<Queue|null>(null),[drafts,setDrafts]=useState<Record<string,Draft>>({});
 const [review,setReview]=useState<BatchReview|null>(null),[attested,setAttested]=useState<Record<string,boolean>>({});
 const [pending,setPending]=useState<{command:BatchCommand;review:BatchReview}|null>(null),[result,setResult]=useState<BatchReceipt|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');const inflight=useRef<AbortController|null>(null);
 useEffect(()=>{const wipe=()=>{inflight.current?.abort();inflight.current=null;setBusy(false);setQueue(null);setDrafts({});setReview(null);setAttested({});setResult(null);setMessage('');};
  const hide=()=>{if(document.visibilityState!=='visible')wipe();};window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);
  return()=>{inflight.current?.abort();window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};},[]);
 const items=Object.values(drafts),blocked=disabled||busy;
 async function run(task:(api:<T>(suffix:string,body?:unknown)=>Promise<T>)=>Promise<void>){
  if(blocked||inflight.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();inflight.current=c;setBusy(true);setMessage('');
  async function api<T>(suffix:string,body?:unknown):Promise<T>{const r=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(c.signal.aborted||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!navigator.onLine||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact renewal response could not be verified.');
   const v=await r.json();if(!r.ok)throw new Refusal(r.status,typeof v.error==='string'?v.error:'Qualification batch could not be verified.');return v;}
  try{await task(api);}catch(e){if(!c.signal.aborted)setMessage(e instanceof Error?e.message:'Qualification batch could not be verified.');}
  finally{if(inflight.current===c){inflight.current=null;setBusy(false);}}
 }
 function invalidate(){setReview(null);setAttested({});setResult(null);setMessage('');}
 function choose(e:Due,checked:boolean){invalidate();setDrafts(current=>{const next={...current};
   if(!checked)delete next[e.priorId];else if(Object.keys(next).length<6)next[e.priorId]={priorId:e.priorId,priorVersion:e.priorVersion,
    volunteerId:e.volunteerId,volunteerVersion:e.volunteerVersion,from:'',through:'',proofRef:''};return next;});}
 function change(priorId:string,key:'from'|'through'|'proofRef',value:string){invalidate();setDrafts(current=>({...current,[priorId]:{...current[priorId],[key]:key==='proofRef'?value.trim().toUpperCase():value}}));}
 function load(){invalidate();setQueue(null);setDrafts({});void run(async api=>{const {queue:q}=await api<{queue:Queue}>('/queue',{days:90,volunteerId:null});
   if(q.days!==90||q.volunteerId!==null||!Array.isArray(q.entries)||q.entries.some(e=>!uuid(e.priorId)||!uuid(e.volunteerId)))throw Error('Queue scope could not be verified.');setQueue(q);});}
 function prepare(){invalidate();void run(async api=>{const v=await api<BatchReview>('/batch/review',{drafts:items});
   if(!digest(v.batchDigest)||!Array.isArray(v.reviews)||v.reviews.length!==items.length||new Set(v.reviews.map(r=>r.priorId)).size!==items.length||
     v.reviews.some(r=>!digest(r.digest)||!items.some(d=>exact(r,d))||!Array.isArray(r.impacted)||r.impacted.some(e=>!uuid(e.serviceId)||!uuid(e.coverageId)||!stateLabel[e.state])))throw Error('The batch did not match these exact proof drafts.');
   setReview(v);});}
 function save(receiptOnly=false){
  const cmd=pending??(review&&review.reviews.every(r=>attested[r.priorId])?{review,command:{requestId:crypto.randomUUID(),batchDigest:review.batchDigest,drafts:items,
   choices:review.reviews.map(r=>({priorId:r.priorId,reviewDigest:r.digest,requestId:crypto.randomUUID(),reviewedAdult:true as const,confirmed:true as const}))}}:null);
  if(!cmd)return;setPending(cmd);void run(async api=>{
   let response:BatchReceipt|undefined;
   if(!receiptOnly)try{response=(await api<{batch:BatchReceipt}>('/batch/confirm',cmd.command)).batch;}
   catch(e){if(e instanceof Refusal&&e.status===409){setPending(null);invalidate();throw e;}}
   if(!response)response=(await api<{batch:BatchReceipt}>('/batch/receipt/'+cmd.command.requestId)).batch;
   if(!response||!uuid(response.id)||response.requestId!==cmd.command.requestId||response.batchDigest!==cmd.review.batchDigest||
     !Array.isArray(response.entries)||response.entries.length!==cmd.review.reviews.length||new Set(response.entries.map(r=>r.priorId)).size!==cmd.review.reviews.length||
     response.entries.some(r=>!cmd.review.reviews.some(v=>v.priorId===r.priorId&&matches(r,{review:v,requestId:cmd.command.choices.find(c=>c.priorId===v.priorId)?.requestId??''}))))
      throw Error('Original batch remains unconfirmed. Check the exact batch receipt before trying another.');
   setResult(response);setPending(null);setQueue(null);setDrafts({});setReview(null);setAttested({});setMessage('All reviewed operational qualifications recorded together. Prior proofs and duty assignments remain unchanged.');reload();
  });
 }
 const ready=items.length>=2&&items.every(d=>day(d.from)&&day(d.through)&&/^QF-[A-Z0-9]{6,25}$/.test(d.proofRef))&&new Set(items.map(d=>d.proofRef)).size===items.length;
 return <details><summary>Review several expiring adult qualifications together</summary><section aria-label="Batch qualification renewal" style={pane}>
  <p>Choose two to six separate proofs due in 90 days. Enter a different newly verified reference and dates for each adult role; no mass-copy or inferred clearance.</p>
  {!pending&&<><button type="button" style={button} disabled={blocked} onClick={load}>Load batch renewal candidates</button>
  {queue?.entries.map(e=><article key={e.priorId} style={pane}><label><input type="checkbox" checked={!!drafts[e.priorId]} disabled={blocked||e.ambiguous||(!drafts[e.priorId]&&items.length>=6)}
    onChange={event=>choose(e,event.target.checked)}/> {e.name} - {e.code} (through {e.through})</label>
   {e.ambiguous&&<p>Conflicting latest proofs: review native history first.</p>}
   {drafts[e.priorId]&&<><label>Reference for {e.name} - {e.code}<input style={field} value={drafts[e.priorId].proofRef} maxLength={28} disabled={blocked} onChange={event=>change(e.priorId,'proofRef',event.target.value)}/></label>
    <label>Valid from for {e.name} - {e.code}<input type="date" style={field} value={drafts[e.priorId].from} disabled={blocked} onChange={event=>change(e.priorId,'from',event.target.value)}/></label>
    <label>Valid through for {e.name} - {e.code}<input type="date" style={field} value={drafts[e.priorId].through} disabled={blocked} onChange={event=>change(e.priorId,'through',event.target.value)}/></label></>}
  </article>)}
  {queue&&<button type="button" style={button} disabled={blocked||!ready} onClick={prepare}>Review exact batch and affected duties</button>}
  {review&&<section aria-label="Individually reviewed batch proofs" style={pane}>{review.reviews.map(r=><article key={r.priorId} style={pane}><strong>{r.name} - {r.code}</strong><p>{r.oldThrough} to {r.through}; starts {r.from}; reference {r.proofRef}</p>
    {r.gap&&<p>Uncovered date gap: {r.gap.from} through {r.gap.through}</p>}
    {r.impacted.map(e=><p key={e.coverageId}>{e.service} - {e.role} - {e.campus}: {stateLabel[e.state]}</p>)}
    <label><input type="checkbox" checked={!!attested[r.priorId]} disabled={blocked} onChange={e=>setAttested(a=>({...a,[r.priorId]:e.target.checked}))}/> I independently verified this adult, new operational proof, and affected duty windows for {r.name} - {r.code}.</label>
   </article>)}<button type="button" style={buttonStyles.primary} disabled={blocked||!review.reviews.every(r=>attested[r.priorId])} onClick={()=>save()}>Record all individually reviewed renewals</button></section>}</>}
  {pending&&<><p>Awaiting exact batch receipt: {pending.command.requestId}</p><button type="button" style={button} disabled={blocked} onClick={()=>save(true)}>Check original renewal batch receipt</button></>}
  {message&&<p role="status">{message}</p>}{result&&<ul>{result.entries.map(r=><li key={r.id}>{r.name} - {r.code}: through {r.through} ({r.currentStatus})</li>)}</ul>}
 </section></details>;
}
