'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;instructions:string;beforeReference:string;reviewNote:string|null;canSubmit:boolean};
type Proof={id:string;reference:string;observed:string;title:string};
type Pick={proofs:Proof[];truncated:boolean;proofId:string};
type Batch={requestId:string;items:{projectId:string;id:string;expectedVersion:number;afterEvidenceId:string}[]};
const base='/api/modules/permit-warranty',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionPunchWorkerBatch({tenantId,openJob}:{tenantId:string;openJob:(job:string,id:string)=>void}){
 const [opened,setOpened]=useState(false),[rows,setRows]=useState<Work[]>(),[choices,setChoices]=useState<Record<string,Pick>>({}),
 [pendingSelection,setPendingSelection]=useState<string>(),[confirm,setConfirm]=useState(false),[batch,setBatch]=useState<Batch>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const response=await fetch(base+path,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const result=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private punch receipt unconfirmed.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setBatch(undefined);setChoices({});setConfirm(false);setRows(undefined);throw Error(result.error??'Current punch assignments changed. Refresh before choosing new work.');}throw Error('Exact submission receipt unconfirmed; recover only the original batch.');}
  return result;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Assigned punch work unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function load(){setRows(undefined);setChoices({});setConfirm(false);setNotice('');void run(async signal=>{
  const data=await request(signal,'/punch-agenda');if(!Array.isArray(data.rows)||data.rows.length>200||typeof data.truncated!=='boolean')throw Error('Current punch assignments not verified.');
  setRows(data.rows.filter((r:Work)=>r.canSubmit&&['open','rework'].includes(r.status)));setTruncated(data.truncated);
 });}
 function toggle(r:Work,checked:boolean){
  setConfirm(false);
  if(!checked){setChoices(old=>{const next={...old};delete next[r.id];return next;});return;}
  setPendingSelection(r.id);
  void run(async signal=>{
   try {
   const data=await request(signal,'/projects/'+encodeURIComponent(r.projectId)+'/punch-list/'+encodeURIComponent(r.id)+'/agenda-proof?version='+r.version);
   if(data.id!==r.id||data.version!==r.version||!Array.isArray(data.proofs)||data.proofs.length>100||typeof data.truncated!=='boolean')throw Error('Current exact after-work reference list not verified.');
   setChoices(old=>({...old,[r.id]:{proofId:'',proofs:data.proofs,truncated:data.truncated}}));
   } finally { if(!signal.aborted)setPendingSelection(undefined); }
  });
 }
 const selected=(rows??[]).filter(r=>!!choices[r.id]),proofIds=selected.map(r=>choices[r.id].proofId);
 const ready=selected.length>=2&&selected.length<=20&&selected.every(r=>choices[r.id].proofs.some(p=>p.id===choices[r.id].proofId))&&new Set(proofIds).size===selected.length;
 function prepare(){if(!ready||!confirm||batch)return;setBatch({requestId:crypto.randomUUID(),items:selected.map(r=>({projectId:r.projectId,id:r.id,expectedVersion:r.version,afterEvidenceId:choices[r.id].proofId}))});}
 function save(){if(!batch)return;const original=batch;void run(async signal=>{
  const data=await request(signal,'/punch-agenda/worker-batch',original),r=data.receipt;
  if(!r?.id||r.requestId!==original.requestId||!Array.isArray(r.items)||r.items.length!==original.items.length||
   original.items.some((q,i)=>{const x=r.items[i],source=rows?.find(w=>w.id===q.id),proof=choices[q.id]?.proofs.find(p=>p.id===q.afterEvidenceId);
    return x?.id!==q.id||x.projectId!==q.projectId||x.previousVersion!==q.expectedVersion||x.version!==q.expectedVersion+1||x.status!=='ready'||x.afterEvidenceId!==q.afterEvidenceId||
     !source||x.beforeReference!==source.beforeReference||x.location!==source.location||x.trade!==source.trade||!proof||x.afterReference!==proof.reference;
   }))throw Error('Exact original submission receipt unconfirmed. Retry only the original batch.');
  setNotice('Confirmed '+r.items.length+' native punch items submitted for independent acceptance. No item was accepted. Receipt '+r.id+'.');setBatch(undefined);setRows(undefined);setChoices({});setConfirm(false);
 });}
 return <section aria-label="Submit actual after-work references across jobs" style={{...cardStyle,...stack,padding:space.sm}}>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch} onClick={()=>setOpened(v=>!v)}>{opened?'Hide my batch punch submissions':'Submit multiple of my completed punch items'}</button>
  {opened&&<><p>Choose two to twenty of your exact assigned open or returned defects across jobs. Pick a different actual recorded after-work reference for every location and trade. Independent manager acceptance remains required; this does not verify private image bytes.</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch} onClick={load}>Load my assigned open punch items</button>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>Only the bounded prioritized desk is loaded.</p>}
   {rows&&rows.length===0&&<p>No open assigned punch items in this desk.</p>}
   {rows?.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <label><input type="checkbox" checked={!!choices[r.id]||pendingSelection===r.id} disabled={busy||!!batch} onChange={e=>toggle(r,e.target.checked)}/> {r.jobTitle} / {r.title}</label><p>{r.location} / {r.trade}; before reference {r.beforeReference}; {r.instructions}</p>
    {r.reviewNote&&<p>Prior review: {r.reviewNote}</p>}
    {choices[r.id]&&<><label>My distinct after-work reference for {r.title}<select style={{width:'100%',minHeight:44}} disabled={busy||!!batch} value={choices[r.id].proofId} onChange={e=>{setConfirm(false);setChoices(old=>({...old,[r.id]:{...old[r.id],proofId:e.target.value}}));}}><option value="">Select exact recorded reference</option>{choices[r.id].proofs.map(p=><option value={p.id} key={p.id}>{p.reference} / {p.observed}</option>)}</select></label>
     {!choices[r.id].proofs.length&&<p>No current reference eligible; record actual evidence first.</p>}{choices[r.id].truncated&&<p>First 100 eligible proof references shown.</p>}</>}
    <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch} onClick={()=>openJob(r.projectId,r.id)}>Open original punch evidence</button>
   </article>)}
   {selected.length>0&&!batch&&<><p>{selected.length} assigned items selected; a distinct reference is required on each.</p><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I recorded and reviewed each exact after-work reference for its own location and trade.</label><button type="button" style={buttonStyles.secondary} disabled={busy||!ready||!confirm} onClick={prepare}>Review selected punch submissions</button></>}
   {batch&&<div style={stack}><strong>Confirm {batch.items.length} exact assigned submissions</strong>{batch.items.map(q=><p key={q.id}>{rows?.find(r=>r.id===q.id)?.title} / {choices[q.id]?.proofs.find(p=>p.id===q.afterEvidenceId)?.reference}</p>)}<button type="button" style={buttonStyles.primary} disabled={busy} onClick={save}>Record or recover exact worker punch batch</button></div>}
  </>}
 </section>;
}
