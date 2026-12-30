'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Row=Record<string,unknown>;
type Link={id:string;reportId:string;createdAt:string;expiresAt:string;revokedAt:string|null;allowDownload:boolean;accessCount:number;lastAccessedAt:string|null};
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const count=(v:unknown)=>typeof v==='string'&&/^[0-9]+$/.test(v)?Number(v):v;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const base='/api/modules/snapproofos';
function link(row:unknown,reportId:string):Link|null{
 if(!object(row)||!uuid(row.id)||row.reportId!==reportId||!date(row.createdAt)||!date(row.expiresAt)||!(row.revokedAt===null||date(row.revokedAt))||
 typeof row.allowDownload!=='boolean'||!(row.lastAccessedAt===null||date(row.lastAccessedAt)))return null;
 const n=count(row.accessCount);if(typeof n!=='number'||!Number.isSafeInteger(n)||n<0)return null;
 return {id:row.id,reportId,createdAt:row.createdAt,expiresAt:row.expiresAt,revokedAt:row.revokedAt,allowDownload:row.allowDownload,accessCount:n,lastAccessedAt:row.lastAccessedAt};
}
function same(a:Link,b:Link){return a.id===b.id&&a.reportId===b.reportId&&a.createdAt===b.createdAt&&a.expiresAt===b.expiresAt&&a.allowDownload===b.allowDownload;}
const format=(s:string)=>new Date(s).toLocaleString();
export function SnapProofShareReview({jobId,reportId,canWrite,saving,bind}:{jobId:string;reportId:string;canWrite:boolean;saving:boolean;bind:(jobId:string,needsWrite?:boolean)=>()=>boolean}){
 const [rows,setRows]=useState<Link[]>(),[selected,setSelected]=useState<Link>(),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Link>(),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null),current=useRef({canWrite,saving});current.current={canWrite,saving};
 useEffect(()=>()=>active.current?.abort(),[jobId,reportId]);
 async function request(signal:AbortSignal,url:string,owns:()=>boolean,method='GET'){
  const tenant=getActiveTenantId();if(!tenant||!owns()||signal.aborted)throw Error('Reopen the current organization and original report.');
  const res=await fetch(url,{method,signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant}});
  const r:unknown=await res.json();
  if(!owns()||signal.aborted||getActiveTenantId()!==tenant||!res.ok||!object(r)||!res.headers.get('cache-control')?.includes('no-store'))throw Error('The exact private share response was not confirmed.');
  return r;
 }
 async function read(signal:AbortSignal,owns:()=>boolean){
  const packet=await request(signal,base+'/reports/'+encodeURIComponent(reportId)+'/share-links',owns);
  if(!Array.isArray(packet.shareLinks)||packet.shareLinks.length>200)throw Error('The exact share list could not be verified in this bounded desk.');
  const links=packet.shareLinks.map(v=>link(v,reportId));
  if(links.some(x=>!x)||new Set(links.map(x=>x?.id)).size!==links.length)throw Error('Unverified or duplicate share records were withheld.');
  return links as Link[];
 }
 function run(needsWrite:boolean,fn:(signal:AbortSignal,owns:()=>boolean)=>Promise<void>){if(active.current||saving)return;const owns=bind(jobId,needsWrite);if(!owns())return;
  const c=new AbortController();active.current=c;setBusy(true);setError('');setMessage('');
  void fn(c.signal,owns).catch(e=>{if(!c.signal.aborted&&owns())setError(e instanceof Error?e.message:'Private share history unavailable.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 function load(){if(pending||selected)return;setRows(undefined);run(false,async(signal,owns)=>{setRows(await read(signal,owns));setMessage('Existing share history checked. No new link was created.');});}
 async function verify(signal:AbortSignal,owns:()=>boolean,original:Link,receipt?:string){
  const links=await read(signal,owns),saved=links.find(x=>same(x,original));setRows(links);
  if(!saved)throw Error('Original share record is unavailable. Do not repeat the revocation until its history is verified.');
  if(saved.revokedAt){if(receipt&&saved.revokedAt!==receipt)throw Error('The stored timestamp did not match the original receipt. Check current history before another action.');
   setPending(undefined);setSelected(undefined);setConfirmed(false);setMessage('Exact original link is recorded revoked. No additional revocation was sent. The original token was not retrieved.');return;}
  setPending(undefined);setSelected(undefined);setConfirmed(false);setMessage('Original link is still recorded unrevoked. No repeat revocation was sent. Review and choose a new deliberate action if needed.');
 }
 function revoke(){
  if(!selected||selected.revokedAt||!confirmed||!canWrite||saving||pending||active.current)return;const original=selected;
  run(true,async(signal,owns)=>{
   const links=await read(signal,owns),fresh=links.find(x=>same(x,original));setRows(links);
   if(!fresh||fresh.revokedAt||!current.current.canWrite||current.current.saving||!owns())throw Error('The selected share or write access changed. No revocation was sent.');
   setPending(original);setSelected(undefined);setConfirmed(false);let receipt:string|undefined;
   try{const result=await request(signal,base+'/share-links/'+encodeURIComponent(original.id),owns,'DELETE');if(object(result.shareLink)&&result.shareLink.id===original.id&&date(result.shareLink.revokedAt))receipt=result.shareLink.revokedAt;}
   catch{/* A missing response is not a second revocation instruction; read current original link. */}
   await verify(signal,owns,original,receipt);
  });
 }
 function recheck(){if(!pending)return;const original=pending;run(false,(signal,owns)=>verify(signal,owns,original));}
 return <section aria-label="Existing secure report link controls" style={{...cardStyle,...stack,padding:space.sm,marginTop:space.sm}}>
  <strong>Existing secure report links</strong><p>Inspect actual saved access records and revoke a selected existing link. Counts are recorded access events, not proof of recipient identity or delivery. The original secret URL is never displayed or recreated here.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||saving||!!pending||!!selected} onClick={load}>Load existing report links</button>
  {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  {pending&&<div style={stack}><strong>Original revocation awaiting exact readback: {pending.id}</strong><button type="button" style={buttonStyles.secondary} disabled={busy||saving} onClick={recheck}>Recheck original link revocation</button></div>}
  {rows&&rows.length===0&&<p>No existing recorded links were returned.</p>}
  {rows?.map(r=><article aria-label={'Recorded share '+r.id} key={r.id} style={{...stack,borderTop:'1px solid currentColor',paddingBlock:space.sm}}>
   <strong>{r.revokedAt?'Revoked':Date.parse(r.expiresAt)<=Date.now()?'Recorded expiration passed':'Recorded unrevoked'}</strong><small>Link record {r.id}</small>
   <span>Created {format(r.createdAt)} / Expires {format(r.expiresAt)}</span>
   <span>{r.allowDownload?'Downloads recorded as allowed':'View-only permission recorded'} / Access events {r.accessCount}</span><span>Last access {r.lastAccessedAt?format(r.lastAccessedAt):'Not recorded'}</span>
   {r.revokedAt?<span>Revoked {format(r.revokedAt)}</span>:canWrite&&<button type="button" style={buttonStyles.secondary} disabled={busy||saving||!!pending||!!selected} onClick={()=>{setSelected(r);setConfirmed(false);}}>Review revocation of this link</button>}
  </article>)}
  {selected&&<div style={stack}><strong>Revoke only this existing link: {selected.id}</strong><p>This prevents future use of that link. It does not retract files already downloaded or change report approval.</p>
   <label><input type="checkbox" disabled={busy||saving} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact recorded link and want to revoke its access.</label>
   <button type="button" style={buttonStyles.primary} disabled={!canWrite||!confirmed||busy||saving} onClick={revoke}>Revoke exact reviewed link</button>
   <button type="button" style={buttonStyles.secondary} disabled={busy||saving} onClick={()=>{setSelected(undefined);setConfirmed(false);}}>Cancel link revocation</button>
  </div>}
 </section>;
}