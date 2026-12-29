'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPickupAllocation,type FoodPickupAllocationAction,type FoodPickupAllocationDesk} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckPickupCancellation from './FoodTruckPickupCancellation';
import FoodTruckPickupAllocationBatch from './FoodTruckPickupAllocationBatch';
import {currentPickupOccupancy,pickupChoiceAvailability} from './food-pickup-window-availability';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={width:'100%',boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
type Ticket=FoodPickupAllocationDesk['tickets'][number];
type Work=()=>Promise<void>;
type Marker={tenant:string;stop:string;station:string;drawerId:string;orderId:string;operationId:string;actorId:string;input:FoodPickupAllocationAction};
const uuid=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const validMarker=(m:Marker,tenant:string)=>!!m&&m.tenant===tenant&&typeof m.stop==='string'&&typeof m.station==='string'&&typeof m.drawerId==='string'&&typeof m.orderId==='string'&&uuid(m.operationId)&&uuid(m.actorId)&&
  !!m.input&&m.input.expectedActorId===m.actorId&&Number.isInteger(m.input.revision)&&m.input.revision>=0&&Number.isInteger(m.input.orderVersion)&&m.input.orderVersion>=1&&
  (m.input.action==='release'||m.input.action==='allocate'&&Number.isInteger(m.input.planRevision)&&m.input.planRevision>=1&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(m.input.slotStart));
const sameInput=(a:FoodPickupAllocationAction,b:FoodPickupAllocationAction)=>a.action===b.action&&a.revision===b.revision&&a.orderVersion===b.orderVersion&&
  (a.action!=='allocate'||b.action==='allocate'&&a.planRevision===b.planRevision&&a.slotStart===b.slotStart);
const exactValue=(value:FoodPickupAllocation,m:Marker)=>!!value&&value.action===m.input.action&&value.revision===m.input.revision+1&&
  (m.input.action!=='allocate'||value.planRevision===m.input.planRevision&&value.localStart===m.input.slotStart)&&
  Number.isFinite(Date.parse(value.slotStart))&&Number.isFinite(Date.parse(value.slotEnd))&&Number.isFinite(Date.parse(value.recordedAt));

const ref=(id:string)=>id.slice(-6).toUpperCase();
const allocationErrorCode=(cause:unknown):string=>
  cause&&typeof cause==='object'&&'code' in cause&&typeof cause.code==='string'?cause.code:'';
function allocationErrorText(cause:unknown):string {
  switch(allocationErrorCode(cause)){
    case 'PICKUP_ALLOCATION_STOCK_CLAIM': return 'Release this ticket’s private stock claim before moving or releasing its pickup slot.';
    case 'PICKUP_ALLOCATION_FULL': return 'This slot is at its planned limit. Choose another window.';
    case 'PICKUP_ALLOCATION_NOT_HELD': return 'This ticket is no longer unpaid and held. Refresh the ticket list.';
    case 'PICKUP_ALLOCATION_OFFLINE': return 'The drawer has offline work pending. Reconcile it before assigning a slot.';
    case 'PICKUP_ALLOCATION_CHANGED': return 'The held ticket or prior allocation changed. Reload and review again.';
    case 'PICKUP_ALLOCATION_PLAN': return 'The current pickup plan or slot changed. Reload the plan before assigning.';
    case 'PICKUP_ALLOCATION_MENU': return 'This held ticket does not match the current reviewed pickup menu.';
    case 'PICKUP_ALLOCATION_CONFLICT': return 'The ticket or request already has different slot evidence. Reload before trying again.';
    case 'PICKUP_ALLOCATION_NOT_FOUND': return 'This pickup ticket or plan is no longer available to your account.';
    default: return 'Could not confirm the internal pickup allocation.';
  }
}

export default function FoodTruckPickupAllocations({tenant,stop,station}:{tenant:string;stop:string;station:string}){
  const [desk,setDesk]=useState<FoodPickupAllocationDesk|null>(null);
  const [selected,setSelected]=useState('');
  const [pending,setPending]=useState<Marker|null>(null);
  const [storageBlocked,setStorageBlocked]=useState(true);
  const storage='food-single-pickup-allocation-v1:'+tenant;
  useEffect(()=>{setPending(null);setStorageBlocked(true);try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!validMarker(m,tenant)||m.stop!==stop||m.station!==station)return;setPending(m);}setStorageBlocked(false);}catch{/* Stop further slot changes until the saved command can be verified. */}},[storage,tenant,stop,station]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const lock=useRef(false);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [cancelBlocked,setCancelBlocked]=useState(false);
  const disabled=!!pending||busy||batchBlocked||cancelBlocked||storageBlocked;
  const occupancy=desk?currentPickupOccupancy(desk):null;
  const ticket=desk?.tickets.find(t=>t.drawerId+':'+t.orderId===selected);
  // Only a validated current occupancy read may disable every choice. A
  // missing/invalid read leaves the existing authoritative write check intact.
  const noEligibleWindow=!!desk&&!!ticket&&!!occupancy&&desk.choices.length>0&&
    desk.choices.every(slot=>pickupChoiceAvailability(occupancy,slot,ticket)?.eligible===false);
  const run=async(work:Work)=>{
    if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(allocationErrorText(e));}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async()=>{
    try{setDesk(await api.pickupAllocations(tenant,stop,station));}
    catch{
      setDesk(null);
      setError('Could not refresh held pickup tickets. Load held pickup tickets again before changing a slot.');
    }
  };
  function clear(m:Marker){
    const raw=sessionStorage.getItem(storage);
    if(!raw||JSON.stringify(JSON.parse(raw))!==JSON.stringify(m))throw Error('Saved command changed');
    sessionStorage.removeItem(storage);setPending(null);
  }
  async function inspect(m:Pick<Marker,'drawerId'|'orderId'|'operationId'>){
    const r=await api.pickupAllocationCommand(tenant,stop,station,m.drawerId,m.orderId,m.operationId);
    if(getActiveTenantId()!==tenant||!navigator.onLine||r.tenantId!==tenant||r.stopId!==stop||r.stationId!==station||r.drawerId!==m.drawerId||
      r.orderId!==m.orderId||r.operationId!==m.operationId||!uuid(r.actorId))throw Error('Exact actor and slot command unavailable');
    return r;
  }
  async function persist(m:Marker,checked=false){
    if(!validMarker(m,tenant)||m.stop!==stop||m.station!==station||JSON.stringify(JSON.parse(sessionStorage.getItem(storage)??'null'))!==JSON.stringify(m))throw Error('Saved slot action unavailable');
    try{
      if(!checked){
        const r=await inspect(m);
        if(r.actorId!==m.actorId)throw Error('Original actor changed');
        if(r.state==='recorded'){
          if(!r.input||!sameInput(r.input,m.input)||!r.value||!exactValue(r.value,m))throw Error('Original slot receipt mismatch');
          clear(m);
          // Reload lost the local selection. Only restore the verified original
          // ticket; actions remain absent until the fresh desk includes it.
          setSelected(m.drawerId+':'+m.orderId);
          setNotice(m.input.action==='allocate'?'Internal slot recorded. Original pickup slot action recovered. No payment or message was sent.':'Internal slot released. Original pickup slot action recovered.');await load();return;
        }
        if(r.state!=='not_recorded'||r.input!==null||r.value!==null)throw Error('Original slot evidence unavailable');
      }
      const value=await api.recordPickupAllocation(tenant,stop,station,m.drawerId,m.orderId,m.operationId,m.input);
      if(getActiveTenantId()!==tenant||!navigator.onLine||!exactValue(value,m))throw Error('Original slot receipt mismatch');
      clear(m);
      setSelected(m.drawerId+':'+m.orderId);
      setNotice(m.input.action==='allocate'?'Internal slot recorded. No payment, order, or message was sent.':'Internal slot released.');
      await load();
    }catch(e){
      const code=allocationErrorCode(e);
      if(['PICKUP_ALLOCATION_CHANGED','PICKUP_ALLOCATION_FULL','PICKUP_ALLOCATION_PLAN','PICKUP_ALLOCATION_MENU','PICKUP_ALLOCATION_NOT_HELD','PICKUP_ALLOCATION_STOCK_CLAIM','PICKUP_ALLOCATION_OFFLINE'].includes(code)){
        clear(m);if(code!=='PICKUP_ALLOCATION_FULL')setDesk(null);
      }
      throw e;
    }
  }
  function save(current:Ticket,action:FoodPickupAllocationAction){
    if(disabled||current.stockClaimPending)return;
    void run(async()=>{
      setNotice('');
      const original={drawerId:current.drawerId,orderId:current.orderId,operationId:crypto.randomUUID()};
      const r=await inspect(original);
      if(r.state!=='not_recorded'||r.input!==null||r.value!==null||sessionStorage.getItem(storage)!==null)throw Error('Another slot action must be resolved first');
      const m:Marker={tenant,stop,station,...original,actorId:r.actorId,input:{...action,expectedActorId:r.actorId}};
      sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);
      await persist(m,true);
    });
  }
  function allocate(e:FormEvent<HTMLFormElement>,current:Ticket){
    e.preventDefault();
    const slot=String(new FormData(e.currentTarget).get('window')??'');
    const window=desk?.choices.find(choice=>choice.start===slot);
    if(!desk?.canAllocate||!current.availableForMenu||current.assignedElsewhere||!window)return;
    if(pickupChoiceAvailability(occupancy,window,current)?.eligible===false){setError('This window was full or elapsed at the last check. Refresh current tickets before changing its slot.');return;}
    save(current,{action:'allocate',revision:current.revision,orderVersion:current.version,planRevision:desk.planRevision,slotStart:slot});
  }
  return <section aria-label="Assign held pickup ticket" style={panel}>
    <h4>Assign held pickup ticket</h4>
    <p>Use a pickup ticket already held at this station. This records an internal slot only; it does not collect money, place an order, or contact anyone.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {storageBlocked&&<p role="alert">Saved pickup allocation belongs to another station or is unreadable. Resolve the original reference before recording another slot.</p>}
    {pending&&<div><p role="status">The allocation is unconfirmed. Check and retry the same action before submitting another.</p>
      <button type="button" style={button} disabled={busy||storageBlocked} onClick={()=>void run(()=>persist(pending))}>Retry original pickup slot action</button></div>}
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(load)}>{desk?'Refresh held pickup tickets':'Load held pickup tickets'}</button>
    {occupancy&&occupancy.length>0&&<section aria-label="Current native pickup slot admission" style={panel}><strong>Current internal slot admission</strong><p>At the last read, all nonvoided latest allocations overlapping this station’s windows are counted, including paid and earlier plan revisions. This is not a public booking or a promise of remaining capacity; the native write checks again.</p>
      {occupancy.map(row=><div key={row.start}><strong>{row.start}–{row.end}</strong> · {row.used}/{row.limit} reserved · {row.future?(row.remaining?row.remaining+' open at check':'Full at check'):'Elapsed'}</div>)}
    </section>}
    {desk&&!desk.canAllocate&&<p>New slots are unavailable until the current plan and matching station menu are reviewed.</p>}
    {desk?.truncated&&<p>Showing the 30 newest eligible held pickup tickets.</p>}
    {desk?.tickets.length===0&&<p>No fully unpaid held pickup tickets.</p>}
    {desk&&desk.tickets.length>0&&<label>Held pickup ticket
      <select style={input} value={selected} disabled={disabled} onChange={e=>{setSelected(e.currentTarget.value);setNotice('');}}>
        <option value="">Choose a held pickup ticket</option>{desk.tickets.map(t=><option key={t.drawerId+':'+t.orderId} value={t.drawerId+':'+t.orderId}>
          Ticket {ref(t.orderId)}{t.allocation?' · Slot '+t.allocation.localStart:''}
        </option>)}
      </select>
    </label>}
    {ticket&&<>
      {ticket.allocation&&<p>Recorded slot {ticket.allocation.localStart} local · Plan revision {ticket.allocation.planRevision}</p>}
      {ticket.assignedElsewhere&&<p>This ticket has a future slot on another stop. Release it at that stop first.</p>}
      {desk?.canAllocate&&!ticket.availableForMenu&&<p>The ticket’s original menu does not match the reviewed menu. Its price has not changed.</p>}
      {ticket.stockClaimPending&&<p role="status">Release this ticket’s private stock claim before moving or releasing its pickup slot. Then refresh held pickup tickets.</p>}
      {desk?.canAllocate&&ticket.availableForMenu&&!ticket.assignedElsewhere&&!ticket.stockClaimPending&&<form key={ticket.orderId+':'+ticket.revision}
        aria-label="Assign pickup slot" style={{display:'grid',gap:8}} onSubmit={e=>allocate(e,ticket)}>
        <label>Pickup slot<select style={input} name="window" required defaultValue="" disabled={disabled}>
          <option value="">Choose a planned window</option>{desk.choices.map(slot=>{const current=pickupChoiceAvailability(occupancy,slot,ticket);return <option key={slot.start} value={slot.start} disabled={current?.eligible===false}>
            {slot.start}–{slot.end} local · Limit {slot.limit}{current?current.row.future?' · '+current.remaining+' open for this ticket at check':' · Elapsed':''}
          </option>;})}
        </select></label>
        {noEligibleWindow&&<p role="status">No eligible pickup window for this ticket at the last check. Refresh held pickup tickets before trying again.</p>}
        <button style={button} disabled={disabled||noEligibleWindow}>{ticket.allocation?'Move pickup slot':'Assign pickup slot'}</button>
      </form>}
      {ticket.allocation&&!ticket.stockClaimPending&&<button type="button" style={button} disabled={disabled} onClick={()=>save(ticket,{
        action:'release',revision:ticket.revision,orderVersion:ticket.version})}>Release pickup slot</button>}
    </>}
    <FoodTruckPickupCancellation tenant={tenant} stop={stop} station={station} ticket={ticket} disabled={!!pending||busy||batchBlocked||storageBlocked} onBlocked={setCancelBlocked} onRecorded={load}/>
    <FoodTruckPickupAllocationBatch tenant={tenant} stop={stop} station={station} desk={desk} disabled={!!pending||busy||cancelBlocked||storageBlocked} onBlocked={setBatchBlocked} onRecorded={load}/>
  </section>;
}
