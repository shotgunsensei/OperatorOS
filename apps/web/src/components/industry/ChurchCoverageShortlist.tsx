'use client';
import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/coverage-shortlist';
type Candidate={candidateId:string;candidateVersion:number};
type Result=Candidate&({eligible:true;name:string;digest:string}|{eligible:false;reason:string});
async function request<T>(tenant:string,path:string,body:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
  const response=await fetch(base+path,{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify(body)});
  const payload=await response.json();
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reload before proceeding.');
  if(!response.ok)throw Error(typeof payload.error==='string'?payload.error:'The exact staffing change could not be confirmed.');
  return payload as T;
}
export default function ChurchCoverageShortlist({service,slot,tenantId,roster,disabled,onAssigned,focusRequest}:{
  service:IndustryRecord;slot:IndustryRecord;tenantId:string;roster:readonly IndustryRecord[];disabled:boolean;focusRequest?:string;onAssigned:(receiptId:string)=>void;
}){
  const [ids,setIds]=useState<string[]>([]),[filter,setFilter]=useState(''),[results,setResults]=useState<Result[]|null>(null);
  const [chosen,setChosen]=useState<Extract<Result,{eligible:true}>|null>(null),[adult,setAdult]=useState(false);
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const busy=useRef(false);
  const details=useRef<HTMLDetailsElement>(null),summary=useRef<HTMLElement>(null);
  const handledFocus=useRef<string>();
  useEffect(()=>{
    if(focusRequest&&focusRequest!==handledFocus.current&&details.current&&summary.current&&!disabled){
      handledFocus.current=focusRequest;
      details.current.open=true;
      summary.current.focus();
    }
  },[focusRequest,disabled]);
  const basis={serviceId:service.id,serviceVersion:service.version,coverageId:slot.id,coverageVersion:slot.version};
  const selected=roster.filter(person=>ids.includes(person.id));
  const matches=roster.filter(person=>!ids.includes(person.id)&&person.title.toLowerCase().includes(filter.trim().toLowerCase()));
  async function run(work:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await work();}
    catch(error){setError(error instanceof Error?error.message:'The staffing change could not be confirmed.');}
    finally{busy.current=false;setWorking(false);}
  }
  function toggle(id:string){
    setIds(current=>current.includes(id)?current.filter(value=>value!==id):current.length<4?[...current,id]:current);
    setChosen(null);setResults(null);setAdult(false);setError('');
  }
  const review=()=>void run(async()=>{
    setChosen(null);setResults(null);setAdult(false);
    const result=await request<{candidates:Result[]}>(tenantId,'/review',{...basis,
      candidates:selected.map(person=>({candidateId:person.id,candidateVersion:person.version}))});
    setResults(result.candidates);
  });
  const assign=()=>void run(async()=>{
    if(!chosen||!adult)return;
    const result=await request<{receiptId:string}>(tenantId,'/assign',{...basis,candidateId:chosen.candidateId,candidateVersion:chosen.candidateVersion,
      digest:chosen.digest,confirmed:true,verifiedAdult:true});
    onAssigned(result.receiptId);
  });
  function option(person:IndustryRecord,checked:boolean){
    return <label key={person.id} style={{display:'block'}}>
      <input type="checkbox" checked={checked} disabled={working||disabled||(!checked&&ids.length>=4)} onChange={()=>toggle(person.id)}/>
      {person.title}
    </label>;
  }
  return <details ref={details}><summary ref={summary}>Compare eligible volunteers</summary>
    <p>Pick up to four known adult candidates. The check uses the exact campus hours, availability, existing duties and role qualification. It does not hold a role or send a message.</p>
    <label>Filter active roster <input type="search" value={filter} onChange={e=>setFilter(e.target.value)} maxLength={80}/></label>
    <fieldset><legend>Candidates</legend>
      {selected.map(person=>option(person,true))}
      {matches.slice(0,12).map(person=>option(person,false))}
      {matches.length>12&&<p>Showing 12 matching volunteers. Narrow the filter to find someone else.</p>}
    </fieldset>
    <button type="button" disabled={working||disabled||!selected.length} onClick={review}>Check shortlist for this service</button>
    {error&&<p role="alert">{error}</p>}
    {results&&<ul aria-label="Eligibility checks">
      {results.map(item=><li key={item.candidateId}>{roster.find(person=>person.id===item.candidateId)?.title??'Roster entry'}
        {item.eligible?<><span> · Eligible at the last check</span> <button type="button" disabled={working||disabled}
          onClick={()=>{setChosen(item);setAdult(false);}}>Choose {item.name}</button></>:<span> · {item.reason}</span>}
      </li>)}
    </ul>}
    {chosen&&<section aria-label="Review exact staffing assignment">
      <p>{chosen.name} · {service.title} · {slot.title}. If saved, the role still needs the volunteer’s confirmation.</p>
      <label><input type="checkbox" checked={adult} disabled={working||disabled} onChange={e=>setAdult(e.target.checked)}/>
        I verified this is an adult volunteer</label>
      <button type="button" disabled={disabled||working||!adult} onClick={assign}>Assign reviewed volunteer</button>
    </section>}
  </details>;
}
