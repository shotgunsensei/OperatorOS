'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyUnitTimeZoneEntry from './PropertyUnitTimeZoneEntry';
import PropertyOwnershipEvidenceDelta from './PropertyOwnershipEvidenceDelta';
import PropertyOwnershipImport from './PropertyOwnershipImport';
import PropertyOccupancyDesk from './PropertyOccupancyDesk';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Choice={id:string;name:string};
type Directory={units:Choice[];principals:Choice[]};
type Receipt={id:string;unitId:string|null;ownerAccountId:string|null;effectiveOn:string;recordedAt:string;priorId:string|null};
type Period=Receipt & {untilOnExclusive:string|null};
type Timeline={asOf:string;primary:Period|null;timeline:Period[];ownershipEvidenceDeltaAvailable?:true};
type Snapshot=Timeline & {unitId:string};
type Draft={id:string;unitId:string;asOf:string;body:{ownerAccountId:string;effectiveOn:string;expectedPriorId:string|null;sourceConfirmed:true}};
const root='/api/modules/hoa-property-management/primary-owner-ledger';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const todayUtc=()=>new Date().toISOString().slice(0,10);
const ref=(id:string)=>'/'+encodeURIComponent(id);
const maxDate='2099-12-31';
const dateText=(value:string|null)=>value??'Not recorded';
class LedgerError extends Error {
  constructor(readonly status:number){
    super(({
      400:'Check the unit, date and confirmation.',
      401:'Sign in again.',
      403:'Current HOA manager access is required.',
      404:'This unit or account is no longer available.',
      409:'The ledger changed or the new date is out of order. Reload and verify the newest receipt before trying again.',
    } as Record<number,string>)[status]??'Could not confirm the operation.');
  }
}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new LedgerError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new LedgerError(403);
  if(!response.ok)throw new LedgerError(response.status);
  return await response.json() as T;
}

/** Mount only behind a verified server-side, unfenced HOA manager workspace. */
export default function PropertyOwnershipDesk({tenantId}:{tenantId:string}){
  return <Desk key={tenantId} tenantId={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [directory,setDirectory]=useState<Directory|null>(null);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [requestDay,setRequestDay]=useState(todayUtc);
  const [unitId,setUnitId]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [retry,setRetry]=useState<Draft|null>(null);
  const [importLocked,setImportLocked]=useState(false);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof LedgerError&&[401,403].includes(cause.status)){setSnapshot(null);setReceipt(null);setDirectory(null);}
        setError(cause instanceof LedgerError?cause.message:'Could not confirm the operation. Check the ledger before making a new entry.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const loadDirectory=useCallback(()=>void run(async signal=>{
    const data=await request<Directory>(tenantId,'/routing-options',signal);
    if(!signal.aborted)setDirectory(data);
  }),[run,tenantId]);
  useEffect(()=>{loadDirectory();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[loadDirectory]);
  async function read(unit:string,asOf:string,signal:AbortSignal){
    const timeline=await request<Timeline>(tenantId,ref(unit)+'?asOf='+encodeURIComponent(asOf),signal);
    if(!signal.aborted)setSnapshot({...timeline,unitId:unit});
  }
  function lookup(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!unitId||pending.current||importLocked)return;
    setSnapshot(null);setReceipt(null);
    void run(signal=>read(unitId,requestDay,signal));
  }
  function append(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      try{
        const posted=await request<Receipt>(tenantId,ref(draft.unitId)+'/transfers'+ref(draft.id),signal,draft.body);
        if(signal.aborted)return;
        pending.current=null;setRetry(null);setReceipt(posted);
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof LedgerError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status))setSnapshot(null);
          }else setRetry(draft);
        }
        throw cause;
      }
      // The exact receipt was recovered; a failed refresh cannot turn this write into a new draft.
      setSnapshot(null);
      await read(draft.unitId,draft.asOf,signal);
    });
  }
  function transfer(event:FormEvent<HTMLFormElement>,base:Snapshot){
    event.preventDefault();
    if(pending.current||importLocked)return;
    const data=new FormData(event.currentTarget);
    if(data.get('source')!=='on')return;
    setReceipt(null);
    append({id:crypto.randomUUID(),unitId:base.unitId,asOf:base.asOf,body:{
      ownerAccountId:String(data.get('principal')??''),effectiveOn:String(data.get('effective')??''),
      expectedPriorId:base.timeline[0]?.id??null,sourceConfirmed:true,
    }});
  }
  const newest=snapshot?.timeline[0];
  const name=(id:string|null)=>id?(directory?.principals.find(item=>item.id===id)?.name??'Previously assigned account'):'No account retained';
  const singleLocked=busy||Boolean(retry)||importLocked;
  return <section aria-label="Private property ownership desk" style={card}>
    <h2 style={{margin:0}}>Unit ownership designations</h2>
    <p>This is an internal designation, not proof of title. It does not change residency, account access or charges. No messages are sent.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}
    {!directory&&!busy&&<button type="button" style={buttonStyles.secondary} onClick={loadDirectory}>Reload authorized choices</button>}
    {retry&&<div style={card}><p>The original transfer may have been recorded. Retry it before making another entry.</p>
      <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>append(retry)}>Retry the same transfer</button></div>}
    {directory&&<form style={card} onSubmit={lookup}>
      <label style={field}>Property unit<select required value={unitId} disabled={singleLocked}
        onChange={event=>{setUnitId(event.target.value);setSnapshot(null);setReceipt(null);}}>
        <option value="">Select a unit</option>
        {directory.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label style={field}>Ownership as of<input required type="date" min="2000-01-01" max={maxDate} value={requestDay}
        disabled={singleLocked} onChange={event=>{setRequestDay(event.target.value);setSnapshot(null);setReceipt(null);}}/></label>
      <button disabled={singleLocked} style={buttonStyles.secondary}>Load ownership timeline</button>
    </form>}
    {unitId&&directory?.units.some(unit=>unit.id===unitId)&&<PropertyOccupancyDesk key={unitId} tenantId={tenantId} unitId={unitId} principals={directory.principals} units={directory.units} disabled={singleLocked}/>}
    {unitId&&directory?.units.some(unit=>unit.id===unitId)&&<PropertyUnitTimeZoneEntry tenantId={tenantId} unitId={unitId}/>}
    {receipt&&<section aria-label="Transfer receipt" style={card} role="status">
      <h3 style={{margin:0}}>Transfer recorded</h3>
      <span>{name(receipt.ownerAccountId)} · Effective <time dateTime={receipt.effectiveOn}>{receipt.effectiveOn}</time></span>
      <span style={wrap}>Receipt: {receipt.id}</span>
      {receipt.priorId&&<span style={wrap}>Prior receipt: {receipt.priorId}</span>}
    </section>}
    {snapshot&&<div style={card}>
      <section aria-label="Ownership on selected date">
        <h3 style={{margin:0}}>Primary designation on {snapshot.asOf}</h3>
        {snapshot.primary?<p>{name(snapshot.primary.ownerAccountId)} · Effective {snapshot.primary.effectiveOn}
          {snapshot.primary.untilOnExclusive&&' until '+snapshot.primary.untilOnExclusive+' (exclusive)'}</p>:<p>No primary designation recorded for this date.</p>}
      </section>
      <p style={wrap}><strong>Newest receipt:</strong> {newest?.id??'None'}{newest&&' · Effective '+newest.effectiveOn}</p>
      {newest&&newest.effectiveOn>todayUtc()&&<p>A future designation is already on the ledger. It is not the current designation.</p>}
      {newest?.effectiveOn===maxDate?<p>No later date is available on this ledger.</p>:
        <form key={snapshot.unitId+':'+(newest?.id??'new')} style={card} onSubmit={event=>transfer(event,snapshot)}>
          <h3 style={{margin:0}}>{newest?'Record a new effective transfer':'Record initial designation'}</h3>
          <label style={field}>Verified owner account<select name="principal" defaultValue="" required disabled={singleLocked}>
            <option value="" disabled>Select an active account</option>
            {directory?.principals.filter(person=>person.id!==newest?.ownerAccountId).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
          <label style={field}>Transfer effective date<input name="effective" type="date" min={newest?.effectiveOn??'2000-01-01'}
            max={maxDate} required disabled={singleLocked}/></label>
          {newest&&<small>Use a date after {dateText(newest.effectiveOn)}. This does not replace an earlier event.</small>}
          <label><input type="checkbox" name="source" required disabled={singleLocked}/> I verified the unit, designated owner and effective date against the association’s source records.</label>
          <button style={buttonStyles.primary} disabled={singleLocked}>Record verified designation</button>
        </form>}
      {snapshot.ownershipEvidenceDeltaAvailable===true&&<PropertyOwnershipEvidenceDelta
        key={snapshot.unitId+':'+snapshot.asOf+':'+(newest?.id??'none')} tenantId={tenantId} unitId={snapshot.unitId}/>}
      <section aria-label="Designation history">
        <h3>Immutable designation history</h3>
        {!snapshot.timeline.length?<p>No designations recorded.</p>:<ul style={{paddingInlineStart:20}}>
          {snapshot.timeline.map(row=><li key={row.id} style={wrap}><strong>{name(row.ownerAccountId)}</strong> · {row.effectiveOn}
            {row.untilOnExclusive?' until '+row.untilOnExclusive+' (exclusive)':' · No later entry'}
            <div>Receipt: {row.id}</div></li>)}
        </ul>}
      </section>
    </div>}
    {directory&&<PropertyOwnershipImport tenantId={tenantId} directory={directory}
      disabled={busy||Boolean(retry)} onLocked={setImportLocked}
      onDenied={()=>{setSnapshot(null);setReceipt(null);setDirectory(null);}}
      onCommitted={()=>{setSnapshot(null);setReceipt(null);}}
      onOpen={(unit,day)=>{if(pending.current)return;setUnitId(unit);setRequestDay(day);setSnapshot(null);setReceipt(null);void run(signal=>read(unit,day,signal));}}/>}
  </section>;
}
