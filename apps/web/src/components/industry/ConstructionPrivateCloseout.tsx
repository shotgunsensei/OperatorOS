'use client';

import {type FormEvent,useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Packet={id:string;digest:string;serial:number;attestedAt:string;previousDigest:string|null;format?:string};
type Comparison={state:'none'|'matches'|'changed'|'legacy_unverified'|'blocked';projectChanged:boolean;
  changes:{id:string;title:string;entryKind:string;kind:'added'|'changed'|'removed';beforeSha256:string|null;afterSha256:string|null}[]};
type Assessment=Comparison&{latest:Packet|null;reason?:string};
type Review={expectedVersion:number;expectedPreviousSha256:string|null;reconciliation:Comparison;sourceSha256:string;projectTitle:string;
  entries:Array<{id:string;kind:string;title:string;rowVersion:number;reference?:string;outcome?:string;recordedSigner?:string;fileContent?:'no_original_file'|'not_applicable'}>;
  coverage?:{verifiedInternalEntries:number;referenceOnlyEntries:number;originalFilesIncluded:number;externalSignaturesVerified:boolean};};
type InternalReceipt={id:string;digest:string;version:number;reviewedAt:string};
type Handoff={state:'current'|'legacy'|'superseded'|'blocked'|'changed';version:number;attestedAt:string;digest:string;reviewReceipt?:InternalReceipt|null;canRecordInternalReview?:boolean;privateBundleAvailable?:boolean;
  summary:{requirements:{kind:string;count:number}[];internalRecordCount:number;originalFilesIncluded:0;externalSignaturesVerified:false;deliveryRecorded:false}|null};
const holdReason={legacy:'This packet uses a legacy format.',superseded:'A newer packet superseded this version.',
  blocked:'Current requirements are not ready.',changed:'The job evidence changed after attestation.'};
const handoffLabels:Record<string,string>={permit:'Permits',inspection:'Inspections',assigned_correction:'Corrections',field_punch:'Punch items',
  crew_milestone:'Crew milestones',closeout:'Turnover sign-offs'};
type Index={packets:Packet[];nextBefore:number|null};
type AttestRequest={expectedVersion:number;expectedPreviousSha256:string|null;expectedSourceSha256:string;requestId:string};
class RequestFailure extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const hasReviewReceipt=(receipt:InternalReceipt|null|undefined,packet:Packet):receipt is InternalReceipt=>
  typeof receipt?.id==='string'&&receipt.id.length>0&&receipt.digest===packet.digest&&receipt.version===packet.serial&&
  typeof receipt.reviewedAt==='string'&&Number.isFinite(Date.parse(receipt.reviewedAt));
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

async function saveVerifiedZip(tenantId:string,projectId:string,packet:Packet,stillSelected:()=>boolean){
  const current=()=>stillSelected()&&getActiveTenantId()===tenantId;
  if(!current())throw new Error('Your organization changed. Reopen the job.');
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/closeout-packets/'+encodeURIComponent(packet.id)+'/zip?digest='+encodeURIComponent(packet.digest);
  const response=await fetch(url,{credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenantId}});
  if(!current())throw new Error('Your organization changed. Reopen the job.');
  if(!response.ok){
    const data=await response.json().catch(()=>null);
    throw new RequestFailure(response.status,typeof data?.error==='string'?data.error:'The complete internal ZIP is unavailable.');
  }
  const expected=response.headers.get('x-closeout-zip-sha256');
  const length=Number(response.headers.get('content-length'));
  const limit=10*1024*1024+128*1024;
  if(response.headers.get('content-type')!=='application/zip'||response.headers.get('x-closeout-packet-digest')!==packet.digest||
    !expected||!(/^[a-f0-9]{64}$/).test(expected)||!Number.isSafeInteger(length)||length<22||length>limit)
    throw new Error('The internal ZIP reply could not be verified.');
  const bytes=await response.arrayBuffer();
  if(bytes.byteLength!==length||new DataView(bytes).getUint32(0,true)!==0x04034b50)
    throw new Error('The internal ZIP reply could not be verified.');
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  const hex=[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('');
  if(hex!==expected)throw new Error('The internal ZIP did not match its fingerprint.');
  if(!current())throw new Error('Your organization changed. Reopen the job.');
  const download=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));
  const a=document.createElement('a');a.href=download;a.download='internal-closeout-v'+packet.serial+'.zip';
  document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(download),1000);
}

async function saveReviewedPdf(tenantId:string,projectId:string,packet:Packet,receipt:InternalReceipt,stillSelected:()=>boolean){
  const current=()=>stillSelected()&&getActiveTenantId()===tenantId;
  if(!current()||!hasReviewReceipt(receipt,packet))throw new Error('Reopen the exact reviewed packet.');
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/closeout-packets/'+encodeURIComponent(packet.id)+'/reviewed-pdf?'+new URLSearchParams({digest:packet.digest,receiptId:receipt.id});
  const response=await fetch(url,{credentials:'include',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
  if(!current())throw new Error('Your organization changed. Reopen the job.');
  if(!response.ok){const data=await response.json().catch(()=>null);throw new RequestFailure(response.status,typeof data?.error==='string'?data.error:'The reviewed internal PDF is unavailable.');}
  const expected=response.headers.get('x-closeout-pdf-sha256'),length=Number(response.headers.get('content-length'));
  if(response.headers.get('content-type')!=='application/pdf'||!response.headers.get('cache-control')?.includes('no-store')||response.headers.get('x-closeout-packet-digest')!==packet.digest||
    response.headers.get('x-closeout-review-receipt')!==receipt.id||!expected||!/^[a-f0-9]{64}$/.test(expected)||!Number.isSafeInteger(length)||length<100||length>2*1024*1024)throw new Error('The reviewed PDF reply could not be verified.');
  const bytes=await response.arrayBuffer(),text=new TextDecoder().decode(bytes);
  if(bytes.byteLength!==length||!text.startsWith('%PDF-')||!text.trimEnd().endsWith('%%EOF'))throw new Error('The reviewed PDF reply could not be verified.');
  const hash=await crypto.subtle.digest('SHA-256',bytes),hex=[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('');
  if(hex!==expected)throw new Error('The reviewed PDF did not match its fingerprint.');
  if(!current())throw new Error('Your organization changed. Reopen the job.');
  const download=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'})),a=document.createElement('a');a.href=download;a.download='reviewed-internal-closeout-v'+packet.serial+'.pdf';
  document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(download),1000);
}

export function ConstructionPrivateCloseout({tenantId,projectId,canAttest}:{
  tenantId:string;projectId:string;canAttest:boolean;
}) {
  const [index,setIndex]=useState<Index>();
  const [assessment,setAssessment]=useState<Assessment>();
  const [handoff,setHandoff]=useState<Handoff>();
  const [review,setReview]=useState<Review>();
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [working,setWorking]=useState(false);
  const request=useRef<AttestRequest>();
  const reviewAttempt=useRef<{digest:string;requestId:string}>();
  const inFlight=useRef(false);
  const scopeKey=tenantId+':'+projectId;
  const visible=useRef(scopeKey);
  const baseRequest=getApi(tenantId,projectId);

  useEffect(()=>{
    visible.current=scopeKey;
    const abort=new AbortController();
    setHandoff(undefined);setIndex(undefined);setAssessment(undefined);setReview(undefined);setConfirmed(false);setError('');setStatus('');setWorking(false);request.current=undefined;reviewAttempt.current=undefined;inFlight.current=false;
    const api=getApi(tenantId,projectId);
    void api<Index>('',{signal:abort.signal}).then(value=>{if(!abort.signal.aborted)setIndex(value);},
      failure=>{if(!abort.signal.aborted)setError(errorText(failure));});
    void api<Assessment>('/applicability',{signal:abort.signal}).then(value=>{if(!abort.signal.aborted)setAssessment(value);},
      failure=>{if(!abort.signal.aborted)setError(errorText(failure));});
    return ()=>{abort.abort();visible.current='';};
  },[scopeKey,tenantId,projectId]);

  async function run(operation:()=>Promise<void>){
    if(inFlight.current)return;
    inFlight.current=true;setWorking(true);setError('');
    try{await operation();}
    catch(failure){if(visible.current===scopeKey){
      const code=failure instanceof RequestFailure?failure.status:0;
      if(code===403||code===404){setIndex(undefined);setAssessment(undefined);setReview(undefined);setConfirmed(false);request.current=undefined;}
      setError(errorText(failure));
    }}
    finally{if(visible.current===scopeKey){inFlight.current=false;setWorking(false);}}
  }
  async function refresh(){
    setHandoff(undefined);setAssessment(undefined);
    const [data,current]=await Promise.all([baseRequest<Index>(''),baseRequest<Assessment>('/applicability')]);
    if(visible.current===scopeKey){setIndex(data);setAssessment(current);}
  }
  async function loadReview(){
    setHandoff(undefined);setConfirmed(false);setReview(undefined);request.current=undefined;
    const next=await baseRequest<Review>('/review');
    if(visible.current===scopeKey)setReview(next);
  }
  async function attest(){
    if(!canAttest||!confirmed||!review||review.reconciliation.state==='matches')return;
    const command=request.current??{expectedVersion:review.expectedVersion,expectedPreviousSha256:review.expectedPreviousSha256,expectedSourceSha256:review.sourceSha256,requestId:crypto.randomUUID()};
    request.current=command;
    try{
      const result=await baseRequest<{packet:Packet;replayed:boolean}>('',{method:'POST',body:JSON.stringify(command)});
      if(visible.current!==scopeKey)return;
      setStatus('Attested version '+result.packet.serial+' is stored.');
      setReview(undefined);setConfirmed(false);request.current=undefined;
      await refresh();
    }catch(e){
      if(visible.current===scopeKey&&e instanceof RequestFailure&&e.status===409){
        request.current=undefined;setReview(undefined);setConfirmed(false);setAssessment(undefined);
      }
      throw e;
    }
  }

  function confirmHandoff(event:FormEvent<HTMLFormElement>,packet:Packet){
    event.preventDefault();
    if(!canAttest||working||!handoff||handoff.state!=='current'||handoff.digest!==packet.digest||
      !handoff.canRecordInternalReview||handoff.reviewReceipt||new FormData(event.currentTarget).get('internalReview')!=='yes')return;
    const candidate=handoff;
    const path='/'+encodeURIComponent(packet.id)+'/handoff';
    void run(async()=>{
      if(reviewAttempt.current?.digest!==packet.digest)reviewAttempt.current={digest:packet.digest,requestId:crypto.randomUUID()};
      try{
        const {receipt}=await baseRequest<{receipt:InternalReceipt}>(path,
          {method:'POST',body:JSON.stringify({...reviewAttempt.current,confirmedInternalReview:true})});
        if(visible.current!==scopeKey)return;
        if(!hasReviewReceipt(receipt,packet))
          throw new Error('The exact internal review receipt could not be verified.');
        reviewAttempt.current=undefined;
        setHandoff({...candidate,reviewReceipt:receipt,canRecordInternalReview:false});
        setStatus('Independent internal review recorded. Nothing was delivered.');
      }catch(e){
        if(visible.current!==scopeKey)return;
        setHandoff(undefined);
        setStatus('');
        if(e instanceof RequestFailure&&e.status<500){
          if([400,403,404,409].includes(e.status))reviewAttempt.current=undefined;
          throw e;
        }
        // A lost reply may follow a committed review. Re-read the exact packet
        // before showing a saved receipt; never repeat the write automatically.
        const saved=await baseRequest<Handoff>(path+'?digest='+encodeURIComponent(packet.digest));
        if(visible.current!==scopeKey)return;
        if(saved.state==='current'&&saved.digest===packet.digest&&saved.version===packet.serial&&saved.summary&&hasReviewReceipt(saved.reviewReceipt,packet)){
          reviewAttempt.current=undefined;
          setHandoff({...saved,canRecordInternalReview:false});
          setStatus('Saved independent review found. Nothing was delivered.');
          return;
        }
        throw new Error('Could not confirm a saved review for this exact current packet. Check the handoff again before retrying.');
      }
    });
  }

  return <section style={{...cardStyle,padding:space.lg,overflowWrap:'anywhere'}} aria-label="Private closeout packets">
    <h3>Private closeout packets</h3>
    <p>Attest verified internal records and their references. Original files are not included or authenticated. This is not an external signature or authority approval.</p>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    {assessment?<p><strong>{assessment.state==='matches'?'Most recent stored packet matches the current internal records':
      assessment.state==='changed'?'Stored packet is historical: current evidence changed':assessment.state==='blocked'?'Current evidence is not ready to attest':
      assessment.state==='legacy_unverified'?'Legacy packet must be re-reviewed against current record bindings':'No saved attestation for the current records'}</strong>
      {assessment.reason?' · '+assessment.reason:''}</p>:<p>Applicability has not been confirmed. Saved versions remain historical records.</p>}
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void run(refresh)}>Refresh saved versions</button>
    {index && (index.packets.length?<ol>{index.packets.map((packet,i)=><li key={packet.id}>
      <p><strong>Version {packet.serial}{i===0?' · Most recent stored':''}</strong> · {stamp(packet.attestedAt)}</p>
      {packet.format==='operatoros-permit-closeout-v2'&&<p>Verified internal record manifest · Original files: none included</p>}
      <p>Fingerprint: <code>{packet.digest}</code>{packet.previousDigest && <> · Previous: <code>{packet.previousDigest}</code></>}</p>
      <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void run(async()=>{
        setHandoff(undefined);
        const result=await baseRequest<Handoff>('/'+encodeURIComponent(packet.id)+'/handoff?digest='+encodeURIComponent(packet.digest));
        if(visible.current===scopeKey&&result.digest===packet.digest&&result.version===packet.serial)setHandoff(result);
      })}>Check handoff v{packet.serial}</button>
      {handoff?.digest===packet.digest&&handoff.version===packet.serial&&<section aria-label={'Handoff check v'+packet.serial}>
        {handoff.state==='current'&&handoff.summary?<><p>Version {handoff.version} matched current internal evidence when checked.</p>
          <ul>{handoff.summary.requirements.map(r=><li key={r.kind}>{handoffLabels[r.kind]}: {r.count}</li>)}</ul>
          <p>No original files, external signatures or delivery confirmation. Internal review only.</p>
          {handoff.reviewReceipt&&<p>Independent internal review · {stamp(handoff.reviewReceipt.reviewedAt)} · Receipt {handoff.reviewReceipt.id}</p>}
          {handoff.reviewReceipt&&canAttest&&<div><p>Printable reviewed turnover index with exact entry fingerprints and missing-original indicators. No original files or source reference text.</p>
            <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void run(async()=>{
              await saveReviewedPdf(tenantId,projectId,packet,handoff.reviewReceipt!,()=>visible.current===scopeKey);
              if(visible.current===scopeKey)setStatus('Verified reviewed internal PDF downloaded.');
            })}>Download reviewed internal PDF v{packet.serial}</button>
          </div>}
          {handoff.privateBundleAvailable&&handoff.reviewReceipt&&canAttest&&<div>
            <p>Internal ZIP: available only when every referenced file has exact retained clean correction evidence. No external signature or delivery approval is implied.</p>
            <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void run(async()=>{
              await saveVerifiedZip(tenantId,projectId,packet,()=>visible.current===scopeKey);
              if(visible.current===scopeKey)setStatus('Verified internal ZIP downloaded.');
            })}>Download verified internal ZIP v{packet.serial}</button>
          </div>}
          {!handoff.reviewReceipt&&handoff.canRecordInternalReview&&canAttest&&<form onSubmit={e=>confirmHandoff(e,packet)}>
            <label><input name="internalReview" value="yes" type="checkbox" required/> I checked this exact current packet for internal handoff. This does not record delivery or approval.</label>
            <button type="submit" disabled={working} style={buttonStyles.secondary}>Record independent internal review</button>
          </form>}
          {!handoff.reviewReceipt&&!handoff.canRecordInternalReview&&<p>A different manager must record the independent review for this packet.</p>}
          </>:
          <p>Do not use this packet as the current handoff. {handoff.state!=='current'&&holdReason[handoff.state]}</p>}
      </section>}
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
        <h4>{review.projectTitle} · {review.reconciliation.state==='matches'?'Current records already attested':'Proposed version '+(review.expectedVersion+1)}</h4>
        {review.expectedPreviousSha256&&<p>Exact predecessor: <code>{review.expectedPreviousSha256}</code></p>}
        {review.reconciliation.state==='matches'&&<p>Download the most recent stored packet. No new version is needed for unchanged records.</p>}
        {review.reconciliation.state==='legacy_unverified'&&<p>The legacy format cannot be compared entry-by-entry. Review the full current record set before replacing it.</p>}
        {review.reconciliation.state==='changed'&&<section aria-label="Changes from prior attestation">
          <h5>Changes from prior attestation</h5>
          {review.reconciliation.projectChanged&&<p>The project record changed.</p>}
          <ul>{review.reconciliation.changes.map(c=><li key={c.entryKind+':'+c.id}>{c.kind==='added'?'Added':c.kind==='removed'?'Removed':'Changed'}: {c.title} · {c.entryKind.replaceAll('_',' ')}</li>)}</ul>
        </section>}
        <p>Reviewed source fingerprint: <code>{review.sourceSha256}</code></p>
        {review.coverage&&<p>Verified internal entries: {review.coverage.verifiedInternalEntries} · Reference-only entries: {review.coverage.referenceOnlyEntries}
          {' · '}Original files included: {review.coverage.originalFilesIncluded}. External signatures were not verified.</p>}
        <ul>{review.entries.map(entry=><li key={entry.kind+':'+entry.id}>
          {entry.title} · {entry.kind.replaceAll('_',' ')} · record v{entry.rowVersion}{entry.outcome?' · '+entry.outcome.replaceAll('_',' '):''}
          {entry.reference?' · Reference: '+entry.reference:''}{entry.recordedSigner?' · Recorded signer: '+entry.recordedSigner:''}
          {entry.fileContent==='no_original_file'?' · Original file not included':''}
        </li>)}</ul>
        {review.reconciliation.state!=='matches'&&<>
        <label><input type="checkbox" checked={confirmed} disabled={working||!!request.current}
          onChange={e=>setConfirmed(e.target.checked)} /> I reviewed these exact references and attest this version.</label>
        <button type="button" disabled={working||!confirmed} style={buttonStyles.primary} onClick={()=>void run(attest)}>
          {request.current?'Retry same attestation':'Attest reviewed version'}
        </button></>}
      </div>}
    </div>}
  </section>;
}
