'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';

type Receipt={id:string;action:'plan'|'reviewed';recordedAt:string;reviewOn?:string;planId?:string};
type Followup={state:'unplanned'|'planned'|'reviewed';editionId:string;endsOn:string;today:string;editionSha256:string;sourceSha256:string;
  canPlan:boolean;canComplete:boolean;plan:Receipt|null;review:Receipt|null;checkedAfterEnd:boolean};
const day=/^\d{4}-\d{2}-\d{2}$/;
const box={display:'grid',gap:space.sm,maxWidth:'34rem'};
export function EquipmentExpiryFollowup({tenantId,projectId,editionId,editionSha256,sourceSha256,endsOn,canWrite,onConfirmed}:{
  tenantId:string;projectId:string;editionId:string;editionSha256:string;sourceSha256:string;endsOn:string;canWrite:boolean;onConfirmed?:(action:'plan'|'reviewed')=>void;
}){
  const [value,setValue]=useState<Followup>(),[historical,setHistorical]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const running=useRef<AbortController>(),pending=useRef<{key:string;id:string}>();
  useEffect(()=>()=>running.current?.abort(),[]);
  const url='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/equipment-warranty-register/'+encodeURIComponent(editionId)+'/expiry-followup';
  async function request<T>(signal:AbortSignal,body?:Record<string,string>){
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    const res=await fetch(url,{method:body?'POST':'GET',cache:'no-store',credentials:'include',signal,
      headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const result=await res.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    if(!res.ok)throw new Error(typeof result.error==='string'?result.error:'Could not confirm the exact follow-up.');
    return result as T;
  }
  const same=(result:Followup)=>result.editionId===editionId&&result.editionSha256===editionSha256&&
    result.sourceSha256===sourceSha256&&result.endsOn===endsOn&&day.test(result.today);
  async function read(signal:AbortSignal){
    const result=await request<Followup|{state:'historical'}>(signal);
    if(signal.aborted)return;
    if(result.state==='historical'){setHistorical(true);setValue(undefined);return;}
    if(!same(result))throw new Error('This response did not match the selected equipment edition. Reload the asset date.');
    setValue(result);
    return result;
  }
  async function operate(action:(signal:AbortSignal)=>Promise<unknown>){
    if(running.current)return;
    const ctrl=new AbortController();running.current=ctrl;
    setBusy(true);setError('');setNotice('');setHistorical(false);
    try{await action(ctrl.signal);}
    catch(e){if(!ctrl.signal.aborted){setValue(undefined);setError(e instanceof Error?e.message:'Could not confirm this follow-up.');}}
    finally{if(running.current===ctrl){running.current=undefined;if(!ctrl.signal.aborted)setBusy(false);}}
  }
  function submit(e:FormEvent<HTMLFormElement>,action:'plan'|'reviewed'){
    e.preventDefault();
    if(!value||!same(value)||!canWrite||busy)return;
    const fields=new FormData(e.currentTarget);
    const reviewOn=String(fields.get('reviewOn')??'');
    if(action==='plan'&&(!value.canPlan||!day.test(reviewOn)||reviewOn<value.today||reviewOn>endsOn))return;
    const planId=value.plan?.id;
    if(action==='reviewed'&&(!value.canComplete||!planId||!fields.has('reviewed')))return;
    const binding={expectedEditionSha256:editionSha256,expectedEndsOn:endsOn,expectedSourceSha256:sourceSha256};
    const data=action==='plan'?{...binding,reviewOn}:{...binding,planId:planId!};
    const key=JSON.stringify([editionId,action,data]);
    if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    const requestId=pending.current.id;
    void operate(async signal=>{
      const result=await request<{receipt:Receipt}>(signal,{...data,action,requestId} as Record<string,string>);
      if(result.receipt?.action!==action||!result.receipt.id)throw new Error('The requested receipt could not be confirmed.');
      const latest=await read(signal);
      if(signal.aborted)return;
      if(!latest||(action==='plan'?latest.plan:latest.review)?.id!==result.receipt.id)
        throw new Error('The saved result did not match the current asset edition. Reload before taking another action.');
      pending.current=undefined;
      setNotice(action==='plan'?'Internal date check planned. Nothing was sent.':'Written dates checked and recorded. No coverage decision was made.');
      onConfirmed?.(action);
    });
  }
  return <section aria-label="Internal warranty date follow-up" style={box}>
    <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void operate(async signal=>{
      setValue(undefined);await read(signal);
    })}>{value?'Reload date check follow-up':'Open internal date check'}</button>
    {busy&&<p>Checking the exact asset edition…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {historical&&<p role="status">This asset edition or turnover source was superseded. Reopen the current equipment record.</p>}
    {value&&<div style={box}>
      <p>This in-app follow-up checks written dates only. It does not determine coverage or send a reminder.</p>
      {value.plan&&<p>Internal check planned for {value.plan.reviewOn} UTC.</p>}
      {value.review&&<p>Written dates checked {value.review.recordedAt.slice(0,10)} UTC{value.checkedAfterEnd?' (after the stated end date)':''}.</p>}
      {canWrite&&value.canPlan&&<form onSubmit={e=>submit(e,'plan')} style={box}>
        <label>Check dates by <input name="reviewOn" type="date" required min={value.today} max={endsOn}/></label>
        <button style={buttonStyles.secondary} disabled={busy}>Take responsibility for checking dates</button>
      </form>}
      {canWrite&&value.canComplete&&<form onSubmit={e=>submit(e,'reviewed')} style={box}>
        <label><input type="checkbox" name="reviewed" required/> I checked the exact written dates. This is not a coverage decision.</label>
        <button style={buttonStyles.secondary} disabled={busy}>Record that I checked the dates</button>
      </form>}
    </div>}
  </section>;
}
