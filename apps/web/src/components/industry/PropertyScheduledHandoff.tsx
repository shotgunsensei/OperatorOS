'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';

const categories={plumbing:'Plumbing',electrical:'Electrical',exterior:'Exterior',grounds:'Grounds',common_area:'Common area',other:'Other'} as const;
const priorities={urgent:'Urgent',standard:'Standard',planned:'Planned'} as const;
const limit=50,pageLimit=20;
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const stale='This scheduled day changed or is no longer available. Refresh records and review the day again.';
const dateText=(value:unknown):value is string=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
};
const clean=(value:unknown)=>typeof value==='string'?value.replace(/\s+/gu,' ').replaceAll('|','/').trim():'';
const version=(value:number)=>Number.isSafeInteger(value)&&value>0;
type Plan={date:string;pin:string;lines:string[]};
function snapshot(records:IndustryRecord[],tenantId:string,date:string):Plan{
  if(!dateText(date))throw new Error('Choose one valid work date.');
  const ids=new Set<string>();
  const units=new Map<string,IndustryRecord>();
  for(const row of records){
    if(!row||row.tenantId!==tenantId||typeof row.id!=='string'||!row.id||ids.has(row.id))throw new Error(stale);
    ids.add(row.id);
    if(row.kind==='unit'&&row.status==='active')units.set(row.id,row);
  }
  const visits=records.filter(row=>row.kind==='maintenance'&&row.status==='scheduled'&&row.data?.scheduledDate===date)
    .sort((a,b)=>a.id.localeCompare(b.id));
  if(visits.length>limit)throw new Error('The scheduled day exceeds the '+limit+' visit handoff limit. Use the live agenda instead.');
  const entries=visits.map(row=>{
    const unit=units.get(String(row.data.unitId));
    const property=clean(unit?.data?.propertyName),unitCode=clean(unit?.data?.unitCode);
    const category=String(row.data.category) as keyof typeof categories,priority=String(row.data.priority) as keyof typeof priorities;
    if(!unit||!property||!unitCode||!version(unit.version)||!version(row.version)||!Object.hasOwn(categories,category)||
      !Object.hasOwn(priorities,priority)||!dateText(row.data.dueDate))throw new Error('A scheduled visit or managed unit could not be verified. No partial handoff was prepared.');
    const label=property+' / '+unitCode+' | '+categories[category]+' | '+priorities[priority]+' | Due '+row.data.dueDate;
    return {proof:[row.id,row.version,unit.id,unit.version,label],label};
  });
  return {date,pin:JSON.stringify(entries.map(row=>row.proof)),lines:entries.map(row=>row.label).sort((a,b)=>a.localeCompare(b))};
}
async function refreshPlan(tenantId:string,date:string,signal:AbortSignal){
  const list:IndustryRecord[]=[];
  const witnessed=new Set<string>();
  let cursor:string|undefined;
  for(let page=0;page<pageLimit;page++){
    if(signal.aborted||getActiveTenantId()!==tenantId)throw new Error(stale);
    const result=await industryOperationsApi.list('hoa-property-management',tenantId,cursor,signal);
    if(signal.aborted||getActiveTenantId()!==tenantId||result.capabilities?.manager!==true||!Array.isArray(result.records))throw new Error(stale);
    list.push(...result.records);
    if(result.nextCursor===null)return snapshot(list,tenantId,date);
    if(typeof result.nextCursor!=='string'||!result.nextCursor||witnessed.has(result.nextCursor))throw new Error(stale);
    cursor=result.nextCursor;witnessed.add(cursor);
  }
  throw new Error('The current workspace could not be fully checked for this handoff.');
}
function download(plan:Plan){
  const contents=['Internal maintenance handoff','Scheduled work date: '+plan.date,'Scheduled visits: '+plan.lines.length,
    'Planning only. This does not change visits or approve completed work.','',...plan.lines,''].join('\n');
  const url=URL.createObjectURL(new Blob([contents],{type:'text/plain;charset=utf-8'}));
  try{
    const link=document.createElement('a');
    link.href=url;link.download='maintenance-handoff-'+plan.date+'.txt';link.click();
  }finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
}

export function PropertyScheduledHandoff({tenantId,today,records,disabled}:{tenantId:string;today:string;records:IndustryRecord[];disabled:boolean}){
  const [date,setDate]=useState(today),[plan,setPlan]=useState<Plan>(),[error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const flight=useRef<AbortController>();
  useEffect(()=>()=>flight.current?.abort(),[]);
  function review(event:FormEvent){
    event.preventDefault();
    if(disabled||flight.current)return;
    setError('');setPlan(undefined);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error(stale);
      setPlan(snapshot(records,tenantId,date));
    }catch(e){setError(e instanceof Error?e.message:stale);}
  }
  async function exportDay(){
    if(!plan?.lines.length||flight.current||disabled)return;
    const controller=new AbortController();
    flight.current=controller;setBusy(true);setError('');
    try{
      const fresh=await refreshPlan(tenantId,plan.date,controller.signal);
      if(controller.signal.aborted||getActiveTenantId()!==tenantId||fresh.pin!==plan.pin)throw new Error(stale);
      download(fresh);
    }catch{
      if(!controller.signal.aborted){setPlan(undefined);setError(stale);}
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
      {plan.lines.length>0&&<><ul>{plan.lines.map((line,i)=><li key={i}>{line}</li>)}</ul>
        <button type="button" style={buttonStyles.secondary} disabled={busy||disabled}
          onClick={()=>void exportDay()}>{busy?'Checking current schedule…':'Download verified handoff'}</button></>}
    </div>}
  </section>;
}
