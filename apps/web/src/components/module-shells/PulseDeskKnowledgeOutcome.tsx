'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type PulseDeskServiceTicket} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
type Article={id:string;tenantId:string;version:number;title:string;body:string;status:'published';visibility:'internal'};
const outcomes={applied:'Applied as written',partially_applied:'Partially applied',not_applicable:'Not applicable',reviewed_only:'Reviewed only'} as const;
type Source={articleId:string;articleVersion:number;title:string;outcome:keyof typeof outcomes};
type Command={key:string;body:string;expectedVersion:number;knowledgeSource:Source};
const clean=(v:string)=>v.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n');
const valid=(r:unknown,t:string):r is Article=>{if(!r||typeof r!=='object')return false;const a=r as Article;return a.tenantId===t&&a.status==='published'&&a.visibility==='internal'&&typeof a.id==='string'&&typeof a.title==='string'&&typeof a.body==='string'&&Number.isSafeInteger(a.version)&&a.version>0;};
export function PulseDeskKnowledgeOutcome({tenantKey,ticket,busy,onSaved}:{tenantKey:string;ticket:PulseDeskServiceTicket;busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[articles,setArticles]=useState<Article[]>([]),[selected,setSelected]=useState(''),[outcome,setOutcome]=useState<keyof typeof outcomes|''>(''),[observed,setObserved]=useState(''),[confirmed,setConfirmed]=useState(false),[loading,setLoading]=useState(false),[attempt,setAttempt]=useState<Command|null>(null),[notice,setNotice]=useState('');
 const scope=JSON.stringify([tenantKey,user?.id,ticket.id,ticket.version]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setArticles([]);setSelected('');setOutcome('');setObserved('');setConfirmed(false);setLoading(false);setAttempt(null);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 const article=articles.find(a=>a.id===selected),source=article&&outcome?{articleId:article.id,articleVersion:article.version,title:article.title,outcome}:null,body=source?`Internal procedure: ${source.title} (version ${source.articleVersion})\nOutcome: ${source.outcome}\nObserved work: ${clean(observed)}`:'',ready=!!source&&!!clean(observed)&&body.length<=10000;
 async function run(action:'load'|'save'|'recheck'){
  if(!user||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible'||action==='load'&&!!attempt||action==='save'&&(!confirmed||!ready||!source||!!attempt)||action==='recheck'&&!attempt)return;
  const ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setLoading(true);setNotice('');
  try{
   if(action==='load'){
    const r=await fetch('/api/modules/pulsedesk/knowledge',{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantKey},signal:ctl.signal});if(!r.ok||!live())throw Error();const data=await r.json();if(!Array.isArray(data.articles)||data.articles.length>100)throw Error();
    if(live()){setArticles(data.articles.filter((a:unknown)=>valid(a,tenantKey)));setSelected('');setOutcome('');setConfirmed(false);setNotice('Choose current published internal guidance.');}return;
   }
   const command=action==='recheck'?attempt!:{key:'pulsedesk:knowledge:'+crypto.randomUUID(),body,expectedVersion:ticket.version,knowledgeSource:source!};setAttempt(command);setConfirmed(false);
   const path='/api/modules/pulsedesk/tickets/'+encodeURIComponent(ticket.id)+'/internal-notes';
   if(action==='save')try{await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json','Idempotency-Key':command.key},body:JSON.stringify({body:command.body,expectedVersion:command.expectedVersion,knowledgeSource:command.knowledgeSource,phiAcknowledged:true})});}catch{/* Only recheck read, never repeat the POST. */}
   if(!live())return;
   const r=await fetch(path+'/by-key?'+new URLSearchParams({key:command.key}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey}});if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();const d=await r.json(),m=d.message;
   if(d.tenantId!==tenantKey||d.ticketId!==ticket.id||d.expectedVersion!==command.expectedVersion||!m||m.tenantId!==tenantKey||m.ticketId!==ticket.id||m.authorUserId!==user.id||m.visibility!=='internal'||m.idempotencyKey!==command.key||m.body!==command.body||typeof m.id!=='string'||!d.knowledgeSource||!Object.entries(command.knowledgeSource).every(([k,v])=>d.knowledgeSource[k]===v))throw Error();
   if(live()){setAttempt(null);setSelected('');setOutcome('');setObserved('');setArticles([]);setNotice('Exact procedure outcome saved as an internal note. No message sent or ticket status changed.');onSaved();}
  }catch{if(live())setNotice(action==='load'?'Could not load current published guidance.':'Procedure outcome not confirmed. Recheck the exact saved note; do not submit a duplicate.');}finally{if(pending.current===ctl){pending.current=null;setLoading(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey||ticket.archivedAt||['resolved','closed'].includes(ticket.status))return null;
 const locked=busy||loading||!!attempt;
 return <details className="pds-card pds-form" aria-label="Procedure application on this ticket"><summary>Record procedure outcome</summary><p>Read current approved internal guidance, record what actually happened, and retain the exact procedure revision on this ticket. Nothing is executed or sent.</p>
 <button type="button" className="pds-secondary" disabled={locked||!!selected} onClick={()=>void run('load')}>Load current published procedures</button>
 {articles.length>0&&<label>Published internal procedure<select value={selected} disabled={locked} onChange={e=>{setSelected(e.target.value);setOutcome('');setConfirmed(false);setNotice('');}}><option value="">Choose a procedure</option>{articles.map(a=><option key={a.id} value={a.id}>{a.title} (v{a.version})</option>)}</select></label>}
 {article&&<><section aria-label="Exact stored procedure"><h4>{article.title} (v{article.version})</h4><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{article.body}</p></section>
 <div role="group" aria-label="Actual procedure outcome" className="pds-inline">{Object.entries(outcomes).map(([key,label])=><button type="button" style={{minHeight:44}} key={key} className="pds-secondary" aria-pressed={outcome===key} disabled={locked} onClick={()=>{setOutcome(key as keyof typeof outcomes);setConfirmed(false);}}>{label}</button>)}</div>
 <label>Observed work or reason<textarea value={observed} maxLength={8000} disabled={locked} onChange={e=>{setObserved(e.target.value);setConfirmed(false);}}/></label>
 {ready&&<section aria-label="Procedure outcome note preview"><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{body}</p></section>}
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={locked||!ready} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact revision and confirm the recorded outcome is factual, with no patient or clinical information.</label>
 <button type="button" disabled={locked||!ready||!confirmed} onClick={()=>void run('save')}>Save exact procedure outcome</button></>}
 {attempt&&<button type="button" disabled={busy||loading} onClick={()=>void run('recheck')}>Recheck saved procedure outcome</button>}{notice&&<p role="status">{notice}</p>}
 </details>;
}
