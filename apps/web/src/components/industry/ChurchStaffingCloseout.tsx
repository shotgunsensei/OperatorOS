'use client';

import { useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const states={
  open:'Open role',
  'not-confirmed':'Assigned, not confirmed',
  'matched-arrival':'Verified arrival receipt',
  'no-arrival-record':'Confirmed, no arrival recorded',
  'unmatched-arrival':'Earlier or unmatched arrival evidence',
} as const;
type Summary={serviceId:string;serviceVersion:number;title:string;date:string;time:string;closedAt:string;archiveId:string;sourceDigest?:string;
  rows:Array<{roleId:string;roleVersion:number;role:string;state:keyof typeof states;arrivalId:string|null}>;orphanedReceiptCount:number};
type StaffingFilter='all'|'gaps'|keyof typeof states;
const followupFilters={all:'All follow-up states',unassigned:'Needs assignment',assigned:'Waiting for acknowledgment',
  acknowledged:'Acknowledged, not completed',completed:'Completed',unverified:'Assignment evidence unverified'} as const;
type FollowupFilter=keyof typeof followupFilters;
type Preview={summary:Summary;digest:string};
type Sealed={id:string;summary:Summary;digest:string;sealedAt:string};
type OwnerChoice={linkId:string;linkVersion:number;rosterVersion:number};
type OwnerOption=OwnerChoice&{name:string;team:string};
type Handoff={ownerChoice?:OwnerChoice;id:string;roleId:string;roleVersion:number;ownerUserId:string;due:string;status:'assigned'|'acknowledged'|'completed';version:number};
const sameChoice=(a:OwnerChoice|undefined,b:OwnerChoice)=>a?.linkId===b.linkId&&a.linkVersion===b.linkVersion&&a.rosterVersion===b.rosterVersion;
const ownerPin=({linkId,linkVersion,rosterVersion}:OwnerOption):OwnerChoice=>({linkId,linkVersion,rosterVersion});
const identified=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=128;
function sameStaffingEvidence(current:Summary|undefined,original:Summary){
  return !!current&&current.serviceId===original.serviceId&&current.serviceVersion===original.serviceVersion&&
    current.archiveId===original.archiveId&&current.sourceDigest===original.sourceDigest&&current.title===original.title&&
    current.date===original.date&&current.time===original.time&&current.closedAt===original.closedAt&&
    current.orphanedReceiptCount===original.orphanedReceiptCount&&Array.isArray(current.rows)&&Array.isArray(original.rows)&&
    current.rows.length===original.rows.length&&current.rows.every((row,i)=>{
      const before=original.rows[i];
      return !!row&&!!before&&row.roleId===before.roleId&&row.roleVersion===before.roleVersion&&row.role===before.role&&
        row.state===before.state&&row.arrivalId===before.arrivalId;
    });
}
function sameCloseout(current:Sealed|undefined,original:Sealed){
  return current?.id===original.id&&current.digest===original.digest&&current.sealedAt===original.sealedAt&&
    sameStaffingEvidence(current.summary,original.summary);
}
function matchesAssignment(value:Handoff|undefined,line:Summary['rows'][number],due:string,choice:OwnerChoice|null,ownerUserId:string){
  return identified(value?.id)&&!!value&&value.roleId===line.roleId&&value.roleVersion===line.roleVersion&&
    identified(value.ownerUserId)&&value.status==='assigned'&&value.version===1&&value.due===due&&
    (choice?sameChoice(value.ownerChoice,choice):value.ownerUserId===ownerUserId&&!value.ownerChoice);
}

const base='/api/modules/church-ops/industry-operations/staffing-closeout';
class CloseoutResponseError extends Error{
  constructor(readonly status:number,message:string){super(message);}
}
export default function ChurchStaffingCloseout({tenantId,service,disabled}:{tenantId:string;service:IndustryRecord;disabled:boolean}){
  const [review,setReview]=useState<Preview|null>(null),[sealed,setSealed]=useState<Sealed|null>(null);
  const [filter,setFilter]=useState<StaffingFilter>('all');
  const [followupFilter,setFollowupFilter]=useState<FollowupFilter>('all');
  const [check,setCheck]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [handoffs,setHandoffs]=useState<Handoff[]>([]);
  const [draft,setDraft]=useState<Summary['rows'][number]|null>(null);
  const [verified,setVerified]=useState(false),[message,setMessage]=useState('');
  const [options,setOptions]=useState<OwnerOption[]|null>(null),[linkedOwner,setLinkedOwner]=useState('');
  const selected=options?.find(row=>row.linkId===linkedOwner);
  const inFlight=useRef(false);
  function clearOwnerLookup(){setOptions(null);setLinkedOwner('');setVerified(false);}
  async function request<T>(suffix:string,payload?:unknown){
    if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before reviewing.');
    const response=await fetch(base+'/'+service.id+suffix,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenantId,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
    const body=await response.json().catch(error=>{if(response.ok)throw error;return null;});
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Check the service again.');
    if(!response.ok)throw new CloseoutResponseError(response.status,typeof body?.error==='string'?body.error:'Could not verify the closeout.');
    return body as T;
  }
  async function run(action:()=>Promise<void>){
    if(disabled||inFlight.current)return;
    inFlight.current=true;setBusy(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify the closeout.');}
    finally{inFlight.current=false;setBusy(false);}
  }
  function validate(summary:Summary){
    if(summary.serviceId!==service.id||summary.serviceVersion!==service.version)throw new Error('The result does not match this service version.');
  }
  async function load(){
    setReview(null);setSealed(null);setCheck(false);setFilter('all');setFollowupFilter('all');setDraft(null);clearOwnerLookup();setMessage('');setHandoffs([]);
    const body=await request<{review?:Preview;receipt?:Sealed;followups?:Handoff[]}>('?serviceVersion='+service.version);
    if(body.receipt){
      validate(body.receipt.summary);
      if(body.followups!==undefined&&(!Array.isArray(body.followups)||body.followups.length>250))
        throw new Error('Could not verify private follow-up history. Reload before assigning.');
      setSealed(body.receipt);setHandoffs(body.followups??[]);
    }
    else if(body.review){validate(body.review.summary);setReview(body.review);}
  }
  async function commit(){
    if(!review||!check||filter!=='all')return;
    const basis=review;
    setReview(null);setCheck(false);
    function confirm(receipt:Sealed|undefined){
      if(!identified(receipt?.id)||!receipt||!sameStaffingEvidence(receipt.summary,basis.summary)||
        !/^[a-f0-9]{64}$/.test(receipt.digest)||!Number.isFinite(Date.parse(receipt.sealedAt)))
        throw new Error('The result does not match the reviewed staffing evidence.');
      validate(receipt.summary);
      setSealed(receipt);
    }
    try{
      const result=await request<{receipt:Sealed}>('/seal',{serviceVersion:service.version,digest:basis.digest,confirmed:true});
      confirm(result.receipt);
    }catch(error){
      if(error instanceof CloseoutResponseError&&error.status>=400&&error.status<500&&error.status!==408)throw error;
      try{
        const params=new URLSearchParams({serviceVersion:String(service.version),digest:basis.digest});
        const result=await request<{receipt?:Sealed;reviewDigest?:string;followups?:Handoff[]}>('/seal-receipt?'+params);
        if(result.reviewDigest!==basis.digest||
          (result.followups!==undefined&&(!Array.isArray(result.followups)||result.followups.length>250)))
          throw new Error('Different review evidence.');
        confirm(result.receipt);
        setHandoffs(result.followups??[]);
      }catch{
        throw new Error('Could not confirm whether your closeout was sealed. Load staff closeout evidence before trying again.');
      }
    }
  }
  function scope(receipt:Sealed,line:Summary['rows'][number]){
    return {closeoutId:receipt.id,closeoutDigest:receipt.digest,roleId:line.roleId,roleVersion:line.roleVersion};
  }
  function lookupOwners(){
    if(!sealed||!draft)return;
    const basis=scope(sealed,draft);
    void run(async()=>{
      setLinkedOwner('');setVerified(false);setOptions([]);
      const params=new URLSearchParams({...basis,roleVersion:String(basis.roleVersion)});
      const result=await request<typeof basis&{candidates:OwnerOption[]}>('/follow-up-owners?'+params);
      if(result.closeoutId!==basis.closeoutId||result.closeoutDigest!==basis.closeoutDigest||
        result.roleId!==basis.roleId||result.roleVersion!==basis.roleVersion||!Array.isArray(result.candidates)||
        result.candidates.length>250||new Set(result.candidates.map(row=>row?.linkId)).size!==result.candidates.length||
        !result.candidates.every(row=>typeof row?.name==='string'&&typeof row.team==='string'&&typeof row.linkId==='string'&&
          Number.isSafeInteger(row.linkVersion)&&row.linkVersion>0&&Number.isSafeInteger(row.rosterVersion)&&row.rosterVersion>0)){
        throw new Error('Could not verify owner choices for this staffing gap. Refresh before selecting.');
      }
      setOptions(result.candidates);
    });
  }
  function assign(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!sealed||!draft||!verified||(options!==null&&!selected))return;
    const fields=new FormData(e.currentTarget),line=draft,basis=scope(sealed,line);
    const ownerUserId=String(fields.get('owner')??'').trim(),due=String(fields.get('due'));
    const choice=selected?ownerPin(selected):null;
    if(!choice&&!ownerUserId)return;
    const original=sealed;
    void run(async()=>{
      setMessage('');setVerified(false);
      const clearUnverified=()=>{setSealed(null);setHandoffs([]);setDraft(null);clearOwnerLookup();};
      function accept(followup:Handoff,recovered:boolean){
        setHandoffs(existing=>[...existing.filter(row=>row.id!==followup.id),followup]);
        setMessage((recovered?'Verified the retained private staffing follow-up · ':'Private staffing follow-up recorded · ')+followup.id);
        setDraft(null);clearOwnerLookup();
      }
      let direct:{followup?:Handoff};
      try{
        direct=await request<{followup?:Handoff}>('/follow-up',{
          ...basis,...(choice?{ownerChoice:choice}:{ownerUserId}),due,adultStaffVerified:true,confirmed:true,
        });
      }catch(error){
        if(error instanceof CloseoutResponseError&&error.status>=400&&error.status<500&&error.status!==408){
          if([401,403,404,409].includes(error.status))clearUnverified();
          throw error;
        }
        try{
          const fresh=await request<{receipt?:Sealed;followups?:Handoff[]}>('?serviceVersion='+original.summary.serviceVersion);
          if(!sameCloseout(fresh.receipt,original)||!Array.isArray(fresh.followups)||fresh.followups.length>250)
            throw new Error('Different closeout proof.');
          const matches=fresh.followups.filter(task=>task?.roleId===line.roleId);
          if(matches.length!==1||!matchesAssignment(matches[0],line,due,choice,ownerUserId))
            throw new Error('Different staffing assignment.');
          accept(matches[0],true);
          return;
        }catch{
          clearUnverified();
          throw new Error('Could not verify this exact retained staffing follow-up. Load staff closeout evidence again; no assignment was retried.');
        }
      }
      const followup=direct?.followup;
      if(!followup||!matchesAssignment(followup,line,due,choice,ownerUserId)){
        clearUnverified();
        throw new Error('Could not confirm the reviewed role, owner and due date. Load staff closeout evidence again before assigning.');
      }
      accept(followup,false);
    });
  }
  const asked=sealed?.summary??review?.summary;
  const evidence=asked?.rows.map(row=>{
    const matches=sealed&&row.state!=='matched-arrival'?handoffs.filter(item=>item?.roleId===row.roleId&&item.roleVersion===row.roleVersion):[];
    const match=matches.length===1?matches[0]:null;
    const handoff=match&&identified(match.id)&&identified(match.ownerUserId)&&Number.isSafeInteger(match.version)&&match.version>0&&
      /^\d{4}-\d{2}-\d{2}$/.test(match.due)&&['assigned','acknowledged','completed'].includes(match.status)?match:null;
    const state=handoff?.status??(matches.length?'unverified':'unassigned');
    return {row,handoff,state};
  })??[];
  const shown=evidence.filter(({row,state})=>
    (filter==='all'||(filter==='gaps'?row.state!=='matched-arrival':row.state===filter))&&
    (followupFilter==='all'||(row.state!=='matched-arrival'&&state===followupFilter)));
  return <details>
    <summary>Close out adult volunteer staffing</summary>
    <p>Compare the roles at service closure with exact recorded arrivals. No arrival record is not a no-show. Nothing changes assigned coverage or any prior arrival receipt.</p>
    <button type="button" disabled={disabled||busy} onClick={()=>void run(load)}>Load staff closeout evidence</button>
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {sealed&&<p role="status">Staffing closeout sealed · Receipt {sealed.id}</p>}
    {asked&&<section aria-label="Exact adult service staffing evidence">
      <h4>{asked.title} · {asked.date} {asked.time} · Service v{asked.serviceVersion}</h4>
      <p style={{overflowWrap:'anywhere'}}>Original service archive {asked.archiveId}</p>
      <p>{asked.rows.filter(row=>row.state==='matched-arrival').length} exact arrivals across {asked.rows.length} recorded roles.
        {asked.orphanedReceiptCount>0?' '+asked.orphanedReceiptCount+' earlier arrival receipts have no matching retained role.':''}</p>
      {!!asked.rows.length&&<label style={{display:'grid',gap:4,maxWidth:320}}>Filter staffing evidence
        <select value={filter} disabled={disabled||busy||!!draft} style={{minHeight:44,maxWidth:'100%'}}
          onChange={event=>{setFilter(event.currentTarget.value as StaffingFilter);setCheck(false);}}>
          <option value="all">All recorded roles</option>
          <option value="gaps">Roles without an exact arrival receipt</option>
          {Object.entries(states).map(([state,label])=><option key={state} value={state}>{label}</option>)}
        </select>
      </label>}
      {sealed&&!!asked.rows.length&&<label style={{display:'grid',gap:4,maxWidth:320}}>Filter private follow-up progress
        <select value={followupFilter} disabled={disabled||busy||!!draft} style={{minHeight:44,maxWidth:'100%'}}
          onChange={event=>setFollowupFilter(event.currentTarget.value as FollowupFilter)}>
          {Object.entries(followupFilters).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
      {(filter!=='all'||followupFilter!=='all')&&<p>Showing {shown.length} of {asked.rows.length} recorded roles.</p>}
      {asked.rows.length===0?<p>No roles were recorded for this service.</p>:
        !shown.length?<p>No recorded roles match this filter.</p>:<ul>{shown.map(({row,handoff,state})=>{
        return <li key={row.roleId} style={{overflowWrap:'anywhere'}}>{row.role} · Role v{row.roleVersion} · {states[row.state]}
          {row.arrivalId?' · Receipt '+row.arrivalId:''}
          {sealed&&row.state!=='matched-arrival'&&(handoff?<p>Private follow-up {handoff.status} · Due {handoff.due} · Task v{handoff.version}
            {' · Owner account '+handoff.ownerUserId+' · Receipt '+handoff.id}</p>:
            state==='unverified'?<p>Assignment evidence is unverified. Reload before assigning this role.</p>:
            <p><button type="button" disabled={disabled||busy||!!draft} onClick={()=>{setDraft(row);clearOwnerLookup();}}>
              Review follow-up for {row.role}</button></p>)}
        </li>;
      })}</ul>}
      {draft&&sealed&&<form aria-label="Assign archived staffing follow-up" onSubmit={assign}>
        <p>{draft.role} · {states[draft.state]} · Sealed receipt {sealed.id}. This is a private operational task, not a no-show decision or a message.</p>
        <p>Choose someone from the linked roster or use an exact staff account. A roster link does not verify adult eligibility.</p>
        <button type="button" disabled={disabled||busy} onClick={lookupOwners}>{options===null?'Find linked roster owners':'Refresh linked roster owners'}</button>
        {options!==null&&<button type="button" disabled={disabled||busy} onClick={clearOwnerLookup}>Enter verified account ID instead</button>}
        {options===null?<label>Verified adult staff owner account ID <input name="owner" required minLength={36} maxLength={36}
          disabled={busy||disabled} autoComplete="off" onChange={()=>setVerified(false)}/></label>:
          options.length>0?<label>Linked roster owner <select required value={linkedOwner} disabled={busy||disabled} onChange={event=>{
            setLinkedOwner(event.currentTarget.value);setVerified(false);
          }}>
            <option value="">Choose an exact linked roster owner</option>
            {options.map(row=><option key={row.linkId} value={row.linkId}>{row.name}{row.team?' · '+row.team:''}</option>)}
          </select></label>:!busy&&<p>No unambiguous linked roster owners are available. An exact verified account can still be entered.</p>}
        <label>Recorded follow-up date <input name="due" type="date" min={asked.date} required/></label>
        <label><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/> I verified this is the exact adult staff account and reviewed the archived gap.</label>
        <button type="submit" disabled={disabled||busy||!verified||(options!==null&&!selected)}>Assign private staffing follow-up</button>
        <button type="button" disabled={busy} onClick={()=>{setDraft(null);clearOwnerLookup();}}>Do not assign</button>
      </form>}
      {review&&<>
        {filter!=='all'&&<p>Show all recorded roles before confirming the full closeout.</p>}
        <label><input type="checkbox" checked={check} disabled={filter!=='all'||disabled||busy} onChange={e=>setCheck(e.target.checked)}/> I reviewed this exact staffing and arrival evidence.</label>
        <button type="button" disabled={disabled||busy||!check||filter!=='all'} onClick={()=>void run(commit)}>Seal staffing closeout</button>
      </>}
    </section>}
  </details>;
}
