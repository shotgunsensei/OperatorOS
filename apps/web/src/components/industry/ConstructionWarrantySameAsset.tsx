'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

type Focus={id:string;version:number;reported:string;reviewId:string};
type Review={id:string;decision:'review_together'|'keep_separate';recordedAt:string};
type Candidate=Focus&{coordination:Review|null};
type Desk={current:Focus|null;candidates:Candidate[]};
const layout={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};

export function ConstructionWarrantySameAsset({tenantId,projectId,claimId,claimVersion,reviewId,canWrite}:{
  tenantId:string;projectId:string;claimId:string;claimVersion:number;reviewId:string;canWrite:boolean;
}){
  const [report,setReport]=useState<Desk>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[working,setWorking]=useState(false);
  const request=useRef<AbortController>(),retry=useRef<{key:string;id:string}>();
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty/'+encodeURIComponent(claimId)+'/evidence-review/same-asset';
  useEffect(()=>()=>request.current?.abort(),[]);
  async function ask<T>(signal:AbortSignal,body?:object):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the callback.');
    const response=await fetch(url,{signal,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    const reply=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the callback.');
    if(!response.ok)throw new Error(typeof reply?.error==='string'?reply.error:'The exact callback comparison could not be confirmed.');
    return reply;
  }
  async function readDesk(signal:AbortSignal){
    const data=await ask<Desk>(signal);
    if(data.current?(data.current.id!==claimId||data.current.version!==claimVersion||data.current.reviewId!==reviewId):data.candidates.length>0)
      throw new Error('The callback evidence changed. Reload the main evidence review.');
    return data;
  }
  async function load(signal:AbortSignal){
    const data=await readDesk(signal);
    if(!signal.aborted)setReport(data);
  }
  async function run(action:(signal:AbortSignal)=>Promise<void>){
    if(request.current)return;
    const ctrl=new AbortController();request.current=ctrl;setWorking(true);setReport(undefined);setError('');setNotice('');
    try{await action(ctrl.signal);}
    catch(e){if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'The exact callback comparison could not be confirmed.');}
    finally{if(!ctrl.signal.aborted){request.current=undefined;setWorking(false);}}
  }
  function save(event:FormEvent<HTMLFormElement>,row:Candidate){
    event.preventDefault();
    if(!canWrite||working||!report?.current||row.coordination)return;
    const form=new FormData(event.currentTarget),decision=form.get('decision');
    if((decision!=='review_together'&&decision!=='keep_separate')||!form.has('confirmed'))return;
    const choice={candidateId:row.id,candidateReviewId:row.reviewId,sourceReviewId:report.current.reviewId,decision,confirmed:true};
    const key=JSON.stringify(choice);
    if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
    const command={...choice,requestId:retry.current.id};
    void run(async signal=>{
      const saved=await ask<{receipt:Review}>(signal,command);
      const notVerified='The exact coordination receipt could not be verified. Check current same-asset callbacks again before trying another action.';
      if(!saved.receipt?.id||saved.receipt.decision!==decision)throw new Error(notVerified);
      if(signal.aborted)return;
      const fresh=await readDesk(signal);
      const pair=fresh.candidates.filter(candidate=>candidate.id===row.id&&candidate.version===row.version&&candidate.reviewId===row.reviewId);
      if(pair.length!==1||pair[0]?.coordination?.id!==saved.receipt.id||pair[0]?.coordination?.decision!==decision)
        throw new Error(notVerified);
      if(signal.aborted)return;
      retry.current=undefined;setReport(fresh);setNotice('Internal coordination recorded. Both callbacks and dispatch are unchanged.');
    });
  }
  return <details style={layout}>
    <summary>Compare same-asset callbacks</summary>
    <p>Matches share an exact reviewed equipment edition and turnover entry. They may be separate defects. No duplicate, coverage or dispatch decision is implied.</p>
    <button type="button" disabled={working} style={buttonStyles.secondary} onClick={()=>void run(load)}>Check current same-asset callbacks</button>
    {working&&<p role="status">Checking current paired evidence…</p>}
    {error&&<p role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {report&&!report.candidates.length&&<p>No other open callback with matching current asset evidence was verified.</p>}
    {report?.candidates.map(row=><article key={row.reviewId} style={layout}>
      <h5>Callback {row.id.slice(0,8)} · v{row.version} · Reported {row.reported}</h5>
      {row.coordination?<p>{row.coordination.decision==='review_together'?'Coordinate internal review':'Keep reviews separate'} · Receipt {row.coordination.id}</p>:
        canWrite&&<form onSubmit={e=>save(e,row)} style={layout}>
          <label>Internal coordination <select name="decision" required defaultValue="">
            <option value="">Choose a recorded next step</option><option value="review_together">Coordinate internal review</option>
            <option value="keep_separate">Keep reviews separate</option>
          </select></label>
          <label><input type="checkbox" name="confirmed" required/> I checked the matched source. No callback is merged or closed.</label>
          <button type="submit" disabled={working} style={buttonStyles.secondary}>Record exact callback coordination</button>
        </form>}
    </article>)}
  </details>;
}
