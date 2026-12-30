'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionScopeCompletionGroup} from './ConstructionScopeCompletionGroup';
import {ConstructionWorkOrderCompletion} from './ConstructionWorkOrderCompletion';
type Work={id:string;projectId:string;projectTitle:string;title:string;status:string;version:number;canRespond:boolean;edition:number;editionSha256:string;trade:string;workRole:string;workArea:string;scope:string;due:string;clarificationAnswer:string|null;responseNote:string|null};
type Choice={decision:'acknowledged'|'clarification_requested'|'unable_to_accept';note:string};
type Batch={requestId:string;items:{projectId:string;id:string;editionSha256:string;command:{requestId:string;expectedVersion:number;decision:Choice['decision'];note:string}}[]};
const base='/api/modules/permit-warranty/my-subcontractor-work',stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Focus={id:string;projectId:string;version:number;editionSha256:string};
const packetFields=['id','projectId','projectTitle','title','status','version','canRespond','edition','editionSha256','trade','workRole','workArea','scope','due','clarificationAnswer','responseNote'] as const;
const printable=(r:Work)=>['issued','acknowledged','clarification_requested'].includes(r.status)&&Number.isSafeInteger(r.edition)&&r.edition>0&&Number.isSafeInteger(r.version)&&r.version>0&&/^[a-f0-9]{64}$/.test(r.editionSha256)&&
 [r.projectTitle,r.title,r.trade,r.workRole,r.workArea,r.scope,r.due].every(v=>typeof v==='string'&&v.trim().length>0)&&(r.clarificationAnswer===null||typeof r.clarificationAnswer==='string')&&(r.responseNote===null||typeof r.responseNote==='string');
const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>(({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' } as Record<string,string>)[c]??c));
function directionPacket(r:Work){
 const fields=[['Job',r.projectTitle],['Work area',r.workArea],['Trade',r.trade],['Role',r.workRole],['Recorded due date',r.due],['Current recorded status',r.status.replaceAll('_',' ')],['Edition',r.edition],['Native record revision',r.version]];
 const caution=r.status==='clarification_requested'?'Clarification is requested. Check the current native direction before proceeding.':r.status==='issued'?'Issued direction only. Record the native worker response separately.':'Internal scope acknowledged. Actual completion evidence and independent review are still separate.';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private assigned work direction</title><style>body{font:16px system-ui,sans-serif;color:#18212f;max-width:850px;margin:auto;padding:24px}header{border-bottom:4px solid #9f1c2d;padding-bottom:12px}h1{margin:5px 0;font-size:26px}small{color:#455465}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;background:#f3f5f7;padding:14px;margin:16px 0}.grid div{overflow-wrap:anywhere}.scope{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #a9b2bd;padding:14px}.warning{border-left:5px solid #9f1c2d;padding:10px;background:#fff2f2}code{overflow-wrap:anywhere}.line{height:40px;border-bottom:1px solid #9aa6b2}@media(max-width:450px){.grid{grid-template-columns:1fr}body{padding:14px}}@media print{body{padding:0}.grid,.scope,.warning{break-inside:avoid}}</style></head><body><header><small>PERMIT &amp; WARRANTY / PRIVATE WORKER COPY</small><h1>'+escape(r.title)+'</h1><p>Exact current scope at local download time: '+escape(new Date().toISOString())+'. This copy is not contract acceptance or authorization to bypass the current native workflow.</p></header><div class="grid">'+fields.map(([label,value])=>'<div><strong>'+escape(label)+'</strong><br>'+escape(value)+'</div>').join('')+'</div><p class="warning">'+escape(caution)+'</p><h2>Issued scope</h2><div class="scope">'+escape(r.scope)+'</div>'+ (r.clarificationAnswer?'<h2>Recorded clarification</h2><div class="scope">'+escape(r.clarificationAnswer)+'</div>':'')+(r.responseNote?'<h2>My recorded response</h2><div class="scope">'+escape(r.responseNote)+'</div>':'')+'<h2>Field working notes</h2><p>Private handwritten preparation only. Record actual evidence and any worker response in the native job when connected.</p><div class="line"></div><div class="line"></div><div class="line"></div><p><strong>Edition SHA-256:</strong> <code>'+escape(r.editionSha256)+'</code></p><small>No attachment bytes, outside notification, official result, legal signature, or proof acceptance included. A later revision or revoked assignment is not reflected here. Check live status before acting.</small></body></html>';
}

export function ConstructionMyWorkOrders({tenantId,canWrite,openJob,focus,onWorkPending}:{tenantId:string;canWrite:boolean;openJob:(project:string)=>void;focus?:Focus;onWorkPending?:(pending:boolean)=>void}){
 const [rows,setRows]=useState<Work[]>(),[choices,setChoices]=useState<Record<string,Choice>>({}),[confirmed,setConfirmed]=useState(false),[batch,setBatch]=useState<Batch>(),
 [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[truncated,setTruncated]=useState(false),[unverified,setUnverified]=useState(0);
 const active=useRef<AbortController|null>(null),expected=useRef(focus?.version);
 const [completionPending,setCompletionPending]=useState(false),[groupPending,setGroupPending]=useState(false);
 useEffect(()=>{onWorkPending?.(busy||!!batch||Object.keys(choices).length>0||completionPending||groupPending);},[busy,batch,choices,completionPending,groupPending,onWorkPending]);
 useEffect(()=>()=>onWorkPending?.(false),[onWorkPending]);
 useEffect(()=>()=>active.current?.abort(),[tenantId]);
 async function request(signal:AbortSignal,suffix:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen your current organization.');
  const response=await fetch(base+suffix,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The current organization changed.');
  if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private work response not verified.');
  if(!response.ok){if([400,401,403,404,409].includes(response.status)){setBatch(undefined);setRows(undefined);setChoices({});setConfirmed(false);throw Error(data.error??'Current directions changed. Refresh before another decision.');}throw Error('Original response receipt unconfirmed. Recover only the original batch.');}return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current work directions unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 async function readCurrent(signal:AbortSignal){
  const data=await request(signal,'');if(!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified)||
   data.work.some((r:Work)=>!r.id||!r.projectId||!Number.isSafeInteger(r.version)||!/^[a-f0-9]{64}$/.test(r.editionSha256)||typeof r.canRespond!=='boolean'))throw Error('Current assigned work could not be verified.');
  const visible=(data.work as Work[]).filter(r=>!focus||r.id===focus.id&&r.projectId===focus.projectId);
  if(focus&&(visible.length!==1||visible[0].version!==expected.current||visible[0].editionSha256!==focus.editionSha256))throw Error('The exact assigned direction or edition changed. Reopen your field day before deciding.');
  setRows(visible);setTruncated(data.truncated);setUnverified(data.unverified);
 }
 function refresh(){setRows(undefined);setChoices({});setConfirmed(false);setNotice('');void run(readCurrent);}
 function downloadDirection(r:Work){if(!printable(r)||busy||batch)return;setNotice('');void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.work)||data.work.length>100||typeof data.truncated!=='boolean'||!Number.isSafeInteger(data.unverified))throw Error('Current assigned directions could not be verified.');
  const matches=(data.work as Work[]).filter(x=>x.id===r.id&&x.projectId===r.projectId),current=matches[0];
  if(matches.length!==1||!printable(current)||packetFields.some(k=>current[k]!==r[k]))throw Error('The exact work direction changed or is no longer assigned. Refresh before preparing a field copy.');
  if(signal.aborted||getActiveTenantId()!==tenantId)return;
  const blob=new Blob([directionPacket(current)],{type:'text/html;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='private-work-direction-edition-'+current.edition+'.html';try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
  setNotice('Exact assigned direction edition '+current.edition+' downloaded as a private printable field copy. No response or acceptance was recorded.');
 });}
 function change(r:Work,p:Partial<Choice>){setConfirmed(false);setChoices(old=>({...old,[r.id]:{...(old[r.id]??{decision:'acknowledged',note:''}),...p}}));}
 const selected=(rows??[]).filter(r=>r.canRespond&&!!choices[r.id]),ready=selected.length>=1&&selected.length<=10&&selected.every(r=>choices[r.id].decision==='acknowledged'||choices[r.id].note.trim());
 function prepare(){if(!ready||!confirmed||!canWrite||batch)return;setBatch({requestId:crypto.randomUUID(),items:selected.map(r=>({projectId:r.projectId,id:r.id,editionSha256:r.editionSha256,
  command:{requestId:crypto.randomUUID(),expectedVersion:r.version,decision:choices[r.id].decision,note:choices[r.id].note.trim()}}))});}
 function save(){if(!batch||!canWrite)return;const original=batch;void run(async signal=>{
  const data=await request(signal,'/batch',original),r=data.receipt;
  if(!r?.id||r.requestId!==original.requestId||!Array.isArray(r.items)||r.items.length!==original.items.length||original.items.some((q,i)=>{const x=r.items[i],c=q.command;return x?.projectId!==q.projectId||x.id!==q.id||x.editionSha256!==q.editionSha256||x.requestId!==c.requestId||x.version!==c.expectedVersion+1||x.status!==c.decision||x.note!==c.note||!x.responseReceiptId;}))
   throw Error('Exact original work direction response unconfirmed. Recover only the original batch.');
  if(focus)expected.current=r.items[0].version;
  setNotice('Confirmed '+r.items.length+' internal worker response'+(r.items.length===1?'':'s')+'. No contract acceptance or external notice.'+(focus?' Exact receipt: '+r.items[0].responseReceiptId+'.':''));setRows(undefined);setBatch(undefined);setChoices({});setConfirmed(false);
  try{await readCurrent(signal);}catch{if(!signal.aborted)setError('Your exact response was recorded. Refresh current work directions to continue.');}
 });}
 return <section aria-label="My assigned subcontractor work" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>{focus?'Exact assigned subcontractor direction':'My assigned subcontractor work'}</h3><p>Current exact internal scope editions across your assigned jobs. Review one or several actual directions, acknowledge, request clarification, or return as unable to accept; acknowledged scope completion remains separate and independently reviewed.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch||groupPending} onClick={refresh}>{focus?'Load exact assigned work direction':'Refresh my current work directions'}</button>
  {!focus&&<ConstructionScopeCompletionGroup tenantId={tenantId} canWrite={canWrite} disabled={busy||!!batch||completionPending||Object.keys(choices).length>0} onPending={setGroupPending}/>}
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 100 candidate directions checked.</p>}{unverified>0&&<p>{unverified} old or unverified directions withheld. Open the original job if needed.</p>}
  {rows&&rows.length===0&&<p>No currently assigned work directions.</p>}
  {rows?.map(r=><article key={r.id+':'+r.version} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.title}</strong><p>Edition {r.edition}; {r.status.replaceAll('_',' ')}; due {r.due}. {r.workArea} / {r.trade} / {r.workRole}</p><p>{r.scope}</p>
   {r.clarificationAnswer&&<p>Current clarification answer: {r.clarificationAnswer}</p>}{r.responseNote&&<p>My prior response: {r.responseNote}</p>}
   <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch||!!focus&&Object.keys(choices).length>0||completionPending||groupPending} onClick={()=>openJob(r.projectId)}>Open native work directions</button>
   {printable(r)&&<button type="button" style={buttonStyles.secondary} disabled={busy||!!batch||completionPending||groupPending} onClick={()=>downloadDirection(r)}>Download private field direction: {r.title}</button>}
   {canWrite&&r.canRespond&&<><label>Response for {r.title}<select style={{width:'100%',minHeight:44}} disabled={busy||!!batch||groupPending} value={choices[r.id]?.decision??''} onChange={e=>{const v=e.target.value;if(!v){setChoices(old=>{const next={...old};delete next[r.id];return next;});setConfirmed(false);}else change(r,{decision:v as Choice['decision']});}}><option value="">Not selected</option><option value="acknowledged">Acknowledge exact scope</option><option value="clarification_requested">Request clarification</option><option value="unable_to_accept">Unable to accept</option></select></label>
    {choices[r.id]&&<label>Response note for {r.title}<textarea disabled={!!batch||groupPending} maxLength={750} value={choices[r.id].note} onChange={e=>change(r,{note:e.target.value})}/></label>}</>}
   {r.status==='acknowledged'&&<ConstructionWorkOrderCompletion tenantId={tenantId} projectId={r.projectId} orderId={r.id} orderVersion={r.version} editionSha256={r.editionSha256} canWrite={canWrite} disabled={busy||!!batch||groupPending} onWorkPending={setCompletionPending}/>}
  </article>)}
  {selected.length>0&&!batch&&<>{focus&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setChoices({});setConfirmed(false);}}>Discard unsaved direction response</button>}<p>{selected.length} current exact edition{selected.length===1?'':'s'} selected. Individual responses preserved.</p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each selected actual scope and its individual response.</label><button type="button" style={buttonStyles.secondary} disabled={busy||groupPending||!ready||!confirmed} onClick={prepare}>{selected.length===1?'Review this work direction response':'Review selected work direction responses'}</button></>}
  {batch&&<div style={stack}><strong>Confirm exact worker response{batch.items.length===1?'':'s'} to {batch.items.length} scope edition{batch.items.length===1?'':'s'}</strong>{batch.items.map(r=><p key={r.id}>{rows?.find(w=>w.id===r.id)?.title}: {r.command.decision.replaceAll('_',' ')} / {r.command.note}</p>)}<button type="button" style={buttonStyles.primary} disabled={busy} onClick={save}>{batch.items.length===1?'Record or recover exact work response':'Record or recover exact work responses'}</button></div>}
 </section>;
}
