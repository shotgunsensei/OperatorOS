'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={projectId:string;projectTitle:string;packetId:string;digest:string;version:number;attestedAt:string;summary:{requirements:{kind:string;count:number}[];internalRecordCount:number;originalFilesIncluded:0;externalSignaturesVerified:false;deliveryRecorded:false}};
type Command={projectId:string;packetId:string;digest:string;requestId:string};
const base='/api/modules/permit-warranty/closeout-review-work',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionCloseoutReviewWork({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(id:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[selected,setSelected]=useState<string[]>([]),[commands,setCommands]=useState<Command[]>(),[confirmed,setConfirmed]=useState(false),[submitted,setSubmitted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[withheld,setWithheld]=useState(0),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Exact closeout review unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function request(signal:AbortSignal,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your current organization.');
  const response=await fetch(base,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Internal handoff response could not be verified.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setRows(undefined);setSelected([]);setCommands(undefined);setSubmitted(false);setConfirmed(false);throw Error(data.error??'Current native packets changed. Reload before reviewing.');}
   throw Error('Original receipt unconfirmed. Recover the exact request only.');}return data;
 }
 function load(){setRows(undefined);setSelected([]);setNotice('');void run(async signal=>{
  const data=await request(signal);
  if(!Array.isArray(data.work)||data.work.length>100||!Number.isSafeInteger(data.withheld)||typeof data.truncated!=='boolean'||data.work.some((r:Work)=>!r.projectId||!r.packetId||!Number.isSafeInteger(r.version)||!/^[a-f0-9]{64}$/.test(r.digest)||r.summary?.originalFilesIncluded!==0||r.summary.externalSignaturesVerified!==false||r.summary.deliveryRecorded!==false||!Array.isArray(r.summary.requirements)))throw Error('Native closeout sources could not be verified.');
  setRows(data.work);setWithheld(data.withheld);setTruncated(data.truncated);
 });}
 const chosen=(rows??[]).filter(r=>selected.includes(r.packetId));
 function inspect(){if(!canWrite||chosen.length<1||chosen.length>10||commands)return;
  setConfirmed(false);setSubmitted(false);setCommands(chosen.map(r=>({projectId:r.projectId,packetId:r.packetId,digest:r.digest,requestId:crypto.randomUUID()})));
 }
 function apply(){if(!canWrite||!commands||(!confirmed&&!submitted))return;const original=commands;setSubmitted(true);void run(async signal=>{
  const data=await request(signal,{confirmedInternalReview:true,items:original});
  if(!Array.isArray(data.results)||data.results.length!==original.length||original.some((q,i)=>{const x=data.results[i];return x?.projectId!==q.projectId||x.packetId!==q.packetId||x.requestId!==q.requestId||!x.receipt?.id||x.receipt.digest!==q.digest||x.receipt.version!==chosen[i]?.version;}))throw Error('Exact original handoff receipts unconfirmed. Recover only this request.');
  setNotice('Confirmed '+original.length+' independent native handoff reviews. No original files, external signatures, delivery or payments were recorded.');setRows(undefined);setSelected([]);setCommands(undefined);setConfirmed(false);setSubmitted(false);
 });}
 return <section aria-label="Independently review closeout packets across jobs" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Independently review closeout packets across jobs</h3><p>Check current packets attested by another manager. Inspect each exact source summary; open the native job for the full internal packet. Your review does not include original files, grant access, sign legally or deliver a packet.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!commands} onClick={load}>Load independent closeout review work</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{withheld>0&&<p>{withheld} current packets withheld because evidence changed or could not be verified.</p>}{truncated&&<p>First 100 attested job candidates checked.</p>}
  {rows?.length===0&&<p>No current packets awaiting your independent review.</p>}
  {rows?.map(r=><article key={r.packetId} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <label><input type="checkbox" disabled={busy||!!commands||!canWrite} checked={selected.includes(r.packetId)} onChange={e=>setSelected(old=>e.target.checked?[...old,r.packetId]:old.filter(id=>id!==r.packetId))}/> {r.projectTitle} / packet v{r.version}</label>
   <p>{r.summary.internalRecordCount} current native records; attested {new Date(r.attestedAt).toLocaleString()}.</p>
   <ul>{r.summary.requirements.map(req=><li key={req.kind}>{req.kind}: {req.count}</li>)}</ul>
   <p>Exact packet digest: {r.digest}</p><button type="button" style={buttonStyles.secondary} disabled={busy||!!commands} onClick={()=>openJob(r.projectId)}>Open native closeout packet</button>
  </article>)}
  {chosen.length>0&&!commands&&<button type="button" style={buttonStyles.secondary} disabled={busy||!canWrite||chosen.length>10} onClick={inspect}>Review exact current closeout packets</button>}
  {commands&&<div style={stack}><strong>Exact {commands.length} selected packets</strong>{chosen.map(r=><p key={r.packetId}>{r.projectTitle} v{r.version}: {r.digest}</p>)}
   {!submitted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed each exact current internal handoff.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setCommands(undefined)}>Change reviewed packets</button></>}
   <button type="button" style={buttonStyles.primary} disabled={busy||!canWrite||(!confirmed&&!submitted)} onClick={apply}>Record or recover exact independent closeout reviews</button>
  </div>}
 </section>;
}
