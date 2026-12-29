'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import Link from 'next/link';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const prefix='/api/modules/permit-warranty',ownerPath=prefix+'/homeowner-defects';
const field={width:'100%',minHeight:44,boxSizing:'border-box',padding:8,borderRadius:6,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border} as const;
const panel={...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:44};
const names:Record<string,string>={pending:'Awaiting contractor review',refer_for_callback:'Referred for callback review',not_proceeding:'Not proceeding',callback_recorded:'Internal callback recorded',historical_callback:'Callback previously recorded'};
const id=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
type Report={id:string;commandId:string;summary:string;submittedAt:string;status:string;reportDigest?:string;review?:{id:string;disposition:string;commandId?:string}|null;handoff?:{callbackId:string;commandId?:string;commandSalt?:string;commandDigest?:string}|null};
type Grant={grantId:string;label:string;expiresAt:string;reports:Report[]};
type Review={tenantId:string;projectId:string;projectVersion:number;recipientId:string;priorGrantId:string|null;state:'available'|'released'|'stale';grant:{id:string;version:number;label:string;expiresAt:string;commandId:string|null;revokedByMe:boolean}|null;recipient?:{userId:string;membershipId:string;accessId:string;name:string;email:string};reports:Report[]};
const value=(form:FormData,k:string)=>String(form.get(k)??'').trim();
function validReports(rows:unknown,manager=false):rows is Report[]{return Array.isArray(rows)&&rows.length<=12&&rows.every(r=>r&&id(r.id)&&id(r.commandId)&&typeof r.summary==='string'&&r.summary.length<=550&&typeof r.submittedAt==='string'&&Number.isFinite(Date.parse(r.submittedAt))&&Object.hasOwn(names,r.status)&&(manager?typeof r.reportDigest==='string':Object.keys(r).length===5))&&new Set(rows.map(r=>r.id)).size===rows.length;}
async function api(tenant:string,url:string,signal:AbortSignal,body?:object){
 if(signal.aborted||tenant!==getActiveTenantId())throw Error('stale');
 const r=await fetch(url,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||tenant!==getActiveTenantId()||signal.aborted)throw Error('unverified');
 const data=await r.json();if(signal.aborted||tenant!==getActiveTenantId())throw Error('stale');return data;
}
async function hash(value:unknown){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));return Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');}
export function HomeownerDefectIntake({tenantId,projectId,canWrite,reloadNative}:{tenantId:string;projectId:string;canWrite:boolean;reloadNative:()=>void}){
 const {user,captureIdentity}=useAuth();const path=prefix+'/projects/'+projectId+'/homeowner-defect-intake';
 const [enabled,setEnabled]=useState(false),[recipient,setRecipient]=useState(''),[saved,setData]=useState<Review|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,projectId,user?.id]),latest=useRef(scope),viewIdentity=useRef<()=>boolean>(()=>false),validUntil=useRef(0);latest.current=scope;const data=viewIdentity.current()&&getActiveTenantId()===tenantId?saved:null;
 useEffect(()=>{setEnabled(false);setData(null);setMessage('');setBusy(false);const ctl=new AbortController();void api(tenantId,path+'/availability',ctl.signal).then(r=>{if(!ctl.signal.aborted&&r.tenantId===tenantId&&r.projectId===projectId&&r.enabled===true)setEnabled(true);}).catch(()=>{});return ()=>{ctl.abort();active.current?.abort();active.current=null;};},[tenantId,path,projectId,scope]);
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setData(null);setBusy(false);};const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);const timer=window.setInterval(()=>{if(Date.now()>=validUntil.current&&!active.current)setData(null);},1000);return ()=>{window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};},[]);
 async function run(recipientId:string,body?:object,check?:(r:Review)=>boolean|Promise<boolean>,suffix=''){
  if(!user||!id(recipientId)||active.current||!enabled||body&&!canWrite)return;
  const ctl=new AbortController(),identity=captureIdentity(user),key=scope;active.current=ctl;setBusy(true);setMessage('');
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===key&&getActiveTenantId()===tenantId;
  try{if(body)try{await api(tenantId,path+suffix,ctl.signal,body);}catch{/* exact read-only recovery, never resend */}
   const v=await api(tenantId,path+'?recipientId='+encodeURIComponent(recipientId),ctl.signal);
   if(!current()||v.tenantId!==tenantId||v.projectId!==projectId||v.recipientId!==recipientId||!['available','released','stale'].includes(v.state)||!validReports(v.reports,true))throw Error();
   const matched=body&&check?await check(v):false;if(!current())return;viewIdentity.current=current;validUntil.current=Date.now()+60000;setData(v);
   if(body)setMessage(matched?'Exact action recorded and verified.':'Action not confirmed. Review the current record before another action.');
  }catch{if(current()){setData(null);setMessage('The action or recipient could not be verified. Review access before retrying.');}}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 function release(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!data?.recipient)return;const f=new FormData(e.currentTarget),r=data,who=data.recipient;
  const body={action:'release',recipientId:r.recipientId,membershipId:who.membershipId,accessId:who.accessId,expectedProjectVersion:r.projectVersion,label:value(f,'label'),commandId:crypto.randomUUID(),priorGrantId:r.priorGrantId,confirmed:true};
  void run(r.recipientId,body,v=>v.state==='released'&&v.grant?.commandId===body.commandId&&v.grant.label===body.label&&v.projectVersion===body.expectedProjectVersion);
 }
 function triage(row:Report,disposition:string){if(!data?.grant||!row.reportDigest)return;const r=data;
  const body={action:'triage',grantId:r.grant!.id,recipientId:r.recipientId,reportId:row.id,reportDigest:row.reportDigest,commandId:crypto.randomUUID(),disposition,confirmed:true};
  void run(r.recipientId,body,v=>v.state==='released'&&v.grant?.id===body.grantId&&v.reports.some(x=>x.id===row.id&&x.reportDigest===row.reportDigest&&x.review?.commandId===body.commandId&&x.review.disposition===disposition));
 }
 function callback(e:FormEvent<HTMLFormElement>,row:Report){e.preventDefault();if(!data?.grant||!row.review||!row.reportDigest)return;const f=new FormData(e.currentTarget),r=data;
  const body={action:'callback',grantId:r.grant!.id,recipientId:r.recipientId,reportId:row.id,reportDigest:row.reportDigest,reviewId:row.review.id,commandId:crypto.randomUUID(),title:value(f,'title'),contact:value(f,'contact'),note:value(f,'note'),due:value(f,'due'),confirmed:true};
  void run(r.recipientId,body,async v=>{const x=v.reports.find(x=>x.id===row.id),h=x?.handoff;return v.state==='released'&&v.grant?.id===body.grantId&&x?.reportDigest===body.reportDigest&&x.review?.id===body.reviewId&&h?.commandId===body.commandId&&!!h.commandSalt&&h.commandDigest===await hash([h.commandSalt,body]);});
 }
 function callbackGroup(items:CallbackItem[]){if(!data?.grant||!canWrite||items.length<2)return;const r=data,grantId=data.grant.id;
  const input={grantId,recipientId:r.recipientId,items,confirmedInternalCallbacks:true};
  void run(r.recipientId,input,async v=>{
   if(v.state!=='released'||v.grant?.id!==grantId)return false;
   const verified=await Promise.all(items.map(async c=>{const x=v.reports.find(row=>row.id===c.reportId),h=x?.handoff;return x?.reportDigest===c.reportDigest&&x.review?.id===c.reviewId&&h?.commandId===c.commandId&&!!h.commandSalt&&h.commandDigest===await hash([h.commandSalt,c]);}));
   return verified.every(Boolean)&&new Set(items.map(c=>v.reports.find(x=>x.id===c.reportId)?.handoff?.callbackId)).size===items.length;
  },'/callback-group');
 }
 if(!enabled)return null;
 return <section aria-label="Private homeowner defect intake" style={panel}><h3>Private homeowner defect intake</h3><p>Release separate seven-day defect reporting permission to a verified homeowner account. This never shares schedule access or approves coverage.</p>
  <form onSubmit={e=>{e.preventDefault();if(!busy){setData(null);void run(recipient.trim());}}} style={{display:'grid',gap:8}}><label>Verified homeowner account ID<input style={field} required value={recipient} onChange={e=>{setRecipient(e.target.value);setData(null);}} disabled={busy}/></label><button style={button} disabled={busy}>Review recipient</button></form>
  {data?.state==='available'&&data.recipient&&<form style={{display:'grid',gap:8}} onSubmit={release}><p>Verified account: {data.recipient.name} ({data.recipient.email})</p><label>Homeowner-safe job label<input name="label" required minLength={3} maxLength={80} style={field}/></label><label><input type="checkbox" required/> I verified this recipient is authorized to report defects for this exact job.</label><button style={button} disabled={!canWrite||busy}>Release defect intake</button></form>}
  {data?.grant&&data.state!=='available'&&<><p>{data.state==='stale'?'Authorization stale. Revoke and review before reissuing.':'Defect intake released until '+data.grant.expiresAt}</p><button type="button" style={button} disabled={!canWrite||busy||data.grant.version!==1} onClick={()=>{const g=data.grant!;void run(data.recipientId,{action:'revoke',grantId:g.id,recipientId:data.recipientId,expectedVersion:g.version,confirmed:true},v=>v.grant?.id===g.id&&v.grant.version===2&&v.grant.revokedByMe);}}>Revoke defect intake</button></>}
  {data?.state==='released'&&<><Link href="/app/homeowner-schedules">Private homeowner sign-in page</Link>{canWrite&&data.grant&&data.reports.filter(r=>r.status==='refer_for_callback').length>=2&&<HomeownerCallbackGroup key={data.grant.id+':'+data.reports.filter(r=>r.status==='refer_for_callback').map(r=>r.id).join(':')} data={data} busy={busy} onSave={callbackGroup}/>} {data.reports.map(row=><article key={row.id} style={panel}><strong>{names[row.status]}</strong><p>{row.summary}</p><small>Submitted {row.submittedAt}</small>
   {row.status==='pending'&&<><button style={button} disabled={!canWrite||busy} onClick={()=>triage(row,'refer_for_callback')}>Refer for internal callback</button><button style={button} disabled={!canWrite||busy} onClick={()=>triage(row,'not_proceeding')}>Record not proceeding</button></>}
   {row.status==='refer_for_callback'&&<form style={{display:'grid',gap:8}} onSubmit={e=>callback(e,row)}><p>Review the homeowner summary and enter only staff-safe details for the existing callback queue.</p>
    <label>Callback title<input name="title" required minLength={2} maxLength={160} style={field}/></label><label>Reviewed contact<input name="contact" required maxLength={120} style={field}/></label><label>Internal callback note<textarea name="note" required minLength={3} maxLength={550} style={field}/></label><label>Follow-up date<input name="due" type="date" min={row.submittedAt.slice(0,10)} required style={field}/></label><label><input type="checkbox" required/> Record this exact internal callback only; no visit or coverage decision.</label><button style={button} disabled={!canWrite||busy}>Create native callback</button></form>}
   {row.handoff&&<><p>Internal callback recorded. This did not authorize coverage, a visit, or payment.</p><button type="button" style={button} disabled={busy} onClick={reloadNative}>Refresh callback queue</button></>}
  </article>)}</>}{message&&<p role="status">{message}</p>}
 </section>;
}
type CallbackItem={action:'callback';grantId:string;recipientId:string;reportId:string;reportDigest:string;reviewId:string;commandId:string;title:string;contact:string;note:string;due:string;confirmed:true};
// Only mounted while the parent has a fresh exact private release and identity.
function HomeownerCallbackGroup({data,busy,onSave}:{data:Review;busy:boolean;onSave:(items:CallbackItem[])=>void}){
 const [opened,setOpened]=useState(false),[drafts,setDrafts]=useState<Record<string,{title:string;contact:string;note:string;due:string}>>({}),[confirmed,setConfirmed]=useState(false),[sent,setSent]=useState(false);
 const candidates=data.reports.filter(r=>r.status==='refer_for_callback'&&r.review?.disposition==='refer_for_callback'&&!!r.reportDigest&&!r.handoff),chosen=candidates.filter(r=>!!drafts[r.id]);
 const valid=chosen.length>=2&&chosen.length<=12&&chosen.every(r=>{const d=drafts[r.id];return d.title.trim().length>=2&&d.contact.trim().length>0&&d.note.trim().length>=3&&d.due>=r.submittedAt.slice(0,10);});
 function edit(id:string,key:'title'|'contact'|'note'|'due',v:string){setDrafts(old=>({...old,[id]:{...old[id],[key]:v}}));setConfirmed(false);}
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!data.grant||!valid||!confirmed||busy||sent)return;const grantId=data.grant.id;const group=chosen.map(r=>({action:'callback' as const,grantId,recipientId:data.recipientId,reportId:r.id,reportDigest:r.reportDigest!,reviewId:r.review!.id,commandId:crypto.randomUUID(),title:drafts[r.id].title.trim(),contact:drafts[r.id].contact.trim(),note:drafts[r.id].note.trim(),due:drafts[r.id].due,confirmed:true as const}));setSent(true);onSave(group);}
 return <section aria-label="Same-job multiple referred homeowner callbacks" style={panel}><button type="button" style={button} disabled={busy} aria-expanded={opened} onClick={()=>setOpened(v=>!v)}>{opened?'Hide grouped callback intake':'Create multiple referred native callbacks together'}</button>{opened&&<form onSubmit={submit} style={{display:'grid',gap:10,minWidth:0}}><p>Use two or more already referred reports under this exact current homeowner release. Enter each actual title, reviewed contact, internal note and follow-up date. Separate native callbacks succeed together; this creates no visit, coverage decision, or message.</p>{candidates.map(r=><article key={r.id} style={panel}><label><input type="checkbox" disabled={busy||sent} checked={!!drafts[r.id]} onChange={e=>{setDrafts(old=>{const n={...old};if(e.target.checked)n[r.id]={title:'',contact:'',note:'',due:''};else delete n[r.id];return n;});setConfirmed(false);}}/> Actual referred report: {r.summary}</label><small>Reported {r.submittedAt}</small>{drafts[r.id]&&<><label>Callback title<input style={field} value={drafts[r.id].title} required minLength={2} maxLength={160} disabled={busy||sent} onChange={e=>edit(r.id,'title',e.target.value)}/></label><label>Reviewed contact<input style={field} value={drafts[r.id].contact} required maxLength={120} disabled={busy||sent} onChange={e=>edit(r.id,'contact',e.target.value)}/></label><label>Internal note<textarea style={field} value={drafts[r.id].note} required minLength={3} maxLength={550} disabled={busy||sent} onChange={e=>edit(r.id,'note',e.target.value)}/></label><label>Actual follow-up date<input style={field} type="date" value={drafts[r.id].due} min={r.submittedAt.slice(0,10)} required disabled={busy||sent} onChange={e=>edit(r.id,'due',e.target.value)}/></label></>}</article>)}<label><input type="checkbox" checked={confirmed} disabled={busy||sent} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed each actual referral and the separate native callback details.</label><button style={buttonStyles.primary} disabled={!valid||!confirmed||busy||sent}>Create {chosen.length} exact native callbacks</button>{sent&&<p role="status">Original request sent. Signed readback must confirm every callback; do not repeat the write. Reopen the current reviewed recipient if confirmation is unavailable.</p>}</form>}</section>;
}
export function HomeownerDefectPortal({tenantId,activeRole}:{tenantId:string;activeRole:string|null|undefined}){
 const {user,captureIdentity}=useAuth();const [saved,setGrants]=useState<Grant[]|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[available,setAvailable]=useState(false);
 const active=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,activeRole]),latest=useRef(scope),viewIdentity=useRef<()=>boolean>(()=>false),validUntil=useRef(0);latest.current=scope;const grants=viewIdentity.current()&&getActiveTenantId()===tenantId?saved:null;
 async function load(input?:{grantId:string;commandId:string;summary:string;confirmed:true}){
  if(!user||!tenantId||activeRole!=='viewer'||active.current)return;const ctl=new AbortController(),identity=captureIdentity(user),key=scope;active.current=ctl;setBusy(true);setGrants(null);setMessage('');
  const current=()=>!ctl.signal.aborted&&identity()&&latest.current===key&&getActiveTenantId()===tenantId;
  try{if(input)try{await api(tenantId,ownerPath,ctl.signal,input);}catch{/* recover by GET, no resend */}
   const r=await api(tenantId,ownerPath,ctl.signal);if(!current()||r.tenantId!==tenantId||r.recipientId!==user.id||!Array.isArray(r.grants)||r.grants.length>200||!r.grants.every((g:Grant)=>Object.keys(g).length===4&&id(g.grantId)&&typeof g.label==='string'&&Date.parse(g.expiresAt)>Date.now()&&validReports(g.reports)))throw Error();
   viewIdentity.current=current;validUntil.current=Date.now()+60000;setAvailable(r.grants.length>0);setGrants(r.grants);
   if(input)setMessage(r.grants.some((g:Grant)=>g.grantId===input.grantId&&g.reports.some(x=>x.commandId===input.commandId&&x.summary===input.summary))?'Exact report recorded for contractor review. No callback or coverage was authorized.':'Report not confirmed. Reload before trying again.');
  }catch{if(current()&&input)setMessage('Report not confirmed. Ask your contractor to review access.');}finally{if(active.current===ctl){active.current=null;setBusy(false);}}
 }
 useEffect(()=>{setAvailable(false);setGrants(null);setMessage('');setBusy(false);void load();const clear=()=>{active.current?.abort();active.current=null;setGrants(null);setBusy(false);};const hidden=()=>{if(document.visibilityState!=='visible')clear();};
  const timer=window.setInterval(()=>{if(!active.current)setGrants(old=>old&&Date.now()<validUntil.current&&old.every(g=>Date.parse(g.expiresAt)>Date.now())?old:null);},1000);window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hidden);return ()=>{clear();window.clearInterval(timer);window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hidden);};
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[scope]);
 if(!available||activeRole!=='viewer'||getActiveTenantId()!==tenantId)return null;
 return <section aria-label="My defect reports" style={panel}><h2>My defect reports</h2><p>Report a defect for your authorized job. Do not include payment information or sensitive personal details. This is not an emergency channel or a warranty coverage decision.</p><button style={button} disabled={busy} onClick={()=>void load()}>Reload my defect reports</button>{message&&<p role="status">{message}</p>}
  {grants?.filter(g=>Date.parse(g.expiresAt)>Date.now()).map(g=><article style={panel} key={g.grantId}><h3>{g.label}</h3><p>Authorization expires {g.expiresAt}</p>{g.reports.map(r=><div key={r.id}><p>{r.summary}</p><strong>{names[r.status]}</strong></div>)}
   {g.reports.length<12&&<form style={{display:'grid',gap:8}} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void load({grantId:g.grantId,commandId:crypto.randomUUID(),summary:value(f,'summary'),confirmed:true});}}><label>Describe the defect<textarea style={field} name="summary" required minLength={3} maxLength={550}/></label><label><input type="checkbox" required/> Submit for contractor review only.</label><button style={button} disabled={busy}>Submit defect report</button></form>}</article>)}
 </section>;
}
