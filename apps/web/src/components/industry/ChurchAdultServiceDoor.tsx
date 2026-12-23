'use client';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import {findDoorArrival,reviewDoorArrival} from './church-adult-door-lookup';

const base='/api/modules/church-ops/industry-operations/adult-service-door';
type Desk={id:string;version:number;capacity:number;status:'open'|'closed';capturedServiceVersion:number};
type Linked={accountId:string;rosterId:string;name:string};
type Inside={id:string;version:number;rosterId:string;title:string};
type Receipt={id:string;action:string;resultVersion:number;rosterId:string|null;presenceId:string|null;at:string};
type View={service:{id:string;date:string;time:string;version:number;status:string};desk:Desk|null;linked:Linked[];inside:Inside[];receipts:Receipt[]};
type Action=({action:'open';serviceVersion:number;capacity:number}|
  {action:'admit';deskId:string;deskVersion:number;accountId:string;rosterId:string;adultPresentVerified:true}|
  {action:'depart';deskId:string;deskVersion:number;presenceId:string;presenceVersion:number}|
  {action:'close';deskId:string;deskVersion:number})&{requestId:string};
class Failure extends Error{constructor(readonly status:number,message:string){super(message);}}
async function api<T>(tenantId:string,serviceId:string,action?:Action):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization again.');
  const response=await fetch(base+'/'+serviceId,{method:action?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(action?{'Content-Type':'application/json'}:{})},...(action?{body:JSON.stringify(action)}:{})});
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reload before continuing.');
  const result=await response.json();
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reload before continuing.');
  if(!response.ok)throw new Failure(response.status,typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
const searchKey=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const names={open:'Open staffed door',admit:'Record adult arrival',depart:'Record adult departure',close:'Close staffed door'};
export default function ChurchAdultServiceDoor({tenantId,serviceId,disabled}:{
  tenantId:string;serviceId:string;disabled:boolean;
}){
  const [view,setView]=useState<View|null>(null),[query,setQuery]=useState(''),[candidate,setCandidate]=useState('');
  const [pending,setPending]=useState<{body:Action;label:string;departureRosterId?:string}|null>(null),[adult,setAdult]=useState(false);
  const [departureSearch,setDepartureSearch]=useState('');
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const busy=useRef(false),arrivalInput=useRef<HTMLInputElement>(null),arrivalSelect=useRef<HTMLSelectElement>(null);
  const focusNext=useRef(false);
  useEffect(()=>{if(focusNext.current&&view&&!working&&arrivalInput.current){arrivalInput.current.focus();focusNext.current=false;}},[view,working]);
  async function run(action:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function load(){
    setView(null);
    const value=await api<View>(tenantId,serviceId);
    if(value?.service?.id!==serviceId)throw new Error('This door record is not for this scheduled service. Reload before recording attendance.');
    setView(value);
  }
  const desk=view?.desk?.status==='open'?view.desk:null;
  const arrivalWords=searchKey(query).trim().split(/\s+/).filter(Boolean);
  const visibleLinked=view?findDoorArrival(view.linked,query):[];
  const match=visibleLinked.find(row=>row.rosterId===candidate&&!view?.inside.some(inside=>inside.rosterId===candidate));
  const stale=!!(desk&&view&&(desk.capturedServiceVersion!==view.service.version||view.service.status!=='planned'));
  const cutoff=desk?{deskId:desk.id,deskVersion:desk.version}:null;
  const terms=departureSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleInside=view?.inside.filter(person=>terms.every(term=>person.title.toLowerCase().includes(term)))??[];
  function reviewArrival(row:Linked){
    if(disabled||working||pending||!view||!desk||!cutoff||stale||
      view.inside.length>=desk.capacity||view.inside.some(inside=>inside.rosterId===row.rosterId))return;
    setCandidate(row.rosterId);setAdult(false);
    setPending({label:'Check in '+row.name+' for this exact scheduled service.',body:{...cutoff,action:'admit',
      rosterId:row.rosterId,accountId:row.accountId,adultPresentVerified:true,requestId:crypto.randomUUID()}});
  }
  function fastReview(){
    if(disabled||working||pending||!view||!desk||stale)return;
    const review=reviewDoorArrival(view.linked,view.inside.map(row=>row.rosterId),query,view.inside.length>=desk.capacity);
    if(review.state==='review'&&review.row){setError('');reviewArrival(review.row);return;}
    setError(review.state==='full'?'The operational adult headcount cap has been reached.':
      review.state==='inside'?'This exact adult is already recorded inside.':
      review.state==='ambiguous'?'More than one adult matches. Choose the exact linked roster entry.':'Choose an exact roster entry or enter the full name or displayed roster ID.');
    if(review.state==='ambiguous'||review.state==='choose')arrivalSelect.current?.focus();
  }
  function begin(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!view||disabled)return;
    const fields=new FormData(event.currentTarget),capacity=Number(fields.get('capacity'));
    if(!Number.isInteger(capacity)||capacity<1||capacity>300)return;
    setPending({label:'Set the operational adult headcount cap to '+capacity+'. This is not a legal room-capacity certification.',
      body:{action:'open',requestId:crypto.randomUUID(),serviceVersion:view.service.version,capacity}});
  }
  async function submit(){
    if(!pending||pending.body.action==='admit'&&!adult)return;
    try{
      const result=await api<{receipt:Receipt}>(tenantId,serviceId,pending.body);
      const sent=pending.body,receipt=result.receipt;
      const expectedVersion=sent.action==='open'?1:sent.deskVersion+1;
      const matches=!!receipt?.id&&receipt.action===sent.action&&receipt.resultVersion===expectedVersion&&
        (sent.action==='admit'?receipt.rosterId===sent.rosterId&&!!receipt.presenceId:
          sent.action==='depart'?receipt.presenceId===sent.presenceId&&!!pending.departureRosterId&&receipt.rosterId===pending.departureRosterId:
          receipt.presenceId===null&&receipt.rosterId===null);
      if(!matches)throw new Error('The exact door receipt could not be verified. Retry this same action before relying on the headcount.');
      setNotice(names[sent.action]+' saved. Receipt '+receipt.id+'.');
      setPending(null);setCandidate('');setAdult(false);if(sent.action==='admit'){setQuery('');focusNext.current=true;}if(sent.action==='depart'||sent.action==='close')setDepartureSearch('');await load();
    }catch(e) {
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);}
      throw e;
    }
  }
  return <details>
    <summary>Staffed adult service door</summary>
    <p>For in-person adults on the exact linked organization roster. Not a public kiosk, child check-in, legal capacity determination, or substitute for staff verification.</p>
    <button type="button" disabled={disabled||working||!!pending} onClick={()=>void run(load)}>Load adult door</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {view&&<>
      <p>Scheduled service: {view.service.date} at {view.service.time}</p>
      {!desk&&view.service.status==='planned'&&<form aria-label="Set staffed door capacity" onSubmit={begin}>
        <label>Operational adult headcount cap <input name="capacity" type="number" min={1} max={300} required/></label>
        <button type="submit" disabled={disabled||working||!!pending}>Review opening adult door</button>
      </form>}
      {desk&&cutoff&&<>
        <p><strong>{view.inside.length} of {desk.capacity} adults inside</strong> · Door v{desk.version}</p>
        {stale&&<p>The service changed or ended. Record departures before closing this door. No further check-ins.</p>}
        {!stale&&<>
          <label style={{display:'grid',gap:4}}>Find linked adult <input ref={arrivalInput} type="search" value={query}
            maxLength={120} disabled={disabled||working||!!pending} style={{width:'100%',minHeight:44}}
            onChange={event=>{setQuery(event.target.value);setCandidate('');setError('');}} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();fastReview();}}}/></label>
          <small>Enter a full name or displayed roster ID, then press Enter to review. Staff must still verify the adult in person.</small>
          {query&&<button type="button" disabled={disabled||working||!!pending} onClick={()=>{
            setQuery('');setCandidate('');arrivalInput.current?.focus();
          }}>Clear linked adult search</button>}
          {arrivalWords.length>0&&!visibleLinked.length&&<p role="status">No linked adult matches this search.</p>}
          <label>Exact linked roster entry <select ref={arrivalSelect} value={candidate} disabled={disabled||working||!!pending}
            onChange={event=>setCandidate(event.target.value)}>
            <option value="">Choose an exact entry</option>{visibleLinked.map(row=><option key={row.rosterId} value={row.rosterId}
                disabled={view.inside.some(inside=>inside.rosterId===row.rosterId)}>
                {row.name} · {row.rosterId.slice(0,8)}
              </option>)}
          </select></label>
          <button type="button" disabled={disabled||working||!!pending||!match||view.inside.length>=desk.capacity} onClick={()=>{if(match)reviewArrival(match);}}>Review adult arrival</button>
        </>}
        {view.inside.length>0&&<>
          <label style={{display:'grid',gap:4}}>Find an adult inside for departure
            <input type="search" value={departureSearch} maxLength={120} disabled={disabled||working||!!pending}
              style={{width:'100%',minHeight:44}} onChange={event=>setDepartureSearch(event.target.value)}/>
          </label>
          {!visibleInside.length&&<p>No adult inside matches this search.</p>}
          <ul aria-label="Adults recorded inside">{visibleInside.map(person=><li key={person.id}>
            <strong>{person.title}</strong>
            <button type="button" style={{minHeight:44,whiteSpace:'normal'}} disabled={disabled||working||!!pending}
              onClick={()=>setPending({label:'Record the observed departure of '+person.title+'.',
                departureRosterId:person.rosterId,body:{...cutoff,action:'depart',presenceId:person.id,presenceVersion:person.version,requestId:crypto.randomUUID()}})}>Review departure of {person.title}</button>
          </li>)}</ul>
        </>}
        <button type="button" disabled={disabled||working||!!pending||view.inside.length>0} onClick={()=>setPending({
          label:'Close the empty staffed door. Previous receipts remain.',body:{...cutoff,action:'close',requestId:crypto.randomUUID()},
        })}>Review closing adult door</button>
      </>}
      {view.receipts.length>0&&<ul aria-label="Recent immutable adult door receipts">{view.receipts.map(row=><li key={row.id}>
        {row.action} · Door v{row.resultVersion} · Receipt {row.id}
      </li>)}</ul>}
    </>}
    {pending&&<section aria-label="Confirm adult door action">
      <p>{pending.label}</p>
      {pending.body.action==='admit'&&<label><input type="checkbox" checked={adult} onChange={event=>setAdult(event.target.checked)}/>
        I verified this exact roster member is an adult and physically present for this service.</label>}
      <button type="button" disabled={working||disabled||pending.body.action==='admit'&&!adult} onClick={()=>void run(submit)}>
        {names[pending.body.action]}</button>
      <button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>
    </section>}
  </details>;
}
