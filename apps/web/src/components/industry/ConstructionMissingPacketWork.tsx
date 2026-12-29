'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Requirement={label:string;reference:string};
type Evidence={id:string;version:number;reference:string};
type Work={projectId:string;projectTitle:string;permitId:string;permitTitle:string;permitVersion:number;draftVersion:number;authority:string;due:string;requirements:Requirement[];evidence:Evidence[]};
type Input={requestId:string;permits:{projectId:string;permitId:string;permitVersion:number;draftVersion:number;bindings:{label:string;evidenceId:string;evidenceVersion:number}[]}[]};
type Facts={projectId:string;permitId:string;permitVersion:number;draftVersion:number;priorRequirements:Requirement[];requirements:Requirement[];bindings:{label:string;evidenceId:string;evidenceVersion:number;reference:string}[]};
type Review={input:Input;expectedSha256:string;facts:Facts[]};
const base='/api/modules/permit-warranty/packet-missing-reference-work',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionMissingPacketWork({tenantId,canWrite,openPermit}:{tenantId:string;canWrite:boolean;openPermit:(job:string,permit:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[choices,setChoices]=useState<Record<string,Record<string,string>>>({}),[review,setReview]=useState<Review>(),
 [confirmed,setConfirmed]=useState(false),[submitted,setSubmitted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your current organization.');
  const response=await fetch(base+path,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private checklist response unconfirmed.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setRows(undefined);setReview(undefined);setChoices({});setConfirmed(false);setSubmitted(false);throw Error(data.error??'Current checklist changed. Refresh before another decision.');}throw Error('Original checklist receipt unconfirmed. Recover only the original batch.');}return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current checklist work unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setRows(undefined);setChoices({});setReview(undefined);setConfirmed(false);setNotice('');void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified)||
   data.work.some((r:Work)=>!r.projectId||!r.permitId||!Number.isSafeInteger(r.draftVersion)||!Number.isSafeInteger(r.permitVersion)||!Array.isArray(r.requirements)||!Array.isArray(r.evidence)))throw Error('Current missing checklist work could not be verified.');
  setRows(data.work);setTruncated(data.truncated);setUnverified(data.unverified);
 });}
 const selected=(rows??[]).filter(r=>Object.values(choices[r.permitId]??{}).some(Boolean));
 function inspect(){
  if(!canWrite||selected.length<1||selected.length>20||review)return;
  const input:Input={requestId:crypto.randomUUID(),permits:selected.map(r=>({projectId:r.projectId,permitId:r.permitId,permitVersion:r.permitVersion,draftVersion:r.draftVersion,
   bindings:r.requirements.flatMap(d=>{const source=r.evidence.find(e=>e.id===choices[r.permitId]?.[d.label]);return !d.reference&&source?[{label:d.label,evidenceId:source.id,evidenceVersion:source.version}]:[];})}))};
  if(input.permits.some(p=>!p.bindings.length||new Set(p.bindings.map(b=>b.evidenceId)).size!==p.bindings.length)){setError('Choose a distinct actual recorded reference for each selected missing row.');return;}
  void run(async signal=>{const data=await request(signal,'/review',input);
   if(!/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.selected)||data.selected.length!==input.permits.length||input.permits.some((q,i)=>{
    const f=data.selected[i],r=selected[i];return f?.permitId!==q.permitId||f.projectId!==q.projectId||f.permitVersion!==q.permitVersion||f.draftVersion!==q.draftVersion||
    JSON.stringify(f.priorRequirements)!==JSON.stringify(r.requirements)||!Array.isArray(f.bindings)||f.bindings.length!==q.bindings.length||q.bindings.some((b,j)=>{const x=f.bindings[j],e=r.evidence.find(e=>e.id===b.evidenceId);return x?.label!==b.label||x.evidenceId!==b.evidenceId||x.evidenceVersion!==b.evidenceVersion||x.reference!==e?.reference;})||
    JSON.stringify(f.requirements)!==JSON.stringify(r.requirements.map(d=>({...d,reference:f.bindings.find((b:{label:string})=>b.label===d.label)?.reference??d.reference})));
   }))throw Error('Exact missing-reference changes could not be verified.');
   setReview({input,expectedSha256:data.sha256,facts:data.selected});setConfirmed(false);setSubmitted(false);
  });
 }
 function apply(){if(!canWrite||!review||(!confirmed&&!submitted))return;const original=review;setSubmitted(true);void run(async signal=>{
  const data=await request(signal,'/apply',{input:original.input,expectedSha256:original.expectedSha256}),r=data.receipt;
  if(!r?.id||r.requestId!==original.input.requestId||r.expectedSha256!==original.expectedSha256||!Array.isArray(r.items)||r.items.length!==original.facts.length||
   original.facts.some((f,i)=>{const x=r.items[i];return x?.projectId!==f.projectId||x.permitId!==f.permitId||x.priorDraftVersion!==f.draftVersion||x.draftVersion!==f.draftVersion+1||
    JSON.stringify(x.bindings)!==JSON.stringify(f.bindings)||JSON.stringify(x.requirements)!==JSON.stringify(f.requirements);}))throw Error('Exact original checklist receipt unconfirmed. Recover only the original batch.');
  setNotice('Confirmed missing reference updates on '+r.items.length+' native drafts. Source review and packet readiness remain separate. Receipt '+r.id+'.');
  setRows(undefined);setChoices({});setReview(undefined);setConfirmed(false);setSubmitted(false);
 });}
 return <section aria-label="Complete missing permit packet references" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Complete missing permit packet references across jobs</h3><p>Fill empty checklist rows using actual same-permit recorded photo, report or correction references. Existing labels and references are retained. This records references only, not original file bytes, source-review attestation, authority submission or readiness.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={refresh}>Load incomplete permit checklist drafts</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 pending or denied draft candidates checked.</p>}{unverified>0&&<p>{unverified} drafts withheld because a current source could not be verified.</p>}
  {rows&&rows.length===0&&<p>No incomplete current permit checklists found.</p>}
  {rows?.map(r=><article key={r.permitId+':'+r.draftVersion} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.permitTitle}</strong><p>{r.authority}; internal follow-up {r.due}; draft v{r.draftVersion}</p>
   {r.requirements.map(d=>d.reference?<p key={d.label}>{d.label}: existing {d.reference}</p>:<label key={d.label}>Recorded source for {r.permitTitle}: {d.label}<select style={{width:'100%',minHeight:44}} disabled={busy||!!review||!canWrite} value={choices[r.permitId]?.[d.label]??''} onChange={e=>{setConfirmed(false);setChoices(old=>({...old,[r.permitId]:{...old[r.permitId],[d.label]:e.target.value}}));}}><option value="">Leave missing for now</option>{r.evidence.map(e=><option value={e.id} key={e.id}>{e.reference} (v{e.version})</option>)}</select></label>)}
   {!r.evidence.length&&<p>No eligible recorded same-permit sources. Open the original permit to record actual evidence first.</p>}
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={()=>openPermit(r.projectId,r.permitId)}>Open native permit packet</button>
  </article>)}
  {selected.length>0&&!review&&<button type="button" style={buttonStyles.secondary} disabled={busy||!canWrite||selected.length>20} onClick={inspect}>Review exact missing document references</button>}
  {review&&<div style={stack}><strong>Exact changes on {review.facts.length} drafts</strong>{review.facts.flatMap(f=>f.bindings.map(b=><p key={f.permitId+':'+b.label}>{rows?.find(r=>r.permitId===f.permitId)?.permitTitle} / {b.label}: {b.reference}</p>))}
   {!submitted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each actual same-permit reference for its selected missing checklist requirement.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setReview(undefined)}>Change selected references</button></>}
   <button type="button" style={buttonStyles.primary} disabled={busy||!canWrite||(!confirmed&&!submitted)} onClick={apply}>Record or recover exact missing references</button>
  </div>}
 </section>;
}
