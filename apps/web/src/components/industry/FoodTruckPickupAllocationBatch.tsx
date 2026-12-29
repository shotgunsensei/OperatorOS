'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPickupAllocationBatchEntry,type FoodPickupAllocationDesk} from '@/lib/auth';
import {currentPickupOccupancy,proposeUnallocatedPickupWindows} from './food-pickup-window-availability';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;entries:FoodPickupAllocationBatchEntry[]};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text};
const key=(t:FoodPickupAllocationDesk['tickets'][number])=>t.drawerId+':'+t.orderId;
const sameAction=(a:FoodPickupAllocationBatchEntry['input'],b:FoodPickupAllocationBatchEntry['input'])=>a.action===b.action&&a.revision===b.revision&&a.orderVersion===b.orderVersion&&
  (a.action!=='allocate'||b.action==='allocate'&&a.planRevision===b.planRevision&&a.slotStart===b.slotStart);
export default function FoodTruckPickupAllocationBatch({tenant,stop,station,desk,disabled,onBlocked,onRecorded}:{tenant:string;stop:string;station:string;desk:FoodPickupAllocationDesk|null;disabled:boolean;onBlocked:(v:boolean)=>void;onRecorded:()=>Promise<void>}){
  const storage='food-pickup-allocation-batch-v1:'+tenant+':'+stop+':'+station;
  const [proposalKeys,setProposalKeys]=useState<string[]>([]);
  const [selection,setSelection]=useState<Record<string,string>>({}),[reviewed,setReviewed]=useState(false),[pending,setPending]=useState<Marker|null>(null),
    [busy,setBusy]=useState(false),[storageBlocked,setStorageBlocked]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false);
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!Array.isArray(m.entries)||m.entries.length<2||m.entries.length>12)throw Error('Invalid marker');setPending(m);}}
    catch{setStorageBlocked(true);}},[storage]);
  const blocked=busy||!!pending||storageBlocked||Object.values(selection).some(Boolean);
  useEffect(()=>{onBlocked(blocked);return()=>onBlocked(false);},[blocked,onBlocked]);
  const selectedCount=Object.values(selection).filter(Boolean).length;
  const occupancy=desk?currentPickupOccupancy(desk):null;
  const unallocated=desk?.tickets.filter(t=>t.allocation===null&&t.availableForMenu&&!t.assignedElsewhere&&!t.stockClaimPending)??[];
  useEffect(()=>{setProposalKeys([]);},[desk]);
  function propose(){if(!desk||busy||disabled||storageBlocked||pending||selectedCount||getActiveTenantId()!==tenant||!navigator.onLine)return;
    const planned=proposeUnallocatedPickupWindows(desk,proposalKeys);
    if(!planned){setMessage('The selected tickets do not all fit the currently reviewed future windows. No slot changes drafted or recorded.');return;}
    setSelection(planned);setProposalKeys([]);setReviewed(false);setMessage('Drafted '+Object.keys(planned).length+' exact slot assignments in your selected order. Review or change each proposed slot before recording the native batch.');
  }
  function prepare():Marker|null{
    if(!desk||!reviewed||selectedCount<2||selectedCount>12)return null;
    const entries:FoodPickupAllocationBatchEntry[]=[];
    for(const [ticketKey,v] of Object.entries(selection)){
      if(!v)continue;const t=desk.tickets.find(t=>key(t)===ticketKey);
      if(!t||t.stockClaimPending||t.assignedElsewhere)return null;
      const base={revision:t.revision,orderVersion:t.version};
      if(v==='release'){if(!t.allocation)return null;entries.push({drawerId:t.drawerId,orderId:t.orderId,operationId:crypto.randomUUID(),input:{...base,action:'release'}});}
      else{const slot=v.slice('allocate:'.length);if(!v.startsWith('allocate:')||!desk.canAllocate||!t.availableForMenu||!desk.choices.some(c=>c.start===slot)||occupancy?.find(c=>c.start===slot)?.future===false)return null;
        entries.push({drawerId:t.drawerId,orderId:t.orderId,operationId:crypto.randomUUID(),input:{...base,action:'allocate',planRevision:desk.planRevision,slotStart:slot}});}
    }
    return {id:crypto.randomUUID(),entries};
  }
  async function record(){
    if(lock.current||storageBlocked||disabled||!navigator.onLine||getActiveTenantId()!==tenant)return;
    const m=pending??prepare();if(!m){setMessage('Select and review at least two current eligible pickup changes.');return;}
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setStorageBlocked(true);return;}
    lock.current=true;setBusy(true);setMessage('');
    try{
      const r=await api.recordPickupAllocationBatch(tenant,stop,station,m.id,m.entries);
      if(getActiveTenantId()!==tenant||r.id!==m.id||r.stopId!==stop||r.stationId!==station||r.results.length!==m.entries.length||r.entries.length!==m.entries.length||
        !m.entries.every(e=>r.entries.some(x=>x.drawerId===e.drawerId&&x.orderId===e.orderId&&x.operationId===e.operationId&&sameAction(x.input,e.input))&&
          r.results.some(x=>x.drawerId===e.drawerId&&x.orderId===e.orderId&&x.operationId===e.operationId&&x.value.revision===e.input.revision+1&&x.value.action===e.input.action&&
          (e.input.action!=='allocate'||x.value.planRevision===e.input.planRevision&&x.value.localStart===e.input.slotStart))))throw Error('Wrong batch receipt');
      sessionStorage.removeItem(storage);setPending(null);setSelection({});setReviewed(false);setMessage('Original pickup batch recorded: '+r.results.length+' internal slots. No payment or messages sent.');await onRecorded();
    }catch(error){
      const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
      if(['PICKUP_ALLOCATION_CHANGED','PICKUP_ALLOCATION_FULL','PICKUP_ALLOCATION_PLAN','PICKUP_ALLOCATION_MENU','PICKUP_ALLOCATION_NOT_HELD','PICKUP_ALLOCATION_STOCK_CLAIM','PICKUP_ALLOCATION_OFFLINE'].includes(code)){
        try{sessionStorage.removeItem(storage);setPending(null);setSelection({});setReviewed(false);}catch{setStorageBlocked(true);}
        setMessage('The entire batch was rejected. No partial changes were recorded; refresh and review the current slots.');await onRecorded();
      }else setMessage('Original pickup batch confirmation is uncertain. Retry only this saved reference.');
    }finally{lock.current=false;setBusy(false);}
  }
  return <details><summary>Batch pickup slot changes</summary><section aria-label="Batch pickup slot changes" style={{...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <p>Choose separate internal slot actions for 2–12 held unpaid tickets. Releases are applied first; all changes succeed together or none do. Full slots and private stock claims remain protected. This does not book public orders or contact customers.</p>
    {message&&<p role="status">{message}</p>}{storageBlocked&&<p role="alert">Saved batch storage unavailable. Do not repeat an uncertain batch.</p>}
    {pending?<button type="button" style={button} disabled={busy||disabled||storageBlocked} onClick={()=>void record()}>Retry original pickup slot batch</button>:<>
      {desk?.canAllocate&&occupancy&&unallocated.length>=2&&!selectedCount&&<section aria-label="Plan selected unassigned pickup tickets" style={{...cardStyle,display:'grid',gap:8,minWidth:0}}>
        <strong>Fit selected pickups into the next available windows</strong><p>Select tickets in the order you agreed with your customers. The desk proposes the earliest observed limits that fit every selected ticket, without moving existing allocations or reserving anything yet.</p>
        {unallocated.map(t=><label key={key(t)} style={{minHeight:44,display:'flex',alignItems:'center',gap:8}}><input type="checkbox" checked={proposalKeys.includes(key(t))} disabled={busy||disabled||storageBlocked||proposalKeys.length>=12&&!proposalKeys.includes(key(t))} onChange={e=>{const k=key(t),checked=e.currentTarget.checked;setProposalKeys(prev=>checked?[...prev,k]:prev.filter(v=>v!==k));setMessage('');}}/> Select unassigned pickup {t.orderId.slice(-6).toUpperCase()}{proposalKeys.includes(key(t))?' · #'+(proposalKeys.indexOf(key(t))+1):''}</label>)}
        <button type="button" style={button} disabled={busy||disabled||storageBlocked||proposalKeys.length<2} onClick={propose}>Draft earliest available pickup windows</button>
        {proposalKeys.length>0&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>setProposalKeys([])}>Clear proposed pickup tickets</button>}
      </section>}
      {desk?.tickets.filter(t=>!t.stockClaimPending&&!t.assignedElsewhere&&(t.allocation||desk.canAllocate&&t.availableForMenu)).map(t=><label key={key(t)}>Ticket {t.orderId.slice(-6).toUpperCase()}{t.allocation?' - currently '+t.allocation.localStart:''}
        <select aria-label={'Batch action for ticket '+t.orderId.slice(-6).toUpperCase()} style={field} value={selection[key(t)]??''} disabled={busy||disabled||storageBlocked||(!selection[key(t)]&&selectedCount>=12)}
          onChange={e=>{const value=e.target.value;setProposalKeys([]);setSelection(prev=>({...prev,[key(t)]:value}));setReviewed(false);}}>
          <option value="">No change</option>{t.allocation&&<option value="release">Release current slot</option>}
          {desk.canAllocate&&t.availableForMenu&&desk.choices.filter(c=>c.start!==t.allocation?.localStart).map(c=>{const row=occupancy?.find(r=>r.start===c.start);return <option key={c.start} value={'allocate:'+c.start} disabled={row?.future===false}>{t.allocation?'Move to':'Assign'} {c.start}-{c.end}{row?' · '+(row.future?row.remaining+' open before batch':'Elapsed'):''}</option>;})}
        </select></label>)}
      {selectedCount>0&&<><p>{selectedCount} selected changes</p><label><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} disabled={busy||disabled||storageBlocked}/> I reviewed every selected ticket and slot change.</label>
        <button type="button" style={button} disabled={busy||disabled||storageBlocked||!reviewed||selectedCount<2} onClick={()=>void record()}>Record reviewed pickup slot batch</button>
        <button type="button" style={button} disabled={busy||disabled} onClick={()=>{setSelection({});setReviewed(false);}}>Clear pickup batch selection</button></>}
    </>}
  </section></details>;
}
