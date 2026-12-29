'use client';
import { useEffect,useRef,useState } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';
import {shortlistAssignmentReceiptId} from './church-shortlist-assignment-receipt';

const base='/api/modules/church-ops/industry-operations/coverage-shortlist';
function rosterWords(value:string){
  return value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
}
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
export default function ChurchCoverageShortlist({service,slot,tenantId,roster,disabled,onAssigned,focusRequest,prefillCandidate}:{
  service:IndustryRecord;slot:IndustryRecord;tenantId:string;roster:readonly IndustryRecord[];disabled:boolean;focusRequest?:string;prefillCandidate?:{id:string;version:number};onAssigned:(receiptId:string)=>void;
}){
  const [ids,setIds]=useState<string[]>([]),[filter,setFilter]=useState(''),[reviewed,setResults]=useState<{snapshot:string;candidates:Result[]}|null>(null);
  const [chosen,setChosen]=useState<Extract<Result,{eligible:true}>|null>(null),[adult,setAdult]=useState(false);
  const [suggestion,setSuggestion]=useState<{snapshot:string;checked:number;remaining:number}|null>(null);
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const busy=useRef(false);
  const details=useRef<HTMLDetailsElement>(null),summary=useRef<HTMLElement>(null);
  const handledFocus=useRef<string>();
  const filterInput=useRef<HTMLInputElement>(null),reviewButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(focusRequest&&focusRequest!==handledFocus.current&&details.current&&summary.current&&!disabled){
      handledFocus.current=focusRequest;
      details.current.open=true;
      const candidate=prefillCandidate&&roster.find(person=>person.id===prefillCandidate.id&&person.version===prefillCandidate.version&&person.status==='active');
      if(candidate){
        setIds([candidate.id]);setFilter('');setChosen(null);setResults(null);setAdult(false);setSuggestion(null);setError('');
        requestAnimationFrame(()=>reviewButton.current?.focus());
      }else summary.current.focus();
    }
  },[focusRequest,disabled,prefillCandidate,roster]);
  const basis={serviceId:service.id,serviceVersion:service.version,coverageId:slot.id,coverageVersion:slot.version};
  const selected=roster.filter(person=>ids.includes(person.id));
  const selectionSnapshot=JSON.stringify([tenantId,basis,selected.map(person=>[person.id,person.version,person.title,person.status])]);
  const results=reviewed?.snapshot===selectionSnapshot?reviewed.candidates:null;
  const activeChoice=chosen&&results?.includes(chosen)?chosen:null;
  const terms=rosterWords(filter);
  const matches=roster.filter(person=>{
    if(ids.includes(person.id))return false;
    const searchable=rosterWords(person.title).join(' ');
    return terms.every(term=>searchable.includes(term));
  });
  async function run(work:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await work();}
    catch(error){setError(error instanceof Error?error.message:'The staffing change could not be confirmed.');}
    finally{busy.current=false;setWorking(false);}
  }
  function toggle(id:string){
    setIds(current=>current.includes(id)?current.filter(value=>value!==id):current.length<4?[...current,id]:current);
    setChosen(null);setResults(null);setAdult(false);setSuggestion(null);setError('');
  }
  const review=()=>void run(async()=>{
    setChosen(null);setResults(null);setAdult(false);setSuggestion(null);
    const result=await request<{candidates:Result[]}>(tenantId,'/review',{...basis,
      candidates:selected.map(person=>({candidateId:person.id,candidateVersion:person.version}))});
    const received=result?.candidates;
    const requested=new Map(selected.map(person=>[person.id,person]));
    if(!Array.isArray(received)||received.length!==selected.length||requested.size!==selected.length||
      new Set(received.map(item=>item?.candidateId)).size!==received.length||!received.every(item=>{
        const person=item&&requested.get(item.candidateId);
        return !!person&&item.candidateVersion===person.version&&(item.eligible===true
          ?item.name===person.title&&typeof item.digest==='string'&&/^[a-f0-9]{64}$/.test(item.digest)
          :item.eligible===false&&typeof item.reason==='string'&&item.reason.length>0&&item.reason.length<=400);
      }))throw Error('The shortlist did not match the selected adult roster entries. Check this service again.');
    setResults({snapshot:selectionSnapshot,candidates:received});
    // The operator already explicitly chose this adult on the exact role.
    // When the signed check confirms only that candidate, skip a redundant
    // selection click but retain the independent adult attestation and save.
    if(prefillCandidate&&received.length===1&&received[0].eligible===true&&received[0].candidateId===prefillCandidate.id&&
      received[0].candidateVersion===prefillCandidate.version)setChosen(received[0]);
  });
  const suggest=()=>void run(async()=>{
    setChosen(null);setResults(null);setAdult(false);setSuggestion(null);
    const result=await request<typeof basis&{candidates:Result[];checked:number;remaining:number}>(tenantId,'/suggest',basis);
    const received=result.candidates;
    if(Object.entries(basis).some(([key,value])=>result[key as keyof typeof basis]!==value)||
      !Array.isArray(received)||received.length>4||new Set(received.map(item=>item.candidateId)).size!==received.length||
      !Number.isInteger(result.checked)||result.checked<received.length||!Number.isInteger(result.remaining)||result.remaining<0||
      result.checked+result.remaining>100||!received.every(item=>{
        const person=roster.find(row=>row.id===item.candidateId);
        return !!person&&person.status==='active'&&item.eligible===true&&item.name===person.title&&item.candidateVersion===person.version&&
          typeof item.digest==='string'&&/^[a-f0-9]{64}$/.test(item.digest);
      }))throw Error('The suggested volunteers or exact service changed. Refresh the roster and try again.');
    const nextIds=received.map(item=>item.candidateId),nextSelection=roster.filter(person=>nextIds.includes(person.id));
    const snapshot=JSON.stringify([tenantId,basis,nextSelection.map(person=>[person.id,person.version,person.title,person.status])]);
    setIds(nextIds);setFilter('');setResults({snapshot,candidates:received});setSuggestion({snapshot,checked:result.checked,remaining:result.remaining});
  });
  const assign=()=>void run(async()=>{
    if(!activeChoice||!adult)return;
    const intent={...basis,candidateId:activeChoice.candidateId,candidateVersion:activeChoice.candidateVersion,digest:activeChoice.digest};
    const result=await request<unknown>(tenantId,'/assign',{...intent,confirmed:true,verifiedAdult:true});
    const receiptId=shortlistAssignmentReceiptId(result,intent);
    if(!receiptId){
      setChosen(null);setResults(null);setAdult(false);
      throw Error('The assignment receipt did not match this role and volunteer. Check the current role before submitting again.');
    }
    onAssigned(receiptId);
  });
  function option(person:IndustryRecord,checked:boolean){
    return <label key={person.id} style={{display:'block'}}>
      <input type="checkbox" checked={checked} disabled={working||disabled||(!checked&&ids.length>=4)} onChange={()=>toggle(person.id)}/>
      {person.title}
    </label>;
  }
  return <details ref={details}><summary ref={summary}>Compare eligible volunteers</summary>
    <p>Pick up to four known adult candidates. The check uses the exact campus hours, availability, existing duties and role qualification. It does not hold a role or send a message.</p>
    {!!slot.data.qualificationCode&&<><button type="button" disabled={working||disabled} onClick={suggest}>Suggest eligible adults</button>
      <p>Suggestions use current verified adult operational proof for the full service and existing scheduling conflicts. They are in roster order, not a ranking or safeguarding clearance.</p></>}
    <label>Filter active roster <input ref={filterInput} type="search" value={filter} onChange={e=>setFilter(e.target.value)} maxLength={80}/></label>
    {filter&&<button type="button" onClick={()=>{setFilter('');filterInput.current?.focus();}}>Clear roster filter</button>}
    <fieldset><legend>Candidates</legend>
      {selected.map(person=>option(person,true))}
      {matches.slice(0,12).map(person=>option(person,false))}
      {terms.length>0&&matches.length===0&&<p role="status">{selected.length?'No other volunteers match this search.':'No volunteers match this search.'}</p>}
      {matches.length>12&&<p>Showing 12 matching volunteers. Narrow the filter to find someone else.</p>}
    </fieldset>
    <button ref={reviewButton} type="button" disabled={working||disabled||!selected.length} onClick={review}>Check shortlist for this service</button>
    {error&&<p role="alert">{error}</p>}
    {results&&suggestion?.snapshot===selectionSnapshot&&<p role="status">{results.length?results.length+' eligible suggestion(s) from '+suggestion.checked+' checked adults.':'No eligible verified adult found for this exact service.'}{suggestion.remaining>0?' Other proof-matching adults were not checked; use manual comparison for more.':''} No duty assigned.</p>}
    {results&&<ul aria-label="Eligibility checks">
      {results.map(item=><li key={item.candidateId}>{roster.find(person=>person.id===item.candidateId)?.title??'Roster entry'}
        {item.eligible?<><span> · Eligible at the last check</span> <button type="button" disabled={working||disabled}
          onClick={()=>{setChosen(item);setAdult(false);}}>Choose {item.name}</button></>:<span> · {item.reason}</span>}
      </li>)}
    </ul>}
    {reviewed&&!results&&<p role="status">The roster or service changed. Check the current shortlist again.</p>}
    {activeChoice&&<section aria-label="Review exact staffing assignment">
      <p>{activeChoice.name} · {service.title} · {slot.title}. If saved, the role still needs the volunteer’s confirmation.</p>
      <label><input type="checkbox" checked={adult} disabled={working||disabled} onChange={e=>setAdult(e.target.checked)}/>
        I verified this is an adult volunteer</label>
      <button type="button" disabled={disabled||working||!adult} onClick={assign}>Assign reviewed volunteer</button>
    </section>}
  </details>;
}
