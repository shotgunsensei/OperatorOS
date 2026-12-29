'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Row=Record<string,any>;
type Command={requestId:string;expectedVersion:number;expectedSourceVersion:number;expectedSha256:string;name:string;reason:string;confirmed:true};
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={display:'block',width:'100%',boxSizing:'border-box' as const,minHeight:44,color:'inherit',background:'transparent'};
const uid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sourceReady=(r:Row)=>uid(r.id)&&version(r.version)&&version(r.currentVersionNumber)&&hash(r.contentSha256)&&typeof r.content==='string'&&['powershell','python','batch','bash'].includes(r.language);
async function digest(value:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');}
class Refused extends Error{}
async function privateRequest(tenant:string,id:string,signal:AbortSignal,method:'GET'|'POST'|'PATCH',suffix='',body?:object){
 if(signal.aborted||getActiveTenantId()!==tenant)throw Error('Current organization changed.');const res=await fetch('/api/modules/ninjamation/scripts/'+encodeURIComponent(id)+suffix,{signal,method,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await res.json();
 if(signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private script response unconfirmed.');
 if(!res.ok){if([400,401,403,404,409].includes(res.status))throw new Refused(typeof data.error==='string'?data.error:'Current script changed.');throw Error('Exact original write unconfirmed.');}return data;
}
export function ScriptOpsAdaptation({script,disabled,onOpen,onBusy}:{script:Row;disabled:boolean;onOpen:(id:string)=>void;onBusy:(busy:boolean)=>void}){
 const [name,setName]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command>(),[receipt,setReceipt]=useState<{id:string;draftId:string;draftName:string}>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController>(),owner=useRef(getActiveTenantId());useEffect(()=>()=>active.current?.abort(),[]);
 async function save(){const tenant=owner.current;if(!tenant||tenant!==getActiveTenantId()||disabled||busy||active.current||!sourceReady(script)||script.status!=='approved'||script.syncState!=='active'||!confirmed&&!pending)return;
  const command:Command=pending??{requestId:crypto.randomUUID(),expectedVersion:script.version,expectedSourceVersion:script.currentVersionNumber,expectedSha256:script.contentSha256,name:name.trim(),reason:reason.trim(),confirmed:true};
  if(command.name.length<2||command.name.length>180||command.reason.length<6||command.reason.length>750||command.name.toLowerCase()===String(script.name).toLowerCase())return;
  const c=new AbortController();active.current=c;setBusy(true);onBusy(true);setError('');setPending(command);
  try{if(await digest(script.content)!==command.expectedSha256)throw new Refused('Loaded source bytes do not match the reviewed fingerprint. Reopen the original script.');
   const r=await privateRequest(tenant,script.id,c.signal,'POST','/adapt',command);
   if(r?.requestId!==command.requestId||r.sourceId!==script.id||r.sourceVersion!==command.expectedSourceVersion||r.sourceSha256!==command.expectedSha256||!uid(r.id)||!uid(r.draftId)||r.draftId===script.id||r.draftName!==command.name||r.draftVersion!==1||r.draftStatus!=='draft'||r.reviewRequired!==true||typeof r.replayed!=='boolean')throw Error('Exact original adaptation receipt unconfirmed. Recover only the original request.');
   setReceipt(r);setPending(undefined);setConfirmed(false);
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenant){if(e instanceof Refused)setPending(undefined);setError(e instanceof Error?e.message:'Exact draft creation unconfirmed. Recover only the original request.');}}
  finally{if(active.current===c){active.current=undefined;onBusy(false);if(!c.signal.aborted)setBusy(false);}}
 }
 const eligible=sourceReady(script)&&script.status==='approved'&&script.syncState==='active'&&(script.source!=='catalog_import'||['Apache-2.0','MIT','BSD-2-Clause','BSD-3-Clause'].includes(script.sourceLicense));
 if(!eligible)return null;
 return <section aria-label="Adapt exact approved script" style={{...cardStyle,...stack,padding:space.md}}><h3>Adapt this approved source</h3><p>Start a separate organization draft from this exact reviewed edition, keeping the original unchanged. Source attribution and license are retained; approval is not inherited. Nothing runs or is sent outside the organization.</p><p>Reviewed source v{script.currentVersionNumber} / <code>{script.contentSha256}</code></p>{error&&<p role="alert">{error}</p>}
  {receipt?<><p role="status">Created separate unapproved draft {receipt.draftName}. Exact receipt {receipt.id}.</p><button type="button" style={buttonStyles.primary} disabled={disabled||busy} onClick={()=>{if(getActiveTenantId()===owner.current)onOpen(receipt.draftId);}}>Open editable adaptation draft</button></>:<><label>New adaptation draft name<input value={name} onChange={e=>{setName(e.target.value);setConfirmed(false);}} style={field} maxLength={180} disabled={disabled||busy||!!pending}/></label><label>Adaptation purpose<textarea value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} style={field} maxLength={750} disabled={disabled||busy||!!pending}/></label><label><input type="checkbox" checked={confirmed} disabled={disabled||busy||!!pending} onChange={e=>setConfirmed(e.target.checked)}/> Keep this source edition intact and create a separate draft requiring administrator review.</label><button type="button" style={buttonStyles.primary} disabled={disabled||busy||!pending&&(!confirmed||name.trim().length<2||reason.trim().length<6||name.trim().toLowerCase()===String(script.name).toLowerCase())} onClick={()=>void save()}>{pending?'Recover original adaptation request':'Create exact adaptation draft'}</button></>}
 </section>;
}
export function ScriptOpsDraftEditor({script,disabled,onRefresh,onBusy}:{script:Row;disabled:boolean;onRefresh:()=>void;onBusy:(busy:boolean)=>void}){
 const [open,setOpen]=useState(false),[text,setText]=useState(String(script.content??'')),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{content:string;expectedSha256:string;nextSourceVersion:number}>(),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const active=useRef<AbortController>(),owner=useRef(getActiveTenantId());useEffect(()=>()=>active.current?.abort(),[]);
 const normalized=text.replaceAll('\r\n','\n').trim(),changed=normalized!==String(script.content).replaceAll('\r\n','\n').trim();
 const eligible=sourceReady(script)&&script.status==='draft'&&script.syncState==='active'&&script.source!=='catalog_import';
 const matches=(r:Row|undefined,attempt:NonNullable<typeof pending>)=>!!r&&r.id===script.id&&r.status==='draft'&&r.version===script.version+1&&r.currentVersionNumber===attempt.nextSourceVersion&&r.contentSha256===attempt.expectedSha256&&r.content===attempt.content;
 async function save(recheck=false){
  const tenant=owner.current;if(!tenant||getActiveTenantId()!==tenant||disabled||busy||active.current||!eligible||recheck&&!pending||!recheck&&(pending||!changed||!confirmed||!normalized||normalized.length>100000))return;
  const c=new AbortController();active.current=c;setBusy(true);onBusy(true);setError('');setMessage('');
  try{let attempt=pending;
   if(!recheck){if(await digest(String(script.content))!==script.contentSha256)throw new Refused('Loaded original source fingerprint did not match. Reload before editing.');
    const fresh=(await privateRequest(tenant,script.id,c.signal,'GET')).script;if(fresh?.id!==script.id||fresh.version!==script.version||fresh.currentVersionNumber!==script.currentVersionNumber||fresh.contentSha256!==script.contentSha256||fresh.status!=='draft'||fresh.content!==script.content)throw new Refused('Current draft or source changed. Reload before editing.');
    attempt={content:normalized,expectedSha256:await digest(normalized),nextSourceVersion:script.currentVersionNumber+1};setPending(attempt);
    let response:Row|undefined;try{response=await privateRequest(tenant,script.id,c.signal,'PATCH','',{expectedVersion:script.version,expectedContentSha256:script.contentSha256,draftOnly:true,content:attempt.content});}catch(e){if(e instanceof Refused){setPending(undefined);throw e;}}
    if(matches(response?.script,attempt)){setPending(undefined);setConfirmed(false);setMessage('Exact new source edition saved as a draft. Administrator review still required.');return;}
   }
   if(attempt&&matches((await privateRequest(tenant,script.id,c.signal,'GET')).script,attempt)){setPending(undefined);setConfirmed(false);setMessage('Current exact revised draft confirmed by readback; original write identity was not inferred. No write was repeated.');return;}
   throw Error('Exact revised draft not confirmed. Check the original save without writing again.');
  }catch(e){if(!c.signal.aborted&&getActiveTenantId()===tenant)setError(e instanceof Error?e.message:'Exact draft save unconfirmed.');}
  finally{if(active.current===c){active.current=undefined;onBusy(false);if(!c.signal.aborted)setBusy(false);}}
 }
 if(!eligible)return null;
 return <section aria-label="Edit exact unapproved draft" style={{...cardStyle,...stack,padding:space.md}}><h3>Draft source editor</h3><p>Change the current draft inside ScriptOps, creating a new version with its own static safety analysis. No execution, approval or download is triggered.</p><button type="button" style={buttonStyles.secondary} aria-expanded={open} disabled={busy||!!pending||disabled} onClick={()=>setOpen(v=>!v)}>{open?'Hide draft editor':'Edit current draft source'}</button>{open&&<><p>Current source v{script.currentVersionNumber}. Keep credentials out of source.</p><label>Editable script source<textarea aria-label="Editable script source" value={text} maxLength={100000} spellCheck={false} rows={16} disabled={busy||!!pending||!!message||disabled} onChange={e=>{setText(e.target.value);setConfirmed(false);}} style={{...field,fontFamily:'monospace',whiteSpace:'pre',overflow:'auto',resize:'vertical'}}/></label><small>{normalized.length.toLocaleString()} characters / exact native draft</small>{!message&&<><label><input type="checkbox" checked={confirmed} disabled={busy||!!pending||disabled} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this edited source and want to save a new unapproved edition.</label><button type="button" style={buttonStyles.primary} disabled={busy||disabled||!pending&&(!changed||!confirmed||!normalized)} onClick={()=>void save(!!pending)}>{pending?'Check original draft save':'Save new draft source edition'}</button></>}{error&&<p role="alert">{error}</p>}{message&&<><p role="status">{message}</p><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={onRefresh}>Open current saved draft revision</button></>}</>}</section>;
}
export function ScriptOpsAdaptationLineage({script}:{script:Row}){const p=script.provenanceJson,d=p?.derivedFrom,root=p?.rootSource;if(!d||!uid(d.scriptId)||!version(d.versionNumber)||!hash(d.contentSha256))return null;return <section aria-label="Adaptation source lineage" style={{...cardStyle,...stack,padding:space.sm}}><strong>Adapted source origin</strong><p>Exact parent source v{d.versionNumber} / <code>{d.contentSha256}</code>. This record does not inherit the original approval.</p>{root&&hash(root.contentSha256)&&root.contentSha256!==d.contentSha256&&<p>Original reviewed root edition: <code>{root.contentSha256}</code></p>}{d.license&&<p>Recorded source license: {d.license}</p>}{d.repository&&<p>Recorded source: {d.repository} / {d.path} at {d.commit}</p>}{typeof p.adaptationReason==='string'&&<p>Adaptation purpose: {p.adaptationReason}</p>}</section>;}
