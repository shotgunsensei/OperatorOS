'use client';
import {ConstructionPacketCollection} from './ConstructionPacketCollection';
import {ConstructionDeficiencyDraftCorrection} from './ConstructionDeficiencyDraftCorrection';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionJurisdictionLibrary} from './ConstructionJurisdictionLibrary';

type Requirement={label:string;reference:string};
type Review={requirements:Requirement[];draftVersion:number;missing:string[];readyForReview:boolean;alreadyReady:boolean;reviewToken:string|null;authority:string};
type Receipt={id:string;externalReference:string;submittedOn:string;method:string};
type Filing=Pick<Receipt,'externalReference'|'submittedOn'|'method'>;
type FilingReceipt=Receipt&{packetId:string;packetDigest:string};
const exactFiling=(receipt:FilingReceipt|null|undefined,packet:Pick<Packet,'id'|'digest'>,expected:Filing):receipt is FilingReceipt=>
  typeof receipt?.id==='string'&&receipt.id.length>0&&receipt.packetId===packet.id&&receipt.packetDigest===packet.digest&&
  receipt.externalReference===expected.externalReference&&receipt.submittedOn===expected.submittedOn&&receipt.method===expected.method;
type ReviewBinding={responseId:string;successorDigest:string;successorReceiptId:string};
type Deficiency={id:string;requirementIndex:number;requirementLabel:string;reportedOn:string;deficiency:'missing'|'unusable';reference:string;response?:{id:string;successorSerial:number;submittedOn:string}|null;verification?:{id:string;verifiedAt:string};reviewBinding?:ReviewBinding};
type Packet={id:string;serial:number;digest:string;recordedAt:string;manifest:{requirements:Requirement[]};receipt?:Receipt|null;deficiencies?:Deficiency[]};
type Desk={review:Review;packets:Packet[];nextBefore:number|null};
const stack={display:'grid',gap:space.sm};
const panel={...cardStyle,padding:space.md,...stack};
const empty=()=>[{label:'',reference:''}];
const value=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const digested=(digest:ArrayBuffer)=>[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');

export function ConstructionSubmissionPacket({tenantId,projectId,permitId,canWrite}:{
  tenantId:string;projectId:string;permitId:string;canWrite:boolean;
}){
  const [index,setIndex]=useState<Desk>();
  const [docs,setDocs]=useState<Requirement[]>(empty);
  const [selected,setSelected]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [working,setWorking]=useState(false);
  const [activeCorrection,setActiveCorrection]=useState<string>();
  const [confirmed,setConfirmed]=useState(false);
  const [receiptConfirmed,setReceiptConfirmed]=useState(false);
  const abort=useRef<AbortController>();
  const inFlight=useRef(false);
  const prior=useRef<{key:string;id:string}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/permits/'+encodeURIComponent(permitId)+'/submission-packets';

  function exact(){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this permit.');
  }
  async function request<T>(suffix:string,init:RequestInit={}) {
    exact();
    const response=await fetch(base+suffix,{...init,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();
    exact();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The permit packet request failed.');
    return body as T;
  }
  function setSnapshot(desk:Desk){
    setIndex(desk);setDocs(desk.review.requirements.length?desk.review.requirements:empty());setConfirmed(false);
  }
  useEffect(()=>{
    const ctrl=new AbortController();abort.current=ctrl;
    setIndex(undefined);setDocs(empty());setSelected('');setActiveCorrection(undefined);setError('');setNotice('');setWorking(false);setConfirmed(false);setReceiptConfirmed(false);
    inFlight.current=false;prior.current=undefined;
    async function load(){
      try{
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this permit.');
        const response=await fetch(base,{cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId},signal:ctrl.signal});
        const result=await response.json();
        if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this permit.');
        if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not load this permit packet.');
        if(!ctrl.signal.aborted)setSnapshot(result as Desk);
      }catch(e){if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'Could not load this permit packet.');}
    }
    void load();
    return ()=>ctrl.abort();
  },[base,tenantId]);
  async function run(op:(signal:AbortSignal)=>Promise<void>){
    if(inFlight.current||!abort.current||activeCorrection)return;
    const {signal}=abort.current;
    inFlight.current=true;setWorking(true);setError('');setNotice('');
    try{await op(signal);}
    catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'The request could not be confirmed.');}
    finally{if(!signal.aborted){inFlight.current=false;setWorking(false);}}
  }
  async function refresh(signal:AbortSignal){
    const desk=await request<Desk>('',{signal});if(!signal.aborted)setSnapshot(desk);
  }
  function remember(key:string){
    if(prior.current?.key!==key)prior.current={key,id:crypto.randomUUID()};
    return prior.current.id;
  }
  function onChecklist(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!index)return;
    const draft={expectedVersion:index.review.draftVersion,requirements:docs.map(d=>({label:d.label.trim(),reference:d.reference.trim()}))};
    void run(async signal=>{
      await request('/draft',{signal,method:'PUT',body:JSON.stringify(draft)});
      await refresh(signal);
      if(!signal.aborted)setNotice('Document checklist saved.');
    });
  }
  function freeze(){
    const reviewToken=index?.review.reviewToken;
    if(!reviewToken||!confirmed)return;
    void run(async signal=>{
      const data=await request<{packet:Packet}>('/ready',{signal,method:'POST',
        body:JSON.stringify({reviewToken,requestId:remember('ready:'+reviewToken)})});
      if(signal.aborted)return;
      setSelected(data.packet.id);setReceiptConfirmed(false);
      await refresh(signal);
      if(!signal.aborted)setNotice('Packet marked internally ready. Nothing was submitted.');
    });
  }
  function logReceipt(e:FormEvent<HTMLFormElement>,packet:Packet){
    e.preventDefault();
    if(!receiptConfirmed||locked||!canWrite||packet.receipt)return;
    const f=new FormData(e.currentTarget);
    const data={externalReference:value(f,'authorityRef'),submittedOn:value(f,'sentOn'),method:value(f,'method')};
    void run(async signal=>{
      const exactPath='/'+encodeURIComponent(packet.id)+'/receipt';
      const requestId=remember('receipt:'+packet.id+':'+packet.digest+':'+JSON.stringify(data));
      let confirmedReceipt:FilingReceipt|undefined;
      try{
        const reply=await request<{receipt:FilingReceipt}>(exactPath,{signal,method:'POST',body:JSON.stringify({...data,requestId})});
        if(exactFiling(reply?.receipt,packet,data))confirmedReceipt=reply.receipt;
      }catch{/* The write may have persisted. Check retained evidence before reporting success. */}
      if(signal.aborted)return;
      if(!confirmedReceipt){
        let saved:Packet|undefined;
        try{
          const desk=await request<Desk>('',{signal});
          const same=desk.packets.filter(row=>row.id===packet.id&&row.digest===packet.digest&&row.serial===packet.serial);
          if(same.length===1)saved=same[0];
        }catch{/* A missing read is not proof of failure. */}
        if(signal.aborted)return;
        const receipt=saved?.receipt as FilingReceipt|null|undefined;
        if(!exactFiling(receipt,packet,data)){
          throw new Error('Could not verify the exact submission receipt. The entered evidence was kept. Reload the packet or retry the same receipt.');
        }
        confirmedReceipt=receipt;
      }
      const receipt=confirmedReceipt;
      setIndex(old=>old?{...old,packets:old.packets.map(row=>row.id===packet.id&&row.digest===packet.digest&&row.serial===packet.serial?
        {...row,receipt}:row)}:old);
      setReceiptConfirmed(false);
      setNotice('Actual submission receipt recorded for version '+packet.serial+'. No authority status changed.');
    });
  }
  function deficiency(e:FormEvent<HTMLFormElement>,packet:Packet,finding?:Deficiency){
    e.preventDefault();
    if(!packet.receipt||!canWrite||!index||working)return;
    const f=new FormData(e.currentTarget);
    const successor=finding?index.packets.find(p=>p.id===value(f,'successor')):undefined;
    if(finding&&(!successor?.receipt||successor.serial<=packet.serial))return;
    const data=successor?.receipt&&finding?{action:'record_response',findingId:finding.id,successorId:successor.id,
      successorDigest:successor.digest,successorReceiptId:successor.receipt.id}:
      {action:'report',requirementIndex:Number(value(f,'requirement')),reportedOn:value(f,'reportedOn'),
       deficiency:value(f,'deficiency'),reference:value(f,'deficiencyRef')};
    const bound={...data,digest:packet.digest,receiptId:packet.receipt.id};
    void run(async signal=>{
      await request('/'+packet.id+'/deficiencies',{signal,method:'POST',
        body:JSON.stringify({...bound,requestId:remember('deficiency:'+packet.id+':'+JSON.stringify(bound))})});
      await refresh(signal);
      if(!signal.aborted)setNotice(finding?'Recorded response evidence. No authority decision was recorded.':
        'Recorded deficiency for this exact filing. The readiness manifest and authority status are unchanged.');
    });
  }
  function verifyResponse(packet:Packet,row:Deficiency){
    if(!canWrite||!packet.receipt||!row.reviewBinding||working)return;
    const binding=row.reviewBinding,receiptId=packet.receipt.id;
    void run(async signal=>{
      const readSelected=async()=>{
        const fresh=await request<Desk>('?before='+String(packet.serial+1),{signal});
        return fresh.packets.find(p=>p.id===packet.id&&p.digest===packet.digest&&p.receipt?.id===receiptId);
      };
      const same=(p:Packet)=>setIndex(old=>old?{...old,packets:old.packets.map(v=>v.id===p.id?p:v)}:old);
      try{
        const fresh=await readSelected();
        const current=fresh?.deficiencies?.find(f=>f.id===row.id)?.reviewBinding;
        if(signal.aborted)return;
        if(!fresh||!current||current.responseId!==binding.responseId||current.successorDigest!==binding.successorDigest||
          current.successorReceiptId!==binding.successorReceiptId)
          throw new Error('The selected response evidence changed. Reload the packet desk before reviewing it.');
        const input={digest:packet.digest,receiptId,...current};
        const result=await request<{receipt:{id:string}}>('/'+packet.id+'/deficiencies/'+row.id+'/verify-response',{signal,method:'POST',
          body:JSON.stringify({...input,requestId:remember('verify:'+packet.id+':'+row.id+':'+JSON.stringify(input))})});
        const saved=await readSelected();
        if(signal.aborted)return;
        if(!saved||saved.deficiencies?.find(f=>f.id===row.id)?.verification?.id!==result.receipt.id)
          throw new Error('Verification has not been confirmed. Reload the packet desk before taking another action.');
        same(saved);
        setNotice('Filed response evidence verified internally. No authority acceptance recorded.');
      }catch(e){
        if(!signal.aborted)setIndex(old=>old?{...old,packets:old.packets.map(p=>p.id!==packet.id?p:{...p,deficiencies:p.deficiencies?.map(
          finding=>finding.id===row.id?{...finding,reviewBinding:undefined}:finding)})}:old);
        throw e;
      }
    });
  }
  async function download(packet:Packet,signal:AbortSignal){
    const content=JSON.stringify(packet.manifest);
    if(digested(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content)))!==packet.digest)
      throw new Error('The stored packet does not match its verified fingerprint.');
    exact();
    if(signal.aborted)return;
    const url=URL.createObjectURL(new Blob([content],{type:'application/json;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='permit-readiness-v'+packet.serial+'.json';
    document.body.append(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function edit(i:number,key:keyof Requirement,value:string){
    setDocs(old=>old.map((doc,n)=>n===i?{...doc,[key]:value}:doc));setConfirmed(false);
  }
  const dirty=JSON.stringify(docs)!==JSON.stringify(index?.review.requirements);
  const locked=working||!!activeCorrection;
  const packet=index?.packets.find(p=>p.id===selected);
  const saveable=!!docs.length&&docs.every(d=>d.label.trim());
  return <section aria-label="Jurisdiction submission desk" style={panel}>
    <h4>Jurisdiction submission desk</h4>
    <p>Internal readiness is not submission or an authority decision. This desk stores references, not original documents, and never files anything.</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>void run(refresh)}>Reload packet desk</button>
    {index&&<>
      <p><strong>{index.review.authority}</strong> · Checklist revision {index.review.draftVersion||'not saved'}</p>
      <h5>Required document checklist</h5>
      {canWrite?<form style={stack} onSubmit={onChecklist}>
        {docs.map((doc,i)=><fieldset key={i} disabled={locked} style={{...stack,minWidth:0}}>
          <legend>Required document {i+1}</legend>
          <label>Document label <input aria-label={'Document '+(i+1)+' label'} value={doc.label} onChange={e=>edit(i,'label',e.target.value)} required maxLength={160}/></label>
          <label>Existing reference <input aria-label={'Document '+(i+1)+' reference'} value={doc.reference} onChange={e=>edit(i,'reference',e.target.value)} maxLength={240}/></label>
          {docs.length>1&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setConfirmed(false);setDocs(current=>current.filter((_,n)=>n!==i));}}>Remove document {i+1}</button>}
        </fieldset>)}
        <button type="button" style={buttonStyles.secondary} disabled={docs.length>=14||locked}
          onClick={()=>{setConfirmed(false);setDocs(prev=>[...prev,...empty()]);}}>Add required document</button>
        <button type="submit" style={buttonStyles.secondary} disabled={!dirty||!saveable||locked}>Save document checklist</button>
      </form>:<ul>{index.review.requirements.map(d=><li key={d.label}>{d.label}: {d.reference||'Missing reference'}</li>)}</ul>}
      {index.review.missing.length>0&&<p>Missing required references: {index.review.missing.join(', ')}</p>}
      {index.review.alreadyReady&&!dirty&&<p>This exact checklist has an internally ready version below.</p>}
      <ConstructionPacketCollection key={'collection:'+tenantId+':'+projectId+':'+permitId} tenantId={tenantId} projectId={projectId} permitId={permitId} canWrite={canWrite} disabled={working||dirty||!!activeCorrection&&activeCorrection!=='collection'} onBusy={v=>setActiveCorrection(old=>v?'collection':old==='collection'?undefined:old)} onChanged={async()=>{const controller=abort.current;if(controller)try{await refresh(controller.signal);}catch{if(abort.current===controller&&!controller.signal.aborted){setIndex(undefined);setError('Reference collection confirmed. Reopen the packet desk before changing another reference.');}}}}/>
      <ConstructionJurisdictionLibrary key={tenantId+projectId+permitId} tenantId={tenantId} projectId={projectId} permitId={permitId} draftVersion={index.review.draftVersion} dirty={dirty} canWrite={canWrite&&!activeCorrection} onRefresh={async()=>{if(!abort.current)throw Error('Permit changed.');await refresh(abort.current.signal);}}/>
      {canWrite&&index.review.readyForReview&&!index.review.alreadyReady&&!dirty&&<>
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed this exact required-reference checklist. Mark ready internally only.</label>
        <button type="button" style={buttonStyles.secondary} disabled={!confirmed||locked} onClick={freeze}>Mark packet internally ready</button>
      </>}
      <h5>Ready versions and recorded receipts</h5>
      {!index.packets.length&&<p>No ready packet versions yet.</p>}
      <ul>{index.packets.map(p=><li key={p.id}><button type="button" style={buttonStyles.secondary} aria-pressed={selected===p.id} disabled={locked}
        onClick={()=>{setSelected(p.id);setReceiptConfirmed(false);setNotice('');}}>Version {p.serial} · {p.receipt?'Receipt recorded':'Internally ready only'}</button></li>)}</ul>
      {index.nextBefore&&<button type="button" style={buttonStyles.secondary} disabled={locked}
        onClick={()=>void run(async signal=>{
          const earlier=await request<Desk>('?before='+String(index.nextBefore),{signal});
          if(!signal.aborted)setIndex(old=>old?{...old,packets:[...old.packets,...earlier.packets],nextBefore:earlier.nextBefore}:old);
        })}>Load earlier versions</button>}
      {packet&&<article aria-label="Selected permit packet" style={stack}>
        <h5>Version {packet.serial}</h5>
        <small style={{overflowWrap:'anywhere'}}>SHA-256: {packet.digest}</small>
        <ul>{packet.manifest.requirements.map(row=><li key={row.label}>{row.label}: {row.reference}</li>)}</ul>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>void run(signal=>download(packet,signal))}>Download verified readiness manifest</button>
        {packet.receipt?<p>Actual submission recorded: {packet.receipt.submittedOn} · {packet.receipt.externalReference}</p>:
          canWrite&&<form style={stack} onSubmit={e=>logReceipt(e,packet)}>
            <label>Authority receipt reference <input name="authorityRef" required minLength={2} maxLength={240}/></label>
            <label>Actual submission date <input name="sentOn" type="date" min={packet.recordedAt.slice(0,10)} max={new Date().toISOString().slice(0,10)} required/></label>
            <label>How it was submitted <select name="method"><option value="authority_portal">Authority portal</option>
              <option value="in_person">In person</option><option value="mail">Mail</option><option value="other">Other</option></select></label>
            <label><input type="checkbox" checked={receiptConfirmed} onChange={e=>setReceiptConfirmed(e.target.checked)}/> I already submitted this exact version outside OperatorOS and have the authority receipt.</label>
            <button type="submit" style={buttonStyles.secondary} disabled={!receiptConfirmed||locked}>Record actual submission receipt</button>
          </form>}
        {packet.receipt&&<section aria-label="Recorded packet deficiencies" style={stack}>
          <h5>Deficiencies and documented responses</h5>
          <p>Record what was reported about this exact filing. A response links a corrected reference from a newer actually submitted packet, not an authority decision.</p>
          {(packet.deficiencies??[]).map(row=><article key={row.id} style={stack}>
            <strong>{row.requirementLabel} · {row.deficiency==='missing'?'Reported missing':'Reported unusable'}</strong>
            <p>{row.reportedOn} UTC · {row.reference}</p>
            {canWrite&&!row.response&&packet.serial===Math.max(...index.packets.map(p=>p.serial))&&packet.receipt&&<ConstructionDeficiencyDraftCorrection tenantId={tenantId} projectId={projectId} permitId={permitId} packetId={packet.id} packetDigest={packet.digest} receiptId={packet.receipt.id} findingId={row.id} canWrite={canWrite} disabled={working||dirty||!!activeCorrection&&activeCorrection!==row.id} onBusy={v=>setActiveCorrection(old=>v?row.id:old===row.id?undefined:old)} onSaved={async()=>{if(!abort.current)throw Error('Permit changed.');await refresh(abort.current.signal);}}/>}

            {row.response?<><p>Response documented: version {row.response.successorSerial} · submitted {row.response.submittedOn} UTC.</p>
              {row.verification?<p>Verified internally · {row.verification.verifiedAt.slice(0,10)} UTC. No authority acceptance recorded.</p>:
                canWrite&&row.reviewBinding?<button style={buttonStyles.secondary} type="button" disabled={locked}
                  onClick={()=>verifyResponse(packet,row)}>Verify filed response evidence</button>:
                  <p>Awaiting independent internal verification.</p>}</>:
              canWrite&&index.packets.some(p=>p.serial>packet.serial&&p.receipt)?<form onSubmit={e=>deficiency(e,packet,row)} style={stack}>
                <label>Newer submitted packet <select name="successor" required defaultValue="">
                  <option value="" disabled>Choose the corrected version</option>
                  {index.packets.filter(p=>p.serial>packet.serial&&p.receipt).map(p=><option key={p.id} value={p.id}>Version {p.serial}</option>)}
                </select></label>
                <button style={buttonStyles.secondary} type="submit" disabled={locked}>Record corrected submission evidence</button>
              </form>:<p>Awaiting a newer recorded submission with the corrected reference.</p>}
          </article>)}
          {canWrite&&packet.manifest.requirements.some((_,i)=>!(packet.deficiencies??[]).some(r=>r.requirementIndex===i))&&
            <details><summary>Record reported deficiency</summary>
              <form onSubmit={e=>deficiency(e,packet)} style={stack}>
                <label>Exact filed requirement <select name="requirement" required defaultValue="">
                  <option value="" disabled>Choose a frozen requirement</option>
                  {packet.manifest.requirements.map((row,i)=>(packet.deficiencies??[]).some(r=>r.requirementIndex===i)?null:
                    <option key={row.label} value={i}>{row.label}</option>)}
                </select></label>
                <label>What was reported <select name="deficiency"><option value="missing">Missing</option><option value="unusable">Unusable reference</option></select></label>
                <label>Date reported (UTC) <input name="reportedOn" type="date" min={packet.receipt.submittedOn} max={new Date().toISOString().slice(0,10)} required/></label>
                <label>Reported deficiency reference <input name="deficiencyRef" required minLength={2} maxLength={120}/></label>
                <button style={buttonStyles.secondary} disabled={locked}>Record exact filed deficiency</button>
              </form>
            </details>}
        </section>}
      </article>}
    </>}
  </section>;
}
