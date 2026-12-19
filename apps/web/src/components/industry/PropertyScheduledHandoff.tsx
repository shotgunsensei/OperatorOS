'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';

import {buildPropertyScheduledHandoff,formatPropertyScheduledHandoff,staleHandoff,type ScheduledHandoffPlan} from './property-scheduled-handoff';

const pageLimit=20;
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};

async function refreshPlan(tenantId:string,date:string,signal:AbortSignal){
  const list:IndustryRecord[]=[];
  const witnessed=new Set<string>();
  let cursor:string|undefined;
  for(let page=0;page<pageLimit;page++){
    if(signal.aborted||getActiveTenantId()!==tenantId)throw new Error(staleHandoff);
    const result=await industryOperationsApi.list('hoa-property-management',tenantId,cursor,signal);
    if(signal.aborted||getActiveTenantId()!==tenantId||result.capabilities?.manager!==true||!Array.isArray(result.records))throw new Error(staleHandoff);
    list.push(...result.records);
    if(result.nextCursor===null)return buildPropertyScheduledHandoff(list,tenantId,date);
    if(typeof result.nextCursor!=='string'||!result.nextCursor||witnessed.has(result.nextCursor))throw new Error(staleHandoff);
    cursor=result.nextCursor;witnessed.add(cursor);
  }
  throw new Error('The current workspace could not be fully checked for this handoff.');
}
function download(plan:ScheduledHandoffPlan){
  const contents=formatPropertyScheduledHandoff(plan);
  const url=URL.createObjectURL(new Blob([contents],{type:'text/plain;charset=utf-8'}));
  try{
    const link=document.createElement('a');
    link.href=url;link.download='maintenance-handoff-'+plan.date+'.txt';link.click();
  }finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
}

export function PropertyScheduledHandoff({tenantId,today,records,disabled}:{tenantId:string;today:string;records:IndustryRecord[];disabled:boolean}){
  const [date,setDate]=useState(today),[plan,setPlan]=useState<ScheduledHandoffPlan>(),[error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const flight=useRef<AbortController>();
  useEffect(()=>()=>flight.current?.abort(),[]);
  function review(event:FormEvent){
    event.preventDefault();
    if(disabled||flight.current)return;
    setError('');setPlan(undefined);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error(staleHandoff);
      setPlan(buildPropertyScheduledHandoff(records,tenantId,date));
    }catch(e){setError(e instanceof Error?e.message:staleHandoff);}
  }
  async function exportDay(){
    if(!plan?.lines.length||flight.current||disabled)return;
    const controller=new AbortController();
    flight.current=controller;setBusy(true);setError('');
    try{
      const fresh=await refreshPlan(tenantId,plan.date,controller.signal);
      if(controller.signal.aborted||getActiveTenantId()!==tenantId||fresh.pin!==plan.pin)throw new Error(staleHandoff);
      download(fresh);
    }catch{
      if(!controller.signal.aborted){setPlan(undefined);setError(staleHandoff);}
    }finally{
      flight.current=undefined;
      if(!controller.signal.aborted)setBusy(false);
    }
  }
  return <section aria-label="Daily maintenance handoff" style={panel}>
    <h3 style={{margin:0}}>Daily maintenance handoff</h3>
    <p style={{margin:0,color:semantic.textMuted}}>Review one work date, then download a fresh-checked internal list with unit, category, priority and deadline. No worker names, notes, or access instructions are exported.</p>
    <form onSubmit={review} style={{display:'grid',gap:space.sm,justifyItems:'start'}}>
      <label>Handoff work date <input type="date" min="2000-01-01" max="2099-12-31" value={date} required disabled={busy||disabled}
        onChange={event=>{setDate(event.currentTarget.value);setPlan(undefined);setError('');}}/></label>
      <button type="submit" style={buttonStyles.secondary} disabled={busy||disabled}>Review scheduled day</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {plan&&<div aria-live="polite">
      <p>{plan.lines.length} scheduled {plan.lines.length===1?'visit':'visits'} on {plan.date}</p>
      {plan.lines.length>0&&<>
        <p>Urgent: {plan.priorities.urgent} · Standard: {plan.priorities.standard} · Planned: {plan.priorities.planned}</p>
        <p>Urgency first, then earliest deadline within each priority.</p>
        <ol>{plan.lines.map((line,i)=><li key={i}>{line}</li>)}</ol>
        <button type="button" style={buttonStyles.secondary} disabled={busy||disabled}
          onClick={()=>void exportDay()}>{busy?'Checking current schedule…':'Download verified handoff'}</button></>}
    </div>}
  </section>;
}
