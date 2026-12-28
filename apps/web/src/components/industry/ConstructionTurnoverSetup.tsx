'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Requirement={title:string;due:string;note:string};
type Source={projectId:string;projectTitle:string;projectVersion:number;targetDate:string;sha256:string;current:{id:string;title:string;status:string;version:number;due:string;note:string}[]};
type Command={requestId:string;expectedProjectVersion:number;expectedSha256:string;confirmedMissingRequirements:true;requirements:Requirement[]};
const suggestions=['Equipment and serial records','Operations and maintenance manuals','Warranty documentation','Final cleanup evidence','Punch-list resolution evidence','Turnover document index'];
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minWidth:0,boxSizing:'border-box' as const,minHeight:44};
const norm=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
export function ConstructionTurnoverSetup({tenantId,projectId,canWrite,onSaved}:{tenantId:string;projectId:string;canWrite:boolean;onSaved:()=>void}){
 const [source,setSource]=useState<Source>(),[draft,setDraft]=useState<Requirement[]>([]),[pending,setPending]=useState<Command>(),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId,projectId]);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/turnover-setup';
 async function request(signal:AbortSignal,body?:Command){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const res=await fetch(path,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The current organization changed.');
  if(!res.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private turnover response not verified.');
  if(!res.ok){if([400,401,403,404,409].includes(res.status)){setPending(undefined);setSource(undefined);setConfirmed(false);throw Error(data.error??'Current planning evidence changed. Refresh to review the original draft.');}throw Error('Original setup unconfirmed. Recover only the exact original requirements.');}
  return data;
 }
 async function run(action:(signal:AbortSignal)=>Promise<void>){if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'The exact turnover setup could not be verified.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}}
 function refresh(){setSource(undefined);setConfirmed(false);void run(async signal=>{
  const data=await request(signal) as Source;
  if(data.projectId!==projectId||!Number.isSafeInteger(data.projectVersion)||!/^[a-f0-9]{64}$/.test(data.sha256)||!Array.isArray(data.current)||data.current.length>200||data.current.some(r=>!r.id||!Number.isSafeInteger(r.version)))throw Error('Exact native turnover checklist not verified.');
  setSource(data);
 });}
 function add(title=''){if(!source||draft.length>=12||pending)return;setConfirmed(false);setDraft(old=>[...old,{title,due:/^\d{4}-\d{2}-\d{2}$/.test(source.targetDate??'')?source.targetDate:'',note:''}]);}
 function change(i:number,field:keyof Requirement,value:string){setConfirmed(false);setDraft(old=>old.map((r,n)=>n===i?{...r,[field]:value}:r));}
 const names=draft.map(r=>norm(r.title)),duplicates=new Set(names).size!==names.length||source?.current.some(r=>names.includes(norm(r.title)));
 const ready=!!source&&draft.length>0&&draft.length<=12&&!duplicates&&draft.every(r=>r.title.trim().length>=2&&r.due);
 function prepare(){if(!source||!ready||!confirmed||!canWrite||pending)return;
  setPending({requestId:crypto.randomUUID(),expectedProjectVersion:source.projectVersion,expectedSha256:source.sha256,confirmedMissingRequirements:true,requirements:draft.map(r=>({title:r.title.trim(),due:r.due,note:r.note.trim()}))});}
 function apply(){if(!pending||!canWrite)return;const original=pending;void run(async signal=>{
  const result=await request(signal,original),r=result.receipt;
  if(!r?.id||r.projectId!==projectId||r.requestId!==original.requestId||r.projectVersion!==original.expectedProjectVersion||r.sourceSha256!==original.expectedSha256||!Array.isArray(r.requirements)||r.requirements.length!==original.requirements.length||
   new Set(r.requirements.map((x:{id:string})=>x.id)).size!==original.requirements.length||original.requirements.some((line,i)=>{const saved=r.requirements[i];return !saved?.id||saved.title!==line.title||saved.due!==line.due||saved.note!==line.note||saved.status!=='open'||saved.version!==1;}))throw Error('Original native requirements unconfirmed. Recover only the same exact setup.');
  setSource(undefined);setPending(undefined);setDraft([]);setConfirmed(false);setNotice('Confirmed '+r.requirements.length+' actual open native turnover requirements. No sign-off or delivery was recorded.');onSaved();
 });}
 return <section aria-label="Build native turnover checklist" style={{...cardStyle,...stack,padding:space.md}}>
  <h3>Build native turnover checklist</h3><p>Choose the requirements actually specified for this job, not an assumed legal standard. This adds real open checklist items with explicitly reviewed due dates and instructions. It does not record evidence, acceptance, or a signature.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={refresh}>Read existing turnover requirements</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {source&&<><p>{source.projectTitle}: {source.current.length} current items; recorded target {source.targetDate||'not supplied'}.</p>
   <ul>{source.current.map(r=><li key={r.id}>{r.title} - {r.status}; due {r.due}</li>)}</ul>
   {canWrite&&!pending&&<><strong>Suggested requirement names (add only if applicable)</strong>
    <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>{suggestions.map(title=><button type="button" key={title} style={buttonStyles.secondary} disabled={busy||draft.length>=12||[...names,...source.current.map(r=>norm(r.title))].includes(norm(title))} onClick={()=>add(title)}>{title}</button>)}</div>
    <button type="button" style={buttonStyles.secondary} disabled={busy||draft.length>=12} onClick={()=>add()}>Add custom requirement</button></>}
   {draft.map((r,i)=><fieldset key={i} style={{...stack,minWidth:0}} disabled={busy||!!pending}><legend>Requirement {i+1}</legend>
    <label>Requirement {i+1} title<input style={field} value={r.title} maxLength={160} onChange={e=>change(i,'title',e.target.value)}/></label>
    <label>Requirement {i+1} actual due date<input style={field} type="date" value={r.due} onChange={e=>change(i,'due',e.target.value)}/></label>
    <label>Requirement {i+1} instructions or expected reference<textarea style={field} value={r.note} maxLength={550} onChange={e=>change(i,'note',e.target.value)}/></label>
    <button type="button" style={buttonStyles.secondary} onClick={()=>{setDraft(old=>old.filter((_,n)=>n!==i));setConfirmed(false);}}>Remove draft requirement {i+1}</button>
   </fieldset>)}
   {duplicates&&<p role="alert">Remove duplicate current or draft titles.</p>}
   {draft.length>0&&!pending&&<><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact missing contract requirements and actual due dates. Every created item must remain open.</label><button type="button" style={buttonStyles.secondary} disabled={busy||!ready||!confirmed} onClick={prepare}>Review new native checklist items</button></>}
   {pending&&<><strong>Confirm creation of {pending.requirements.length} open native items</strong>{pending.requirements.map((r,i)=><p key={i}>{r.title}; due {r.due}</p>)}<button type="button" style={buttonStyles.primary} disabled={busy} onClick={apply}>Create or recover exact open checklist items</button></>}
  </>}
 </section>;
}
