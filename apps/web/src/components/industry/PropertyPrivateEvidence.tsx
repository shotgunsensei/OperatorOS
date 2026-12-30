'use client';
import {useEffect,useState,useRef} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Kind='repair_photo'|'records_document';
type FileReceipt={id:string;sourceVersion:number;sha256:string;mime:string;bytes:number;expiresAt:string;canRevoke:boolean};
type Listing={version:number;canUpload:boolean;files:FileReceipt[];retentionDays:number};
const root='/api/modules/hoa-property-management/private-evidence';
function bytesToBase64(bytes:Uint8Array){let s='';for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));return btoa(s);}
export default function PropertyPrivateEvidence({tenantId,kind,sourceId}:{tenantId:string;kind:Kind;sourceId:string}){
 return <Evidence key={[tenantId,kind,sourceId].join(':')} tenantId={tenantId} kind={kind} sourceId={sourceId}/>;
}
function Evidence({tenantId,kind,sourceId}:{tenantId:string;kind:Kind;sourceId:string}){
 const [data,setData]=useState<Listing|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const pending=useRef<string|null>(null),scope=useRef(new AbortController());
 const path=root+'/'+kind+'/'+encodeURIComponent(sourceId);
 async function request(path:string,method='GET',body?:unknown){
  if(getActiveTenantId()!==tenantId)throw Error('scope');
  const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:scope.current.signal,headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||getActiveTenantId()!==tenantId)throw Error('unavailable');return r;
 }
 async function refresh(){const next=await (await request(path)).json() as Listing;if(!Array.isArray(next.files))throw Error('unavailable');setData(next);return next;}
 useEffect(()=>{scope.current=new AbortController();let active=true;
  void (async()=>{try{const access=await (await request(root+'/access')).json();if(active&&access.enabled===true)await refresh();}catch{/* disabled or denied */}})();
  return ()=>{active=false;scope.current.abort();};},[tenantId,kind,sourceId]);
 if(!data)return null;
 async function upload(file:File,confirmed:boolean){
  if(!data||busy||!confirmed||pending.current)return;setBusy(true);setMessage('');
  try{if(file.size<1||file.size>2097152||!(kind==='repair_photo'?['image/png','image/jpeg']:['application/pdf','image/png','image/jpeg']).includes(file.type))throw Error('type');
   const raw=new Uint8Array(await file.arrayBuffer()),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw))).map(b=>b.toString(16).padStart(2,'0')).join('');
   const id=crypto.randomUUID();pending.current=id;
   await request(path,'POST',{requestId:id,expectedVersion:data.version,mime:file.type,sha256:digest,content:bytesToBase64(raw),confirmed:true});
   const refreshed=await refresh();if(!refreshed.files.some(f=>f.id===id&&f.sha256===digest))throw Error('unconfirmed');
   pending.current=null;setMessage('Exact private file stored and confirmed.');
  }catch{setMessage(pending.current?'Save unconfirmed. Check the original receipt before any new upload.':'Choose a supported file under 2 MiB.');}finally{setBusy(false);}
 }
 async function check(){setBusy(true);try{const r=await refresh();if(pending.current&&r.files.some(f=>f.id===pending.current)){pending.current=null;setMessage('Original private file confirmed.');}else setMessage('Original receipt not confirmed; do not repeat a captured upload.');}catch{setMessage('Evidence unavailable.');}finally{setBusy(false);}}
 async function download(f:FileReceipt){setBusy(true);try{const r=await request(path+'/'+f.id),blob=await r.blob();if(blob.size!==f.bytes||getActiveTenantId()!==tenantId)throw Error('scope');const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='hoa-evidence.'+(f.mime==='application/pdf'?'pdf':f.mime==='image/png'?'png':'jpg');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch{setMessage('Exact file unavailable.');}finally{setBusy(false);}}
 async function revoke(f:FileReceipt){if(!window.confirm("Revoke access to this exact private file? This will not recall downloaded copies."))return;setBusy(true);try{await request(path+'/'+f.id+'/revoke','POST',{confirmed:true});await refresh();setMessage('Exact private file access revoked.');}catch{setMessage('Revocation unconfirmed. Refresh the exact file.');}finally{setBusy(false);}}
 return <section aria-label="Private evidence" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
  <h4>{kind==='repair_photo'?'Repair photos':'Private document copy'}</h4><p>Exact authorized source only. Clean scanned files up to 2 MiB. Access expires after {data.retentionDays} days.</p>
  {data.canUpload&&<form onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget),file=form.get('file');if(file instanceof File)void upload(file,form.get('confirmed')==='on');}}>
   <label>Choose file <input name="file" type="file" accept={kind==='repair_photo'?'image/png,image/jpeg':'application/pdf,image/png,image/jpeg'} required disabled={busy}/></label>
   <label><input name="confirmed" type="checkbox" required disabled={busy}/> I confirm this is the exact private evidence for the current request.</label>
   <button type="submit" style={buttonStyles.secondary} disabled={busy||!!pending.current}>Scan and store private file</button></form>}
  {data.files.map(f=><div key={f.id} style={{display:'flex',gap:space.sm,alignItems:'center',flexWrap:'wrap'}}><span>{f.mime} · {(f.bytes/1024).toFixed(0)} KiB · revision {f.sourceVersion}</span><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void download(f)}>Download exact file</button>{f.canRevoke&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void revoke(f)}>Revoke file access</button>}</div>)}
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void check()}>Refresh / confirm original save</button>
  {message&&<p role="status">{message}</p>}
 </section>;
}
