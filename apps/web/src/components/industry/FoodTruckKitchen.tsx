'use client';

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { getActiveTenantId, foodRegisterApi as api, type FoodKitchenLane, type FoodKitchenCursor, type FoodKitchenAssignment, type FoodKitchenState, type FoodKitchenCommand, type FoodKitchenTicket, type FoodKitchenActionReceipt } from '@/lib/auth';
import {clearKitchenActionMarker,markerLane,pendingKitchenCommand,readKitchenActionMarker,retainKitchenActionMarker,
  verifyKitchenActionReceipt,verifyKitchenReceiptState,type KitchenActionMarker,type KitchenActionRecovery} from './food-kitchen-action-recovery';
import FoodTruckKitchenExpedite from './FoodTruckKitchenExpedite';
import FoodTruckKitchenPrepSlip from './FoodTruckKitchenPrepSlip';
import FoodTruckKitchenDelay from './FoodTruckKitchenDelay';
import FoodTruckKitchenDelayBatch from './FoodTruckKitchenDelayBatch';
import FoodTruckKitchenStaffSwap from './FoodTruckKitchenStaffSwap';
import FoodTruckKitchenReadyBatch from './FoodTruckKitchenReadyBatch';
import {readReadyBatch,type KitchenReadyBatchMarker} from './food-kitchen-ready-batch';
import FoodTruckExpo from './FoodTruckExpo';
import {buildFoodPrepTally,prepTallyTicketKey} from './food-kitchen-prep-tally';
import {prepWaitMinutes,prepWaitMatches,prepWaitSummary,type PrepWaitBand} from './food-kitchen-wait';
import { buttonStyles, cardStyle, semantic } from '@/lib/design-tokens';

const panel={...cardStyle,minWidth:0,display:'grid',gap:12,padding:'clamp(12px, 3vw, 20px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46} satisfies CSSProperties;
const input={boxSizing:'border-box',width:'100%',minHeight:46,border:'1px solid '+semantic.border,
  borderRadius:6,padding:8,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const ticketNumber=(ticket:FoodKitchenTicket)=>ticket.orderId.slice(-6).toUpperCase();
const hasAllergyNote=(ticket:FoodKitchenTicket)=>ticket.lines.some(line=>typeof line.allergyNotes==='string'&&line.allergyNotes.trim());
const prepItemText=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').trim().replace(/\s+/g,' ').toLowerCase();
function matchesPrepLine(line:FoodKitchenTicket['lines'][number],terms:string[]){
  if(!terms.length)return false;
  const label=prepItemText([line.name,line.variantName].filter(value=>typeof value==='string').join(' '));
  return terms.every(term=>label.includes(term));
}
const exactIdentity=(ticket:FoodKitchenTicket)=>[ticket.drawerId,ticket.orderId,ticket.revision].join(':');
const team=(lane:FoodKitchenLane['lane'])=>lane==='hot'?'Hot prep':'Cold prep';
const key=(lane:FoodKitchenLane)=>lane.stationId+':'+lane.lane;
const errorCode=(error:unknown)=>error&&typeof error==='object'&&'code' in error?error.code:null;
const responseText=(error:unknown,fallback:string)=>error&&typeof error==='object'&&'error' in error&&typeof error.error==='string'?error.error:fallback;

export default function FoodTruckKitchen({tenant,canManage,initialLane}:{tenant:string;canManage:boolean;initialLane?:FoodKitchenLane}) {
  const [lobby,setLobby]=useState<Awaited<ReturnType<typeof api.kitchenLanes>>|null>(null);
  const [after,setAfter]=useState<string>();
  const [selected,setSelected]=useState(initialLane?key(initialLane):'');
  const [exactStation,setExactStation]=useState(initialLane?.stationId);
  const [recovery,setRecovery]=useState<KitchenActionRecovery>({loaded:false,marker:null,blocked:false});
  const [recoveryTenant,setRecoveryTenant]=useState('');
  const [actionInProgress,setActionInProgress]=useState(false);
  const [batchMarker,setBatchMarker]=useState<KitchenReadyBatchMarker|null>(null),[batchStorageBlocked,setBatchStorageBlocked]=useState(false);
  useEffect(()=>{
    const saved=readKitchenActionMarker(tenant);
    setRecovery(saved);setRecoveryTenant(tenant);setActionInProgress(false);setLobby(null);setAfter(undefined);
    const batch=readReadyBatch(tenant);setBatchMarker(batch.marker);setBatchStorageBlocked(batch.blocked);
    setSelected(saved.marker?markerLane(saved.marker):batch.marker?batch.marker.station+':'+batch.marker.lane:initialLane?key(initialLane):'');
    setExactStation(initialLane?(saved.marker?markerLane(saved.marker).split(':')[0]:batch.marker?.station??initialLane.stationId):undefined);
  },[tenant,initialLane]);
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    void (exactStation?api.exactStationKitchenLanes(tenant,exactStation,c.signal):api.kitchenLanes(tenant,after,c.signal)).then(result=>{
      if(exactStation&&(result.nextCursor||result.lanes.some(l=>l.stationId!==exactStation)))throw Error('The requested station lanes could not be verified.');
      if(!c.signal.aborted)setLobby(result);
    }).catch(e=>{if(!c.signal.aborted){setLobby(null);setError(responseText(e,'Could not load available prep lanes.'));}});
    return ()=>c.abort();
  },[tenant,after,revision,exactStation]);
  const active=lobby?.lanes.find(row=>key(row)===selected);
  const marker=recovery.marker?.tenant===tenant?recovery.marker:null;
  const laneLocked=!!marker||!!batchMarker||actionInProgress;
  const load=(cursor?:string)=>{
    if(laneLocked&&active)return;
    setAfter(cursor);setLobby(null);setSelected(marker?markerLane(marker):batchMarker?batchMarker.station+':'+batchMarker.lane:exactStation?selected:'');setError('');setRevision(v=>v+1);
  };
  return <section aria-label="Kitchen" style={panel}>
    <header><h2 style={{margin:0}}>Kitchen</h2><p>Only paid tickets appear here. Choose a prep lane to see its work.</p></header>
    {error&&<p role="alert">{error}</p>}
    {!lobby&&!error&&<p role="status">Loading prep lanes…</p>}
    {lobby?.lanes.length===0&&<p>{exactStation?'No authorized prep lanes remain for this exact station.':'No prep lanes are available to your account on this page.'}</p>}
    {lobby&&lobby.lanes.length>0&&<label>Prep lane<select style={input} value={active?selected:''} disabled={laneLocked} onChange={e=>setSelected(e.currentTarget.value)}>
      <option value="">Choose a prep lane</option>
      {lobby.lanes.map(lane=><option key={key(lane)} value={key(lane)}>{lane.label} · {team(lane.lane)}</option>)}
    </select></label>}
    {laneLocked&&<p role="status">Finish confirming the ticket action before changing prep lanes.{!active?' Find the original lane on this list; if assignment was removed, ask your manager.':''}</p>}
    {batchStorageBlocked&&<p role="alert">Saved ready batch storage unavailable; prep changes are blocked.</p>}
    {recovery.blocked&&<p role="alert">Saved prep action storage is unavailable or unreadable. Prep changes are blocked in this browser; do not clear or repeat an uncertain physical action.</p>}
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <button type="button" style={button} disabled={laneLocked&&!!active} onClick={()=>load()}>Refresh prep lanes</button>
      {exactStation&&<button type="button" style={button} disabled={laneLocked||recovery.blocked||batchStorageBlocked} onClick={()=>{setExactStation(undefined);setSelected('');setAfter(undefined);setLobby(null);setRevision(v=>v+1);}}>All accessible prep lanes</button>}
      {lobby?.nextCursor&&<button type="button" style={button} disabled={laneLocked&&!!active} onClick={()=>load(lobby.nextCursor!)}>More stations</button>}
    </div>
    {canManage&&lobby&&!laneLocked&&!recovery.blocked&&!batchStorageBlocked&&<FoodTruckExpo key={tenant} tenant={tenant} stations={Array.from(new Map(lobby.lanes.map(l=>[l.stationId,{stationId:l.stationId,label:l.label}])).values())}/>}
    {active&&recovery.loaded&&recoveryTenant===tenant&&<Queue key={tenant+':'+key(active)} tenant={tenant} active={active} canManage={canManage}
      initialMarker={marker&&markerLane(marker)===key(active)?marker:null} storageBlocked={recovery.blocked||batchStorageBlocked||!!marker&&markerLane(marker)!==key(active)}
      onRecoveryChange={setRecovery} onActionBusy={setActionInProgress} onBatchMarker={setBatchMarker}/>}
  </section>;
}

function PickupWindow({window}:{window:NonNullable<FoodKitchenTicket['pickupWindow']>}){
  if(window.state==='unassigned')return <p style={{margin:0}}>Pickup slot released; no assigned window.</p>;
  if(window.state==='review_required'||!('start' in window))return <p style={{margin:0}}>Pickup window needs manager verification.</p>;
  return <div style={{display:'grid',gap:4,minWidth:0,overflowWrap:'anywhere',borderInlineStart:'3px solid '+semantic.accent,paddingInlineStart:8}}>
    <strong>{window.state==='historical'?'Previously recorded pickup window — manager review needed.':'Recorded pickup window'}</strong>
    <span>{window.date} · <time dateTime={window.start}>{window.localStart}</time>–<time dateTime={window.end}>{window.localEnd}</time> · {window.timezone}</span>
    <small>Original internal allocation only; not a new booking or customer confirmation.</small>
  </div>;
}

function Queue({tenant,active,canManage,initialMarker,storageBlocked,onRecoveryChange,onActionBusy,onBatchMarker}:{tenant:string;active:FoodKitchenLane;canManage:boolean;
  initialMarker:KitchenActionMarker|null;storageBlocked:boolean;onRecoveryChange:(value:KitchenActionRecovery)=>void;onActionBusy:(busy:boolean)=>void;onBatchMarker:(m:KitchenReadyBatchMarker|null)=>void}) {
  const [state,setState]=useState<FoodKitchenState>('active');
  const [allergyOnly,setAllergyOnly]=useState(false);
  const [waitBand,setWaitBand]=useState<PrepWaitBand>(0),[queueClock,setQueueClock]=useState<number|null>(null);
  const [ticketQuery,setTicketQuery]=useState('');
  const [wholeLaneSearch,setWholeLaneSearch]=useState('');
  const [itemQuery,setItemQuery]=useState('');
  const itemFilter=useRef<HTMLInputElement>(null);
  const [after,setAfter]=useState<FoodKitchenCursor|null>(null);
  const [view,setView]=useState<Awaited<ReturnType<typeof api.kitchenQueue>>|null>(null);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [offline,setOffline]=useState(false);
  const [viewGeneration,setViewGeneration]=useState<number|null>(null);
  const fresh=useRef(false);
  const [pending,setPending]=useState<KitchenActionMarker|null>(initialMarker);
  const [retryAllowed,setRetryAllowed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [readyBatchBlocked,setReadyBatchBlocked]=useState(false);
  const [staffEpoch,setStaffEpoch]=useState(0);
  const [actionError,setActionError]=useState('');
  const [status,setStatus]=useState('');
  const writing=useRef(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const generation=useRef(0);
  const focusRequest=useRef<number|null>(null);
  const automaticFocus=useRef(false);
  const firstHeading=useRef<HTMLHeadingElement|null>(null);
  const ticketHeadings=useRef(new Map<string,HTMLHeadingElement>());
  const [focusTarget,setFocusTarget]=useState<string|null>(null);
  const currentView=viewGeneration===refresh&&!offline;
  const isCurrent=()=>fresh.current&&navigator.onLine;
  const showingAllergyNotes=state==='active'&&allergyOnly;
  const pageTickets=view?.tickets??[];
  const allergyPage=showingAllergyNotes?pageTickets.filter(hasAllergyNote):pageTickets;
  const waitSummary=state==='active'&&currentView&&queueClock!==null?prepWaitSummary(pageTickets,queueClock):null;
  const ageMatches=(ticket:FoodKitchenTicket)=>!waitBand||(queueClock!==null&&prepWaitMatches(ticket.queuedAt,queueClock,waitBand));
  const agePage=waitBand&&state==='active'?(currentView?allergyPage.filter(ageMatches):[]):allergyPage;
  const search=ticketQuery.trim().toUpperCase();
  const validSearch=/^[0-9A-F]{6}$/.test(search);
  const matches=search&&validSearch&&currentView?pageTickets.filter(ticket=>ticketNumber(ticket)===search):[];
  const match=matches.length===1?matches[0]:null;
  const excludedByAllergy=!!match&&showingAllergyNotes&&!hasAllergyNote(match);
  const excludedByWait=!!match&&state==='active'&&!ageMatches(match);
  const itemSearch=state==='active'?prepItemText(itemQuery):'';
  const itemTerms=itemSearch.split(' ').filter(Boolean);
  // Match displayed item and variant labels only. Keep the complete ticket and
  // leave quantities, queue order and allergy instructions untouched.
  const visibleTickets=search?(match&&!excludedByAllergy&&!excludedByWait?[match]:[]):
    itemSearch?(currentView?agePage.filter(ticket=>ticket.lines.some(line=>matchesPrepLine(line,itemTerms))):[]):agePage;
  const searchMessage=wholeLaneSearch?(matches.length>1?'Multiple matching tickets in this lane. Clear search and review their full ticket details; no action can be taken from an ambiguous number.':!match?'No exact ticket number in this lane and selected status.':excludedByAllergy||excludedByWait?'The exact ticket is hidden by the current filters.':'One exact ticket in this lane and selected status.'):!validSearch?'Enter all six characters of the prep ticket number.':
    matches.length>1?'More than one ticket has this number on this page. Clear the search and review each ticket.':
    !match?'No exact ticket number on this page.':
    excludedByAllergy?'The matching ticket is hidden by the allergy-note filter.':excludedByWait?'The matching ticket is hidden by the waiting-time filter.':'One exact ticket on this page.';
  const tally=state==='active'&&currentView&&view&&!pending&&!busy&&!showingAllergyNotes&&!search&&!itemSearch&&!waitBand?buildFoodPrepTally(pageTickets):null;
  const first=visibleTickets?.[0];
  const firstKey=first?exactIdentity(first):null;
  useEffect(()=>{
    if(focusTarget===null)return;
    // An automatic advance must not take focus back from a control the worker chose.
    const mayFocus=!automaticFocus.current||document.activeElement===document.body;
    if(mayFocus&&focusTarget===firstKey&&state==='active'&&!after&&!showingAllergyNotes&&!search&&!itemSearch&&!waitBand)firstHeading.current?.focus();
    setFocusTarget(null);
  },[focusTarget,firstKey,state,after,showingAllergyNotes,search,itemSearch,waitBand]);
  useEffect(()=>{
    const requireFresh=(disconnected:boolean)=>{
      fresh.current=false;
      const next=++generation.current;
      focusRequest.current=null;automaticFocus.current=false;setFocusTarget(null);setView(null);setViewGeneration(null);
      setError('');setAfter(null);setTicketQuery('');setWholeLaneSearch('');setItemQuery('');setWaitBand(0);setQueueClock(null);setOffline(disconnected);setRefresh(next);
    };
    const lost=()=>requireFresh(true),restored=()=>requireFresh(false);
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    if(!navigator.onLine)lost();
    return()=>{fresh.current=false;window.removeEventListener('offline',lost);window.removeEventListener('online',restored);};
  },[]);
  useEffect(()=>{
    if(offline)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const response=await api.kitchenQueue(tenant,active.stationId,active.lane,state,after,controller.signal,wholeLaneSearch||undefined);
        if(!controller.signal.aborted&&generation.current===refresh){
          fresh.current=true;setViewGeneration(refresh);setView(response);setQueueClock(Date.now());setError('');
          if(focusRequest.current===refresh){
            focusRequest.current=null;
            const next=response.tickets[0];
            setFocusTarget(next&&state==='active'&&!after?exactIdentity(next):null);
          }
        }
      }catch(e){
        if(!controller.signal.aborted&&generation.current===refresh){
          if(focusRequest.current===refresh)focusRequest.current=null;
          fresh.current=false;setViewGeneration(null);setFocusTarget(null);setView(null);setError(responseText(e,'Could not refresh this prep queue.'));
        }
      }finally{
        if(!controller.signal.aborted)timer=setTimeout(()=>void poll(),5000);
      }
    };
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[tenant,active.stationId,active.lane,state,after,refresh,offline,wholeLaneSearch]);
  const go=(cursor:FoodKitchenCursor|null,focusNext=false,keepVisible=false,autoFocus=false)=>{
    fresh.current=false;
    const next=++generation.current;
    focusRequest.current=focusNext?next:null;automaticFocus.current=autoFocus;
    setFocusTarget(null);if(!keepVisible)setView(null);setError('');setAfter(cursor);setRefresh(next);
  };
  const pick=(next:FoodKitchenState)=>{if(next!==state){setTicketQuery('');setWholeLaneSearch('');setItemQuery('');setWaitBand(0);setState(next);go(null);}};
  const updateSaved=(marker:KitchenActionMarker|null,blocked=false)=>{
    setPending(marker);onRecoveryChange({loaded:true,marker,blocked});
  };
  const confirm=(saved:KitchenActionMarker,receipt:FoodKitchenActionReceipt,advance=false,recovered=false)=>{
    const basis={station:saved.station,lane:saved.lane,ticket:saved.ticket,command:pendingKitchenCommand(saved)};
    if(!verifyKitchenActionReceipt(receipt,basis))throw new Error('Mismatched kitchen action receipt');
    clearKitchenActionMarker(saved);
    updateSaved(null);setRetryAllowed(false);
    setStatus({
      ready:'Ticket marked ready.', recall:'Ticket returned to active prep.',
      'send-offline-to-prep':'Offline ticket sent to active prep.',
      'mark-offline-fulfilled':'Recorded as already fulfilled. Not sent to prep.',
    }[saved.command.action]+(recovered?' Original receipt recovered; the refreshed queue shows the current state.':''));
    go(null,advance,false,advance);
  };
  async function checkSaved(){
    if(writing.current||!pending||storageBlocked||!navigator.onLine||getActiveTenantId()!==tenant)return;
    const saved=pending,basis={station:saved.station,lane:saved.lane,ticket:saved.ticket,command:pendingKitchenCommand(saved)};
    writing.current=true;onActionBusy(true);setBusy(true);setRetryAllowed(false);setActionError('');setStatus('');
    try{
      const read=await api.kitchenActionReceipt(tenant,saved.station,saved.lane,saved.ticket,basis.command);
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      if(!verifyKitchenReceiptState(read,basis))throw new Error('Mismatched kitchen action receipt');
      if(read.state==='recorded')confirm(saved,read,false,true);
      else{setRetryAllowed(true);setStatus('No record of this exact action. Verify the physical prep state before explicitly retrying the original reference.');}
    }catch(e){
      if(mounted.current&&getActiveTenantId()===tenant)setActionError(responseText(e,'Could not confirm the original ticket change. Keep the saved action and ask your manager if it remains unavailable.'));
    }finally{writing.current=false;if(mounted.current){onActionBusy(false);setBusy(false);}}
  }
  async function act(ticket?:FoodKitchenTicket,action?:FoodKitchenCommand['action'],trigger?:HTMLButtonElement){
    if(writing.current||storageBlocked||readyBatchBlocked||!fresh.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
    if(ticket&&(pending||!view?.tickets.some(row=>exactIdentity(row)===exactIdentity(ticket))))return;
    if(!ticket&&(!pending||!retryAllowed))return;
    const command:FoodKitchenCommand|undefined=ticket?{action:action??(ticket.readyAt?'recall':'ready'),revision:ticket.revision,commandId:crypto.randomUUID()}:undefined;
    let saved=pending;
    const newCommand=!!ticket;
    const actionGeneration=generation.current;
    const canAdvance=!!trigger&&(document.activeElement===trigger||document.activeElement===document.body);
    let writeStarted=false;
    writing.current=true;setBusy(true);setRetryAllowed(false);setActionError('');setStatus('');
    try{
      if(!saved&&ticket&&command){
        const cursor={drawerId:ticket.drawerId,orderId:ticket.orderId};
        const basis={station:active.stationId,lane:active.lane,ticket:cursor,command};
        const checked=await api.kitchenActionReceipt(tenant,active.stationId,active.lane,cursor,command);
        if(!mounted.current||getActiveTenantId()!==tenant||!navigator.onLine||generation.current!==actionGeneration||!fresh.current)return;
        if(!verifyKitchenReceiptState(checked,basis)||checked.state!=='not_recorded')throw new Error('Cannot confirm the current actor and exact fresh prep action.');
        saved={tenant,station:active.stationId,lane:active.lane,actorId:checked.actorId,ticket:cursor,
          command:{action:command.action,revision:command.revision,commandId:command.commandId}};
        retainKitchenActionMarker(saved);
        updateSaved(saved);
      }else if(saved){
        // A deliberate retry never writes when the exact command was recorded
        // since the last check. Re-read under current actor/assignment scope.
        const basis={station:saved.station,lane:saved.lane,ticket:saved.ticket,command:pendingKitchenCommand(saved)};
        const checked=await api.kitchenActionReceipt(tenant,saved.station,saved.lane,saved.ticket,basis.command);
        if(!mounted.current||getActiveTenantId()!==tenant||!navigator.onLine||generation.current!==actionGeneration||!fresh.current)return;
        if(!verifyKitchenReceiptState(checked,basis))throw new Error('Mismatched kitchen action receipt');
        if(checked.state==='recorded'){confirm(saved,checked,false,true);return;}
        retainKitchenActionMarker(saved);
      }
      if(!saved||!mounted.current||getActiveTenantId()!==tenant||!navigator.onLine||generation.current!==actionGeneration||!fresh.current)return;
      writeStarted=true;
      const receipt=await api.actOnKitchenTicket(tenant,saved.station,saved.lane,saved.ticket,pendingKitchenCommand(saved));
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      // Both fresh and deliberately retried writes may advance focus; a receipt-only
      // recovery returns earlier and never advances focus.
      const advance=saved.command.action==='ready'&&state==='active'&&!showingAllergyNotes&&!search&&!itemSearch&&!waitBand&&
        generation.current===actionGeneration&&canAdvance&&(document.activeElement===trigger||document.activeElement===document.body);
      confirm(saved,receipt,advance);
    }catch(e){
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      const known=['KITCHEN_TICKET_CHANGED','KITCHEN_COMMAND_CONFLICT','KITCHEN_LANE_NOT_FOUND',
        'TENANT_MODULE_WRITE_ACCESS_REQUIRED','TENANT_MODULE_ACCESS_REQUIRED','TENANT_WRITE_ACCESS_REQUIRED'].includes(String(errorCode(e)));
      if(newCommand&&known){
        // An initial explicit refusal is a definitive no-write outcome. A
        // later recovery failure is never permission to discard the marker.
        try{if(saved&&writeStarted)clearKitchenActionMarker(saved);
          if(!writeStarted&&saved){const stored=readKitchenActionMarker(tenant);updateSaved(stored.marker,stored.blocked);}
          else updateSaved(null);
        }catch{const stored=readKitchenActionMarker(tenant);updateSaved(stored.marker,stored.blocked);}
        setActionError(responseText(e,'This action is no longer available.'));go(null);
      }else{
        const stored=readKitchenActionMarker(tenant);
        updateSaved(stored.marker,stored.blocked);
        setActionError(stored.marker?'Could not confirm the ticket change. Check the saved action before retrying the original action.':
          responseText(e,'Could not safely start this prep action. Refresh the lane and confirm browser storage.'));
      }
    }finally{writing.current=false;if(mounted.current){onActionBusy(false);setBusy(false);}}
  }
  return <section aria-label={team(active.lane)+' queue'} style={panel}>
    <header><h3 style={{margin:0}}>{team(active.lane)} queue</h3><span>{active.label}</span></header>
    {canManage&&!pending&&!storageBlocked&&!readyBatchBlocked&&<><PrepAssignment key={'staff-'+staffEpoch} tenant={tenant} active={active}/><FoodTruckKitchenStaffSwap tenant={tenant} station={active.stationId} disabled={busy||offline} onBusy={onActionBusy} onRecorded={()=>{setStaffEpoch(v=>v+1);go(null);}}/></>}
    <div role="group" aria-label="Ticket status" style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <button type="button" style={state==='active'?{...buttonStyles.primary,minHeight:46}:button} aria-pressed={state==='active'} disabled={!!pending||busy||readyBatchBlocked} onClick={()=>pick('active')}>Active tickets</button>
      <button type="button" style={state==='ready'?{...buttonStyles.primary,minHeight:46}:button} aria-pressed={state==='ready'} disabled={!!pending||busy||readyBatchBlocked} onClick={()=>pick('ready')}>Ready tickets</button>
      <button type="button" style={state==='offline-review'?{...buttonStyles.primary,minHeight:46}:button} aria-pressed={state==='offline-review'} disabled={!!pending||busy||readyBatchBlocked} onClick={()=>pick('offline-review')}>Offline cash review</button>
    </div>
    {state==='active'&&currentView&&view&&<div>
      <button type="button" style={button} aria-pressed={allergyOnly} disabled={!!pending||busy||readyBatchBlocked} onClick={()=>setAllergyOnly(value=>!value)}>
        Show tickets with allergy notes
      </button>
      {showingAllergyNotes&&<>
        <p>{allergyPage.length} of {view.tickets.length} tickets on this page</p>
        <p>Only recorded ticket notes are shown. A blank note does not mean an order is allergen-free.</p>
      </>}
    </div>}
    {waitSummary&&(pageTickets.length>0||waitBand>0)&&<section aria-label="Prep waiting time" style={{...panel,padding:12}}>
      <strong>Oldest loaded ticket: {waitSummary.oldest===null?'age unavailable':waitSummary.oldest+' min waiting'}</strong>
      <div role="group" aria-label="Filter by waiting time" style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" style={waitBand===0?{...buttonStyles.primary,minHeight:46}:button} aria-pressed={waitBand===0} disabled={busy||!!pending||readyBatchBlocked}
          onClick={()=>setWaitBand(0)}>All waits ({pageTickets.length})</button>
        {([5,10,15] as const).map(band=><button key={band} type="button"
          style={waitBand===band?{...buttonStyles.primary,minHeight:46}:button} aria-pressed={waitBand===band}
          disabled={busy||!!pending||readyBatchBlocked} onClick={()=>setWaitBand(band)}>{band}+ min ({waitSummary.counts[band]})</button>)}
      </div>
      <small>Approximate ages use this device’s clock and the recorded queue time. Counts cover this loaded page only, without changing priority.{waitSummary.unknown?' '+waitSummary.unknown+' ticket age(s) unavailable; shown under All waits.':''}</small>
      {waitBand>0&&<p role="status">{visibleTickets.length} of {pageTickets.length} tickets match the current filters.{' '}<button type="button" style={button} disabled={busy||!!pending||readyBatchBlocked} onClick={()=>setWaitBand(0)}>Clear waiting-time filter</button></p>}
    </section>}
    {currentView&&view&&<section aria-label="Find prep ticket" style={{display:'grid',gap:8,minWidth:0}}>
      <label style={{display:'grid',gap:4}}>Find ticket on this page
        <input value={ticketQuery} onChange={event=>{setTicketQuery(event.target.value);setItemQuery('');}}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12}
          placeholder="e.g. AB1234" style={input} disabled={busy||!!pending||readyBatchBlocked||!!wholeLaneSearch}/>
      </label>
      <small>Use the six characters in the prep ticket heading, not the pickup code. Only this page is searched as you type. Search the entire authorized lane and selected ticket status to locate a ticket on another page.</small>
      {search&&validSearch&&!wholeLaneSearch&&<button type="button" style={button} disabled={busy||!!pending||readyBatchBlocked} onClick={()=>{setWholeLaneSearch(search);setAllergyOnly(false);setWaitBand(0);setItemQuery('');go(null);}}>Find exact ticket across this lane</button>}
      {search&&<><p role="status" style={{margin:0}}>{searchMessage}</p>
        <button type="button" style={button} onClick={()=>{setTicketQuery('');if(wholeLaneSearch){setWholeLaneSearch('');go(null);}}} disabled={busy||!!pending||readyBatchBlocked}>Clear ticket search</button></>}
    </section>}
    {state==='active'&&currentView&&view&&<details>
      <summary style={{cursor:'pointer',paddingBlock:12}}>Filter by prep item{itemSearch?' (on)':''}</summary>
      <label style={{display:'grid',gap:4}}>Prep item or variant
        <input ref={itemFilter} value={itemQuery} onChange={event=>{setItemQuery(event.target.value);setTicketQuery('');}}
          autoComplete="off" maxLength={80} placeholder="e.g. grilled wrap" style={input} disabled={busy||!!pending||readyBatchBlocked||!!wholeLaneSearch}/>
      </label>
      <small>All words must match the same item and variant on this page. Matching lines are marked, but the full ticket stays visible.</small>
      {itemSearch&&<><p role="status">{visibleTickets.length===0?'No active tickets match this item on this page.':
        `${visibleTickets.length} of ${pageTickets.length} tickets on this page match the current filters.`}</p>
        <button type="button" style={button} onClick={()=>{setItemQuery('');itemFilter.current?.focus();}} disabled={busy||!!pending||readyBatchBlocked}>Clear prep item filter</button></>}
    </details>}
    {tally&&pageTickets.length>0&&<details style={{...panel,padding:12}}>
      <summary style={{cursor:'pointer',minHeight:32,fontWeight:700}}>Prep tally for this page</summary>
      <p style={{margin:0}}>Planning only. Plain item and variant quantities are grouped; modified, allergy-note and incomplete lines stay on their own tickets. Always check the full ticket, even when no allergy note is recorded.</p>
      {view?.next&&<p role="status">More tickets exist. These totals cover this page only, not the whole lane.</p>}
      <section aria-label="Plain prep quantities">
        {tally.plain.length?<ul style={{margin:0,paddingInlineStart:20}}>{tally.plain.map(item=><li key={JSON.stringify([item.name,item.variantName])}><strong>{item.quantity} × {item.name}</strong> · {item.variantName}</li>)}</ul>:<p>No plain item quantities to group.</p>}
      </section>
      {tally.special.length>0&&<section aria-label="Tickets needing individual attention" style={{display:'grid',gap:8}}>
        <strong>Review individual tickets</strong>
        {tally.special.map(ticket=>{
          const exact=prepTallyTicketKey(ticket);
          const index=pageTickets.findIndex(item=>prepTallyTicketKey(item)===exact);
          return <button key={exact} type="button" style={button} onClick={()=>ticketHeadings.current.get(exact)?.focus()}>
            Ticket {ticket.orderId.slice(-6).toUpperCase()} · position {index+1} · {ticket.count} individual {ticket.count===1?'line':'lines'}
          </button>;
        })}
      </section>}
    </details>}
    {state==='active'&&!showingAllergyNotes&&!search&&!itemSearch&&!waitBand&&<button type="button" style={button} disabled={!!pending||busy||offline||readyBatchBlocked}
      onClick={()=>go(null,true)}>Go to next prep ticket</button>}
    {status&&<p role="status">{status}</p>}
    {actionError&&<p role="alert">{actionError}</p>}
    {pending&&<div style={{display:'grid',gap:8}}><p>Saved action: Ticket {pending.ticket.orderId.slice(-6).toUpperCase()} · {pending.command.action}. Do not repeat physical preparation or handoff until you check the exact saved action.</p>
      <button type="button" style={button} disabled={busy||offline||storageBlocked} onClick={()=>void checkSaved()}>Check saved ticket action</button>
      {retryAllowed&&<button type="button" style={button} disabled={busy||!currentView||storageBlocked} onClick={event=>void act(undefined,undefined,event.currentTarget)}>Retry ticket action</button>}</div>}
    {error&&<p role="alert">{error}</p>}
    {offline?<p role="status">Prep queue paused offline. It will recheck this lane before showing ticket actions.</p>:
      !view&&!error&&<p role="status">Loading paid tickets…</p>}
    {state==='offline-review'&&<p>These orders were paid offline. Check with this prep lane before sending anything to cook. Your choice applies only to this lane and does not change cash or receipts.</p>}
    {!search&&!itemSearch&&!waitBand&&showingAllergyNotes&&currentView&&visibleTickets.length===0&&<p>No tickets with allergy notes on this page.</p>}
    {!search&&!itemSearch&&!showingAllergyNotes&&view?.tickets.length===0&&<p>{{active:'No active tickets on this page.',ready:'No ready tickets on this page.',
      'offline-review':'No offline tickets need review on this page.'}[state]}</p>}
    {canManage&&<FoodTruckKitchenDelayBatch tenant={tenant} active={active} tickets={state==='active'&&currentView?visibleTickets:[]} disabled={!!pending||busy||storageBlocked||readyBatchBlocked||offline||!currentView||state!=='active'} isCurrent={isCurrent} onRecorded={()=>go(null,false,true)}/>}
    <FoodTruckKitchenReadyBatch tenant={tenant} active={active} tickets={(state==='active'||state==='ready')&&currentView?visibleTickets:[]} mode={state==='ready'?'recall':'ready'} canStart={(state==='active'||state==='ready')&&currentView&&!pending&&!busy&&!storageBlocked}
      canRetry={!pending&&!busy&&!storageBlocked&&!offline} isCurrent={isCurrent} onBlocked={setReadyBatchBlocked} onMarker={onBatchMarker} onRecorded={()=>go(null)}/>
    {visibleTickets.map((ticket,index)=><article key={ticket.drawerId+'/'+ticket.orderId} style={panel}>
      <h4 tabIndex={-1} ref={node=>{
        const exact=prepTallyTicketKey(ticket);
        if(index===0)firstHeading.current=node;
        if(node)ticketHeadings.current.set(exact,node);else ticketHeadings.current.delete(exact);
      }} style={{margin:0}}>Ticket {ticketNumber(ticket)}</h4>
      {ticket.expedited&&<p><strong>Manager-approved priority</strong></p>}
      {state==='active'&&currentView&&queueClock!==null&&<small>{prepWaitMinutes(ticket.queuedAt,queueClock)===null?'Waiting time unavailable':prepWaitMinutes(ticket.queuedAt,queueClock)+' min waiting'}</small>}
      <time dateTime={ticket.queuedAt}>{state==='offline-review'?'Synced':'Queued'} {new Date(ticket.queuedAt).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</time>
      {ticket.readyAt&&<time dateTime={ticket.readyAt}>Ready {new Date(ticket.readyAt).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</time>}
      {currentView&&ticket.pickupWindow&&<PickupWindow window={ticket.pickupWindow}/>}
      <ul style={{margin:0,paddingInlineStart:20}}>{ticket.lines.map((line,index)=><li key={index} style={{overflowWrap:'anywhere',marginBlockEnd:8}}>
        <strong>{line.quantity} × {line.name}</strong> · {line.variantName}
        {currentView&&!search&&matchesPrepLine(line,itemTerms)&&<small style={{display:'block',fontWeight:600,
          paddingInlineStart:8,borderInlineStart:'3px solid '+semantic.accent,marginBlock:4}}>Matches item filter</small>}
        {line.modifiers.length>0&&<div>{line.modifiers.join(' · ')}</div>}
        {line.allergyNotes&&<div><strong>Allergy note:</strong> {line.allergyNotes}</div>}
      </li>)}</ul>
      {state==='active'&&currentView&&!offline&&!pending&&!storageBlocked&&!readyBatchBlocked&&<FoodTruckKitchenPrepSlip key={'prep-slip:'+exactIdentity(ticket)} tenant={tenant} active={active} ticket={ticket} disabled={busy||!currentView} isCurrent={isCurrent}/>}
      {!pending&&!storageBlocked&&!readyBatchBlocked&&state==='active'&&!offline&&<FoodTruckKitchenDelay key={'delay:'+exactIdentity(ticket)}
        tenant={tenant} active={active} ticket={ticket} canManage={canManage} currentView={currentView} isCurrent={isCurrent}
        refresh={()=>{if(isCurrent())go(null,false,true);}}/>}
      {canManage&&!pending&&!storageBlocked&&!readyBatchBlocked&&state==='active'&&!offline&&<FoodTruckKitchenExpedite key={'expedite:'+exactIdentity(ticket)}
        tenant={tenant} active={active} ticket={ticket} currentView={currentView} isCurrent={isCurrent}
        refresh={()=>{if(isCurrent())go(null,false,true);}}/>}
      {state==='offline-review'?<div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" style={button} disabled={!!pending||busy||!currentView||storageBlocked||readyBatchBlocked} onClick={()=>void act(ticket,'send-offline-to-prep')}>Send to prep</button>
        <button type="button" style={button} disabled={!!pending||busy||!currentView||storageBlocked||readyBatchBlocked} onClick={()=>void act(ticket,'mark-offline-fulfilled')}>Already fulfilled by hand</button>
      </div>:<button type="button" style={button} disabled={!!pending||busy||!currentView||storageBlocked||readyBatchBlocked} onClick={event=>void act(ticket,undefined,event.currentTarget)}>
        {ticket.readyAt?'Recall to prep':'Mark ready'}
      </button>}
    </article>)}
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <button type="button" style={button} onClick={()=>go(pending?after:null)}>{after&&!pending?'Back to first page':'Refresh tickets'}</button>
      {view?.next&&<button type="button" style={button} disabled={!!pending||busy||readyBatchBlocked} onClick={()=>go(view.next)}>Next tickets</button>}
    </div>
  </section>;
}

function validPrepAssignment(value:FoodKitchenAssignment):boolean{
  return !!value&&Number.isSafeInteger(value.revision)&&value.revision>=0&&
    (value.staffId===null||(typeof value.staffId==='string'&&value.staffId.length>0));
}

function PrepAssignment({tenant,active}:{tenant:string;active:FoodKitchenLane}) {
  const [basis,setBasis]=useState<FoodKitchenAssignment|null>(null);
  const [staff,setStaff]=useState('');
  const [staffQuery,setStaffQuery]=useState('');
  const staffSearch=useRef<HTMLInputElement>(null);
  const [list,setList]=useState<{id:string;name:string}[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [start,setStart]=useState<number|null>(null);
  const [pending,setPending]=useState<(FoodKitchenAssignment & {commandId:string})|null>(null);
  const [busy,setBusy]=useState(false);
  const writing=useRef(false);
  const moreRead=useRef<AbortController|null>(null);
  const [loadingMore,setLoadingMore]=useState(false);
  const activeView=useRef(false);
  useEffect(()=>{activeView.current=true;return ()=>{activeView.current=false;moreRead.current?.abort();};},[]);
  const current=()=>activeView.current&&getActiveTenantId()===tenant;
  const [message,setMessage]=useState('');
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    if(start===null)return;
    const c=new AbortController();
    void Promise.all([api.kitchenAssignment(tenant,active.stationId,active.lane,c.signal),api.cashiers(tenant,undefined,c.signal)])
      .then(([assignment,eligible])=>{if(!c.signal.aborted){
        if(getActiveTenantId()!==tenant||!validPrepAssignment(assignment))throw new Error('Unverified lane assignment');
        setBasis(assignment);setStaff(assignment.staffId??'');setList(eligible.cashiers);setCursor(eligible.nextCursor);
      }}).catch(e=>{if(!c.signal.aborted)setFailure(responseText(e,'Could not load lane assignment.'));});
    return ()=>c.abort();
  },[tenant,active.stationId,active.lane,start]);
  const normalize=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
  const term=normalize(staffQuery);
  const matches=list.filter(person=>!term||normalize(person.name).includes(term));
  const visible=[...matches,...list.filter(person=>(person.id===staff||person.id===basis?.staffId)&&
    !matches.some(match=>match.id===person.id))];
  const reload=()=>{
    moreRead.current?.abort();moreRead.current=null;setLoadingMore(false);
    setBasis(null);setPending(null);setFailure('');setMessage('');setList([]);setCursor(null);setStaffQuery('');setStart(v=>(v??0)+1);
  };
  async function more(){
    if(!cursor||moreRead.current||!current())return;
    const request=new AbortController();
    moreRead.current=request;setLoadingMore(true);setFailure('');
    const activeRequest=()=>!request.signal.aborted&&current()&&moreRead.current===request;
    try{
      const result=await api.cashiers(tenant,cursor,request.signal);
      if(!activeRequest())return;
      setList(prev=>[...new Map([...prev,...result.cashiers].map(person=>[person.id,person])).values()]);
      setCursor(result.nextCursor===cursor?null:result.nextCursor);
    }catch(e){if(activeRequest())setFailure(responseText(e,'Could not load more eligible staff.'));}
    finally{if(moreRead.current===request){moreRead.current=null;if(current())setLoadingMore(false);}}
  }
  async function save(event:FormEvent){
    event.preventDefault();
    if(!basis||writing.current||!current())return;
    const command=pending??{staffId:staff||null,revision:basis.revision,commandId:crypto.randomUUID()};
    const exact=(result:FoodKitchenAssignment)=>validPrepAssignment(result)&&
      result.staffId===command.staffId&&result.revision===command.revision+1;
    const confirm=(result:FoodKitchenAssignment,recovered:boolean)=>{
      setBasis(result);setStaff(result.staffId??'');setPending(null);
      setMessage(recovered?'Verified the current prep staff assignment. No automatic retry was sent.':
        result.staffId?'Prep staff assigned.':'Prep staff removed.');
    };
    writing.current=true;setBusy(true);setPending(command);setFailure('');setMessage('');
    try{
      const result=await api.assignKitchen(tenant,active.stationId,active.lane,command);
      if(!current())return;
      if(!exact(result))throw new Error('Unverified assignment result');
      confirm(result,false);
    }catch(e){
      if(!current())return;
      const code=errorCode(e);
      if(code==='KITCHEN_ASSIGNMENT_CHANGED'||code==='KITCHEN_STAFF_NOT_AVAILABLE'){
        setFailure(responseText(e,'The assignment changed or this worker is no longer eligible. Reload the lane.'));
        setBasis(null);setPending(null);return;
      }
      const result=await api.kitchenAssignment(tenant,active.stationId,active.lane,AbortSignal.timeout(8000)).catch(()=>null);
      if(!current())return;
      if(result&&exact(result)){confirm(result,true);return;}
      if(result&&validPrepAssignment(result)&&result.staffId===basis.staffId&&result.revision===basis.revision){
        setFailure('The original assignment is unchanged. You can retry the same reviewed assignment or reload.');
        return;
      }
      setBasis(null);setPending(null);
      setFailure('The current lane assignment could not be confirmed. Reload it before making another change.');
    }finally{writing.current=false;setBusy(false);}
  }
  if(start===null)return <button type="button" style={button} onClick={reload}>Manage lane staff</button>;
  return <form aria-label="Lane staff assignment" style={panel} onSubmit={e=>void save(e)}>
    {failure&&<p role="alert">{failure}</p>}{message&&<p role="status">{message}</p>}
    {!basis&&!failure&&<p role="status">Loading lane staff…</p>}
    {basis&&<>
      <label>Find eligible staff<input type="search" style={input} ref={staffSearch} value={staffQuery} maxLength={120}
        disabled={busy||!!pending} placeholder="Filter loaded names" onChange={e=>setStaffQuery(e.currentTarget.value)}/></label>
      {term&&<div>
        <p aria-live="polite">{matches.length===0?'No matches in loaded staff':matches.length===1?'1 match in loaded staff':matches.length+' matches in loaded staff'}</p>
        <button type="button" style={button} disabled={busy||!!pending} onClick={()=>{setStaffQuery('');staffSearch.current?.focus();}}>Clear staff search</button>
      </div>}
      <label>Assigned prep staff<select style={input} disabled={busy||!!pending} value={staff} onChange={e=>setStaff(e.currentTarget.value)}>
        <option value="">Unassigned</option>
        {basis.staffId&&!list.some(person=>person.id===basis.staffId)&&<option value={basis.staffId}>Current assignment</option>}
        {visible.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
    </>}
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      {cursor&&basis&&<button type="button" style={button} disabled={busy||!!pending||loadingMore} onClick={()=>void more()}>
        {loadingMore?'Loading eligible staff…':'More eligible staff'}</button>}
      {basis&&<button type="submit" style={button} disabled={busy||(!pending&&(staff||null)===basis.staffId)}>{pending?'Retry assignment':'Save assignment'}</button>}
      <button type="button" style={button} disabled={busy} onClick={reload}>Reload assignment</button>
    </div>
  </form>;
}
