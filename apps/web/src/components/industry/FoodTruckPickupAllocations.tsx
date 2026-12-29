'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodPickupAllocationAction,type FoodPickupAllocationDesk} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckPickupCancellation from './FoodTruckPickupCancellation';
import FoodTruckPickupAllocationBatch from './FoodTruckPickupAllocationBatch';
import {currentPickupOccupancy,pickupChoiceAvailability} from './food-pickup-window-availability';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={width:'100%',boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
type Ticket=FoodPickupAllocationDesk['tickets'][number];
type Work=()=>Promise<void>;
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
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const lock=useRef(false);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [cancelBlocked,setCancelBlocked]=useState(false);
  const disabled=!!pending||busy||batchBlocked||cancelBlocked;
  const occupancy=desk?currentPickupOccupancy(desk):null;
  const ticket=desk?.tickets.find(t=>t.drawerId+':'+t.orderId===selected);
  const run=async(work:Work)=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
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
  function save(current:Ticket,action:FoodPickupAllocationAction){
    if(disabled||current.stockClaimPending)return;
    const command=crypto.randomUUID();
    const work=async()=>{
      try{await api.recordPickupAllocation(tenant,stop,station,current.drawerId,current.orderId,command,action);}
      catch(e){
        const code=allocationErrorCode(e);
        if(code&&!code.endsWith('_RETRY')){setPending(null);if(code!=='PICKUP_ALLOCATION_FULL')setDesk(null);}
        throw e;
      }
      setPending(null);
      setNotice(action.action==='allocate'?'Internal slot recorded. No payment, order, or message was sent.':'Internal slot released.');
      await load();
    };
    void run(async()=>{setNotice('');setPending(()=>work);await work();});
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
    {pending&&<div><p role="status">The allocation is unconfirmed. Retry the same action before submitting another.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original pickup slot action</button></div>}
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
        <button style={button} disabled={disabled}>{ticket.allocation?'Move pickup slot':'Assign pickup slot'}</button>
      </form>}
      {ticket.allocation&&!ticket.stockClaimPending&&<button type="button" style={button} disabled={disabled} onClick={()=>save(ticket,{
        action:'release',revision:ticket.revision,orderVersion:ticket.version})}>Release pickup slot</button>}
    </>}
    <FoodTruckPickupCancellation tenant={tenant} stop={stop} station={station} ticket={ticket} disabled={!!pending||busy||batchBlocked} onBlocked={setCancelBlocked} onRecorded={load}/>
    <FoodTruckPickupAllocationBatch tenant={tenant} stop={stop} station={station} desk={desk} disabled={!!pending||busy||cancelBlocked} onBlocked={setBatchBlocked} onRecorded={load}/>
  </section>;
}
