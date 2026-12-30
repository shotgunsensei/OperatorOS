'use client';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import {ChurchScopedDoorManager} from './ChurchScopedDoor';
import {findDoorArrival,reviewDoorArrival} from './church-adult-door-lookup';

const base='/api/modules/church-ops/industry-operations/adult-service-door';
type Desk={id:string;version:number;capacity:number;status:'open'|'closed';capturedServiceVersion:number};
type Linked={accountId:string;rosterId:string;name:string};
type Inside={id:string;version:number;rosterId:string;title:string};
type Receipt={id:string;action:string;resultVersion:number;rosterId:string|null;presenceId:string|null;at:string};
type LabelReview={deskId:string;serviceVersion:number;presenceId:string;presenceVersion:number;rosterId:string;receiptId:string};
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
  const [labelReview,setLabelReview]=useState<LabelReview|null>(null);
  const [batchMode,setBatchMode]=useState<'admit'|'depart'|null>(null),[batchIds,setBatchIds]=useState<string[]>([]),[batchExpanded,setBatchExpanded]=useState(false);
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
    setView(null);setLabelReview(null);
    const value=await api<View>(tenantId,serviceId);
    if(value?.service?.id!==serviceId)throw new Error('This door record is not for this scheduled service. Reload before recording attendance.');
    setView(value);setBatchIds([]);
  }
  const desk=view?.desk?.status==='open'?view.desk:null;
  const arrivalWords=searchKey(query).trim().split(/\s+/).filter(Boolean);
  const visibleLinked=view?findDoorArrival(view.linked,query):[];
  const match=visibleLinked.find(row=>row.rosterId===candidate&&!view?.inside.some(inside=>inside.rosterId===candidate));
  const stale=!!(desk&&view&&(desk.capturedServiceVersion!==view.service.version||view.service.status!=='planned'));
  const cutoff=desk?{deskId:desk.id,deskVersion:desk.version}:null;
  const terms=departureSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleInside=view?.inside.filter(person=>terms.every(term=>person.title.toLowerCase().includes(term)))??[];
  function labelEvidence(person:Inside){
    if(!view||!desk||stale||!view.linked.some(row=>row.rosterId===person.rosterId))return null;
    const matches=view.receipts.filter(row=>row.action==='admit'&&row.presenceId===person.id&&row.rosterId===person.rosterId);
    return matches.length===1?{deskId:desk.id,serviceVersion:view.service.version,presenceId:person.id,presenceVersion:person.version,rosterId:person.rosterId,receiptId:matches[0].id}:null;
  }
  async function downloadLabel(){
    const review=labelReview;
    if(!review||pending||batchMode||disabled||!desk||stale)return;
    setLabelReview(null);
    const current=await api<View>(tenantId,serviceId);
    if(current?.service?.id!==serviceId||current.service.version!==review.serviceVersion||current.service.status!=='planned'||
      current.desk?.id!==review.deskId||current.desk.status!=='open'||current.desk.capturedServiceVersion!==review.serviceVersion||
      !current.linked.some(row=>row.rosterId===review.rosterId)||
      !current.inside.some(row=>row.id===review.presenceId&&row.version===review.presenceVersion&&row.rosterId===review.rosterId)||
      current.receipts.filter(row=>row.id===review.receiptId&&row.action==='admit'&&row.presenceId===review.presenceId&&row.rosterId===review.rosterId).length!==1||
      !/^\d{4}-\d{2}-\d{2}$/.test(current.service.date)||!/^\d{2}:\d{2}$/.test(current.service.time)){
      setView(null);throw Error('The exact adult arrival is no longer current. Reload the staffed door before preparing another label.');
    }
    // Deliberately anonymous visual label. It contains no ID, name, QR code or
    // authorization token; it cannot be used to check anybody in or release a child.
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 384 192">'+
      '<rect x="1" y="1" width="382" height="190" rx="8" fill="white" stroke="black" stroke-width="2"/>'+
      '<g fill="black" font-family="Arial,sans-serif" text-anchor="middle">'+
      '<text x="192" y="39" font-size="22" font-weight="bold">ADULT CHECK-IN</text>'+
      '<text x="192" y="68" font-size="16">Observed entry recorded</text>'+
      '<text x="192" y="93" font-size="17">'+current.service.date+' - '+current.service.time+' local</text>'+
      '<path d="M20 109 H364" stroke="black"/><text x="192" y="133" font-size="13">Anonymous snapshot - not proof of presence</text>'+
      '<text x="192" y="153" font-size="13" font-weight="bold">NOT AN ACCESS OR PICKUP PASS</text>'+
      '<text x="192" y="176" font-size="12">Staff must independently verify all actions.</text></g></svg>';
    const objectUrl=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
    try{const anchor=document.createElement('a');anchor.href=objectUrl;anchor.download='adult-check-in-label.svg';anchor.click();}
    finally{setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);}
    setView(current);setNotice('Anonymous 4 x 2 inch printable label downloaded. Print at actual size; printer output is not verified.');
  }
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
    <button type="button" disabled={disabled||working||!!pending||!!batchMode} onClick={()=>void run(load)}>Load adult door</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {view&&<>
      <p>Scheduled service: {view.service.date} at {view.service.time}</p>
      {!desk&&view.service.status==='planned'&&<form aria-label="Set staffed door capacity" onSubmit={begin}>
        <label>Operational adult headcount cap <input name="capacity" type="number" min={1} max={300} required/></label>
        <button type="submit" disabled={disabled||working||!!pending||!!batchMode}>Review opening adult door</button>
      </form>}
      {desk&&cutoff&&<>
        <p><strong>{view.inside.length} of {desk.capacity} adults inside</strong> · Door v{desk.version}</p>
        {stale&&<p>The service changed or ended. Record departures before closing this door. No further check-ins.</p>}
        {!stale&&<>
          <label style={{display:'grid',gap:4}}>Find linked adult <input ref={arrivalInput} type="search" value={query}
            maxLength={120} disabled={disabled||working||!!pending||!!batchMode} style={{width:'100%',minHeight:44}}
            onChange={event=>{setQuery(event.target.value);setCandidate('');setError('');}} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();fastReview();}}}/></label>
          <small>Enter a full name or displayed roster ID, then press Enter to review. Staff must still verify the adult in person.</small>
          {query&&<button type="button" disabled={disabled||working||!!pending||!!batchMode} onClick={()=>{
            setQuery('');setCandidate('');arrivalInput.current?.focus();
          }}>Clear linked adult search</button>}
          {arrivalWords.length>0&&!visibleLinked.length&&<p role="status">No linked adult matches this search.</p>}
          <label>Exact linked roster entry <select ref={arrivalSelect} value={candidate} disabled={disabled||working||!!pending||!!batchMode}
            onChange={event=>setCandidate(event.target.value)}>
            <option value="">Choose an exact entry</option>{visibleLinked.map(row=><option key={row.rosterId} value={row.rosterId}
                disabled={view.inside.some(inside=>inside.rosterId===row.rosterId)}>
                {row.name} · {row.rosterId.slice(0,8)}
              </option>)}
          </select></label>
          <button type="button" disabled={disabled||working||!!pending||!!batchMode||!match||view.inside.length>=desk.capacity} onClick={()=>{if(match)reviewArrival(match);}}>Review adult arrival</button>
        </>}
        {view.inside.length>0&&<>
          <label style={{display:'grid',gap:4}}>Find an adult inside for departure
            <input type="search" value={departureSearch} maxLength={120} disabled={disabled||working||!!pending||!!batchMode}
              style={{width:'100%',minHeight:44}} onChange={event=>setDepartureSearch(event.target.value)}/>
          </label>
          {!visibleInside.length&&<p>No adult inside matches this search.</p>}
          <ul aria-label="Adults recorded inside">{visibleInside.map(person=><li key={person.id}>
            <strong>{person.title}</strong>
            {labelEvidence(person)&&<button type="button" style={{minHeight:44,whiteSpace:'normal'}} disabled={disabled||working||!!pending||!!batchMode}
              onClick={()=>setLabelReview(labelEvidence(person))}>Prepare anonymous adult check-in label</button>}
            {labelReview?.presenceId===person.id&&!pending&&!batchMode&&<section aria-label="Review anonymous adult entry label">
              <p>Only the scheduled service date and local time and a generic observed-entry marker will be printed. No name, identifier, code, access or pickup permission. This is an administrative snapshot, not attendance proof.</p>
              <button type="button" disabled={disabled||working} onClick={()=>void run(downloadLabel)}>Download reviewed 4 x 2 inch label</button>
              <button type="button" disabled={working} onClick={()=>setLabelReview(null)}>Cancel label review</button>
            </section>}

            <button type="button" style={{minHeight:44,whiteSpace:'normal'}} disabled={disabled||working||!!pending||!!batchMode}
              onClick={()=>setPending({label:'Record the observed departure of '+person.title+'.',
                departureRosterId:person.rosterId,body:{...cutoff,action:'depart',presenceId:person.id,presenceVersion:person.version,requestId:crypto.randomUUID()}})}>Review departure of {person.title}</button>
          </li>)}</ul>
        </>}
        <button type="button" disabled={disabled||working||!!pending||!!batchMode||view.inside.length>0} onClick={()=>setPending({
          label:'Close the empty staffed door. Previous receipts remain.',body:{...cutoff,action:'close',requestId:crypto.randomUUID()},
        })}>Review closing adult door</button>
      </>}
      {view.receipts.length>0&&<ul aria-label="Recent immutable adult door receipts">{view.receipts.map(row=><li key={row.id}>
        {row.action} · Door v{row.resultVersion} · Receipt {row.id}
      </li>)}</ul>}
    </>}
    {view&&desk&&!stale&&!pending&&!batchMode&&<ChurchScopedDoorManager key={desk.id+":"+view.service.version} tenantId={tenantId} serviceId={serviceId} serviceVersion={view.service.version} deskId={desk.id} linked={view.linked} disabled={disabled||working}/>}
    {view&&desk&&!pending&&<details open={batchExpanded} onToggle={event=>setBatchExpanded(event.currentTarget.open)}><summary>Individually verified adult arrivals and departures together</summary>
      <p>For a busy staffed entrance or exit, select only the exact adults personally observed. Each gets a native receipt. No blanket check-ins, no child or pickup authority.</p>
      <button type="button" disabled={disabled||working||!!batchMode||stale||view.inside.length+2>desk.capacity} onClick={()=>{setBatchMode('admit');setBatchIds([]);}}>Review several adult arrivals</button>
      <button type="button" disabled={disabled||working||!!batchMode||view.inside.length<2} onClick={()=>{setBatchMode('depart');setBatchIds([]);}}>Review several adult departures</button>
      {batchMode&&<AdultDoorBatch key={desk.id+':'+desk.version+':'+batchMode} tenantId={tenantId} serviceId={serviceId} desk={desk} view={view} mode={batchMode}
        ids={batchIds} setIds={setBatchIds} disabled={disabled||working||batchMode==='admit'&&stale}
        onSaved={message=>{setNotice(message);setBatchMode(null);setBatchIds([]);void run(load);}} onClose={()=>{setBatchMode(null);setBatchIds([]);void run(load);}}/>}
    </details>}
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

type BatchEntry={rosterId:string;accountId:string;adultPresentVerified:true}|{presenceId:string;presenceVersion:number;rosterId:string;departureObserved:true};
type BatchCommand={requestId:string;deskId:string;deskVersion:number;confirmed:true;action:'admit'|'depart';entries:BatchEntry[]};
type BatchReceipt={id:string;requestId:string;deskId:string;deskVersion:number;resultVersion:number;serviceId:string;action:string;entries:{receiptId:string;rosterId:string;presenceId:string;presenceVersion:number}[]};
function AdultDoorBatch({tenantId,serviceId,desk,view,mode,ids,setIds,disabled,onSaved,onClose}:{tenantId:string;serviceId:string;desk:Desk;view:View;
 mode:'admit'|'depart';ids:string[];setIds:(ids:string[])=>void;disabled:boolean;onSaved:(message:string)=>void;onClose:()=>void}){
 const [query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<BatchCommand|null>(null);
 const active=useRef<AbortController|null>(null),max=mode==='admit'?Math.min(12,desk.capacity-view.inside.length):12;
 const available=mode==='admit'?view.linked.filter(l=>!view.inside.some(p=>p.rosterId===l.rosterId)&&
  view.linked.filter(x=>x.rosterId===l.rosterId||x.accountId===l.accountId).length===1).map(l=>({id:l.rosterId,title:l.name,
   entry:{rosterId:l.rosterId,accountId:l.accountId,adultPresentVerified:true as const}})):
  view.inside.map(p=>({id:p.id,title:p.title,entry:{presenceId:p.id,presenceVersion:p.version,rosterId:p.rosterId,departureObserved:true as const}}));
 const selected=available.filter(e=>ids.includes(e.id)),visible=available.filter(e=>searchKey(e.title+' '+e.id).includes(searchKey(query.trim())));
 useEffect(()=>{const wipe=()=>{active.current?.abort();active.current=null;setBusy(false);setIds([]);setError('Reload the exact staffed door before another action.');};
  const hide=()=>{if(document.visibilityState!=='visible')wipe();};window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};},[setIds]);
 async function send(receiptOnly=false){
  if(disabled||active.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const command=pending??(selected.length>=2&&selected.length<=max?{requestId:crypto.randomUUID(),deskId:desk.id,deskVersion:desk.version,confirmed:true as const,action:mode,entries:selected.map(e=>e.entry)}:null);
  if(!command)return;setPending(command);setError('');setBusy(true);const controller=new AbortController();active.current=controller;
  async function read(suffix:string,body?:BatchCommand){
   const r=await fetch(base+'/'+serviceId+'/batch'+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(controller.signal.aborted||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact response not verified.');
   const data=await r.json();if(!r.ok)throw new Failure(r.status,typeof data.error==='string'?data.error:'Exact batch not verified.');return data.batch as BatchReceipt;
  }
  try{
   let receipt:BatchReceipt|undefined;
   if(!receiptOnly)try{receipt=await read('',command);}catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status))throw e;}
   if(!receipt)receipt=await read('/receipt/'+command.requestId);
   if(!receipt?.id||receipt.requestId!==command.requestId||receipt.serviceId!==serviceId||receipt.deskId!==command.deskId||receipt.deskVersion!==command.deskVersion||
     receipt.resultVersion!==command.deskVersion+1||receipt.action!==command.action||!Array.isArray(receipt.entries)||receipt.entries.length!==command.entries.length||
     new Set(receipt.entries.map(e=>e.receiptId)).size!==command.entries.length||new Set(receipt.entries.map(e=>e.presenceId)).size!==command.entries.length||
     receipt.entries.some(r=>!r.receiptId||!r.presenceId||!command.entries.some(e=>e.rosterId===r.rosterId&&('presenceId'in e?r.presenceId===e.presenceId&&r.presenceVersion===e.presenceVersion+1:r.presenceVersion===1))))
    throw Error('Original observed batch could not be verified. Check its exact receipt.');
   if(!controller.signal.aborted)onSaved(receipt.entries.length+' individually verified adult '+(mode==='admit'?'arrivals':'departures')+' recorded. Batch receipt '+receipt.id);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Check the original batch receipt.');}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Individually observed adult door batch" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4>{mode==='admit'?'Observed adult arrivals':'Observed adult departures'}</h4>
  {!pending&&<><label>Find exact adult for batch <input type="search" value={query} disabled={disabled||busy} onChange={e=>setQuery(e.target.value)}/></label>
   <p>{selected.length} selected; maximum {max}. Selecting each entry attests personal observation of that exact adult.</p>
   {visible.map(e=><label key={e.id} style={{display:'block'}}><input type="checkbox" checked={ids.includes(e.id)} disabled={disabled||busy||(!ids.includes(e.id)&&selected.length>=max)}
     onChange={event=>setIds(event.target.checked?[...ids,e.id]:ids.filter(x=>x!==e.id))}/> I physically verified {e.title} - {mode==='admit'?'adult and present':'departed'}</label>)}
   <button type="button" disabled={disabled||busy||selected.length<2||selected.length>max} onClick={()=>void send()}>Record selected observed adults</button>
  </>}
  {pending&&<><p>Original batch {pending.requestId}; {pending.entries.length} exact adults.</p>
   <button type="button" disabled={disabled||busy} onClick={()=>void send(true)}>Check original adult door batch receipt</button></>}
  {error&&<p role="alert">{error}</p>}<button type="button" disabled={busy} onClick={onClose}>{pending?'Close uncertain batch and reload door':'Cancel batch review'}</button>
 </section>;
}
