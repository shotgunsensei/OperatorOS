'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Work={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;assigneeId:string;beforeReference:string;afterReference:string;canReview:boolean};
type Choice={decision:'accept'|'return';note:string};
type Batch={requestId:string;items:{projectId:string;id:string;expectedVersion:number;expectedAssigneeId:string;decision:Choice['decision'];note:string}[]};
type Fact={id:string;projectId:string;version:number;assigneeId:string;location:string;trade:string;before:{id:string;reference:string;observed:string};after:{id:string;reference:string;observed:string};decision:Choice['decision'];note:string};
type Reviewed={input:Batch;expectedSha256:string;facts:Fact[]};
const base='/api/modules/permit-warranty/punch-agenda',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export function ConstructionPunchManagerBatch({tenantId,openJob}:{tenantId:string;openJob:(job:string,id:string)=>void}){
 const [opened,setOpened]=useState(false),[rows,setRows]=useState<Work[]>(),[choices,setChoices]=useState<Record<string,Choice>>({}),
 [review,setReview]=useState<Reviewed>(),[confirmed,setConfirmed]=useState(false),[submitted,setSubmitted]=useState(false),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,path:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const response=await fetch(base+path,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The selected organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private punch review response unconfirmed.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setReview(undefined);setChoices({});setConfirmed(false);setSubmitted(false);setRows(undefined);throw Error(data.error??'Current reviewed punch work changed. Refresh before new decisions.');}throw Error('Exact independent review receipt unconfirmed. Recover only the original batch.');}
  return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Independent punch review unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function load(){setRows(undefined);setReview(undefined);setChoices({});setConfirmed(false);setNotice('');void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.rows)||data.rows.length>200||typeof data.truncated!=='boolean')throw Error('Current submitted punch items not verified.');
  setRows(data.rows.filter((r:Work)=>r.canReview&&r.status==='ready'));setTruncated(data.truncated);
 });}
 const selected=(rows??[]).filter(r=>!!choices[r.id]),ready=selected.length>=2&&selected.length<=20&&selected.every(r=>choices[r.id].note.trim().length>=4);
 function change(r:Work,patch:Partial<Choice>){setConfirmed(false);setChoices(old=>({...old,[r.id]:{...(old[r.id]??{decision:'accept',note:''}),...patch}}));}
 function inspect(){if(!ready||review)return;const input:Batch={requestId:crypto.randomUUID(),items:selected.map(r=>({projectId:r.projectId,id:r.id,expectedVersion:r.version,expectedAssigneeId:r.assigneeId,decision:choices[r.id].decision,note:choices[r.id].note.trim()}))};
  void run(async signal=>{const data=await request(signal,'/manager-review',input);
   if(!/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.selected)||data.selected.length!==input.items.length||input.items.some((q,i)=>{const f=data.selected[i],r=selected[i];return f?.id!==q.id||f.projectId!==q.projectId||f.version!==q.expectedVersion||f.assigneeId!==q.expectedAssigneeId||f.location!==r.location||f.trade!==r.trade||f.before?.reference!==r.beforeReference||f.after?.reference!==r.afterReference||!f.before.id||!f.after.id||f.decision!==q.decision||f.note!==q.note;}))throw Error('Exact before/after evidence review unconfirmed.');
   setReview({input,expectedSha256:data.sha256,facts:data.selected});setConfirmed(false);setSubmitted(false);
  });
 }
 function save(){if(!review||(!confirmed&&!submitted))return;const original=review;setSubmitted(true);void run(async signal=>{
  const data=await request(signal,'/manager-apply',{input:original.input,expectedSha256:original.expectedSha256}),r=data.receipt;
  if(!r?.id||r.requestId!==original.input.requestId||r.expectedSha256!==original.expectedSha256||!Array.isArray(r.items)||r.items.length!==original.input.items.length||
   original.facts.some((f,i)=>{const x=r.items[i];return x?.id!==f.id||x.projectId!==f.projectId||x.version!==f.version||x.nextVersion!==f.version+1||x.status!==(f.decision==='accept'?'accepted':'rework')||
    !x.witnessId||x.before?.id!==f.before.id||x.after?.id!==f.after.id||x.decision!==f.decision||x.note!==f.note;}))throw Error('Exact independent review receipt unconfirmed. Recover only the original batch.');
  setNotice('Confirmed '+r.items.length+' independent native punch decisions. Returns require fresh worker proof. Receipt '+r.id+'.');setReview(undefined);setSubmitted(false);setConfirmed(false);setRows(undefined);setChoices({});
 });}
 return <section aria-label="Independent cross-job punch review" style={{...cardStyle,...stack,padding:space.sm}}>
  <button type="button" style={buttonStyles.secondary} disabled={busy||submitted} onClick={()=>setOpened(v=>!v)}>{opened?'Hide independent punch batch':'Review multiple submitted punch items'}</button>
  {opened&&<><p>Choose two to twenty ready items submitted by different workers from your own. Review actual recorded before and after references, select independent acceptance or return for each item, and enter its own findings. No new or external evidence is created.</p>
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={load}>Load independently reviewable punch items</button>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>Only the bounded prioritized desk is loaded.</p>}
   {rows&&rows.length===0&&<p>No independently reviewable submitted punch items.</p>}
   {rows?.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
    <strong>{r.jobTitle} / {r.title}</strong><p>{r.location} / {r.trade}; before {r.beforeReference}; after {r.afterReference}.</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy||!!review} onClick={()=>openJob(r.projectId,r.id)}>Open native submitted punch item</button>
    <label>Independent decision for {r.title}<select style={{width:'100%',minHeight:44}} disabled={busy||!!review} value={choices[r.id]?.decision??''} onChange={e=>{const value=e.target.value;if(!value){setChoices(old=>{const next={...old};delete next[r.id];return next;});setConfirmed(false);}else change(r,{decision:value as Choice['decision']});}}><option value="">Not selected</option><option value="accept">Accept actual completed work</option><option value="return">Return for correction</option></select></label>
    {choices[r.id]&&<label>Independent finding for {r.title}<textarea style={{width:'100%',minHeight:44,boxSizing:'border-box'}} disabled={!!review} maxLength={750} value={choices[r.id].note} onChange={e=>change(r,{note:e.target.value})}/></label>}
   </article>)}
   {selected.length>0&&!review&&<button type="button" style={buttonStyles.secondary} disabled={busy||!ready} onClick={inspect}>Review exact selected before and after proof</button>}
   {review&&<div style={stack}><strong>Exact independent review of {review.facts.length} punch items</strong>
    {review.facts.map(f=><p key={f.id}>{f.location} / {f.trade}; before {f.before.reference} ({f.before.observed}); after {f.after.reference} ({f.after.observed}); {f.decision} - {f.note}</p>)}
    {!submitted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed each exact before/after reference and individual decision.</label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setReview(undefined)}>Change selected decisions</button></>}
    <button type="button" style={buttonStyles.primary} disabled={busy||(!confirmed&&!submitted)} onClick={save}>Record or recover exact independent punch batch</button>
   </div>}
  </>}
 </section>;
}
