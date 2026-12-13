'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Packet={id:string;digest:string;serial:number;attestedAt:string;previousDigest:string|null;format?:string};
type Review={expectedVersion:number;sourceSha256:string;projectTitle:string;
  entries:Array<{id:string;kind:string;title:string;rowVersion:number;reference?:string;outcome?:string;recordedSigner?:string;fileContent?:'no_original_file'|'not_applicable'}>;
  coverage?:{verifiedInternalEntries:number;referenceOnlyEntries:number;originalFilesIncluded:number;externalSignaturesVerified:boolean};};
type Index={packets:Packet[];nextBefore:number|null};
type AttestRequest={expectedVersion:number;expectedSourceSha256:string;requestId:string};
class RequestFailure extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const stamp=(value:string)=>new Date(value).toLocaleString();
const errorText=(e:unknown)=>e instanceof Error?e.message:'Could not confirm the closeout request.';
function getApi(tenantId:string,projectId:string){
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/closeout-packets';
  return async <T,>(suffix:string,options:RequestInit={}):Promise<T>=>{
    if(getActiveTenantId()!==tenantId)throw new RequestFailure(409,'Your organization changed. Reopen the job.');
    const response=await fetch(base+suffix,{...options,credentials:'include',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId}});
    const data=await response.json().catch(()=>null);
    if(getActiveTenantId()!==tenantId)throw new RequestFailure(409,'Your organization changed. Reopen the job.');
    if(!response.ok)throw new RequestFailure(response.status,typeof data?.error==='string'?data.error:'Could not confirm the closeout request.');
    if(!data||typeof data!=='object')throw new Error('The closeout reply could not be verified.');
    return data as T;
  };
}
async function saveManifest(packet:Packet & {manifest:string},expected:Packet,stillSelected:()=>boolean) {
  if(packet.id!==expected.id||packet.digest!==expected.digest||typeof packet.manifest!=='string')throw new Error('The selected packet changed. Refresh the list.');
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(packet.manifest));
  const hex=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
  if(hex!==packet.digest)throw new Error('The stored packet did not match its fingerprint.');
  if(!stillSelected())throw new Error('Your organization changed. Reopen the job.');
  const url=URL.createObjectURL(new Blob([packet.manifest],{type:'application/json;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='attested-closeout-v'+packet.serial+'.json';
  document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function ConstructionPrivateCloseout({tenantId,projectId,canAttest}:{
  tenantId:string;projectId:string;canAttest:boolean;
}) {
  const [index,setIndex]=useState<Index>();
  const [review,setReview]=useState<Review>();
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [working,setWorking]=useState(false);
  const request=useRef<AttestRequest>();
  const inFlight=useRef(false);
  const scopeKey=tenantId+':'+projectId;
  const visible=useRef(scopeKey);
  const baseRequest=getApi(tenantId,projectId);

  useEffect(()=>{
    visible.current=scopeKey;
    const abort=new AbortController();
    setIndex(undefined);setReview(undefined);setConfirmed(false);setError('');setStatus('');setWorking(false);request.current=undefined;inFlight.current=false;
    void getApi(tenantId,projectId)<Index>('',{signal:abort.signal}).then(value=>{if(!abort.signal.aborted)setIndex(value);},
      failure=>{if(!abort.signal.aborted)setError(errorText(failure));});
    return ()=>{abort.abort();visible.current='';};
  },[scopeKey,tenantId,projectId]);

  async function run(operation:()=>Promise<void>){
    if(inFlight.current)return;
    inFlight.current=true;setWorking(true);setError('');
    try{await operation();}
    catch(failure){if(visible.current===scopeKey){
      const code=failure instanceof RequestFailure?failure.status:0;
      if(code===403||code===404){setIndex(undefined);setReview(undefined);setConfirmed(false);request.current=undefined;}
      setError(errorText(failure));
    }}
    finally{if(visible.current===scopeKey){inFlight.current=false;setWorking(false);}}
  }
  async function refresh(){
    const data=await baseRequest<Index>('');
    if(visible.current===scopeKey)setIndex(data);
  }
  async function loadReview(){
    setConfirmed(false);setReview(undefined);request.current=undefined;
    const next=await baseRequest<Review>('/review');
    if(visible.current===scopeKey)setReview(next);
  }
  async function attest(){
    if(!canAttest||!confirmed||!review)return;
    const command=request.current??{expectedVersion:review.expectedVersion,expectedSourceSha256:review.sourceSha256,requestId:crypto.randomUUID()};
    request.current=command;
    try{
      const result=await baseRequest<{packet:Packet;replayed:boolean}>('',{method:'POST',body:JSON.stringify(command)});
      if(visible.current!==scopeKey)return;
      setStatus('Attested version '+result.packet.serial+' is stored.');
      setReview(undefined);setConfirmed(false);request.current=undefined;
      await refresh();
    }catch(e){
      if(visible.current===scopeKey&&e instanceof RequestFailure&&e.status===409){
        request.current=undefined;setReview(undefined);setConfirmed(false);
      }
      throw e;
    }
  }

  return <section style={{...cardStyle,padding:space.lg,overflowWrap:'anywhere'}} aria-label="Private closeout packets">
    <h3>Private closeout packets</h3>
    <p>Attest verified internal records and their references. Original files are not included or authenticated. This is not an external signature or authority approval.</p>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void run(refresh)}>Refresh saved versions</button>
    {index && (index.packets.length?<ol>{index.packets.map((packet,i)=><li key={packet.id}>
      <p><strong>Version {packet.serial}{i===0?' · Latest':''}</strong> · {stamp(packet.attestedAt)}</p>
      {packet.format==='operatoros-permit-closeout-v2'&&<p>Verified internal record manifest · Original files: none included</p>}
      <p>Fingerprint: <code>{packet.digest}</code>{packet.previousDigest && <> · Previous: <code>{packet.previousDigest}</code></>}</p>
      <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void run(async()=>{
        const value=await baseRequest<{packet:Packet & {manifest:string}}>('/'+encodeURIComponent(packet.id));
        if(visible.current===scopeKey)await saveManifest(value.packet,packet,()=>visible.current===scopeKey&&getActiveTenantId()===tenantId);
      })}>Download attested manifest v{packet.serial}</button>
    </li>)}</ol>:<p>No versions have been attested.</p>)}
    {index?.nextBefore && <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void run(async()=>{
      const more=await baseRequest<Index>('?before='+index.nextBefore);
      if(visible.current===scopeKey)setIndex({packets:[...index.packets,...more.packets],nextBefore:more.nextBefore});
    })}>Load earlier versions</button>}
    {canAttest && <div>
      <button type="button" disabled={working || !!request.current} style={buttonStyles.secondary} onClick={()=>void run(loadReview)}>Review current evidence</button>
      {review && <div>
        <h4>{review.projectTitle} · Proposed version {review.expectedVersion+1}</h4>
        <p>Reviewed source fingerprint: <code>{review.sourceSha256}</code></p>
        {review.coverage&&<p>Verified internal entries: {review.coverage.verifiedInternalEntries} · Reference-only entries: {review.coverage.referenceOnlyEntries}
          {' · '}Original files included: {review.coverage.originalFilesIncluded}. External signatures were not verified.</p>}
        <ul>{review.entries.map(entry=><li key={entry.kind+':'+entry.id}>
          {entry.title} · {entry.kind.replaceAll('_',' ')} · record v{entry.rowVersion}{entry.outcome?' · '+entry.outcome.replaceAll('_',' '):''}
          {entry.reference?' · Reference: '+entry.reference:''}{entry.recordedSigner?' · Recorded signer: '+entry.recordedSigner:''}
          {entry.fileContent==='no_original_file'?' · Original file not included':''}
        </li>)}</ul>
        <label><input type="checkbox" checked={confirmed} disabled={working||!!request.current}
          onChange={e=>setConfirmed(e.target.checked)} /> I reviewed these exact references and attest this version.</label>
        <button type="button" disabled={working||!confirmed} style={buttonStyles.primary} onClick={()=>void run(attest)}>
          {request.current?'Retry same attestation':'Attest reviewed version'}
        </button>
      </div>}
    </div>}
  </section>;
}
