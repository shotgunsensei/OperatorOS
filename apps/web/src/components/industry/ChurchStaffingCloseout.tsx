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
type Summary={serviceId:string;serviceVersion:number;title:string;date:string;time:string;closedAt:string;archiveId:string;
  rows:Array<{roleId:string;roleVersion:number;role:string;state:keyof typeof states;arrivalId:string|null}>;orphanedReceiptCount:number};
type Preview={summary:Summary;digest:string};
type Sealed={id:string;summary:Summary;digest:string;sealedAt:string};
type Handoff={id:string;roleId:string;roleVersion:number;ownerUserId:string;due:string;status:'assigned'|'acknowledged'|'completed';version:number};
const base='/api/modules/church-ops/industry-operations/staffing-closeout';
export default function ChurchStaffingCloseout({tenantId,service,disabled}:{tenantId:string;service:IndustryRecord;disabled:boolean}){
  const [review,setReview]=useState<Preview|null>(null),[sealed,setSealed]=useState<Sealed|null>(null);
  const [check,setCheck]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [handoffs,setHandoffs]=useState<Handoff[]>([]);
  const [draft,setDraft]=useState<Summary['rows'][number]|null>(null);
  const [verified,setVerified]=useState(false),[message,setMessage]=useState('');
  const inFlight=useRef(false);
  async function request<T>(suffix:string,payload?:unknown){
    if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before reviewing.');
    const response=await fetch(base+'/'+service.id+suffix,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenantId,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Check the service again.');
    const body=await response.json();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not verify the closeout.');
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
    setReview(null);setSealed(null);setCheck(false);setDraft(null);setVerified(false);setMessage('');setHandoffs([]);
    const body=await request<{review?:Preview;receipt?:Sealed;followups?:Handoff[]}>('?serviceVersion='+service.version);
    if(body.receipt){validate(body.receipt.summary);setSealed(body.receipt);setHandoffs(body.followups??[]);}
    else if(body.review){validate(body.review.summary);setReview(body.review);}
  }
  async function commit(){
    if(!review||!check)return;
    const {receipt}=await request<{receipt:Sealed}>('/seal',{serviceVersion:service.version,digest:review.digest,confirmed:true});
    validate(receipt.summary);setSealed(receipt);setReview(null);setCheck(false);
  }
  function assign(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!sealed||!draft||!verified)return;
    const fields=new FormData(e.currentTarget),line=draft;
    const ownerUserId=String(fields.get('owner')).trim(),due=String(fields.get('due'));
    void run(async()=>{
      setMessage('');
      const {followup}=await request<{followup:Handoff}>('/follow-up',{
        closeoutId:sealed.id,closeoutDigest:sealed.digest,roleId:line.roleId,roleVersion:line.roleVersion,
        ownerUserId,due,adultStaffVerified:true,confirmed:true,
      });
      if(!followup?.id||followup.roleId!==line.roleId||followup.roleVersion!==line.roleVersion||
        followup.ownerUserId!==ownerUserId||followup.due!==due){
        setSealed(null);setHandoffs([]);setDraft(null);setVerified(false);
        throw new Error('Could not confirm the reviewed role, owner and due date. Load staff closeout evidence again before assigning.');
      }
      setHandoffs(existing=>[...existing.filter(row=>row.id!==followup.id),followup]);
      setMessage('Private staffing follow-up recorded · '+followup.id);
      setDraft(null);setVerified(false);
    });
  }
  const asked=sealed?.summary??review?.summary;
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
      {asked.rows.length===0?<p>No roles were recorded for this service.</p>:<ul>{asked.rows.map(row=>{
        const handoff=handoffs.find(item=>item.roleId===row.roleId&&item.roleVersion===row.roleVersion);
        return <li key={row.roleId} style={{overflowWrap:'anywhere'}}>{row.role} · Role v{row.roleVersion} · {states[row.state]}
          {row.arrivalId?' · Receipt '+row.arrivalId:''}
          {sealed&&row.state!=='matched-arrival'&&(handoff?<p>Private follow-up {handoff.status} · Due {handoff.due} · Task v{handoff.version}
            {' · Owner account '+handoff.ownerUserId+' · Receipt '+handoff.id}</p>:
            <p><button type="button" disabled={disabled||busy||!!draft} onClick={()=>{setDraft(row);setVerified(false);}}>
              Review follow-up for {row.role}</button></p>)}
        </li>;
      })}</ul>}
      {draft&&sealed&&<form aria-label="Assign archived staffing follow-up" onSubmit={assign}>
        <p>{draft.role} · {states[draft.state]} · Sealed receipt {sealed.id}. This is a private operational task, not a no-show decision or a message.</p>
        <label>Verified adult staff owner account ID <input name="owner" required minLength={36} maxLength={36}/></label>
        <label>Recorded follow-up date <input name="due" type="date" min={asked.date} required/></label>
        <label><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/> I verified this is the exact adult staff account and reviewed the archived gap.</label>
        <button type="submit" disabled={disabled||busy||!verified}>Assign private staffing follow-up</button>
        <button type="button" disabled={busy} onClick={()=>{setDraft(null);setVerified(false);}}>Do not assign</button>
      </form>}
      {review&&<>
        <label><input type="checkbox" checked={check} onChange={e=>setCheck(e.target.checked)}/> I reviewed this exact staffing and arrival evidence.</label>
        <button type="button" disabled={disabled||busy||!check} onClick={()=>void run(commit)}>Seal staffing closeout</button>
      </>}
    </section>}
  </details>;
}
