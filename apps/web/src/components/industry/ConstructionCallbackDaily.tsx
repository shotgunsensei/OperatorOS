'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionWarrantyContactQueue} from './ConstructionWarrantyContactWork';
import {ConstructionCallbackTriage} from './ConstructionCallbackTriage';
type Work={projectId:string;projectTitle:string;claimId:string;claimTitle:string;reported:string;due:string;claimVersion:number;state:string;previousId:string|null;canTake:boolean;canComplete:boolean;canReturn:boolean};
type Choice={action:'take'|'complete'|'return';reason:string;priority:string;nextStep:string};
type BatchItem={projectId:string;claimId:string;command:{requestId:string;expectedClaimVersion:number;previousId:string|null;action:Choice['action'];reason:string;priority?:string;nextStep?:string}};
const base='/api/modules/permit-warranty/callback-triage-work';
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
const valid=(r:Work)=>!!r&&typeof r.projectId==='string'&&typeof r.claimId==='string'&&Number.isSafeInteger(r.claimVersion)&&
 ['untriaged','in_review','triaged','returned'].includes(r.state)&&[r.canTake,r.canComplete,r.canReturn].every(x=>typeof x==='boolean');
export function ConstructionCallbackDaily({tenantId,canWrite,openJob}:{tenantId:string;canWrite:boolean;openJob:(job:string,claim:string)=>void}){
 const [rows,setRows]=useState<Work[]>(),[filter,setFilter]=useState('actionable'),[opened,setOpened]=useState<string>(),[choices,setChoices]=useState<Record<string,Choice>>({}),
 [batch,setBatch]=useState<BatchItem[]>(),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[unverified,setUnverified]=useState(0),[truncated,setTruncated]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function request(signal:AbortSignal,suffix:string,body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const res=await fetch(base+suffix,{method:body?'POST':'GET',signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The current organization changed.');
  if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('The private receipt was not verified.');
  if(!res.ok&&[400,401,403,404,409].includes(res.status)){setBatch(undefined);setRows(undefined);setChoices({});setChecked(false);throw Error('Exact current triage refused. Refresh before choosing new work.');}
  if(!res.ok)throw Error('Original triage receipt unconfirmed; retry only the original batch.');
  return data;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Current callback triage unavailable.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function refresh(){setRows(undefined);setChoices({});setOpened(undefined);setChecked(false);setNotice('');void run(async signal=>{
  const data=await request(signal,'');if(!Array.isArray(data.work)||data.work.length>200||data.work.some((r:Work)=>!valid(r))||
   !Number.isSafeInteger(data.unverified)||typeof data.truncated!=='boolean')throw Error('Current reported callback queue could not be verified.');
  setRows(data.work);setUnverified(data.unverified);setTruncated(data.truncated);
 });}
 const chosen=(rows??[]).filter(r=>!!choices[r.claimId]);
 const visible=(rows??[]).filter(r=>filter==='all'||filter==='actionable'&&(r.canTake||r.canComplete||r.canReturn)||r.state===filter);
 function change(r:Work,patch:Partial<Choice>){
  setChecked(false);setChoices(old=>({...old,[r.claimId]:{...(old[r.claimId]??{action:'take',priority:'routine',nextStep:'clarify_report',reason:''}),...patch}}));
 }
 function prepare(){
  if(!canWrite||!checked||batch||chosen.length<2||chosen.length>20||chosen.some(r=>{const c=choices[r.claimId];return c.reason.trim().length<6||!(c.action==='take'?r.canTake:c.action==='complete'?r.canComplete:r.canReturn);}))return;
  setBatch(chosen.map(r=>{const c=choices[r.claimId];return {projectId:r.projectId,claimId:r.claimId,command:{requestId:crypto.randomUUID(),expectedClaimVersion:r.claimVersion,previousId:r.previousId,
   action:c.action,reason:c.reason.trim(),...(c.action==='take'?{priority:c.priority,nextStep:c.nextStep}:{})}};}));
 }
 function save(){if(!batch||!canWrite)return;const original=batch;void run(async signal=>{
  const data=await request(signal,'/batch',{items:original});
  if(!Array.isArray(data.receipts)||data.receipts.length!==original.length||original.some((q,i)=>{const x=data.receipts[i],r=x?.receipt,c=q.command;
   return x?.projectId!==q.projectId||x?.claimId!==q.claimId||x?.requestId!==c.requestId||!r?.id||!r.recordedByMe||r.claimVersion!==c.expectedClaimVersion||r.previousId!==c.previousId||r.action!==c.action||r.reason!==c.reason||(c.action==='take'&&(r.priority!==c.priority||r.nextStep!==c.nextStep));}))
   throw Error('The exact batch receipt is unconfirmed. Retry only the original batch.');
  setNotice('Confirmed '+original.length+' internal callback triage receipts. No coverage or dispatch decision was made.');setBatch(undefined);setRows(undefined);setChoices({});setChecked(false);
 });}
 return <section aria-label="Callback triage across jobs" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Callback triage across jobs</h3><p>Review reported callbacks by due date. Take responsibility, record your own findings, or independently return another manager's review. Coverage, service assignment and customer contact stay separate.</p>
  <ConstructionWarrantyContactQueue tenantId={tenantId} canWrite={canWrite} openJob={openJob}/>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!batch} onClick={refresh}>Refresh current reported callback work</button>
  <label>Callback work stage<select style={field} disabled={!!batch} value={filter} onChange={e=>{setFilter(e.target.value);setOpened(undefined);}}><option value="actionable">My available triage actions</option><option value="all">All reported callbacks</option><option value="untriaged">Awaiting triage</option><option value="in_review">In review</option><option value="triaged">Internal triage finished</option><option value="returned">Returned for fresh triage</option></select></label>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{truncated&&<p>First 200 reported callbacks checked; more may remain.</p>}{unverified>0&&<p>{unverified} callbacks withheld because their current triage history was not verified.</p>}
  {rows&&visible.length===0&&<p>No reported callbacks match this stage.</p>}
  {visible.map(r=><article key={r.claimId+':'+r.claimVersion} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.projectTitle} / {r.claimTitle}</strong><p>Reported {r.reported}; internal due {r.due}; {r.state.replaceAll('_',' ')}.</p>
   <button type="button" style={buttonStyles.secondary} disabled={!!batch} onClick={()=>openJob(r.projectId,r.claimId)}>Open native callback</button>
   {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={!!batch||chosen.length>0} onClick={()=>setOpened(old=>old===r.claimId?undefined:r.claimId)}>{opened===r.claimId?'Close individual triage':'Open exact callback triage'}</button>}
   {opened===r.claimId&&<ConstructionCallbackTriage tenantId={tenantId} projectId={r.projectId} claimId={r.claimId} claimVersion={r.claimVersion} canWrite={canWrite}/>}
   {canWrite&&!opened&&(r.canTake||r.canComplete||r.canReturn)&&<div style={stack}>
    <label>Batch action for {r.claimTitle}<select style={field} disabled={busy||!!batch} value={choices[r.claimId]?.action??''} onChange={e=>{const value=e.target.value;if(!value){setChoices(old=>{const next={...old};delete next[r.claimId];return next;});setChecked(false);}else change(r,{action:value as Choice['action']});}}><option value="">Not selected</option>{r.canTake&&<option value="take">Take responsibility</option>}{r.canComplete&&<option value="complete">Record triage finding</option>}{r.canReturn&&<option value="return">Independent return</option>}</select></label>
    {choices[r.claimId]&&<><label>Reason or finding for {r.claimTitle}<textarea style={field} disabled={!!batch} value={choices[r.claimId].reason} maxLength={400} onChange={e=>change(r,{reason:e.target.value})}/></label>
     {choices[r.claimId].action==='take'&&<><label>Priority for {r.claimTitle}<select style={field} disabled={!!batch} value={choices[r.claimId].priority} onChange={e=>change(r,{priority:e.target.value})}><option value="routine">Routine</option><option value="prompt">Prompt</option><option value="urgent">Urgent</option></select></label>
      <label>Next action for {r.claimTitle}<select style={field} disabled={!!batch} value={choices[r.claimId].nextStep} onChange={e=>change(r,{nextStep:e.target.value})}><option value="clarify_report">Clarify report</option><option value="review_documents">Review documents</option><option value="inspect_site">Review site conditions</option><option value="review_dispatch">Review possible dispatch</option></select></label></>}</>}
   </div>}
  </article>)}
  {chosen.length>0&&!batch&&<><strong>{chosen.length} exact callback actions selected</strong><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed each selected callback and its own reason or finding.</label><button type="button" style={buttonStyles.secondary} disabled={!checked||chosen.length<2||chosen.length>20||busy} onClick={prepare}>Review selected callback actions</button></>}
  {batch&&<div style={stack}><strong>Confirm exact {batch.length} callback actions</strong>{batch.map(r=><p key={r.claimId}>{rows?.find(w=>w.claimId===r.claimId)?.claimTitle}: {r.command.action} / {r.command.reason}</p>)}<button type="button" style={buttonStyles.primary} disabled={busy} onClick={save}>Record or recover exact callback batch</button></div>}
 </section>;
}
