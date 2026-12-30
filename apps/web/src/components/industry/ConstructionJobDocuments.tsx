'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {preparePrivateRepairFile,type PrivateFileDraft} from './construction-correction-private-file';

type Source={id:string;title:string;type:string;version:number;status:string;purposes:string[]};
type Document={id:string;targetId:string;targetType:string;targetVersion:number;purpose:string;version:number;status:'staged'|'reviewed'|'rejected';current:boolean;
 sha256:string;mimeType:string;sizeBytes:number;attachmentVersion:number;scanStatus:string;submittedAt:string;requestId:string|null;reviewRequestId:string|null;reviewNote:string|null;canReview:boolean;canDownload:boolean};
type Register={enabled:true;projectId:string;targets:Source[];documents:Document[]};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const rev=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<=2_147_483_647;
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const mime=(x:unknown)=>['application/pdf','image/png','image/jpeg'].includes(String(x));
function valid(v:unknown,job:string):v is Register{
 if(!v||typeof v!=='object')return false;const x=v as Register;
 return x.enabled===true&&x.projectId===job&&Array.isArray(x.targets)&&x.targets.length<=200&&new Set(x.targets.map(t=>t.id)).size===x.targets.length&&
 x.targets.every(t=>uuid(t.id)&&rev(t.version)&&typeof t.title==='string'&&typeof t.type==='string'&&typeof t.status==='string'&&Array.isArray(t.purposes)&&t.purposes.length>0&&t.purposes.length<=5&&t.purposes.every(p=>typeof p==='string'))&&
 Array.isArray(x.documents)&&x.documents.length<=200&&new Set(x.documents.map(t=>t.id)).size===x.documents.length&&x.documents.every(d=>uuid(d.id)&&uuid(d.targetId)&&rev(d.targetVersion)&&rev(d.version)&&rev(d.attachmentVersion)&&hex(d.sha256)&&mime(d.mimeType)&&Number.isInteger(d.sizeBytes)&&d.sizeBytes>0&&d.sizeBytes<=2*1024*1024&&['staged','reviewed','rejected'].includes(d.status)&&['pending','clean','infected','unavailable','error'].includes(d.scanStatus)&&typeof d.current==='boolean'&&typeof d.canDownload==='boolean'&&typeof d.canReview==='boolean'&&typeof d.purpose==='string'&&typeof d.targetType==='string'&&(d.requestId===null||uuid(d.requestId))&&(d.reviewRequestId===null||uuid(d.reviewRequestId))&&(!d.canDownload||d.current&&d.scanStatus==='clean'&&d.status!=='rejected')&&(!d.canReview||d.current&&d.status==='staged'));
}
const panel={...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const btn={...buttonStyles.secondary,minHeight:44};
const field={width:'100%',minHeight:44,boxSizing:'border-box',padding:8,borderRadius:6,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border} as const;
export function ConstructionJobDocuments({tenantId,projectId,canWrite,sourceRevision}:{tenantId:string;projectId:string;canWrite:boolean;sourceRevision:string}){
 const {user,captureIdentity}=useAuth(),endpoint='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/job-documents';
 const [enabled,setEnabled]=useState(false),[open,setOpen]=useState(false),[saved,setSaved]=useState<Register|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [selected,setSelected]=useState(''),[purpose,setPurpose]=useState(''),[draft,setDraft]=useState<PrivateFileDraft|null>(null),[attempted,setAttempted]=useState(false),[confirmed,setConfirmed]=useState(false);
 const identity=useRef<()=>boolean>(()=>false),active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,projectId,sourceRevision,user?.id]),currentScope=useRef(scope),expiry=useRef(0);currentScope.current=scope;
 const original=useRef<{target:Source;purpose:string;file:PrivateFileDraft}|null>(null),reviewRequest=useRef<{id:string;version:number;attachmentVersion:number;decision:'reviewed'|'rejected';note:string;requestId:string}|null>(null);
 const current=()=>identity.current()&&currentScope.current===scope&&getActiveTenantId()===tenantId&&Date.now()<expiry.current&&navigator.onLine;
 const data=open&&current()?saved:null;
 const target=data?.targets.find(t=>t.id===selected);
 function clearDraft(){setDraft(null);setConfirmed(false);setAttempted(false);original.current=null;}
 function reset(){active.current?.abort();active.current=null;setSaved(null);setBusy(false);clearDraft();reviewRequest.current=null;setSelected('');setPurpose('');}
 const safe=(ctl:AbortController,guard:()=>boolean)=>active.current===ctl&&!ctl.signal.aborted&&guard()&&currentScope.current===scope&&getActiveTenantId()===tenantId&&navigator.onLine;
 async function fetchJson(path='',method='GET',body?:object,signal?:AbortSignal){
  const r=await fetch(endpoint+path,{method,credentials:'same-origin',redirect:'error',cache:'no-store',signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('unverified');return r.json() as Promise<unknown>;
 }
 function begin(){if(!user||active.current||getActiveTenantId()!==tenantId||!navigator.onLine)return null;const ctl=new AbortController();active.current=ctl;setBusy(true);return {ctl,guard:captureIdentity(user)};}
 async function read(op:{ctl:AbortController;guard:()=>boolean}){
  const v=await fetchJson('','GET',undefined,op.ctl.signal);if(!safe(op.ctl,op.guard))throw Error('stale');
  if(!valid(v,projectId))throw Error('unverified');identity.current=op.guard;expiry.current=Date.now()+60_000;setSaved(v);return v;
 }
 function finish(ctl:AbortController){if(active.current===ctl){active.current=null;setBusy(false);}}
 useEffect(()=>{reset();setEnabled(false);setOpen(false);setMessage('');if(!user)return;const ctl=new AbortController(),guard=captureIdentity(user);
  void fetchJson('','GET',undefined,ctl.signal).then(v=>{if(!ctl.signal.aborted&&currentScope.current===scope&&guard()&&getActiveTenantId()===tenantId&&valid(v,projectId))setEnabled(true);}).catch(()=>{});
  const clear=()=>{reset();setOpen(false);setMessage('Private document view cleared. Reopen for a current authorized read.');};
  const visibility=()=>{if(document.visibilityState!=='visible')clear();};const timer=window.setInterval(()=>{if(!active.current&&Date.now()>=expiry.current&&expiry.current>0){expiry.current=0;clear();}},1000);
  window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',visibility);
  return()=>{ctl.abort();active.current?.abort();active.current=null;window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',visibility);};
  // exact tenant/job/identity/source scope
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[scope]);
 async function refresh(){const op=begin();if(!op)return;setMessage('');try{await read(op);setOpen(true);}catch{if(safe(op.ctl,op.guard)){setSaved(null);setMessage('Current document register unavailable.');}}finally{finish(op.ctl);}}
 async function choose(file?:File){if(!file||!target||!canWrite||attempted||!current())return;const op=begin();if(!op)return;clearDraft();try{const f=await preparePrivateRepairFile(file,target.version);if(safe(op.ctl,op.guard)&&current()){setDraft(f);setMessage('Exact file checked locally. No upload yet.');}}catch{if(safe(op.ctl,op.guard))setMessage('Choose a PDF, JPEG or PNG no larger than 2 MiB.');}finally{finish(op.ctl);}}
 function matches(reg:Register,command:{target:Source;purpose:string;file:PrivateFileDraft}){return reg.documents.find(d=>d.targetId===command.target.id&&d.targetType===command.target.type&&d.targetVersion===command.target.version&&d.current&&d.purpose===command.purpose&&d.sha256===command.file.sha256&&d.sizeBytes===command.file.sizeBytes&&d.mimeType===command.file.mimeType&&d.requestId===command.file.requestId);}
 async function upload(e:FormEvent){e.preventDefault();if(!canWrite||!target||!draft||!purpose||!target.purposes.includes(purpose)||!confirmed||attempted||!current())return;
  const op=begin();if(!op)return;const command={target,purpose,file:draft};original.current=command;setAttempted(true);setMessage('Staging exact private document…');
  try{const f=command.file;try{await fetchJson('','POST',{targetId:target.id,targetVersion:target.version,targetType:target.type,purpose,requestId:f.requestId,mimeType:f.mimeType,sha256:f.sha256,contentBase64:f.contentBase64,confirmedActualDocument:true},op.ctl.signal);}catch{/* only exact readback, never repeat the write */}
   const reg=await read(op);if(!matches(reg,command)){setMessage('Upload not confirmed. Use read-only recheck; do not upload another copy.');return;}clearDraft();setMessage('Exact document receipt confirmed. No legal sign-off, approval or provider action was made.');
  }catch{if(safe(op.ctl,op.guard))setMessage('Upload uncertain. Read-only recheck is available.');}finally{finish(op.ctl);}
 }
 async function recheck(){const op=begin();if(!op)return;try{const reg=await read(op);const command=original.current;if(command&&matches(reg,command)){clearDraft();setMessage('Exact existing document verified.');}
 else if(reviewRequest.current){const q=reviewRequest.current,found=reg.documents.find(d=>d.id===q.id&&d.version===q.version+1&&d.reviewRequestId===q.requestId&&d.status===q.decision);if(found){reviewRequest.current=null;setMessage('Exact review recorded.');}else setMessage('Review remains unconfirmed. No second write was sent.');}
 else setMessage(command?'Original upload still unconfirmed. Preserve the request and consult the saved register.':'Current register checked.');}
 catch{if(safe(op.ctl,op.guard))setMessage('Readback unavailable.');}finally{finish(op.ctl);}}
 async function review(e:FormEvent<HTMLFormElement>,d:Document){e.preventDefault();if(!d.canReview||!canWrite||!current()||reviewRequest.current)return;
  const fields=new FormData(e.currentTarget),decision=fields.get('decision'),note=String(fields.get('note')??'').trim();if((decision!=='reviewed'&&decision!=='rejected')||note.length<4||decision==='reviewed'&&d.scanStatus!=='clean')return;
  const op=begin();if(!op)return;const q={id:d.id,version:d.version,attachmentVersion:d.attachmentVersion,decision,note,requestId:crypto.randomUUID()} as const;reviewRequest.current=q;
  try{try{await fetchJson('/'+d.id+'/review','POST',{requestId:q.requestId,expectedVersion:q.version,attachmentVersion:q.attachmentVersion,decision:q.decision,note:q.note,confirmedInternalReview:true},op.ctl.signal);}catch{/* exact readback only */}
   const reg=await read(op);const found=reg.documents.find(x=>x.id===q.id&&x.version===q.version+1&&x.reviewRequestId===q.requestId&&x.reviewNote===q.note&&x.status===q.decision);if(!found){setMessage('Review not confirmed. Recheck the saved action before retrying.');return;}reviewRequest.current=null;setMessage('Independent internal document review recorded.');
  }catch{if(safe(op.ctl,op.guard))setMessage('Review not confirmed. Use read-only recheck.');}finally{finish(op.ctl);}
 }
 async function download(d:Document){if(!d.canDownload||!current())return;const op=begin();if(!op)return;let bytes:Uint8Array|undefined;
  try{const resp=await fetch(endpoint+'/'+d.id+'/download?version='+d.version+'&attachmentVersion='+d.attachmentVersion+'&sha256='+d.sha256,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:op.ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!resp.ok||!resp.headers.get('cache-control')?.includes('no-store')||resp.headers.get('content-type')!==d.mimeType)throw Error();bytes=new Uint8Array(await resp.arrayBuffer());
   if(bytes.length!==d.sizeBytes||Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes.buffer as ArrayBuffer)),b=>b.toString(16).padStart(2,'0')).join('')!==d.sha256)throw Error();
   const reg=await read(op),exact=reg.documents.find(x=>x.id===d.id&&x.canDownload&&x.version===d.version&&x.attachmentVersion===d.attachmentVersion&&x.sha256===d.sha256);
   if(!exact||!safe(op.ctl,op.guard)||!current())throw Error();const blob=new Blob([bytes.buffer as ArrayBuffer],{type:d.mimeType}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='private-job-evidence.'+(d.mimeType==='application/pdf'?'pdf':d.mimeType==='image/png'?'png':'jpg');a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);setMessage('Exact retained clean original downloaded.');
  }catch{if(safe(op.ctl,op.guard))setMessage('Exact private original could not be confirmed. Nothing downloaded.');}finally{bytes?.fill(0);finish(op.ctl);}
 }
 if(!enabled)return null;
 return <section style={panel} aria-label="Private job document custody"><button type="button" style={btn} disabled={busy} aria-expanded={open} onClick={()=>{if(open){reset();setOpen(false);}else void refresh();}}>{open?'Close private document register':'Open private job document register'}</button>
 {open&&data&&<><p>Attach actual files to a specific current native job record. Scanning and separate internal review protect these originals. This does not replace an official receipt, signed contract or existing accepted proof.</p>
 {canWrite&&data.targets.length>0&&<form onSubmit={upload} style={{display:'grid',gap:8}}>
  <label>Exact native record<select style={field} required value={selected} disabled={busy||attempted} onChange={e=>{setSelected(e.target.value);setPurpose('');clearDraft();}}><option value="">Choose a record</option>{data.targets.map(t=><option key={t.id} value={t.id}>{t.title} · {t.type.replaceAll('_',' ')} · v{t.version} · {t.status}</option>)}</select></label>
  {target&&<><label>Actual document purpose<select style={field} required disabled={busy||attempted} value={purpose} onChange={e=>{setPurpose(e.target.value);clearDraft();}}><option value="">Choose document purpose</option>{target.purposes.map(p=><option key={p}>{p}</option>)}</select></label><label>Choose private original (2 MiB maximum)<input type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" disabled={busy||attempted} onChange={e=>void choose(e.target.files?.[0])}/></label>
  {draft&&<p>{draft.mimeType} · {draft.sizeBytes} bytes · SHA-256 {draft.sha256}</p>}<label><input type="checkbox" checked={confirmed} disabled={busy||attempted} onChange={e=>setConfirmed(e.target.checked)}/> I chose the actual file for this exact record, and it is appropriate for private contractor review.</label><button style={buttonStyles.primary} disabled={!purpose||!draft||!confirmed||attempted||busy}>Stage private original</button></>}
 </form>}
 <button type="button" style={btn} disabled={busy} onClick={()=>void recheck()}>Read-only recheck and scan status</button>
 {data.documents.length===0&&<p>No private originals in your current authorized result.</p>}
 {data.documents.map(d=><article key={d.id} style={panel}><strong>{d.purpose}</strong><small>{data.targets.find(t=>t.id===d.targetId)?.title??'Earlier native record'} · submitted revision {d.targetVersion} · {d.current?'current source':'historical source, bytes withheld'} · {d.status} · scan {d.scanStatus}</small>
 <small>{d.sizeBytes} bytes · {d.mimeType}</small>{d.reviewNote&&<p>Internal review note: {d.reviewNote}</p>}
 {d.canDownload&&<button type="button" style={btn} disabled={busy} onClick={()=>void download(d)}>Download exact clean original</button>}
 {canWrite&&d.canReview&&<form style={{display:'grid',gap:8}} onSubmit={e=>void review(e,d)}><label>Internal document review<select name="decision" required style={field}><option value="reviewed" disabled={d.scanStatus!=='clean'}>Reviewed as actual supporting document</option><option value="rejected">Reject supporting document</option></select></label><label>Observed review note<textarea name="note" style={field} required minLength={4} maxLength={400}/></label><label><input type="checkbox" required/> This is internal evidence review, not legal or authority acceptance.</label><button style={btn} disabled={busy||!!reviewRequest.current}>Record independent review</button></form>}
 </article>)}
 </>}{message&&<p role="status">{message}</p>}</section>;
}
