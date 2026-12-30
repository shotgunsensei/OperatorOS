'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={projectId:string;projectTitle:string;claimId:string;claimTitle:string;claimVersion:number;due:string;visitId:string;visitVersion:number;proofReference:string;ackReference:string;ackDate:string;acceptedAt:string;proofSha256:string};
type Batch={requestId:string;items:{projectId:string;claimId:string;visitId:string;expectedClaimVersion:number;expectedVisitVersion:number;requestId:string}[]};
type Review={input:Batch;expectedSha256:string;facts:Work[]};
const base='/api/modules/permit-warranty/warranty-resolution-work',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionWarrantyResolutionWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(project:string,claim:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<string[]>([]),[review,setReview]=useState<Review>(),[confirmed,setConfirmed]=useState(false),[submitted,setSubmitted]=useState(false),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your current organization.');
  const response=await fetch(base+path,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private service resolution response unconfirmed.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setRows(undefined);setReview(undefined);setSelected([]);setConfirmed(false);setSubmitted(false);throw Error(data.error??'Current accepted service evidence changed. Refresh before another decision.');}throw Error('Original callback resolution receipt unconfirmed. Recover only the original batch.');}return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current accepted service unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setRows(undefined);setSelected([]);setReview(undefined);setConfirmed(false);setNotice('');void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified)||
   data.work.some((r:Work)=>!r.claimId||!r.visitId||!Number.isSafeInteger(r.claimVersion)||!Number.isSafeInteger(r.visitVersion)||!/^[a-f0-9]{64}$/.test(r.proofSha256)))throw Error('Current accepted service work could not be verified.');
  setRows(data.work);setTruncated(data.truncated);setUnverified(data.unverified);
 });}
 const chosen=(rows??[]).filter(r=>selected.includes(r.claimId));
 function inspect(){if(!canWrite||chosen.length<2||chosen.length>20||review)return;
  const input:Batch={requestId:crypto.randomUUID(),items:chosen.map(r=>({projectId:r.projectId,claimId:r.claimId,visitId:r.visitId,expectedClaimVersion:r.claimVersion,expectedVisitVersion:r.visitVersion,requestId:crypto.randomUUID()}))};
  void run(async signal=>{const data=await request(signal,'/review',input);
   if(!/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.facts)||data.facts.length!==input.items.length||chosen.some((r,i)=>{const f=data.facts[i];return f?.claimId!==r.claimId||f.projectId!==r.projectId||f.visitId!==r.visitId||f.claimVersion!==r.claimVersion||f.visitVersion!==r.visitVersion||f.proofSha256!==r.proofSha256||f.proofReference!==r.proofReference||f.ackReference!==r.ackReference||f.ackDate!==r.ackDate;}))throw Error('Exact reviewed repair and acknowledgment references could not be verified.');
   setReview({input,expectedSha256:data.sha256,facts:data.facts});setConfirmed(false);setSubmitted(false);
  });
 }
 function apply(){if(!canWrite||!review||(!confirmed&&!submitted))return;const original=review;setSubmitted(true);void run(async signal=>{
  const data=await request(signal,'/apply',{input:original.input,expectedSha256:original.expectedSha256}),r=data.receipt;
  if(!r?.id||r.requestId!==original.input.requestId||r.expectedSha256!==original.expectedSha256||!Array.isArray(r.items)||r.items.length!==original.input.items.length||
   original.input.items.some((q,i)=>{const x=r.items[i];return !x?.id||x.projectId!==q.projectId||x.claimId!==q.claimId||x.visitId!==q.visitId||x.requestId!==q.requestId||x.claimVersion!==q.expectedClaimVersion+1;}))throw Error('Exact original callback resolution receipts unconfirmed. Recover only the original batch.');
  setNotice('Confirmed '+r.items.length+' native callbacks resolved from already independently accepted repairs. No coverage or external communication changed. Receipt '+r.id+'.');
  setRows(undefined);setReview(undefined);setSelected([]);setConfirmed(false);setSubmitted(false);
 });}
 return <section aria-label="Resolve accepted warranty callbacks across jobs" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Resolve accepted warranty callbacks across jobs</h3><p>Finish open native callbacks from their latest already independently accepted service visits, prioritized by recorded due date. Review actual repair and recorded homeowner-response references; no new acceptance, coverage decision, payment or contact.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={refresh}>Load open callbacks with accepted repair</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 accepted visit candidates checked.</p>}{unverified>0&&<p>{unverified} candidates withheld because the current native source could not be verified.</p>}
  {rows&&rows.length===0&&<p>No current open callbacks with independently accepted service.</p>}
  {rows?.map(r=><article key={r.claimId+':'+r.claimVersion} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <label><input type="checkbox" disabled={busy||!!review||!canWrite} checked={selected.includes(r.claimId)} onChange={e=>setSelected(old=>e.target.checked?[...old,r.claimId]:old.filter(id=>id!==r.claimId))}/> {r.projectTitle} / {r.claimTitle}</label>
   <p>Due {r.due}; recorded repair {r.proofReference}; recorded acknowledgment {r.ackReference} ({r.ackDate}).</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={()=>openJob(r.projectId,r.claimId)}>Open native accepted service</button>
  </article>)}
  {chosen.length>0&&!review&&<button type="button" style={buttonStyles.secondary} disabled={busy||!canWrite||chosen.length<2||chosen.length>20} onClick={inspect}>Review exact accepted service sources</button>}
  {review&&<div style={stack}><strong>Exact {review.facts.length} previously accepted repair sources</strong>{review.facts.map(r=><p key={r.claimId}>{r.claimTitle} / {r.proofReference} / {r.ackReference}</p>)}
   {!submitted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed every latest independently accepted service and confirm these recorded callbacks can close internally.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setReview(undefined)}>Change selected callbacks</button></>}
   <button type="button" style={buttonStyles.primary} disabled={busy||!canWrite||(!confirmed&&!submitted)} onClick={apply}>Record or recover exact callback resolutions</button>
  </div>}
 </section>;
}
