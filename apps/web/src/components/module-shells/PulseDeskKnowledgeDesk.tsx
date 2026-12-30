'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';

type Article={id:string;tenantId:string;title:string;summary:string|null;body:string;visibility:'internal'|'requester';status:'draft'|'published';version:number};
type Draft={base:Article;title:string;summary:string;body:string;status:'draft'|'published'};
function valid(row:Record<string,unknown>,tenantKey:string):row is Article{
 return row.tenantId===tenantKey&&typeof row.id==='string'&&typeof row.title==='string'&&typeof row.body==='string'&&(row.summary===null||typeof row.summary==='string')&&(row.visibility==='internal'||row.visibility==='requester')&&(row.status==='draft'||row.status==='published')&&Number.isSafeInteger(row.version)&&Number(row.version)>0;
}
export function PulseDeskKnowledgeDesk({tenantKey,articles,canManage,busy,onSaved}:{tenantKey:string;articles:Array<Record<string,unknown>>;canManage:boolean;busy:boolean;onSaved:()=>void}){
 const {user,captureIdentity}=useAuth(),[opened,setOpened]=useState(''),[draft,setDraft]=useState<Draft|null>(null),[confirmed,setConfirmed]=useState(false),[running,setRunning]=useState(false),[notice,setNotice]=useState('');
 const rows=articles.filter(row=>valid(row,tenantKey));
 const current=rows.find(row=>row.id===opened),source=draft&&rows.find(row=>row.id===draft.base.id);
 const stale=!!draft&&(!source||source.version!==draft.base.version||source.visibility!=='internal');
 const scope=JSON.stringify([tenantKey,user?.id,canManage]),latest=useRef(scope),pending=useRef<AbortController|null>(null);latest.current=scope;
 useEffect(()=>{const clear=()=>{pending.current?.abort();pending.current=null;setOpened('');setDraft(null);setConfirmed(false);setRunning(false);setNotice('');};clear();window.addEventListener('storage',clear);return()=>{pending.current?.abort();window.removeEventListener('storage',clear);};},[scope]);
 function change(part:Partial<Draft>){setDraft(d=>d?{...d,...part}:null);setConfirmed(false);setNotice('');}
 async function save(){
  if(!draft||stale||!confirmed||!user||!canManage||busy||pending.current||getActiveTenantId()!==tenantKey||!navigator.onLine||document.visibilityState!=='visible')return;
  const normalize=(value:string)=>value.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{4,}/g,'\n\n\n');
  const title=draft.title.trim().replace(/\s+/g,' '),summary=normalize(draft.summary)||null,body=normalize(draft.body);
  if(title.length<2||title.length>200||!body||body.length>20000||draft.summary.length>500)return;
  const original=draft.base,ctl=new AbortController(),identity=captureIdentity(user),live=()=>!ctl.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===tenantKey&&document.visibilityState==='visible';pending.current=ctl;setRunning(true);setConfirmed(false);setNotice('');
  try{
   const response=await fetch('/api/modules/pulsedesk/knowledge/'+encodeURIComponent(original.id),{method:'PATCH',credentials:'same-origin',redirect:'error',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:original.version,title,summary,body,status:draft.status,phiAcknowledged:true})});
   if(!live())return;
   if(!response.ok)throw Error(response.status===409?'Article changed. Refresh current guidance before starting a new revision.':'Revision not confirmed. Check the current article before retrying.');
   const saved=await response.json();
   if(!valid(saved,tenantKey)||saved.id!==original.id||saved.version!==original.version+1||saved.visibility!=='internal'||saved.title!==title||saved.summary!==summary||saved.body!==body||saved.status!==draft.status)throw Error('Exact revision could not be verified. Check the current article before retrying.');
   if(live()){setDraft(null);setNotice('Internal guidance revision saved at version '+saved.version+'. No requester message or visibility change.');onSaved();}
  }catch(e){if(live()){setNotice(e instanceof Error?e.message:'Revision not confirmed. Check current guidance before retrying.');onSaved();}}finally{if(pending.current===ctl){pending.current=null;setRunning(false);}}
 }
 if(!user||getActiveTenantId()!==tenantKey)return null;
 return <section className="pds-card pds-form" aria-label="Operational knowledge workbench"><h3>Operational knowledge</h3><p>Open an actual stored procedure. Managers can revise internal guidance and release reviewed drafts to the internal team.</p>
 {rows.length?rows.map(a=><div className="pds-row" key={a.id}><strong>{a.title}</strong><small>{a.visibility} | {a.status} | v{a.version}</small>{a.summary&&<p>{a.summary}</p>}<button type="button" className="pds-secondary" disabled={!!draft||running} aria-expanded={opened===a.id} onClick={()=>{setOpened(opened===a.id?'':a.id);setNotice('');}}>{opened===a.id?'Close':'Read'} procedure: {a.title}</button></div>):<p>No visible knowledge articles.</p>}
 {current&&!draft&&<section aria-label="Current stored procedure"><h4>{current.title}</h4><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{current.body}</p>{canManage&&current.visibility==='internal'&&<button type="button" disabled={busy} onClick={()=>{setDraft({base:current,title:current.title,summary:current.summary||'',body:current.body,status:current.status});setNotice('');}}>Revise exact internal procedure</button>}</section>}
 {draft&&canManage&&<section className="pds-form" aria-label="Review internal procedure revision"><h4>Revise {draft.base.title} (version {draft.base.version})</h4><p>Visibility stays internal. No messages are sent.</p>{stale&&<p role="alert">The original article is no longer current. Discard only this unsaved revision and reopen the current article.</p>}
 <label>Procedure title<input maxLength={200} value={draft.title} onChange={e=>change({title:e.target.value})} disabled={running||stale}/></label>
 <label>Procedure summary<textarea maxLength={500} value={draft.summary} onChange={e=>change({summary:e.target.value})} disabled={running||stale}/></label>
 <label>Operational procedure text<textarea maxLength={20000} rows={9} value={draft.body} onChange={e=>change({body:e.target.value})} disabled={running||stale}/></label>
 <label>Internal release status<select value={draft.status} disabled={running||stale} onChange={e=>change({status:e.target.value as Draft['status']})}><option value="draft">Draft for review</option><option value="published">Published internally</option></select></label>
 <label className="pds-check"><input type="checkbox" checked={confirmed} disabled={running||stale} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact procedure and confirm no patient or clinical information.</label>
 <button type="button" disabled={running||busy||stale||!confirmed||draft.title.trim().length<2||!draft.body.trim()} onClick={()=>void save()}>Save reviewed internal procedure</button><button type="button" className="pds-secondary" disabled={running} onClick={()=>{setDraft(null);setConfirmed(false);setNotice('');}}>Discard unsaved revision</button></section>}
 {notice&&<p role="status">{notice}</p>}</section>;
}
