'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Lead={id:string;title:string;site:string;contact:string;targetDate:string;scopeNote:string;status:string;version:number;receipt?:{jobId:string;disposition:string;reason:string}|null};
type Review={lead:Lead;reviewToken:string;matches:{id:string;title:string;site:string;contact:string;kind:'job'|'lead';sameSite:boolean;sameContact:boolean}[]};
type Choice={disposition:'new_job'|'link_existing';existingJobId:string;reason:string};
type Command={id:string;command:{requestId:string;reviewToken:string;disposition:Choice['disposition'];existingJobId?:string;reason:string}};
const base='/api/modules/permit-warranty/job-intake';
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
export function ConstructionIntakeBatch({tenantId,openJob}:{tenantId:string;openJob:(id:string)=>void}){
 const [opened,setOpened]=useState(false),[leads,setLeads]=useState<Lead[]>(),[hasMore,setHasMore]=useState(false),[selection,setSelection]=useState<string[]>([]),
 [reviews,setReviews]=useState<Review[]>(),[choices,setChoices]=useState<Record<string,Choice>>({}),[confirmed,setConfirmed]=useState(false),
 [batch,setBatch]=useState<Command[]>(),[saved,setSaved]=useState<Lead[]>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const res=await fetch(base+path,{method:body?'POST':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const result=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The current organization changed.');
  if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('The exact private response was not verified.');
  if(!res.ok){if([400,401,403,404,409].includes(res.status)){setBatch(undefined);setReviews(undefined);setChoices({});setConfirmed(false);throw Error(result.error??'Exact lead review refused. Refresh before trying again.');}throw Error('Original conversion receipt unconfirmed. Retry only the original batch.');}
  return result;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Intake work unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function load(){setSaved(undefined);setReviews(undefined);setChoices({});setSelection([]);setConfirmed(false);setLeads(undefined);void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.leads)||typeof data.hasMore!=='boolean')throw Error('Current queue unavailable.');
  setHasMore(data.hasMore);setLeads(data.leads.filter((r:Lead)=>r.status==='pending'));
 });}
 function inspect(){if(selection.length<2||selection.length>10)return;setReviews(undefined);setChoices({});setConfirmed(false);void run(async signal=>{
  const data=await request(signal,'/batch-review',{ids:selection});
  if(!Array.isArray(data.reviews)||data.reviews.length!==selection.length||data.reviews.some((r:Review,i:number)=>r.lead?.id!==selection[i]||r.lead.status!=='pending'||!/^[a-f0-9]{64}$/.test(r.reviewToken)||!Array.isArray(r.matches)))throw Error('Exact duplicate reviews were not confirmed.');
  setReviews(data.reviews);
 });}
 function choose(r:Review,patch:Partial<Choice>){setConfirmed(false);setChoices(old=>({...old,[r.lead.id]:{...(old[r.lead.id]??{disposition:'new_job',existingJobId:'',reason:''}),...patch}}));}
 const ready=reviews?.every(r=>{const c=choices[r.lead.id];return c&&(!r.matches.length||c.reason.trim())&&(c.disposition==='new_job'||r.matches.some(m=>m.id===c.existingJobId&&m.kind==='job'&&m.sameSite));});
 function prepare(){if(!reviews||!ready||!confirmed||batch)return;setBatch(reviews.map(r=>{const c=choices[r.lead.id];return {id:r.lead.id,command:{requestId:crypto.randomUUID(),reviewToken:r.reviewToken,disposition:c.disposition,...(c.disposition==='link_existing'?{existingJobId:c.existingJobId}:{}),reason:c.reason.trim()}};}));}
 function save(){if(!batch||!reviews)return;const original=batch;void run(async signal=>{
  const result=await request(signal,'/batch-convert',{items:original});
  if(!Array.isArray(result.receipts)||result.receipts.length!==original.length||original.some((item,i)=>{
   const x=result.receipts[i],l=x?.lead,r=l?.receipt,source=reviews[i].lead,c=item.command;
   return x?.id!==item.id||x?.requestId!==c.requestId||l?.id!==item.id||l.version!==source.version+1||l.status!==(c.disposition==='new_job'?'converted':'linked')||
    l.title!==source.title||l.site!==source.site||l.contact!==source.contact||l.targetDate!==source.targetDate||l.scopeNote!==source.scopeNote||
    !r?.jobId||r.disposition!==c.disposition||r.reason!==c.reason||(c.disposition==='link_existing'&&r.jobId!==c.existingJobId);
  }))throw Error('Exact original conversion receipts unconfirmed. Retry only this batch.');
  setSaved(result.receipts.map((x:{lead:Lead})=>x.lead));setBatch(undefined);setReviews(undefined);setChoices({});setSelection([]);setLeads(undefined);setConfirmed(false);
 });}
 return <section aria-label="Review and convert independent accepted leads" style={{...cardStyle,...stack,padding:space.sm}}>
  <button type="button" style={buttonStyles.secondary} disabled={!!batch||busy} onClick={()=>setOpened(v=>!v)}>{opened?'Hide independent accepted lead batch':'Review independent accepted leads together'}</button>
  {opened&&<><p>Review two to ten separate accepted requests before creating or linking native jobs. Related duplicate groups stay in individual review. No message, booking, permit or payment is sent.</p>
   <button type="button" style={buttonStyles.secondary} disabled={!!batch||busy} onClick={load}>Refresh pending leads for batch</button>
   {error&&<p role="alert">{error}</p>}{hasMore&&<p>First 100 intake records loaded.</p>}
   {leads&&!reviews&&<>{leads.map(l=><label key={l.id}><input type="checkbox" checked={selection.includes(l.id)} disabled={busy} onChange={e=>setSelection(old=>e.target.checked?[...old,l.id]:old.filter(id=>id!==l.id))}/> {l.title} / {l.site} / {l.contact}</label>)}
    <button type="button" style={buttonStyles.secondary} disabled={busy||selection.length<2||selection.length>10} onClick={inspect}>Check selected exact duplicate reviews</button></>}
   {reviews?.map(r=><article key={r.lead.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.lead.title} / {r.lead.site}</strong><p>Contact: {r.lead.contact}; target: {r.lead.targetDate}; scope: {r.lead.scopeNote}</p>
    <p>{r.matches.length===0?'No recorded normalized site/contact match.':'Recorded potential matches:'}</p>
    {r.matches.map(m=><p key={m.id}>{m.kind}: {m.title} / {m.site} / {m.contact} ({m.sameSite?'same site':''} {m.sameContact?'same contact':''})</p>)}
    <label>Disposition for {r.lead.title}<select style={field} disabled={!!batch||busy} value={choices[r.lead.id]?.disposition??''} onChange={e=>choose(r,{disposition:e.target.value as Choice['disposition'],existingJobId:''})}><option value="" disabled>Choose explicitly</option><option value="new_job">Create a distinct native job</option>{r.matches.some(m=>m.kind==='job'&&m.sameSite)&&<option value="link_existing">Link to an exact same-site job</option>}</select></label>
    {choices[r.lead.id]?.disposition==='link_existing'&&<label>Exact existing job for {r.lead.title}<select style={field} disabled={!!batch} value={choices[r.lead.id].existingJobId} onChange={e=>choose(r,{existingJobId:e.target.value})}><option value="">Select exact job</option>{r.matches.filter(m=>m.kind==='job'&&m.sameSite).map(m=><option value={m.id} key={m.id}>{m.title} / {m.site}</option>)}</select></label>}
    {choices[r.lead.id]&&<label>Review reason for {r.lead.title}<textarea style={field} disabled={!!batch} value={choices[r.lead.id].reason} maxLength={750} onChange={e=>choose(r,{reason:e.target.value})}/></label>}
   </article>)}
   {reviews&&!batch&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed each actual accepted request, duplicate match and disposition.</label><button type="button" style={buttonStyles.secondary} disabled={!ready||!confirmed||busy} onClick={prepare}>Confirm selected lead dispositions</button></>}
   {batch&&<><p>Exact selection of {batch.length} accepted leads ready. If a match changed, all changes are refused.</p><button type="button" style={buttonStyles.primary} disabled={busy} onClick={save}>Record or recover exact lead batch</button></>}
   {saved&&<><p role="status">Confirmed {saved.length} exact native job receipts.</p>{saved.map(l=><button type="button" style={buttonStyles.secondary} key={l.id} onClick={()=>openJob(l.receipt!.jobId)}>Open native job for {l.title}</button>)}</>}
  </>}
 </section>;
}
