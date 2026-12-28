'use client';

import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import { ChurchGroupAvailabilityMember } from './ChurchGroupAvailability';
import {ChurchGroupMeetingMember} from './ChurchGroupMeetingIntent';

const base='/api/modules/church-ops/industry-operations/small-group-joins';
type Group={id:string;title:string;version:number};
type Join={id:string;title:string;groupId:string;version:number;status:string};
type Intake={groups:Group[];requests:Join[]};
type LeaveBasis={groupId:string;groupVersion:number;memberId:string;memberVersion:number;approvedRequestId:string;approvedRequestVersion:number};
const releaseBase=base.replace(/small-group-joins$/,'small-groups')+'/self-roster-release';
type Review={id:string;version:number;accountId:string;rosterName:string|null;rosterId:string|null;groupVersion:number;canApprove:boolean};
async function api<T>(tenant:string,path:string,body?:unknown,endpoint=base):Promise<T> {
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
function useAction(){
  const busy=useRef(false);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  async function run(action:()=>Promise<void>){
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  return {run,working,error,message,setMessage,setError};
}

export function ChurchSmallGroupJoinReview({tenantId,groupId,disabled}:{tenantId:string;groupId:string;disabled:boolean}){
  const {run,working,error,message,setMessage}=useAction();
  const [rows,setRows]=useState<Review[]|null>(null);
  const [review,setReview]=useState<{candidate:Review;action:'approve'|'decline'}|null>(null);
  async function refresh(){
    setRows(null);
    const result=await api<{requests:Review[]}>(tenantId,'/'+groupId+'/leader');
    setRows(result.requests);
  }
  return <details>
    <summary>Review adult group join requests</summary>
    <button type="button" disabled={disabled||working||!!review} onClick={()=>void run(refresh)}>Load pending requests</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {rows?.length===0&&<p>No pending join requests.</p>}
    {rows?.map(row=><article key={row.id} aria-label={row.rosterName??'Unlinked member request'}>
      <p>{row.rosterName??'Exact roster link required'} · Account {row.accountId}</p>
      {!row.canApprove&&<p>Approval is unavailable until requests are open and a coordinator has linked an active adult roster entry.</p>}
      <button type="button" disabled={disabled||working||!!review||!row.canApprove} onClick={()=>setReview({candidate:row,action:'approve'})}>Review approval</button>
      <button type="button" disabled={disabled||working||!!review} onClick={()=>setReview({candidate:row,action:'decline'})}>Review decline</button>
    </article>)}
    {review&&<section aria-label="Confirm leader decision">
      <p>{review.action==='approve'?'This adds '+review.candidate.rosterName+' to your roster without granting workspace access.':'This declines the request without notifying the member.'}</p>
      <button type="button" disabled={disabled||working} onClick={()=>void run(async()=>{
        const outcome=await api<{status:string}>(tenantId,'/action',{requestId:review.candidate.id,expectedVersion:review.candidate.version,action:review.action,...(review.action==='approve'?{
          expectedRosterId:review.candidate.rosterId,expectedGroupVersion:review.candidate.groupVersion}: {})});
        setMessage('Request '+outcome.status+'.');setReview(null);await refresh();
      })}>Confirm {review.action}</button>
      <button type="button" disabled={working} onClick={()=>setReview(null)}>Go back</button>
    </section>}
  </details>;
}

export default function ChurchSmallGroupJoin() {
  const {run,working,error,message,setMessage,setError}=useAction();
  const [tenant,setTenant]=useState(''),[view,setView]=useState<Intake|null>(null);
  const [selected,setSelected]=useState<Group|null>(null);
  const [leave,setLeave]=useState<{title:string;basis:LeaveBasis;requestId:string}|null>(null);
  const [adult,setAdult]=useState(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setView(null);setSelected(null);setLeave(null);setAdult(false);setMessage('');
      setError('Organization changed. Load groups again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[setError,setMessage]);
  async function refresh(){
    setView(null);
    const active=getActiveTenantId();
    if(!active)throw new Error('Sign in and select your organization first.');
    const next=await api<Intake>(active,'');
    setTenant(active);setView(next);
  }
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>Request to join an adult small group</h1>
    <p>Only groups accepting requests from signed-in members of your organization are shown. A request does not give you access to the group roster or other members.</p>
    <button type="button" disabled={working||!!selected||!!leave} onClick={()=>void run(refresh)}>Load groups accepting requests</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {view?.groups.length===0&&<p>No groups are currently accepting requests.</p>}
    {view?.groups.map(group=><article key={group.id} aria-label={group.title}>
      <h2>{group.title}</h2>
      <button type="button" disabled={working||!!selected||!!leave||view.requests.some(row=>row.groupId===group.id&&row.status==='pending')}
        onClick={()=>{setAdult(false);setSelected(group);}}>Review request to join</button>
    </article>)}
    {selected&&<form aria-label="Confirm adult join request" onSubmit={e=>{
      e.preventDefault();
      if(!adult)return;
      void run(async()=>{
        const result=await api<{status:string}>(tenant,'/apply',{groupId:selected.id,groupVersion:selected.version,adultAttested:true});
        setMessage('Request '+result.status+'. Check this page for updates.');setSelected(null);setAdult(false);await refresh();
      });
    }}>
      <p>Request to join {selected.title}. The assigned leader will review your account request. No notice will be sent.</p>
      <label><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I confirm I am an adult requesting for myself.</label>
      <button type="submit" disabled={!adult||working}>Submit join request</button>
      <button type="button" disabled={working} onClick={()=>setSelected(null)}>Go back</button>
    </form>}
    {leave&&<section aria-label="Confirm leaving adult group">
      <p>Leave {leave.title}? Your previous approval and attendance stay on record. This ends only your future group membership. No notice is sent.</p>
      <button type="button" disabled={working} onClick={()=>void run(async()=>{
        const result=await api<{receipt:{id:string;memberId:string}}>(tenant,'',{...leave.basis,requestId:leave.requestId,
          confirmed:true,reason:'member-request'},releaseBase);
        if(!result.receipt?.id||result.receipt.memberId!==leave.basis.memberId)throw new Error('Release receipt not verified. Retry the same action.');
        setLeave(null);setMessage('Membership released. Receipt '+result.receipt.id+'.');await refresh();
      })}>Confirm leaving group</button>
      <button type="button" disabled={working} onClick={()=>setLeave(null)}>Keep my membership</button>
    </section>}
    {tenant&&<ChurchGroupMeetingMember key={tenant} tenantId={tenant}/>}
    {view&&<section aria-label="My group requests">
      <h2>My group requests</h2>
      {view.requests.map(row=><article key={row.id} aria-label={row.title+' request'}>
        <p>{row.title} · Request history: {row.status}</p>
        {row.status==='approved'&&<ChurchGroupAvailabilityMember key={tenant+':'+row.id+':'+row.version} tenant={tenant} approvalId={row.id} groupId={row.groupId} disabled={working||!!selected||!!leave}/>}
        {row.status==='approved'&&<button type="button" disabled={working||!!selected||!!leave} onClick={()=>void run(async()=>{
          const result=await api<{basis?:LeaveBasis;receipt?:{id:string}}>(tenant,'/'+row.id,undefined,releaseBase);
          if(result.receipt?.id){setMessage('Membership released. Receipt '+result.receipt.id+'.');return;}
          if(!result.basis||result.basis.approvedRequestId!==row.id||result.basis.approvedRequestVersion!==row.version||result.basis.groupId!==row.groupId)
            throw new Error('Current membership could not be verified.');
          setLeave({title:row.title,basis:result.basis,requestId:crypto.randomUUID()});
        })}>Review leaving {row.title}</button>}
        {row.status==='pending'&&<button type="button" disabled={working||!!selected||!!leave} onClick={()=>void run(async()=>{
          const result=await api<{status:string}>(tenant,'/action',{requestId:row.id,expectedVersion:row.version,action:'withdraw'});
          setMessage('Request '+result.status+'.');await refresh();
        })}>Withdraw my request</button>}
      </article>)}
    </section>}
  </main>;
}
