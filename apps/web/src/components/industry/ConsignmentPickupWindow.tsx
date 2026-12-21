'use client';
import {useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const path='/api/modules/consignment/industry-operations/pickup-worklist';
const dayAfter=(n:number)=>new Date(Date.now()+n*86_400_000).toISOString().slice(0,10);
type Case={id:string;title:string;sku:string|null;version:number;stage:string;noticeOn:string|null;pickupDueOn:string|null;
  terms:{id:string;intakeOn:string;expiresOn:string;minimumNoticeDays:number}|null;
  latest:{id:string;nextCheckOn:string|null;outcome:string|null}|null;caseState:string;};
type Receipt={id:string;start:string;through:string;caseCount:number;reviewedOn:string;reference:string;reason:string;snapshot:string;sourceCases:string};
type CasePin=[id:string,version:number,previousReviewId:string|null];
type Submission={start:string;through:string;cases:CasePin[];reference:string;reason:string;reviewed:boolean};
type PendingReview={tenantId:string;submission:Submission};
type Snapshot={window:{start:string;through:string};cases:Case[];recentReceipts:Receipt[]};
const labels:Record<string,string>={awaiting_pickup:'Awaiting pickup',verify_documents:'Verify source documents',escalate_review:'Escalate for internal review'};
function day(value:unknown):value is string{
  if(typeof value!=='string'||!/^20\d\d-\d\d-\d\d$/.test(value))return false;
  const parsed=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;
}
function matchesWindow(data:Snapshot|null,start:string,through:string){
  if(!day(start)||!day(through)||start>through||data?.window?.start!==start||data.window.through!==through||
    !Array.isArray(data.cases)||data.cases.length>200||!Array.isArray(data.recentReceipts)||data.recentReceipts.length>10)return false;
  const found=new Set<string>();
  for(const item of data.cases){
    if(!item||typeof item.id!=='string'||!item.id.trim()||found.has(item.id)||typeof item.title!=='string'||
      !Number.isSafeInteger(item.version)||item.version<1||item.stage!=='withdrawn'||!day(item.pickupDueOn)||
      item.pickupDueOn<start||item.pickupDueOn>through)return false;
    found.add(item.id);
  }
  return true;
}
function reviewedRows(raw:string,start:string,through:string):Case[]{
  try{
    const rows=JSON.parse(raw) as unknown;
    if(!day(start)||!day(through)||start>through||!Array.isArray(rows)||!rows.length||rows.length>8)return [];
    const ids=new Set<string>();
    for(const row of rows){
      if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.id!=='string'||!row.id.trim()||ids.has(row.id)||
        typeof row.title!=='string'||(row.sku!==null&&typeof row.sku!=='string')||!Number.isSafeInteger(row.version)||row.version<1||
        row.stage!=='withdrawn'||!day(row.pickupDueOn)||row.pickupDueOn<start||row.pickupDueOn>through||
        (row.noticeOn!==null&&!day(row.noticeOn))||typeof row.caseState!=='string')return [];
      const {terms,latest}=row;
      if(terms!==null&&(!terms||typeof terms.id!=='string'||!day(terms.intakeOn)||!day(terms.expiresOn)||
        !Number.isSafeInteger(terms.minimumNoticeDays)||terms.minimumNoticeDays<0))return [];
      if(latest!==null&&(!latest||typeof latest.id!=='string'||(latest.nextCheckOn!==null&&!day(latest.nextCheckOn))||
        (latest.outcome!==null&&!Object.hasOwn(labels,latest.outcome))))return [];
      ids.add(row.id);
    }
    return rows;
  }catch{return [];}
}
function matchesReview(receipt:Receipt|undefined,submission:Submission):boolean{
  if(!receipt||typeof receipt.id!=='string'||!receipt.id.trim()||receipt.start!==submission.start||
    receipt.through!==submission.through||receipt.reference!==submission.reference||receipt.reason!==submission.reason||
    !day(receipt.reviewedOn)||!day(submission.start)||
    Date.parse(submission.start+'T00:00:00Z')-Date.parse(receipt.reviewedOn+'T00:00:00Z')!==86_400_000||
    receipt.caseCount!==submission.cases.length||typeof receipt.sourceCases!=='string'||typeof receipt.snapshot!=='string')return false;
  try{
    const source=JSON.parse(receipt.sourceCases) as Array<{id:string;version:number;previousReviewId:string|null}>;
    const evidence=reviewedRows(receipt.snapshot,submission.start,submission.through);
    if(!Array.isArray(source)||source.length!==submission.cases.length||evidence.length!==submission.cases.length)return false;
    return submission.cases.every(([id,version,previousReviewId])=>
      source.filter(line=>line?.id===id&&line.version===version&&line.previousReviewId===previousReviewId).length===1&&
      evidence.filter(line=>line?.id===id&&line.version===version&&line.stage==='withdrawn'&&
        day(line.pickupDueOn)&&line.pickupDueOn>=submission.start&&line.pickupDueOn<=submission.through&&
        (line.latest===null?null:line.latest?.id)===previousReviewId).length===1);
  }catch{return false;}
}
async function request<T>(tenantId:string,tail:string,input?:object):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before opening its pickup work list.');
  const response=await fetch(path+tail,{method:input?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:input?JSON.stringify(input):undefined});
  const result=await response.json();
  if(getActiveTenantId()!==tenantId)throw new Error('Shop changed; reopen the pickup work list.');
  if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'Could not prove the pickup work list.');
  return result as T;
}
function CaseEvidence({item}:{item:Case}){
  return <>
    <p>{item.sku??'No tag'} · {item.title} · Awaiting handoff · Version {item.version}</p>
    <p>Pickup deadline {item.pickupDueOn??'Unverified'} UTC · Recorded notice {item.noticeOn??'Unverified'} UTC</p>
    {item.terms?<p>Frozen terms: intake {item.terms.intakeOn} UTC · Expiry {item.terms.expiresOn} UTC ·
      Minimum pickup notice {item.terms.minimumNoticeDays} days · Terms {item.terms.id}</p>:
      <p>No verified frozen terms are attached to this case. Do not infer a handoff policy.</p>}
    {item.caseState==='incomplete_notice_evidence'&&<p>Original notice evidence needs review.</p>}
    {item.latest?<p>Latest internal review: {item.latest.outcome?labels[item.latest.outcome]:'Incomplete outcome evidence'} ·
      Next check {item.latest.nextCheckOn??'Unverified'} UTC. No handoff is recorded.</p>:
      <p>No internal follow-up was previously recorded.</p>}
  </>;
}
export default function ConsignmentPickupWindow({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
  const [data,setData]=useState<Snapshot>(),[selected,setSelected]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const [attested,setAttested]=useState(false);
  const [pending,setPending]=useState<PendingReview>();
  const [tag,setTag]=useState(''),[evidence,setEvidence]=useState<'all'|'needs-evidence'>('all');
  const inFlight=useRef(false),tagInput=useRef<HTMLInputElement>(null);
  const exactTag=tag.trim().toUpperCase();
  const visible=(data?.cases??[]).filter(item=>
    (!exactTag||item.sku?.trim().toUpperCase()===exactTag)&&
    (evidence==='all'||item.caseState!=='awaiting_handoff'||!item.terms||!item.noticeOn));
  const selectedIds=new Set(selected),visibleIds=new Set(visible.map(item=>item.id));
  const hidden=(data?.cases??[]).filter(item=>selectedIds.has(item.id)&&!visibleIds.has(item.id));
  const hiddenCount=hidden.length;
  function clearFilters(){setTag('');setEvidence('all');}
  async function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setStatus('');setError('');setData(undefined);setSelected([]);setAttested(false);setPending(undefined);clearFilters();
    try{
      const form=new FormData(event.currentTarget),through=String(form.get('through')??''),start=dayAfter(1);
      const result=await request<Snapshot>(tenantId,'?'+new URLSearchParams({through}));
      if(!matchesWindow(result,start,through))throw new Error('Could not verify the requested UTC pickup window. Load the date range again.');
      setData(result);
    }catch(err){setError(err instanceof Error?err.message:'Could not open the work list.');}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function seal(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!data||!canEdit||!attested||inFlight.current)return;
    const form=event.currentTarget,details=new FormData(form);
    const submission:Submission={
      ...data.window,cases:data.cases.filter(item=>selected.includes(item.id)).map(item=>[item.id,item.version,item.latest?.id??null]),
      reference:String(details.get('reference')??'').trim().toUpperCase(),reason:String(details.get('reason')??'').trim(),
      reviewed:details.get('reviewed')==='on',
    };
    if(!submission.reviewed||!submission.cases.length||submission.cases.length>8||
      new Set(submission.cases.map(([id])=>id)).size!==submission.cases.length)return;
    inFlight.current=true;setBusy(true);setError('');setStatus('');
    try{
      const receipt=await request<Receipt>(tenantId,'',submission);
      if(!matchesReview(receipt,submission))throw new Error('Could not verify the receipt for these exact cases.');
      setData({...data,recentReceipts:[receipt,...data.recentReceipts.filter(row=>row.id!==receipt.id)].slice(0,10)});
      setSelected([]);setAttested(false);form.reset();setStatus('Work-list review recorded. No handoff, notice, stock or ownership changed.');
    }catch(err){
      setData(undefined);setSelected([]);setAttested(false);
      if(getActiveTenantId()===tenantId)setPending({tenantId,submission});
      setError((err instanceof Error?err.message:'Could not confirm review.')+' Check the original review before trying again.');
    }finally{inFlight.current=false;setBusy(false);}
  }
  async function checkOriginal(){
    if(!pending||pending.tenantId!==tenantId||getActiveTenantId()!==tenantId||inFlight.current)return;
    const original=pending.submission;
    inFlight.current=true;setBusy(true);setStatus('');setError('');
    try{
      const latest=await request<Snapshot>(tenantId,'?'+new URLSearchParams({through:original.through}));
      if(!matchesWindow(latest,original.start,original.through))throw new Error();
      const matches=latest.recentReceipts.filter(receipt=>receipt?.reference===original.reference);
      if(matches.length!==1||!matchesReview(matches[0],original))throw new Error();
      setData(latest);setPending(undefined);clearFilters();
      setStatus('Original pickup review found. Nothing was resubmitted.');
    }catch{
      setError('The original review is still unconfirmed. No review was submitted by this check.');
    }finally{inFlight.current=false;setBusy(false);}
  }
  return <details style={panel}>
    <summary>Pre-deadline pickup work list</summary>
    <p>Outstanding pickups from tomorrow through a chosen UTC date. This records internal review only. No deadline authorizes a transfer.</p>
    <form aria-label="Open pre-deadline work list" onSubmit={open} style={panel}>
      <label>Work list through (UTC) <input type="date" name="through" min={dayAfter(1)} max={dayAfter(30)} defaultValue={dayAfter(7)} disabled={busy} required/></label>
      <button style={buttonStyles.secondary} disabled={busy}>Load dated pickup work list</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {status&&<p role="status">{status}</p>}
    {pending?.tenantId===tenantId&&getActiveTenantId()===tenantId&&<button type="button" style={buttonStyles.secondary} disabled={busy}
      onClick={()=>void checkOriginal()}>Check original pickup review</button>}
    {data&&<>
      <p>{data.window.start} through {data.window.through} UTC · {data.cases.length} outstanding pickup(s)</p>
      {!data.cases.length?<p>No outstanding pickups in this boundary.</p>:
      <form aria-label="Seal pickup work-list review" onSubmit={seal} style={panel}>
        <p>Select up to eight cases, including any unresolved evidence you reviewed. This does not approve a handoff.</p>
        <label style={{display:'grid',gap:space.xs}}>Filter by exact pickup tag
          <input ref={tagInput} type="search" value={tag} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false}
            style={{minHeight:44,minWidth:0}} disabled={busy} onChange={event=>setTag(event.target.value)}
            onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}}/>
        </label>
        <label style={{display:'grid',gap:space.xs}}>Pickup evidence
          <select value={evidence} style={{minHeight:44,minWidth:0}} disabled={busy}
            onChange={event=>setEvidence(event.target.value==='needs-evidence'?'needs-evidence':'all')}>
            <option value="all">All loaded pickups</option>
            <option value="needs-evidence">Missing notice or frozen terms</option>
          </select>
        </label>
        {(tag||evidence!=='all')&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
          disabled={busy} onClick={()=>{clearFilters();tagInput.current?.focus();}}>Clear pickup filters</button>}
        {visible.length===0&&<p role="status">No loaded pickups match these filters.</p>}
        <p role="status">{selected.length} {selected.length===1?'case':'cases'} selected{hiddenCount>0?' · '+hiddenCount+' hidden by filters':''}</p>
        {hiddenCount>0&&<section aria-label="Selected pickups hidden by filters" style={panel}>
          <p>These pickups are still included. Remove a case here or clear the filters to see its evidence again.</p>
          {hidden.map(item=><button key={item.id} type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}}
            disabled={busy||!canEdit} onClick={()=>{
              setSelected(rows=>rows.filter(id=>id!==item.id));setAttested(false);tagInput.current?.focus();
            }}>Remove {item.sku??item.title} from review</button>)}
        </section>}
        {visible.map(item=><article key={item.id} style={panel}>
          <label><input type="checkbox" checked={selectedIds.has(item.id)} disabled={busy||!canEdit||selected.length>=8&&!selectedIds.has(item.id)}
            onChange={e=>{const yes=e.target.checked;setAttested(false);setSelected(rows=>yes?[...rows,item.id]:rows.filter(id=>id!==item.id));}}/>
            Review {item.sku??item.title}
          </label>
          <CaseEvidence item={item}/>
        </article>)}
        <label>Work-list evidence reference <input name="reference" minLength={3} maxLength={80} disabled={busy||!canEdit} required/></label>
        <label>What remains unresolved? <textarea name="reason" minLength={8} maxLength={240} disabled={busy||!canEdit} required/></label>
        <label><input name="reviewed" type="checkbox" checked={attested} disabled={busy||!canEdit||!selected.length}
          onChange={e=>setAttested(e.target.checked)} required/> I reviewed these exact outstanding cases and their original evidence.</label>
        <p>Changing the selected cases clears your confirmation. Filtering the list does not change your selection.</p>
        <button style={buttonStyles.primary} disabled={!selected.length||!attested||busy||!canEdit}>Seal dated work-list review</button>
      </form>}
      <section aria-label="Reviewed pickup work lists">
        <h3>Recent sealed reviews</h3>
        {data.recentReceipts.map(receipt=>{
          const evidence=reviewedRows(receipt.snapshot,receipt.start,receipt.through);
          return <details key={receipt.id} style={panel}>
            <summary>{receipt.reference} · {receipt.caseCount} reviewed · {receipt.start} through {receipt.through} UTC</summary>
            <p>{receipt.reason} · Reviewed {receipt.reviewedOn} UTC · Review {receipt.id}</p>
            {evidence.length>0&&evidence.length===receipt.caseCount?
              evidence.map(item=><article key={item.id}><CaseEvidence item={item}/></article>):
              <p>Saved pickup evidence could not be verified. Use the original custody records.</p>}
          </details>;
        })}
      </section>
    </>}
  </details>;
}
