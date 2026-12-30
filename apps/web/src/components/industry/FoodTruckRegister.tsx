'use client';

import FoodTruckNativeAvailability from './FoodTruckNativeAvailability';
import {quickPickPreview} from './food-quick-pick-preview';
import FoodTruckTenderCountPad from './FoodTruckTenderCountPad';
import FoodTruckPreparedChange from './FoodTruckPreparedChange';
import FoodTruckCashInputPresets from './FoodTruckCashInputPresets';
import FoodTruckOpeningFloatPlan,{type OpeningReserveGuide} from './FoodTruckOpeningFloatPlan';
import {quickCashTenders,cashTenderEstimate,validCashPresets} from './food-quick-cash-tender';
import FoodTruckCashSplitPlan from './FoodTruckCashSplitPlan';
import {advanceCashSplitPlan,cashSplitMatches,type CashSplitPlan} from './food-cash-split-plan';
import {foodDraftEntry,changeFoodDraftQuantity,reviseFoodDraftEntry,compactSimpleFoodDraft,type FoodDraftEntry} from './food-draft-line';
import {quoteRegisterMenuSelection,quoteOrder} from '@operatoros/sdk/food-register-pricing';
import {exactHeldQuote,type HeldAttempt} from './food-exact-held-quote';
import {readHeldAttemptMarker,readLocalCartDraft,type LocalCartDraft} from './food-draft-continuity';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { buttonStyles, cardStyle, semantic } from '@/lib/design-tokens';
import { getActiveTenantId, foodRegisterApi as api, type FoodRegisterCashCommand, type FoodRegisterCashResult, type FoodRegisterClose, type FoodRegisterCloseReceipt, type FoodRegisterDrawer, type FoodRegisterItem,
  type FoodRegisterMenu, type FoodRegisterMovementAudit, type FoodRegisterMovementInput, type FoodRegisterOrder, type FoodRegisterOrderInput, type FoodRegisterReceipt,
  type FoodRegisterReceiptSummary, type FoodRegisterDrawerReceiptSummary, type FoodRegisterSelection, type FoodRegisterReviewedStop, type FoodRegisterShift, type FoodRegisterStation, type FoodRegisterDiscountAudit, type FoodStationReceiptLookup, type FoodReceiptHistoryQuery, type FoodReceiptHistorySummary, type FoodHeldCorrectionInput, type FoodHeldCorrectionRecorded, type FoodHeldCorrectionCancelled } from '@/lib/auth';

import { foodShiftCsv } from '@/lib/food-shift-export';
import {verifyOriginalReceipt} from '@/lib/food-receipt-print';
import FoodTruckPackingInstructions from './FoodTruckPackingInstructions';
import FoodTruckCashierWalkUpHandoff from './FoodTruckCashierWalkUpHandoff';
import FoodTruckReceiptPrint from './FoodTruckReceiptPrint';
import FoodTruckPartialCash from './FoodTruckPartialCash';
import CashDenominationCounter from './CashDenominationCounter';
import FoodTruckReceiptCost from './FoodTruckReceiptCost';
import FoodTruckPaidWaste from './FoodTruckPaidWaste';
import FoodTruckVoidReviews from './FoodTruckVoidReviews';
import FoodTruckStationDayClose from './FoodTruckStationDayClose';
import FoodTruckFleetDayClose from './FoodTruckFleetDayClose';
import FoodTruckSafeDrops from './FoodTruckSafeDrops';
import FoodTruckShiftJournal from './FoodTruckShiftJournal';
import FoodTruckStationRefundQueue from './FoodTruckStationRefundQueue';
import FoodTruckStationDiscountQueue from './FoodTruckStationDiscountQueue';
import FoodTruckShiftHandoff from './FoodTruckShiftHandoff';
import FoodTruckCashCustodyManifest from './FoodTruckCashCustodyManifest';
import FoodTruckShiftDiscrepancy from './FoodTruckShiftDiscrepancy';
import FoodTruckAvailability from './FoodTruckAvailability';
import FoodTruckFleetAvailability from './FoodTruckFleetAvailability';
import FoodTruckCashRefunds from './FoodTruckCashRefunds';
import FoodTruckVoidRequest,{FoodTruckVoidRequestDesk} from './FoodTruckVoidRequest';
import FoodTruckDiscountDesk, { FoodTruckDiscountAudit } from './FoodTruckDiscountDesk';
import FoodTruckDiscountRequest from './FoodTruckDiscountRequest';
import FoodTruckHeldCorrection from './FoodTruckHeldCorrection';
import {readCorrectionMarker,retainCorrectionMarker,clearCorrectionMarker,verifyCorrectionOutcome,type CorrectionMarker} from './food-held-correction-recovery';
import FoodTruckMenuEditor from './FoodTruckMenuEditor';
import FoodTruckQuickPriceRevision from './FoodTruckQuickPriceRevision';
import FoodTruckQuickPick,{quickPickName} from './FoodTruckQuickPick';
import {orderedFoodQuickPicks} from './food-quick-pick-order';
import {foodRegisterMenuMatcher} from './food-register-menu-search';
import FoodTruckRegisterSetup from './FoodTruckRegisterSetup';
import FoodTruckStationIdentity from './FoodTruckStationIdentity';
import FoodTruckCashierAssignment from './FoodTruckCashierAssignment';
import FoodTruckStock from './FoodTruckStock';
import type {FoodPrepAvailabilityHandoff} from './food-prep-availability-handoff';
import FoodTruckPickupDisplayPilot,{FoodTruckPaidPickupHandoff} from './FoodTruckPickupDisplayPilot';
import FoodTruckCustomerPickupGrant from './FoodTruckCustomerPickupGrant';
import { stageWorkspaceOfflineSetup } from './food-offline-workspace';
import { readWorkspaceOfflineStatus, resumeWorkspaceOfflineDrawer } from './food-offline-recovery';
import FoodTruckOfflineRecovery,{type OfflineRecoveredSale} from './FoodTruckOfflineRecovery';
import {drawerOpeningMarkerKey,readDrawerOpeningMarker,exactDrawerOpeningReceipt,type DrawerOpeningMarker} from './food-exact-drawer-opening';
import {drawerCloseMarkerKey,readDrawerCloseMarker,exactDrawerCloseReceipt,type DrawerCloseMarker} from './food-exact-drawer-close';
import {foodVoidMarkerKey,readFoodVoidMarker,exactFoodVoidReceipt,currentFoodVoidOutcome,type FoodVoidBasis} from './food-exact-ticket-void';

const button = { ...buttonStyles.secondary, minHeight: 46, whiteSpace:'normal' } satisfies CSSProperties;
const primary = { ...buttonStyles.primary, minHeight:46, whiteSpace:'normal' } satisfies CSSProperties;
const section = { ...cardStyle, padding:'clamp(12px, 3vw, 22px)', display:'grid', gap:12, minWidth:0 } satisfies CSSProperties;
const row = { display:'flex', alignItems:'start', gap:8, flexWrap:'wrap' } satisfies CSSProperties;
const input = { width:'100%', minHeight:44, boxSizing:'border-box', padding:8, color:semantic.text,
  background:semantic.bg, border:'1px solid '+semantic.border, borderRadius:6 } satisfies CSSProperties;
const tiles = { display:'grid', gap:8, gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 130px),1fr))' } satisfies CSSProperties;
const counterPanel={...section,border:'1px solid #52616d',borderRadius:12,background:'#131e29',color:'#f5f8fb',overflowWrap:'anywhere'} satisfies CSSProperties;
const counterKey={...button,minHeight:48,border:'1px solid #697680',color:'#f5f8fb',background:'#233341',fontWeight:700} satisfies CSSProperties;
const counterPrimary={...counterKey,border:'1px solid #d89443',background:'#ffbf6b',color:'#17202a',fontWeight:800} satisfies CSSProperties;
const counterGrid={display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,112px),1fr))'} satisfies CSSProperties;
// Navigation only: do not alter location.hash (the offline launcher requires
// an exact workspace URL), dispatch a command, or remount any work form.
function focusCounterDesk(id:string,openDetails=false){
  const el=document.getElementById(id);if(!el)return;
  if(openDetails){const d=el instanceof HTMLDetailsElement?el:el.querySelector(':scope > details');if(d instanceof HTMLDetailsElement)d.open=true;}
  el.focus({preventScroll:true});el.scrollIntoView({block:'start'});
}
const currency = new Intl.NumberFormat('en-US',{ style:'currency',currency:'USD' });
const usd = (cents:number) => currency.format(cents/100);
function cents(value:string) {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1])*100+Number((match[2]??'').padEnd(2,'0')) : null;
}
function message(error:unknown) {
  if (error instanceof Error && error.message !== 'Failed to fetch') return error.message;
  return error && typeof error==='object' && 'error' in error && typeof error.error==='string'
    ? error.error : 'Could not confirm the request. Check the connection and retry.';
}
function code(error:unknown) {
  return error && typeof error==='object' && 'code' in error ? error.code : null;
}
const text = (form:FormData,name:string) => String(form.get(name)??'');
const dollar = (form:FormData,name:string) => cents(text(form,name));
const key = () => globalThis.crypto.randomUUID();
type CloseRecovery={marker:DrawerCloseMarker|null;unreadable:boolean};
function loadCloseRecovery(tenant:string,station:string):CloseRecovery {
  try{return {marker:readDrawerCloseMarker(sessionStorage.getItem(drawerCloseMarkerKey(tenant,station)),tenant,station),unreadable:false};}
  catch{return {marker:null,unreadable:true};}
}

type VoidRecovery={marker:FoodVoidBasis|null;unreadable:boolean};
function loadVoidRecovery(tenant:string,station:string,drawer:string):VoidRecovery {
 try{return {marker:readFoodVoidMarker(sessionStorage.getItem(foodVoidMarkerKey(tenant,station,drawer)),tenant,station,drawer),unreadable:false};}
 catch{return {marker:null,unreadable:true};}
}
type OpeningRecovery={marker:DrawerOpeningMarker|null;unreadable:boolean};
function loadOpeningRecovery(tenant:string):OpeningRecovery {
 try{return {marker:readDrawerOpeningMarker(sessionStorage.getItem(drawerOpeningMarkerKey(tenant)),tenant),unreadable:false};}
 catch{return {marker:null,unreadable:true};}
}

export default function FoodTruckRegister({tenantId,canWrite,canManage,initialStationId,focusHistory=false}:{tenantId:string;canWrite:boolean;canManage:boolean;initialStationId?:string;focusHistory?:boolean}) {
  const [stations,setStations]=useState<FoodRegisterStation[]>([]);
  const [stationId,setStationId]=useState(initialStationId??'');
  const [epoch,setEpoch]=useState(0);
  const [menuEpoch,setMenuEpoch]=useState(0);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [,notifyCloseChange]=useState(0);
  const [sealedStation,setSealedStation]=useState('');
  const [prepAvailability,setPrepAvailability]=useState<FoodPrepAvailabilityHandoff|null>(null);
  const [openingChecked,setOpeningChecked]=useState(false);
  const [newStationFocus,setNewStationFocus]=useState<string|null>(null);
  const [newStationNotice,setNewStationNotice]=useState('');
  useEffect(()=>{setOpeningChecked(true);},[]);
  useEffect(()=>{
    const controller=new AbortController();
    async function load() {
      const all:FoodRegisterStation[]=[];
      const marker=new Set<string>();
      let after:string|undefined;
      do {
        const page=await api.stations(tenantId,after,controller.signal);
        all.push(...page.stations);
        after=page.nextCursor??undefined;
        if(after&&marker.has(after)) throw new Error('Could not load all register stations.');
        if(after)marker.add(after);
      }while(after);
      if(!controller.signal.aborted) setStations(all);
    }
    void load().catch(e=>{if(!controller.signal.aborted)setError(message(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[tenantId,epoch]);
  const openingRecovery=openingChecked?loadOpeningRecovery(tenantId):{marker:null,unreadable:false};
  const station=openingRecovery.marker?stations.find(value=>value.id===openingRecovery.marker?.station):stations.find(value=>value.id===stationId)??(initialStationId&&stationId===initialStationId?undefined:stations.find(value=>value.assignedToYou)??stations[0]);
  const closeRecovery=station?loadCloseRecovery(tenantId,station.id):{marker:null,unreadable:false};
  const sealedHere=!!station&&sealedStation===station.id;
  // A verified close seals the drawer until reload; it does not prevent the manager
  // from reviewing independent inventory. Uncertain opening or closing still blocks review.
  const closeUncertain=!!closeRecovery.marker||closeRecovery.unreadable;
  const closeBlocked=closeUncertain||sealedHere;
  const openingBlocked=!!openingRecovery.marker||openingRecovery.unreadable;
  const controlsBlocked=!openingChecked||closeBlocked||openingBlocked;
  const reload=()=>{setError('');setLoading(true);setSealedStation('');setEpoch(value=>value+1);};
  const stationCreated=(id:string,label:string)=>{setPrepAvailability(null);setStationId(id);setNewStationFocus(id);setNewStationNotice('Station '+label+' created.');reload();};
  useEffect(()=>{
    if(!loading&&!error&&station?.id===newStationFocus){
      focusCounterDesk('counter-settings-'+newStationFocus);
      setNewStationFocus(null);
    }
  },[loading,error,station?.id,newStationFocus]);
  return <section style={section} aria-label="Mobile register">
    <header style={{...counterPanel,padding:'clamp(16px,4vw,30px)',borderTop:'3px solid #ffbf6b',background:'linear-gradient(90deg,#0b131df5,#101a24c9),url(/app-brand/food-truck-ops-hero.webp) center/cover'}}>
      <small style={{fontWeight:900,letterSpacing:'.12em',color:'#ffbf6b'}}>FOOD TRUCK OPS / SERVICE COUNTER</small>
      <h2 style={{margin:0,fontSize:'clamp(26px,5vw,38px)'}}>Register</h2>
      <p style={{margin:0}}>Ring the order, review the exact ticket, record cash, then hand off. Cash only; internet required for the ordinary register.</p>
    </header>
    {canWrite&&canManage&&!controlsBlocked&&!station&&<FoodTruckRegisterSetup tenant={tenantId} created={stationCreated}/>}
    {newStationNotice&&<p role="status">{newStationNotice} Open the new station’s setup and menu before service.</p>}
    {loading&&<p role="status">Loading stations…</p>}
    {error&&<div><p role="alert">{error}</p><button style={button} onClick={reload}>Reload stations</button></div>}
    {openingRecovery.unreadable&&<p role="alert">This tab cannot verify the opening cash record. Ask a manager to reconcile the register before opening a drawer.</p>}
    {openingChecked&&!loading&&!error&&!openingRecovery.unreadable&&(openingRecovery.marker&&!station?<div role="alert">The original register station is unavailable. Check its saved opening before using a different station.<button style={button} type="button" onClick={reload}>Reload stations</button></div>:!station?<><p>{initialStationId?'This exact register is no longer available to your account.':'No register is assigned to you. Ask a manager to set one up.'}</p>{initialStationId&&stations.length>0&&<button type="button" style={button} onClick={()=>setStationId(stations[0].id)}>Choose an available register</button>}</>:<>
      <label>Register station<select style={input} disabled={controlsBlocked} value={station.id} onChange={e=>{setNewStationNotice('');setPrepAvailability(null);setStationId(e.target.value);}}>
        {stations.map(s=><option value={s.id} key={s.id}>{s.label}</option>)}
      </select></label>
      <section aria-label="Counter work areas" style={counterPanel}>
        <div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}><span aria-hidden="true" style={{width:38,height:38,flexShrink:0,background:"url(/app-brand/food-truck-ops-mark.svg) center/contain no-repeat"}}/><div style={{minWidth:0}}><strong>{station.label}</strong><small style={{display:'block'}}>{station.assignedToYou&&canWrite?'Assigned cashier':canManage&&canWrite?'Manager review':'Authorized read-only view'}</small></div></div>
        <div role="group" aria-label="Counter shortcuts" style={counterGrid}>
          <button type="button" style={counterPrimary} onClick={()=>focusCounterDesk('counter-station-'+station.id)}>{station.assignedToYou&&canWrite?'Go to counter':'Go to drawer review'}</button>
          {!controlsBlocked&&station.pickupDisplayAvailable===true&&canWrite&&(canManage||station.assignedToYou)&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk('pickup-close-desk-'+station.id)}>Go to pickup desk</button>}
          {canManage&&canWrite&&!controlsBlocked&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk('counter-refunds-'+station.id,true)}>Go to refund decisions</button>}
          {!controlsBlocked&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk('counter-history-'+station.id,true)}>Go to receipts and reports</button>}
          {canWrite&&canManage&&openingChecked&&!openingBlocked&&!closeUncertain&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk('counter-settings-'+station.id)}>Go to setup and menu</button>}
        </div>
        {controlsBlocked&&<p style={{margin:0,color:'#ffbf6b'}}>Resolve the original drawer reference before moving to other work areas.</p>}
      </section>
      {station.assignedToYou&&canWrite
        ?<div id={'counter-station-'+station.id} tabIndex={-1} style={{minWidth:0,scrollMarginTop:16}}><Station key={'station:'+tenantId+':'+station.id} tenant={tenantId} station={station} menuEpoch={menuEpoch} canManage={canManage} closeRecovery={closeRecovery} openingRecovery={openingRecovery} sealedHere={sealedHere}
          onOpenChange={()=>{if(station)setStationId(station.id);notifyCloseChange(n=>n+1);}} onCloseChange={()=>notifyCloseChange(n=>n+1)} onSeal={()=>setSealedStation(station.id)} reloadStation={reload}/></div>
        :<div id={'counter-station-'+station.id} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}}><h3 style={{margin:0}}>Manager review — current drawer</h3>
          {canManage&&canWrite&&!controlsBlocked&&station.activeDrawer&&<FoodTruckDiscountDesk key={station.activeDrawer.id}
            tenant={tenantId} drawer={station.activeDrawer.id}/>}
          {canManage&&canWrite&&!controlsBlocked&&station.activeDrawer&&<FoodTruckVoidRequestDesk key={'void-requests:'+station.activeDrawer.id} tenant={tenantId} drawer={station.activeDrawer.id}/>}
          {canManage&&canWrite&&!controlsBlocked&&station.activeDrawer&&<FoodTruckPartialCash key={'partial:'+station.activeDrawer.id}
            tenant={tenantId} station={station.id} drawer={station.activeDrawer.id}/>}
          <p role="status">Only the assigned cashier can take orders on this register.</p>
        </div>}
      {!controlsBlocked&&station.pickupDisplayAvailable===true&&canWrite&&(canManage||station.assignedToYou)&&
        <div id={'pickup-close-desk-'+station.id} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}}><h3 style={{margin:0}}>Customer pickup and handoff</h3><FoodTruckPickupDisplayPilot key={'pickup:'+tenantId+':'+station.id} tenant={tenantId} station={station.id}/></div>}
      {canManage&&canWrite&&!controlsBlocked&&<div id={'counter-refunds-'+station.id} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}}><h3 style={{margin:0}}>Manager cash exceptions</h3><FoodTruckStationDiscountQueue key={'discount-queue:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} onResolved={()=>setMenuEpoch(n=>n+1)}/><FoodTruckStationRefundQueue key={'refund-queue:'+tenantId+':'+station.id} tenant={tenantId} station={station.id}/></div>}
      {canManage&&canWrite&&!controlsBlocked&&stations.length>=2&&<FoodTruckFleetDayClose key={'fleet-close:'+tenantId} tenant={tenantId} stations={stations}/>}
      {!controlsBlocked&&<div id={'counter-history-'+station.id} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}}><h3 style={{margin:0}}>Receipts and shift reports</h3><RegisterHistory key={'history:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} canManage={canManage&&canWrite} offlineActor={canWrite&&station.assignedToYou?station.cashierId:undefined} focusHistory={focusHistory&&station.id===initialStationId}/></div>}
      {canWrite&&canManage&&openingChecked&&!openingBlocked&&!closeUncertain&&<section id={'counter-settings-'+station.id} tabIndex={-1} aria-label="Manager station setup and menu" style={{...counterPanel,scrollMarginTop:16}}>
        <h3 style={{margin:0}}>Manager setup, pricing and stock</h3><p style={{margin:0}}>Set up the actual truck, program number, letter and icon quick picks, review menu pricing and configure station availability. No setup control is a sale.</p>
        {!controlsBlocked&&<FoodTruckRegisterSetup tenant={tenantId} created={stationCreated}/>}
      {!controlsBlocked&&<FoodTruckStationIdentity key={'identity:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} updated={()=>setEpoch(n=>n+1)}/>}
      {canWrite&&canManage&&openingChecked&&!openingBlocked&&!closeUncertain&&<FoodTruckCashierAssignment key={'cashier:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} updated={()=>setEpoch(n=>n+1)}/>}
      {!controlsBlocked&&<FoodTruckCashInputPresets key={'cash-presets:'+tenantId+':'+station.id} tenant={tenantId} station={station.id}/>}
      {!controlsBlocked&&<FoodTruckOpeningFloatPlan key={'float-plan:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} manage/>}
      {canWrite&&canManage&&!controlsBlocked&&<FoodTruckQuickPriceRevision key={'prices:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} refresh={()=>setMenuEpoch(n=>n+1)}/>}
      {canWrite&&canManage&&!controlsBlocked&&<FoodTruckMenuEditor key={'menu:'+tenantId+':'+station.id} tenant={tenantId} station={station.id}
        quickPickWrites={station.quickPickWritesAvailable===true} updated={()=>setMenuEpoch(n=>n+1)}/>}
      {canWrite&&canManage&&!controlsBlocked&&stations.length>=2&&<FoodTruckFleetAvailability key={'fleet:'+tenantId} tenant={tenantId} stations={stations} refresh={()=>setMenuEpoch(n=>n+1)}/>}
      {canWrite&&canManage&&!controlsBlocked&&<FoodTruckAvailability key={'availability:'+tenantId+':'+station.id} tenant={tenantId} station={station.id}
        epoch={menuEpoch} updated={()=>setMenuEpoch(n=>n+1)} prepHandoff={prepAvailability?.stationId===station.id?prepAvailability:undefined} onClearPrepHandoff={()=>setPrepAvailability(null)}/>}
      {canWrite&&canManage&&openingChecked&&!openingBlocked&&!closeUncertain&&<FoodTruckStock key={'stock:'+tenantId+':'+station.id} tenant={tenantId} station={station.id} onAvailabilityReview={handoff=>{if(handoff.stationId===station.id){setPrepAvailability(handoff);requestAnimationFrame(()=>focusCounterDesk('prep-availability-'+station.id,true));}}}/>}
      </section>}
    </>)}
  </section>;
}

const movementLabel:Record<FoodRegisterMovementAudit['kind'],string> = {
  'pay-in':'Cash added','pay-out':'Cash paid out',drop:'Safe drop',
};
export function RegisterHistory({tenant,station,canManage,offlineActor,focusHistory=false}:{tenant:string;station:string;canManage:boolean;offlineActor?:string;focusHistory?:boolean}) {
  const [history,setHistory]=useState<{shifts:FoodRegisterShift[];nextCursor:string|null}|null>(null);
  const [found,setFound]=useState<FoodStationReceiptLookup|null>(null);
  const lookupEpoch=useRef(0);
  const [closedReceipt,setClosedReceipt]=useState(false);
  const [shiftReceipts,setShiftReceipts]=useState<{drawer:string;rows:FoodRegisterDrawerReceiptSummary[];nextCursor:string|null}|null>(null);
  const [receiptSearch,setReceiptSearch]=useState<{query:FoodReceiptHistoryQuery;rows:FoodReceiptHistorySummary[];nextCursor:string|null}|null>(null);
  const [searchDay]=useState(()=>new Date().toISOString().slice(0,10));
  const originalHeading=useRef<HTMLHeadingElement>(null);
  const focusedReceipt=found?.receipt.id;
  useEffect(()=>{if(focusedReceipt)originalHeading.current?.focus();},[focusedReceipt]);
  const [refundRead,setRefundRead]=useState<'current'|'refreshing'|'unavailable'>('current');
  const original=found?.receipt;
  const refund=found?.cashRefund;
  const [audit,setAudit]=useState<{drawer:string;movements:FoodRegisterMovementAudit[];nextCursor:string|null}|null>(null);
  const [selectedDrop,setSelectedDrop]=useState<{drawer:string;movement:FoodRegisterMovementAudit}|null>(null);
  const [handoffRevisions,setHandoffRevisions]=useState<Record<string,number>>({});
  const invalidateHandoffs=(drawer:string)=>setHandoffRevisions(prev=>({...prev,[drawer]:(prev[drawer]??0)+1}));
  const historyRequest=useRef(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const run=async(task:()=>Promise<void>)=>{
    if(historyRequest.current)return;
    historyRequest.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(message(e));}
    finally{historyRequest.current=false;setBusy(false);}
  };
  const load=(after?:string)=>void run(async()=>{
    const page=await api.closedShifts(tenant,station,after);
    setHistory(prior=>({shifts:after?[...(prior?.shifts??[]),...page.shifts]:page.shifts,nextCursor:page.nextCursor}));
  });
  const downloadClose=(drawer:string)=>void run(async()=>{
    const row=await api.closedShiftExport(tenant,station,drawer);
    const csv=foodShiftCsv(row,station,drawer);
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='drawer-close-'+drawer+'.csv';
    document.body.appendChild(link);
    try{link.click();}finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60_000);}
  });
  const loadAudit=(drawer:string,after?:string)=>void run(async()=>{
    if(!after){setAudit(null);setSelectedDrop(null);}
    const page=await api.closedShiftMovements(tenant,station,drawer,after);
    setAudit(prior=>({drawer,nextCursor:page.nextCursor,
      movements:after&&prior?.drawer===drawer?[...prior.movements,...page.movements]:page.movements}));
  });
  const loadShiftReceipts=(drawer:string,after?:string)=>void run(async()=>{
    if(!after)setShiftReceipts(null);
    const page=await api.receipts(tenant,drawer,after);
    if(page.receipts.some(entry=>entry.drawerId!==drawer||entry.stationId!==station||!/^[a-f0-9-]{36}$/i.test(entry.id)))
      throw new Error('Could not verify the original receipts for this closed drawer.');
    setShiftReceipts(prior=>({drawer,rows:after&&prior?.drawer===drawer?[...prior.rows,...page.receipts]:page.receipts,nextCursor:page.nextCursor}));
  });
  const searchReceipts=(query:FoodReceiptHistoryQuery,after?:string)=>void run(async()=>{
    if(!after){++lookupEpoch.current;setFound(null);setClosedReceipt(false);setRefundRead('current');setReceiptSearch(null);}
    const page=await api.stationReceiptHistory(tenant,station,query,after);
    if(getActiveTenantId()!==tenant)return;
    if(page.receipts.some(row=>row.stationId!==station||(query.drawerId&&row.drawerId!==query.drawerId)||
      !/^[a-f0-9-]{36}$/i.test(row.id)||row.issuedAt.slice(0,10)<query.from||row.issuedAt.slice(0,10)>query.through))
      throw Error('Receipt results did not match this search. Try the search again.');
    setReceiptSearch(previous=>({query,rows:after?[...(previous?.rows??[]),...page.receipts]:page.receipts,nextCursor:page.nextCursor}));
  });
  function submitReceiptSearch(event:FormEvent<HTMLFormElement>){
    event.preventDefault();const form=new FormData(event.currentTarget),item=text(form,'item').trim(),drawerId=text(form,'drawerId').trim().toLowerCase();
    searchReceipts({from:text(form,'from'),through:text(form,'through'),...(item?{item}:{}),...(drawerId?{drawerId}:{})});
  }
  function findShiftSuffix(event:FormEvent<HTMLFormElement>,drawer:string){
    event.preventDefault();
    if(historyRequest.current||shiftReceipts?.drawer!==drawer||getActiveTenantId()!==tenant)return;
    const value=String(new FormData(event.currentTarget).get('suffix')??'').trim().toLowerCase();
    if(!/^[a-f0-9]{6}$/.test(value))return;
    const epoch=++lookupEpoch.current;
    setFound(null);setClosedReceipt(false);setRefundRead('current');
    void run(async()=>{
      const receipt=await api.receipt(tenant,drawer,'sealed-'+value);
      if(lookupEpoch.current!==epoch||getActiveTenantId()!==tenant)return;
      if(receipt.drawerId!==drawer||receipt.stationId!==station||!receipt.id.toLowerCase().endsWith(value))
        throw new Error('Could not verify one original receipt for this closed drawer.');
      verifyOriginalReceipt(receipt);
      setClosedReceipt(true);setFound({receipt,cashRefund:null});
    });
  }
  function openShiftReceipt(drawer:string,entry:FoodRegisterDrawerReceiptSummary,drawerClosed=true){
    if(historyRequest.current||entry.drawerId!==drawer||entry.stationId!==station)return;
    const epoch=++lookupEpoch.current;
    setFound(null);setClosedReceipt(false);setRefundRead('current');
    void run(async()=>{
      const result=await api.stationReceipt(tenant,station,'receiptId',entry.id);
      if(lookupEpoch.current!==epoch||getActiveTenantId()!==tenant)return;
      const receipt=result.receipt;
      if(!receipt||receipt.id!==entry.id||receipt.stationId!==station||receipt.drawerId!==drawer||receipt.orderId!==entry.orderId||
        receipt.totalCents!==entry.totalCents||receipt.issuedAt!==entry.issuedAt)
        throw new Error(drawerClosed?'The receipt does not match this closed drawer. Reload its receipt list.':'The original receipt does not match this result. Run the search again.');
      verifyOriginalReceipt(receipt);
      setClosedReceipt(drawerClosed);setFound(result);
    });
  }
  function openOfflineReceipt(drawer:string,sale:OfflineRecoveredSale){
    if(historyRequest.current||getActiveTenantId()!==tenant)return;
    const epoch=++lookupEpoch.current;setFound(null);setClosedReceipt(false);setRefundRead('current');
    void run(async()=>{
      const result=await api.stationReceipt(tenant,station,'receiptId',sale.receiptId);
      if(lookupEpoch.current!==epoch||getActiveTenantId()!==tenant)return;
      const receipt=result.receipt;
      if(!receipt||receipt.id!==sale.receiptId||receipt.stationId!==station||receipt.drawerId!==drawer||receipt.orderId!==sale.orderId||
        receipt.totalCents!==sale.appliedCents||receipt.tenders.reduce((sum,t)=>sum+t.appliedCents,0)!==sale.appliedCents||
        receipt.tenders.reduce((sum,t)=>sum+t.changeCents,0)!==sale.changeCents)
        throw Error('Original receipt does not match the reconciled offline sale. Review the original batch.');
      verifyOriginalReceipt(receipt);setClosedReceipt(true);setFound(result);
    });
  }
  const refreshRefundStatus=(receiptId:string)=>{
    const selected=found?.receipt;
    if(!selected||selected.id!==receiptId)return;
    const epoch=++lookupEpoch.current;
    setRefundRead('refreshing');
    void api.stationReceipt(tenant,station,'receiptId',receiptId).then(result=>{
      if(lookupEpoch.current!==epoch||getActiveTenantId()!==tenant)return;
      const receipt=result.receipt;
      if(!receipt||receipt.id!==receiptId||receipt.stationId!==station||receipt.drawerId!==selected.drawerId||
        receipt.orderId!==selected.orderId||receipt.totalCents!==selected.totalCents||receipt.issuedAt!==selected.issuedAt)throw new Error('Receipt changed');
      verifyOriginalReceipt(receipt);
      setFound(previous=>previous?.receipt.id===receiptId?{...previous,cashRefund:result.cashRefund}:previous);
      setRefundRead('current');
    }).catch(()=>{
      if(lookupEpoch.current===epoch)setRefundRead('unavailable');
    });
  };
  const find=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(historyRequest.current)return;
    const epoch=++lookupEpoch.current;
    const form=new FormData(event.currentTarget);
    setFound(null);setClosedReceipt(false);
    setRefundRead('current');
    const ref=text(form,'reference').trim().toLowerCase();
    const kind=text(form,'kind')==='orderId'?'orderId':'receiptId';
    void run(async()=>{
      const result=await api.stationReceipt(tenant,station,kind,ref);
      if(lookupEpoch.current!==epoch||getActiveTenantId()!==tenant)return;
      const receipt=result.receipt;
      if(!receipt||receipt.stationId!==station||(kind==='orderId'?receipt.orderId:receipt.id)!==ref)
        throw new Error('The receipt does not match this station or reference.');
      verifyOriginalReceipt(receipt);
      setFound(result);
    });
  };
  return <details open={focusHistory?true:undefined}>
    <summary>Shift history and receipt lookup</summary>
    <section aria-label="Shift history and receipt lookup" style={{display:'grid',gap:8,minWidth:0}}>
      {canManage&&<FoodTruckStationDayClose tenant={tenant} station={station}/> }
      {error&&<p role="alert">{error}</p>}
      <form onSubmit={find} style={{display:'grid',gap:8}}>
        <label>Reference type<select name="kind" style={input}><option value="receiptId">Receipt ID</option><option value="orderId">Order ID</option></select></label>
        <label>Receipt or order ID<input name="reference" style={input} required maxLength={36} autoComplete="off"/></label>
        <button style={button} disabled={busy}>Find original receipt</button>
      </form>
      <section aria-label="Search station receipts" style={{display:'grid',gap:8,minWidth:0}}>
        <h4>Search sold receipts by date or item</h4>
        <p>Dates are UTC, inclusive (up to 31 days). Search uses the item names, variants or modifiers saved at payment, not today’s menu. Cashiers see only their own drawers.</p>
        <form onSubmit={submitReceiptSearch} style={{display:'grid',gap:8,minWidth:0}}>
          <label>First paid date (UTC)<input name="from" type="date" defaultValue={searchDay} style={input} required/></label>
          <label>Last paid date (UTC)<input name="through" type="date" defaultValue={searchDay} style={input} required/></label>
          <label>Sold item, variant or modifier<input name="item" style={input} maxLength={100} placeholder="Optional: taco"/></label>
          <label>Drawer ID (optional)<input name="drawerId" style={input} maxLength={36} autoComplete="off"/></label>
          <button style={button} disabled={busy}>Search receipt history</button>
        </form>
        {receiptSearch&&<div aria-live="polite" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
          <p>{receiptSearch.rows.length} receipts loaded · {receiptSearch.query.from} through {receiptSearch.query.through} UTC
            {receiptSearch.query.item?' · '+receiptSearch.query.item:''}{receiptSearch.query.drawerId?' · drawer '+receiptSearch.query.drawerId:''}</p>
          {!receiptSearch.rows.length&&<p>No matching paid receipts.</p>}
          {receiptSearch.rows.map(row=><button key={row.id} type="button" style={{...button,textAlign:'left',overflowWrap:'anywhere'}} disabled={busy}
            onClick={()=>openShiftReceipt(row.drawerId,row,row.closed)}>
            {usd(row.totalCents)} · {new Date(row.issuedAt).toLocaleString()} · {row.channel} · {row.closed?'Closed drawer':'Open drawer'}<br/>
            Receipt …{row.id.slice(-6)} · Order …{row.orderId.slice(-6)} · Drawer …{row.drawerId.slice(-6)}
          </button>)}
          {receiptSearch.nextCursor&&<button style={button} disabled={busy} onClick={()=>searchReceipts(receiptSearch.query,receiptSearch.nextCursor!)}>Load more matching receipts</button>}
        </div>}
      </section>
      {original&&<article aria-label="Original receipt details" style={{overflowWrap:'anywhere'}}>
                <h4 tabIndex={-1} ref={originalHeading}>Original receipt {original.id}</h4>
        <p>Order {original.orderId} · Paid {new Date(original.issuedAt).toLocaleString()}</p>
        {original.quote.lines.map((line,i)=><div key={i}><strong>{line.quantity} × {line.name}{line.variantName?' · '+line.variantName:''}</strong> {usd(line.lineCents)}
          {line.modifiers?.map((m,j)=><p key={j}>{m.name} {usd(m.cents)}</p>)}</div>)}
        {(original.quote.discountCents??0)>0&&<p>Approved discount or comp: {usd(original.quote.discountCents??0)}</p>}
        <p>Tax {usd(original.quote.taxCents)}; Tip {usd(original.quote.tipCents)}</p>
        <p>Original total {usd(original.totalCents)}</p>
        {original.tenders.map((t,i)=><p key={i}>Cash {usd(t.receivedCents)} · Applied {usd(t.appliedCents)} · Change {usd(t.changeCents)}</p>)}
        {closedReceipt&&<p>Read-only original from this closed shift. No cash or receipt records are changed.</p>}
        <div aria-label="Cash refund status at lookup" role="status">
          {refundRead==='refreshing'?<p>Checking current cash refund status…</p>:refundRead==='unavailable'?<>
            <p>Refund status could not be refreshed. The original receipt and any recorded refund are unchanged.</p>
            <button type="button" style={button} onClick={()=>refreshRefundStatus(original.id)}>Retry refund status</button>
          </>:<>
            <p>{!refund?'Cash refund status could not be verified.':refund.status==='none'?'No cash refund recorded at lookup.':
              (refund.status==='full'?'Full cash refund recorded: ':'Partial cash refund recorded: ')+usd(refund.refundedCents)}</p>
            {refund&&refund.status!=='none'&&<p>Recorded cash after refunds: {usd(refund.recordedCashAfterRefundsCents)}</p>}
          </>}
        </div>
        {!closedReceipt&&original.channel==='walk-up'&&
          <FoodTruckCashierWalkUpHandoff key={'walk-up:'+original.id} tenant={tenant} station={station} drawer={original.drawerId} receipt={original.id} order={original.orderId} disabled={busy}/>}
        <FoodTruckReceiptPrint key={original.id} receipt={original}/>
        {canManage&&!closedReceipt&&(original.quote.discountCents??0)>0&&<FoodTruckDiscountAudit key={original.id+'-discount'}
          tenant={tenant} drawer={original.drawerId} order={original.orderId}/>}
        {canManage&&!closedReceipt&&<FoodTruckReceiptCost key={'cost-'+original.id} tenant={tenant} station={station} drawer={original.drawerId} receipt={original.id}/>}
        {canManage&&<FoodTruckPaidWaste key={'waste-'+original.id} tenant={tenant} station={station} drawer={original.drawerId} receipt={original.id}/>}
        <FoodTruckCashRefunds key={station+':'+original.id} tenant={tenant} station={station} drawer={original.drawerId} receipt={original.id} manager={canManage&&!closedReceipt} onRecorded={refreshRefundStatus}/>
      </article>}
      <button style={button} disabled={busy} onClick={()=>load()}>Load closed shifts</button>
      {history?.shifts.length===0&&<p>No closed shifts found.</p>}
      {history?.shifts.map(shift=><article key={shift.drawerId}>
        <p>Closed {new Date(shift.closedAt).toLocaleString()}</p>
        <p>Counted {usd(shift.countedCents)} · Expected {usd(shift.expectedCents)} · {shift.varianceCents===0?'Balanced':
          (shift.varianceCents<0?'Short ':'Over ')+usd(Math.abs(shift.varianceCents))}</p>
        {(shift.refundedCashCents??0)>0&&<p>Cash refunds {usd(shift.refundedCashCents)}</p>}
        {offlineActor&&shift.offlineRecoveryAvailable===true&&<details><summary>Recover reconciled offline shift</summary>
          <FoodTruckOfflineRecovery key={'offline-history:'+tenant+':'+station+':'+shift.drawerId} tenant={tenant} drawer={shift.drawerId} actor={offlineActor} station={station} onReceipt={sale=>openOfflineReceipt(shift.drawerId,sale)}/>
        </details>}
        {canManage&&<FoodTruckShiftJournal key={tenant+station+shift.drawerId} tenant={tenant} station={station} drawer={shift.drawerId}/>}
        {canManage&&<FoodTruckShiftHandoff key={tenant+station+shift.drawerId+':custody'} tenant={tenant} station={station} drawer={shift.drawerId}/>}
        {shift.varianceCents!==0&&<FoodTruckShiftDiscrepancy tenant={tenant} station={station} drawer={shift.drawerId}/>}
        <FoodTruckSafeDrops tenant={tenant} station={station} drawer={shift.drawerId} summarySealedAt={canManage?shift.closedAt:undefined}
          summaryRevision={handoffRevisions[shift.drawerId]} onReceiptAttempt={()=>invalidateHandoffs(shift.drawerId)}/>
        {canManage&&<FoodTruckCashCustodyManifest key={tenant+station+shift.drawerId+':cash-manifest'} tenant={tenant} station={station} drawer={shift.drawerId}/>}
        <FoodTruckVoidReviews key={JSON.stringify([tenant,station,shift.drawerId])} tenant={tenant} station={station} drawer={shift.drawerId}/>
        <button style={button} disabled={busy} aria-expanded={shiftReceipts?.drawer===shift.drawerId}
          onClick={()=>shiftReceipts?.drawer===shift.drawerId?setShiftReceipts(null):loadShiftReceipts(shift.drawerId)}>
          {shiftReceipts?.drawer===shift.drawerId?'Hide original receipts':'View original receipts'}
        </button>
        {shiftReceipts?.drawer===shift.drawerId&&<section aria-label="Original receipts for this closed shift" style={{overflowWrap:'anywhere'}}>
          <h4>Original receipts for this closed shift</h4>
          <form aria-label="Find receipt by suffix in this closed shift" onSubmit={event=>findShiftSuffix(event,shift.drawerId)}
            style={{display:'grid',gap:8,maxWidth:'22rem'}}>
            <label>Last six receipt characters <input name="suffix" required minLength={6} maxLength={6}
              style={{display:'block',width:'100%',boxSizing:'border-box'}} pattern="[0-9a-fA-F]{6}"
              autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy}/></label>
            <button style={button} disabled={busy}>Find one sealed receipt</button>
          </form>
          {shiftReceipts.rows.length===0&&<p>No original receipts were recorded for this shift.</p>}
          <ul>{shiftReceipts.rows.map(entry=><li key={entry.id}><button type="button" style={button} disabled={busy}
            onClick={()=>openShiftReceipt(shift.drawerId,entry)}>Receipt {entry.id.slice(-6).toUpperCase()} · {usd(entry.totalCents)} ·{' '}
            <time dateTime={entry.issuedAt}>{new Date(entry.issuedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time>
          </button></li>)}</ul>
          {shiftReceipts.nextCursor&&<button type="button" style={button} disabled={busy}
            onClick={()=>loadShiftReceipts(shift.drawerId,shiftReceipts.nextCursor??undefined)}>Load older receipts from this shift</button>}
        </section>}
        <button style={button} disabled={busy} onClick={()=>downloadClose(shift.drawerId)}>Download drawer close CSV</button>
        {canManage&&<button style={button} disabled={busy} aria-expanded={audit?.drawer===shift.drawerId}
          onClick={()=>{if(audit?.drawer===shift.drawerId){setAudit(null);setSelectedDrop(null);}else loadAudit(shift.drawerId);}}>
          {audit?.drawer===shift.drawerId?'Hide cash movement audit':'View cash movement audit'}
        </button>}
        {canManage&&audit?.drawer===shift.drawerId&&<section aria-label="Cash movement audit" style={{overflowWrap:'anywhere'}}>
          <h4>Cash movement audit</h4>
          {audit.movements.length===0&&<p>No cash movements on this shift.</p>}
          <ul>{audit.movements.map(move=><li key={move.id}>
            <p>{movementLabel[move.kind]} · {usd(move.amountCents)}</p>
            <p>{move.reason}</p>
            <p>By {move.actorName??'Former or unavailable operator'} · <time dateTime={move.movedAt}>{new Date(move.movedAt).toLocaleString()}</time></p>
            {move.kind==='drop'&&<div>
              <button id={'open-food-safe-drop-'+move.id} type="button" style={button}
                aria-expanded={selectedDrop?.drawer===shift.drawerId&&selectedDrop.movement.id===move.id}
                disabled={busy} onClick={()=>setSelectedDrop({drawer:shift.drawerId,movement:move})}>Review this exact safe drop</button>
              {selectedDrop?.drawer===shift.drawerId&&selectedDrop.movement.id===move.id&&
                <FoodTruckSafeDrops key={tenant+':'+station+':'+shift.drawerId+':'+move.id} tenant={tenant} station={station} drawer={shift.drawerId}
                  selected={selectedDrop.movement} onReceiptAttempt={()=>invalidateHandoffs(shift.drawerId)} onReturn={()=>{setSelectedDrop(null);document.getElementById('open-food-safe-drop-'+move.id)?.focus();}}/>}
            </div>}
          </li>)}</ul>
          {audit.nextCursor&&<button style={button} disabled={busy} onClick={()=>loadAudit(shift.drawerId,audit.nextCursor??undefined)}>Load more cash movements</button>}
        </section>}
      </article>)}
      {history?.nextCursor&&<button style={button} disabled={busy} onClick={()=>load(history.nextCursor??undefined)}>Load older shifts</button>}
    </section>
  </details>;
}

function Station({tenant,station,menuEpoch,canManage,closeRecovery,openingRecovery,sealedHere,onOpenChange,onCloseChange,onSeal,reloadStation}:{
  tenant:string;station:FoodRegisterStation;menuEpoch:number;canManage:boolean;closeRecovery:CloseRecovery;openingRecovery:OpeningRecovery;sealedHere:boolean;
  onOpenChange:()=>void;onCloseChange:()=>void;onSeal:()=>void;reloadStation:()=>void;
}) {
  const [drawer,setDrawer]=useState(station.activeDrawer);
  const [verifiedOriginal,setVerifiedOriginal]=useState<FoodRegisterCloseReceipt|null>(null);
  const [checkingOriginal,setCheckingOriginal]=useState(false);
  const [closeError,setCloseError]=useState('');
  const marker=closeRecovery.marker;
  const rotated=!!marker&&(!drawer||drawer.id!==marker.drawerId||drawer.floatCents!==marker.openingFloatCents);
  async function recoverOriginalClose(){
    if(!marker||checkingOriginal||getActiveTenantId()!==tenant)return;
    setCheckingOriginal(true);setCloseError('');
    try{
      const saved=await api.savedClose(tenant,marker.drawerId);
      if(getActiveTenantId()!==tenant||!exactDrawerCloseReceipt(saved,marker))throw Error('Could not verify this exact drawer close. Check the saved closing count.');
      sessionStorage.removeItem(drawerCloseMarkerKey(tenant,station.id));
      setVerifiedOriginal(saved);onSeal();onCloseChange();
    }catch(e){setCloseError(message(e));}
    finally{setCheckingOriginal(false);}
  }
  const [menu,setMenu]=useState<FoodRegisterMenu|null>(null);
  const [menuState,setMenuState]=useState('Loading the current menu…');
  const [menuRevision,setMenuRevision]=useState(0);
  const [openError,setOpenError]=useState('');
  const [opening,setOpening]=useState(false);
  const openMarker=openingRecovery.marker;
  const [openingCash,setOpeningCash]=useState(openMarker?(openMarker.floatCents/100).toFixed(2):'');
  const [openingGuide,setOpeningGuide]=useState<OpeningReserveGuide|null>(null);
  const busy=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function refresh() {
      try {
        const value=await api.menu(tenant,station.id,controller.signal);
        if(!controller.signal.aborted){setMenu(value);setMenuState('');}
      } catch(error) {
        if(!controller.signal.aborted) {
          setMenuState(code(error)==='REGISTER_MENU_NOT_FOUND'
            ?'No active menu. A manager must publish one before taking orders.':message(error));
        }
      } finally {
        if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),15_000);
      }
    }
    void refresh();
    return()=>{controller.abort();clearTimeout(timer);};
  },[tenant,station.id,menuRevision,menuEpoch]);
  function acceptExactOpening(saved:FoodRegisterDrawer,basis:DrawerOpeningMarker){
    if(getActiveTenantId()!==tenant||!exactDrawerOpeningReceipt(saved,basis))throw Error('Could not verify the exact original opening. Do not move the cash again.');
    const current=readDrawerOpeningMarker(sessionStorage.getItem(drawerOpeningMarkerKey(tenant)),tenant);
    if(!current||current.drawerId!==basis.drawerId||current.station!==basis.station||current.cashier!==basis.cashier||current.floatCents!==basis.floatCents)throw Error('The original opening changed. Reload the station.');
    sessionStorage.removeItem(drawerOpeningMarkerKey(tenant));
    setDrawer(saved);onOpenChange();
  }
  async function open(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(busy.current||marker||closeRecovery.unreadable||sealedHere||openingRecovery.unreadable||getActiveTenantId()!==tenant)return;
    const amount=dollar(new FormData(e.currentTarget),'float');
    if(amount===null){setOpenError('Enter opening cash in dollars, with up to two decimal places.');return;}
    if(!station.assignedToYou||typeof station.cashierId!=='string'||!station.cashierId){setOpenError('The current cashier assignment could not be verified. Reload stations.');return;}
    const command=openMarker??{tenant,station:station.id,cashier:station.cashierId,drawerId:key(),floatCents:amount};
    if(command.floatCents!==amount||command.station!==station.id||command.cashier!==station.cashierId){setOpenError('Retry only the original opening amount and cashier.');return;}
    if(drawer){setOpenError('A drawer is already active. Check the original saved opening before using it.');return;}
    busy.current=true;setOpening(true);setOpenError('');
    try {
      sessionStorage.setItem(drawerOpeningMarkerKey(tenant),JSON.stringify(command));
      const persisted=readDrawerOpeningMarker(sessionStorage.getItem(drawerOpeningMarkerKey(tenant)),tenant);
      if(!persisted||persisted.drawerId!==command.drawerId||persisted.floatCents!==command.floatCents||persisted.station!==command.station||persisted.cashier!==command.cashier)
        throw Error('The original opening could not be saved in this tab. No new drawer was requested.');
      onOpenChange();
      const saved=await api.open(tenant,station.id,command.drawerId,command.floatCents);
      acceptExactOpening(saved,command);
    } catch(err) {setOpenError(message(err));}
    finally{busy.current=false;setOpening(false);}
  }
  if(openingRecovery.unreadable)return <p role="alert">The original opening record cannot be verified. Ask a manager to reconcile it.</p>;
  if(openMarker&&(marker||closeRecovery.unreadable))return <p role="alert">Opening and closing recovery records both need review. Ask a manager to reconcile the exact drawer.</p>;
  if(openMarker&&drawer)return <section aria-label="Original drawer opening recovery" style={section}>
    <p role="status">Opening cash {usd(openMarker.floatCents)} is still unconfirmed. Do not count or move cash a second time.</p>
    {station.cashierId===openMarker.cashier&&exactDrawerOpeningReceipt(drawer,openMarker)?
      <button type="button" style={primary} onClick={()=>{try{acceptExactOpening(drawer,openMarker);}catch(e){setOpenError(message(e));}}}>Resume verified opening</button>:
      <p role="alert">The active drawer does not match the original opening. Ask a manager to review the register.</p>}
    <button type="button" style={button} onClick={reloadStation}>Reload station</button>{openError&&<p role="alert">{openError}</p>}
  </section>;
  if(closeRecovery.unreadable)return <p role="alert">This tab cannot verify its original closing count. Ask a manager to reconcile the drawer before opening or using another register.</p>;
  if(verifiedOriginal)return <section aria-label="Drawer reconciliation" style={section}>
    <h3>Original drawer closed</h3><p>Counted {usd(verifiedOriginal.countedCents)} · Expected {usd(verifiedOriginal.expectedCents)}</p>
    <p>{verifiedOriginal.varianceCents===0?'Balanced':(verifiedOriginal.varianceCents<0?'Short ':'Over ')+usd(Math.abs(verifiedOriginal.varianceCents))}</p>
    <button style={button} type="button" onClick={reloadStation}>Reload station</button>
  </section>;
  if(rotated&&marker)return <section aria-label="Original drawer closing count recovery" style={section}>
    <p role="status">The original drawer is no longer active. Closing count {usd(marker.countedCents)} remains unconfirmed. Check its saved close before using another drawer.</p>
    <button type="button" style={button} disabled={checkingOriginal} onClick={()=>void recoverOriginalClose()}>Check saved drawer close</button>
    {closeError&&<p role="alert">{closeError}</p>}
  </section>;
  return <>
    {menuState&&<div><p role="status">{menuState}</p><button style={button} onClick={()=>{
      setMenuState('Loading the current menu…');setMenuRevision(n=>n+1);
    }}>Refresh menu</button></div>}
    {!drawer&&!marker&&!sealedHere&&!openMarker&&<FoodTruckOpeningFloatPlan key={'opening-guide:'+tenant+':'+station.id} tenant={tenant} station={station.id} manage={false} disabled={opening} onGuide={setOpeningGuide}/>}
    {!drawer&&!marker&&!sealedHere&&<form aria-label="Start a physically counted cash drawer" style={{display:'grid',gap:8}} onSubmit={e=>void open(e)}>
      {openMarker&&<p role="status">Original opening {usd(openMarker.floatCents)} is still unconfirmed. Retry only this original request; do not move the cash again.</p>}
      {!openMarker&&<CashDenominationCounter touchCount purpose="opening" openingGuide={openingGuide} key={tenant+':'+station.id+':opening'} maximumCents={999_999_999} disabled={opening} onUse={setOpeningCash}/>}
      <label>Opening cash<input name="float" style={input} inputMode="decimal" required placeholder="0.00" value={openingCash} onChange={e=>setOpeningCash(e.target.value)} readOnly={opening||!!openMarker}/></label>
      <div><button style={primary} disabled={opening}>{openMarker?'Retry original opening':'Open drawer'}</button>{openMarker&&<button type="button" style={button} disabled={opening} onClick={reloadStation}>Check saved opening</button>}</div>
      {openError&&<p role="alert">{openError}</p>}
    </form>}
    {drawer&&<>
      {!marker&&!sealedHere&&(()=>{const v=loadVoidRecovery(tenant,station.id,drawer.id);return !v.marker&&!v.unreadable;})()&&<OfflinePilotLink key={drawer.id} tenant={tenant} drawer={drawer.id} actor={station.cashierId??''} station={station.id} />}
      <Shift key={drawer.id} tenant={tenant} stationId={station.id} drawer={drawer} menu={menu} canManage={canManage}
        pickupDisplayAvailable={station.pickupDisplayAvailable===true&&!sealedHere} customerStatusAvailable={station.customerStatusAvailable===true&&!sealedHere} refreshMenu={()=>setMenuRevision(value=>value+1)}
        recoveredClose={marker} onCloseChange={onCloseChange} onSeal={onSeal}/>
      {sealedHere&&<button type="button" style={button} onClick={reloadStation}>Reload station</button>}
    </>}
  </>;
}

function OfflinePilotLink({tenant,drawer,actor,station}:{tenant:string;drawer:string;actor:string;station:string}) {
  const [offered,setOffered]=useState<'ready'|'pending'|'used'|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();
    setOffered(null);
    void readWorkspaceOfflineStatus(tenant,drawer,abort.signal)
      .then(result=>{if(!abort.signal.aborted)setOffered(result.state);},()=>{if(!abort.signal.aborted)setOffered(null);});
    return()=>abort.abort();
  },[tenant,drawer]);
  if(!offered)return null;
  if(offered==='used')return <FoodTruckOfflineRecovery tenant={tenant} drawer={drawer} actor={actor} station={station}/>;
  if(offered==='pending')return <div>
    <p role="status">An offline test drawer is already pending. Return to the original browser to reconcile it. Do not collect cash again or clear browser storage.</p>
    <button type="button" style={button} disabled={busy} onClick={async()=>{
      if(busy)return;
      setBusy(true);setFailed(false);
      try{await resumeWorkspaceOfflineDrawer(tenant,drawer,actor,station);}
      catch{setBusy(false);setFailed(true);}
    }}>Resume original offline test drawer</button>
    {failed&&<p role="alert">The original local drawer could not be verified. Ask a manager to reconcile it; do not collect cash again or open another drawer.</p>}
    <FoodTruckOfflineRecovery tenant={tenant} drawer={drawer} actor={actor} station={station}/>
  </div>;
  const open=async()=>{
    if(busy)return;
    setBusy(true);setFailed(false);
    try {const {path}=await stageWorkspaceOfflineSetup(tenant,drawer);location.assign(path);}
    catch {setBusy(false);setFailed(true);}
  };
  return <div><button type="button" style={button} disabled={busy} onClick={()=>void open()}>Open offline test drawer</button>
    {failed&&<p role="alert">Offline test drawer setup changed. Keep taking orders online until setup is confirmed.</p>}</div>;
}

type PendingCash={orderId:string;command:FoodRegisterCashCommand;balanceCents?:number;totalCents?:number};
const cashInteger=(value:number)=>Number.isSafeInteger(value)&&value>=0;
function exactCashResult(result:FoodRegisterCashResult,pending:PendingCash,drawer:string) {
  const requested=pending.command;
  return !!result&&result.drawerId===drawer&&result.orderId===pending.orderId&&result.operationId===requested.operationId&&
    Number.isSafeInteger(result.version)&&result.version===requested.expectedVersion+1&&
    result.receivedCents===requested.receivedCents&&result.receivedCents>0&&cashInteger(result.appliedCents)&&result.appliedCents>0&&
    cashInteger(result.changeCents)&&cashInteger(result.remainingCents)&&
    result.receivedCents-result.appliedCents===result.changeCents&&
    Number.isSafeInteger(result.appliedCents+result.remainingCents)&&
    (pending.balanceCents===undefined||result.appliedCents+result.remainingCents===pending.balanceCents)&&
    (result.remainingCents===0?typeof result.receiptId==='string'&&!!result.receiptId:
      result.receiptId===null&&result.changeCents===0);
}
function exactCashReceipt(receipt:FoodRegisterReceipt,result:FoodRegisterCashResult,pending:PendingCash,station:string,drawer:string){
  if(!receipt||receipt.id!==result.receiptId||receipt.drawerId!==drawer||receipt.stationId!==station||receipt.orderId!==pending.orderId||
    !cashInteger(receipt.totalCents)||receipt.totalCents<=0||(pending.totalCents!==undefined&&receipt.totalCents!==pending.totalCents)||
    receipt.quote?.totalCents!==receipt.totalCents||!Array.isArray(receipt.quote.lines)||
    !Array.isArray(receipt.tenders)||!receipt.tenders.length||
    receipt.tenders.some(t=>!t||!cashInteger(t.receivedCents)||!cashInteger(t.appliedCents)||t.appliedCents<=0||
      !cashInteger(t.changeCents)||t.receivedCents-t.appliedCents!==t.changeCents))return false;
  const last=receipt.tenders.at(-1)!;
  return last.receivedCents===result.receivedCents&&last.appliedCents===result.appliedCents&&last.changeCents===result.changeCents&&
    receipt.tenders.reduce((sum,t)=>sum+t.appliedCents,0)===receipt.totalCents;
}
type Recovery={command:PendingCash|null;unreadable:boolean};
function cashStorage(tenant:string,drawer:string) {return 'operatoros:register-cash:'+tenant+':'+drawer;}
function loadCash(tenant:string,drawer:string):Recovery {
  try {
    const raw=sessionStorage.getItem(cashStorage(tenant,drawer));
    if(!raw)return {command:null,unreadable:false};
    const data=JSON.parse(raw) as PendingCash;
    if(typeof data?.orderId!=='string'||typeof data.command?.operationId!=='string'||
      !Number.isSafeInteger(data.command.expectedVersion)||data.command.expectedVersion<1||
      !cashInteger(data.command.receivedCents)||data.command.receivedCents<1||
      (data.balanceCents!==undefined&&(!cashInteger(data.balanceCents)||data.balanceCents<1))||
      (data.totalCents!==undefined&&(!cashInteger(data.totalCents)||data.totalCents<(data.balanceCents??1)))) {
      return {command:null,unreadable:true};
    }
    return {command:data,unreadable:false};
  } catch {return {command:null,unreadable:true};}
}

type PendingMovement={id:string;kind:FoodRegisterMovementInput['kind'];amountCents:number;reasonDigest:string};
type MovementRecovery={pending:PendingMovement|null;unreadable:boolean};
const movementStorage=(tenant:string,station:string,drawer:string)=>
  'operatoros:register-movement:'+tenant+':'+station+':'+drawer;
const movementKind=(kind:unknown):kind is FoodRegisterMovementInput['kind']=>kind==='pay-in'||kind==='pay-out'||kind==='drop';
function loadMovement(storage:string):MovementRecovery {
  try {
    const raw=sessionStorage.getItem(storage);
    if(raw===null)return {pending:null,unreadable:false};
    const row=JSON.parse(raw) as PendingMovement;
    if(!row||typeof row.id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.id)||
      !movementKind(row.kind)||!Number.isSafeInteger(row.amountCents)||row.amountCents<1||row.amountCents>999_999_999||
      typeof row.reasonDigest!=='string'||!/^[a-f0-9]{64}$/.test(row.reasonDigest))return {pending:null,unreadable:true};
    return {pending:row,unreadable:false};
  } catch {return {pending:null,unreadable:true};}
}
async function movementReasonDigest(id:string,reason:string) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([id,reason])));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

const heldIdPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const heldSearchText=(text:string)=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const heldTicketCode=(id:string)=>heldIdPattern.test(id)?id.slice(-6).toUpperCase():null;
function findHeldTickets(orders:FoodRegisterOrder[],input:string){
  const query=input.trim().toLowerCase();
  if(!query)return {matches:orders,notice:''};
  if(query.startsWith('#')||heldIdPattern.test(query)){
    const code=query.replace(/^#/,'');
    if(!heldIdPattern.test(code)&&!/^[0-9a-f]{6}$/.test(code))
      return {matches:[],notice:'Enter all six characters after # or the full ticket reference.'};
    const matches=orders.filter(order=>heldIdPattern.test(order.id)&&(heldIdPattern.test(code)?
      order.id.toLowerCase()===code:heldTicketCode(order.id)?.toLowerCase()===code));
    if(matches.length>1)return {matches:[],notice:'This reference matches more than one held ticket. Use the full reference or an item name.'};
    return {matches,notice:''};
  }
  const terms=heldSearchText(query).split(/\s+/u).filter(Boolean);
  return {matches:orders.filter(order=>order.quote.lines.some(line=>{
    if(typeof line?.name!=='string')return false;
    const labels=[line.name,line.variantName,...(Array.isArray(line.modifiers)?line.modifiers.map(modifier=>modifier?.name):[])];
    const text=heldSearchText(labels.filter(value=>typeof value==='string').join(' '));
    return terms.every(term=>text.includes(term));
  })),notice:''};
}

function Shift({tenant,stationId,drawer,menu,refreshMenu,canManage,pickupDisplayAvailable,customerStatusAvailable,recoveredClose,onCloseChange,onSeal}:{
  tenant:string;stationId:string;drawer:FoodRegisterDrawer;menu:FoodRegisterMenu|null;refreshMenu:()=>void;canManage:boolean;pickupDisplayAvailable:boolean;customerStatusAvailable:boolean;
  recoveredClose:DrawerCloseMarker|null;onCloseChange:()=>void;onSeal:()=>void;
}) {
  const [orders,setOrders]=useState<FoodRegisterOrder[]>([]);
  const [heldQuery,setHeldQuery]=useState('');
  const heldSearch=useRef<HTMLInputElement>(null);
  const [heldRead,setHeldRead]=useState<'loading'|'current'|'unavailable'>('loading');
  const pendingLoaded=heldRead==='current';
  const heldLookup=findHeldTickets(orders,heldQuery);
  const shortCodeCounts=new Map<string,number>();
  for(const order of orders){const short=heldTicketCode(order.id);if(short)shortCodeCounts.set(short,(shortCodeCounts.get(short)??0)+1);}
  const [ticket,setTicket]=useState<FoodRegisterOrder|null>(null);
  const [cashSplitPlan,setCashSplitPlan]=useState<CashSplitPlan|null>(null);
  const [cart,setCart]=useState<FoodDraftEntry[]>([]);
  const [removedDraft,setRemovedDraft]=useState<{entry:FoodDraftEntry;index:number;after:FoodDraftEntry[];menuId:string;stop:FoodRegisterReviewedStop|null}|null>(null);
  const [clearDraftReview,setClearDraftReview]=useState<{cart:FoodDraftEntry[];menuId:string;stop:FoodRegisterReviewedStop|null}|null>(null);
  const [draftMenuId,setDraftMenuId]=useState<string|null>(null);
  const [stopContext,setStopContext]=useState<FoodRegisterReviewedStop|null>(null);
  const [stopInvalid,setStopInvalid]=useState(false);
  const stopMenuMismatch=!!stopContext&&(stopInvalid||menu?.id!==stopContext.menuId);
  const [choice,setChoice]=useState<{item:FoodRegisterItem;menuId:string;keyboard?:boolean;pad?:HTMLButtonElement;edit?:FoodDraftEntry;copy?:FoodDraftEntry;oneOnly?:boolean;quickQuantity?:number}|null>(null);
  const [search,setSearch]=useState('');
  const searchBox=useRef<HTMLInputElement>(null);
  const draftHeading=useRef<HTMLHeadingElement>(null);
  const ticketDraftId=useId();
  const quickPickHint=useId();
  const touchPickDetails=useId();
  const [quickPickMenu,setQuickPickMenu]=useState<string|null>(null);
  const [availableMenu,setAvailableMenu]=useState<string|null>(null);
  const [quickPickStatus,setQuickPickStatus]=useState('');
  const [quickQuantity,setQuickQuantity]=useState<{menuId:string;value:number}|null>(null);
  const [channel,setChannel]=useState<FoodRegisterOrderInput['channel']>('walk-up');
  const [note,setNote]=useState('');
  const [cashTip,setCashTip]=useState('');
  const scheduledKey='food-native-pickup-hold:'+tenant+':'+stationId+':'+drawer.id;
  const [scheduledUnreadable,setScheduledUnreadable]=useState(false);
  const [saveAttempt,setSaveAttempt]=useState<HeldAttempt|null>(()=>{if(typeof window==='undefined')return null;try{return readHeldAttemptMarker(sessionStorage.getItem(scheduledKey),stationId,drawer.id);}catch{return null;}});
  const draftKey='food-register-unsent-draft:'+JSON.stringify([tenant,stationId,drawer.id]);
  const [savedDraft,setSavedDraft]=useState<LocalCartDraft|null>(null),[draftReady,setDraftReady]=useState(false),[draftBlocked,setDraftBlocked]=useState(false);
  const [subsetReview,setSubsetReview]=useState('');
  useEffect(()=>{
    try{setSaveAttempt(readHeldAttemptMarker(sessionStorage.getItem(scheduledKey),stationId,drawer.id));}
    catch{setScheduledUnreadable(true);}
    try{setSavedDraft(readLocalCartDraft(sessionStorage.getItem(draftKey)));}
    catch{setDraftBlocked(true);}finally{setDraftReady(true);}
  },[scheduledKey,draftKey,stationId,drawer.id]);
  useEffect(()=>{
    if(!draftReady||savedDraft||draftBlocked||saveAttempt||scheduledUnreadable)return;
    try{
      if(!cart.length||!draftMenuId){sessionStorage.removeItem(draftKey);return;}
      const d:LocalCartDraft={menuId:draftMenuId,channel,tipText:cashTip,lines:cart.map(x=>x.line),
        ...(stopContext?{stopMenu:{stopId:stopContext.stopId,planRevision:stopContext.planRevision,windowStart:stopContext.windowStart,windowEnd:stopContext.windowEnd}}:{})};
      sessionStorage.setItem(draftKey,JSON.stringify(d));
    }catch{setDraftBlocked(true);}
  },[draftReady,savedDraft,draftBlocked,saveAttempt,scheduledUnreadable,cart,draftMenuId,channel,cashTip,stopContext,draftKey]);
  const [pickupChoices,setPickupChoices]=useState<{planRevision:number;choices:{start:string;end:string;limit:number}[]}|null>(null);
  const [pickupSlot,setPickupSlot]=useState('');
  useEffect(()=>{setPickupChoices(null);setPickupSlot('');},[stopContext?.stopId,stopContext?.planRevision]);
  const [recovery,setRecovery]=useState<Recovery>(()=>loadCash(tenant,drawer.id));
  const [retryCashReference,setRetryCashReference]=useState<string|null>(null);
  const [voidRecovery,setVoidRecovery]=useState<VoidRecovery>(()=>loadVoidRecovery(tenant,stationId,drawer.id));
  const [correctionRecovery,setCorrectionRecovery]=useState(()=>readCorrectionMarker(tenant,stationId,drawer.id));
  const correctionBlocked=!!correctionRecovery.marker||correctionRecovery.blocked;
  const voidBlocked=!!voidRecovery.marker||voidRecovery.unreadable||correctionBlocked;
  const [receipt,setReceipt]=useState<FoodRegisterReceipt|null>(null);
  const [repeatDraft,setRepeatDraft]=useState<{receiptId:string;menuId:string;entries:FoodDraftEntry[];totalCents:number}|null>(null);
  const [receipts,setReceipts]=useState<FoodRegisterReceiptSummary[]>([]);
  const [cashValue,setCashValue]=useState('');
  const cashFullOnly=(ticket?.quote.discountCents??0)>0&&ticket?.discountSplitAllowed!==true;
  const cashEstimate=ticket?cashTenderEstimate(ticket.remainingCents,cents(cashValue),cashFullOnly):null;
  const [cashPresets,setCashPresets]=useState<{ticketId:string;version:number;revision:number;amounts:number[]}|null>(null);
  const [cashPresetRefresh,setCashPresetRefresh]=useState(0);
  const presetTicketId=ticket?.id,presetTicketVersion=ticket?.version;
  useEffect(()=>{
    setCashPresets(null);
    if(!presetTicketId||presetTicketVersion===undefined)return;
    const controller=new AbortController(),ticketId=presetTicketId,version=presetTicketVersion;
    void api.cashInputPresets(tenant,stationId,controller.signal).then(r=>{
      if(!controller.signal.aborted&&getActiveTenantId()===tenant&&r.stationId===stationId&&r.configured&&Number.isSafeInteger(r.revision)&&r.revision>0&&validCashPresets(r.amounts))
        setCashPresets({ticketId,version,revision:r.revision,amounts:r.amounts});
    }).catch(()=>{/* Keep the standard safe input shortcuts if the optional configuration is unavailable. */});
    return()=>controller.abort();
  },[tenant,stationId,presetTicketId,presetTicketVersion,cashPresetRefresh]);
  const activeCashPresets=ticket&&cashPresets?.ticketId===ticket.id&&cashPresets.version===ticket.version?cashPresets:null;
  const [change,setChange]=useState<number|null>(null);
  const [fault,setFault]=useState('');
  const [notice,setNotice]=useState('');
  const [closing,setClosing]=useState<FoodRegisterClose|null>(null);
  const movementKey=movementStorage(tenant,stationId,drawer.id);
  const [movement,setMovement]=useState<MovementRecovery>(()=>loadMovement(movementKey));
  const movementPending=movement.pending;
  const [movementAmount,setMovementAmount]=useState(''),[movementCountEpoch,setMovementCountEpoch]=useState(0);
  const resetMovementCount=()=>{setMovementAmount('');setMovementCountEpoch(n=>n+1);};
  const movementBlocked=!!movementPending||movement.unreadable;
  const [closePending,setClosePending]=useState<number|null>(recoveredClose?.countedCents??null);
  const [blindReview,setBlindReview]=useState<Awaited<ReturnType<typeof api.reviewBlindClose>>|null>(null);
  const [blindCountEpoch,setBlindCountEpoch]=useState(0);
  const [blindRequested,setBlindRequested]=useState(!!recoveredClose?.reviewBasis);
  const [countedCash,setCountedCash]=useState(recoveredClose?(recoveredClose.countedCents/100).toFixed(2):'');
  const [busy,setBusy]=useState(false);
  const operation=useRef(false);
  const resumeRequest=useRef<AbortController|null>(null);
  const resumeFocus=useRef<{controller:AbortController;ticket:FoodRegisterOrder;trigger:HTMLButtonElement}|null>(null);
  const paymentHeading=useRef<HTMLHeadingElement|null>(null);
  const heldRequest=useRef<AbortController|null>(null);
  const heldHeading=useRef<HTMLHeadingElement|null>(null);
  const heldFocus=useRef<{request:AbortController;trigger:Element|null}|null>(null);
  useEffect(()=>{
    const target=resumeFocus.current;
    if(!target||busy)return;
    resumeFocus.current=null;
    if(target.controller.signal.aborted||resumeRequest.current!==target.controller||ticket!==target.ticket||
      closing||closePending!==null||recovery.command||recovery.unreadable)return;
    // A disabled Resume button may blur to body while the exact read runs. Do not override another active control.
    if(document.activeElement===target.trigger||document.activeElement===document.body)paymentHeading.current?.focus();
  },[ticket,busy,closing,closePending,recovery.command,recovery.unreadable]);
  useEffect(()=>()=>{resumeRequest.current?.abort();resumeRequest.current=null;},[tenant,stationId,drawer.id]);
  const reloadHeldOrders=useCallback(async()=>{
    heldRequest.current?.abort();
    const request=new AbortController();
    heldRequest.current=request;heldFocus.current=null;
    setOrders([]);setHeldRead('loading');
    const current=()=>heldRequest.current===request&&!request.signal.aborted;
    const rows:FoodRegisterOrder[]=[];
    const seenCursors=new Set<string>(),seenOrders=new Set<string>();
    try {
      let after:string|undefined;
      do {
        const page=await api.orders(tenant,drawer.id,after,request.signal);
        if(!current())return null;
        for(const order of page.orders){
          if(!order.id||seenOrders.has(order.id)||!Number.isSafeInteger(order.remainingCents)||
            order.remainingCents<=0||order.voidedAt||!Array.isArray(order.quote?.lines))throw new Error('Invalid held ticket list');
          seenOrders.add(order.id);rows.push(order);
        }
        if(page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!page.nextCursor))throw new Error('Invalid held ticket cursor');
        after=page.nextCursor??undefined;
        if(after&&seenCursors.has(after))throw new Error('Repeated held ticket cursor');
        if(after)seenCursors.add(after);
      }while(after);
      setOrders(rows);setHeldRead('current');
      return request;
    }catch{
      if(current())setHeldRead('unavailable');
      return null;
    }
  },[tenant,drawer.id]);
  useEffect(()=>{
    void reloadHeldOrders();
    return()=>{heldRequest.current?.abort();heldRequest.current=null;heldFocus.current=null;};
  },[reloadHeldOrders]);
  useEffect(()=>{
    const target=heldFocus.current;
    if(!target||busy)return;
    heldFocus.current=null;
    if(heldRequest.current!==target.request||target.request.signal.aborted||!pendingLoaded)return;
    if(document.activeElement===target.trigger||document.activeElement===document.body)heldHeading.current?.focus();
  },[busy,pendingLoaded]);

  async function run(task:()=>Promise<void>) {
    if(operation.current)return;
    operation.current=true;setBusy(true);setFault('');
    try{await task();}catch(e){setFault(message(e));}
    finally{operation.current=false;setBusy(false);}
  }
  const soldOut=new Set(menu?.availability.filter(item=>item.soldOut).map(item=>item.itemId));
  const unavailableInCart=cart.some(entry=>soldOut.has(entry.line.itemId));
  const outdatedDraft=!!cart.length&&menu?.id!==draftMenuId;
  const activeChoice=choice&&choice.menuId===menu?.id&&!outdatedDraft&&!soldOut.has(choice.item.id)?choice:null;
  function returnFromChoice(origin:{keyboard?:boolean;pad?:HTMLButtonElement}){
    if(origin.keyboard)searchBox.current?.focus();
    if(origin.pad)window.requestAnimationFrame(()=>{
      if(origin.pad?.isConnected&&!origin.pad.disabled)origin.pad.focus();
    });
  }
  function cancelChoice(){
    setChoice(null);setQuickPickStatus('');
    if(choice)returnFromChoice(choice);
  }
  function add(item:FoodRegisterItem,line:FoodRegisterSelection) {
    if(!menu||soldOut.has(item.id)||outdatedDraft||stopMenuMismatch)return false;
    const entry=foodDraftEntry(item,line);
    if(!entry){setFault('Review the exact item variant, modifier choices and quantity before adding it.');return false;}
    setDraftMenuId(menu.id);
    setCart(value=>value.length<50?[...value,entry]:value);setChoice(null);
    return true;
  }
  function clearHeldDraft() {
    try{sessionStorage.removeItem(scheduledKey);sessionStorage.removeItem(draftKey);setSavedDraft(null);}catch{setScheduledUnreadable(true);}
    setCart([]);setDraftMenuId(null);setChoice(null);setSaveAttempt(null);setNote('');setCashTip('');
  }
  // A lost local cart is not an order. Only an explicit review may retain
  // still-available original selections; a different menu cannot be restored.
  function recoveryLines(d:LocalCartDraft,edition:FoodRegisterMenu){
    const unavailable=new Set(edition.availability.filter(item=>item.soldOut).map(item=>item.itemId));
    return d.lines.map((line,index)=>{
      const item=edition.definition.items.find(i=>i.id===line.itemId);
      const entry=item&&!unavailable.has(item.id)?foodDraftEntry(item,line):null;
      return {index,line,label:item?.name??line.itemId,entry};
    });
  }
  const recoveryPreview=savedDraft&&menu?.id===savedDraft.menuId?recoveryLines(savedDraft,menu):[];
  const recoverableCount=recoveryPreview.filter(row=>!!row.entry).length;
  const subsetPossible=recoverableCount>0&&recoverableCount<recoveryPreview.length;
  const subsetBasis=subsetPossible?JSON.stringify([savedDraft,menu?.id,recoveryPreview.map(row=>[row.index,row.label,row.entry])]):'';
  async function restoreUnsentCart(reviewSubset=false){
    const d=savedDraft;if(!d||!menu||menu.id!==d.menuId||saveAttempt||scheduledUnreadable||draftBlocked||operation.current||!pendingLoaded||closing||closePending!==null||ticket||recovery.command||recovery.unreadable||voidBlocked)return;
    if(reviewSubset&&(!subsetPossible||subsetReview!==subsetBasis))return;
    await run(async()=>{
      const original=readLocalCartDraft(sessionStorage.getItem(draftKey));
      if(JSON.stringify(original)!==JSON.stringify(d))throw Error('The saved cart changed. Reopen the original drawer before restoring it.');
      const fresh=await api.menu(tenant,stationId);
      if(getActiveTenantId()!==tenant||fresh.id!==d.menuId||JSON.stringify(fresh.definition)!==JSON.stringify(menu.definition)){
        setSubsetReview('');refreshMenu();throw Error('The menu changed. Review current prices before creating a replacement.');
      }
      const reviewed=recoveryLines(d,fresh);
      const restored=reviewed.flatMap(row=>row.entry?[row.entry]:[]);
      if(reviewSubset){
        const currentBasis=JSON.stringify([d,fresh.id,reviewed.map(row=>[row.index,row.label,row.entry])]);
        if(currentBasis!==subsetBasis||restored.length===0||restored.length===d.lines.length){
          setSubsetReview('');refreshMenu();throw Error('Available selections changed. Review which original lines can still be kept.');
        }
      }else if(restored.length!==d.lines.length)throw Error('An original item or modifier is unavailable. Review the current menu and discard this unsent draft deliberately.');
      let bound:FoodRegisterReviewedStop|null=null;
      if(d.stopMenu){
        const value=await api.reviewedRegisterStop(tenant,stationId),s=value.stop;
        if(getActiveTenantId()!==tenant||value.stationId!==stationId||!s||s.menuId!==d.menuId||s.stopId!==d.stopMenu.stopId||s.planRevision!==d.stopMenu.planRevision||
          s.windowStart!==d.stopMenu.windowStart||s.windowEnd!==d.stopMenu.windowEnd)throw Error('The original reviewed stop changed. Discard the unsent draft and review the current stop before starting again.');
        bound=s;
      }
      if(getActiveTenantId()!==tenant||JSON.stringify(readLocalCartDraft(sessionStorage.getItem(draftKey)))!==JSON.stringify(d))throw Error('The original drawer or saved cart changed. Nothing was restored.');
      const tipText=reviewSubset?'':d.tipText;
      const replacement:LocalCartDraft={...d,tipText,lines:restored.map(entry=>entry.line)};
      // Retain the replacement atomically before reopening composing controls.
      // No request to hold a ticket or take cash is made here.
      sessionStorage.setItem(draftKey,JSON.stringify(replacement));
      if(JSON.stringify(readLocalCartDraft(sessionStorage.getItem(draftKey)))!==JSON.stringify(replacement))throw Error('The restored local draft could not be retained. Reopen the drawer.');
      setStopContext(bound);setStopInvalid(false);setCart(restored);setDraftMenuId(d.menuId);setChannel(d.channel);setCashTip(tipText);setNote('');setSavedDraft(null);setSubsetReview('');
      setNotice(reviewSubset?'Available original lines restored. Review the revised ticket and reenter any tip, note or pickup window. Nothing was held or charged.':'Original unsent cart restored. Reenter any ticket note and reselect a pickup window if needed. Nothing was held or charged.');
    });
  }
  function discardUnsentCart(){
    if(saveAttempt||scheduledUnreadable||busy||operation.current)return;
    try{sessionStorage.removeItem(draftKey);setSavedDraft(null);setDraftBlocked(false);setSubsetReview('');}catch{setDraftBlocked(true);}
  }
  function checkOriginalHold() {
    const attempt=saveAttempt;
    if(attempt?.pickup){void hold();return;}
    if(!attempt||operation.current||recovery.command||recovery.unreadable||voidBlocked||closing||closePending!==null)return;
    setNotice('');
    void run(async()=>{
      let recorded:Awaited<ReturnType<typeof api.order>>;
      try {recorded=await api.order(tenant,drawer.id,attempt.id);}
      catch(error){
        if(code(error)==='REGISTER_ORDER_NOT_FOUND'){
          throw new Error('Not confirmed yet. Keep this draft and retry only the original hold.');
        }
        throw error;
      }
      if(getActiveTenantId()!==tenant||!exactHeldQuote(recorded,attempt,stationId,drawer.id)){
        throw new Error('Could not verify this exact held ticket. Keep the original draft and check again.');
      }
      const isStillHeld=!recorded.voidedAt&&recorded.remainingCents>0;
      setOrders(value=>isStillHeld?[recorded,...value.filter(o=>o.id!==attempt.id)]:value.filter(o=>o.id!==attempt.id));
      clearHeldDraft();
      setNotice(isStillHeld?'Original ticket confirmed in Held tickets. No cash was recorded.':
        'The original ticket is no longer payable. Checking it did not record cash.');
    });
  }
  async function selectReviewedStop(){
    if(cart.length||choice||saveAttempt||operation.current||getActiveTenantId()!==tenant)return;
    await run(async()=>{
      const value=await api.reviewedRegisterStop(tenant,stationId);
      if(getActiveTenantId()!==tenant||value.stationId!==stationId)throw Error('The register changed. Reopen the station.');
      const s=value.stop;
      if(!s){setStopInvalid(true);throw Error('No current exact reviewed stop is available. Check the manager plan or use the ordinary register deliberately.');}
      const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
      if(!uuid(s.stopId)||!uuid(s.menuId)||!Number.isSafeInteger(s.planRevision)||s.planRevision<1||typeof s.title!=='string'||
        !Number.isFinite(Date.parse(s.windowStart))||!Number.isFinite(Date.parse(s.windowEnd))||s.windowStart>=s.windowEnd)throw Error('Could not verify the exact reviewed stop.');
      setStopContext(s);setStopInvalid(false);setNotice('Reviewed stop selected. New tickets are checked against its exact scheduled menu; choose a pickup slot when holding a scheduled pickup ticket.');
      if(menu?.id!==s.menuId)refreshMenu();
    });
  }
  async function loadPickupChoices(){
    if(!stopContext||stopMenuMismatch||saveAttempt)return;
    await run(async()=>{const desk=await api.pickupAllocations(tenant,stopContext.stopId,stationId);
      if(getActiveTenantId()!==tenant||!desk.canAllocate||desk.planRevision!==stopContext.planRevision)throw Error('The exact reviewed pickup plan changed. Reload the stop.');
      setPickupChoices({planRevision:desk.planRevision,choices:desk.choices});setPickupSlot('');});
  }
  async function hold(cashTrigger?:HTMLButtonElement,slot?:string) {
    if(scheduledUnreadable||(!saveAttempt&&(!draftReady||draftBlocked||savedDraft))||choice||recovery.command||recovery.unreadable||voidBlocked||!pendingLoaded||closing||closePending!==null||(!saveAttempt&&(!menu||!cart.length||unavailableInCart||outdatedDraft||stopMenuMismatch)))return;
    if(slot&&(!stopContext||!pickupChoices||channel!=='pickup'||pickupChoices.planRevision!==stopContext.planRevision||!pickupChoices.choices.some(c=>c.start===slot)))return;
    const tipCents=saveAttempt?.order.tipCents??(cashTip.trim()===''?0:cents(cashTip));
    if(tipCents===null){setFault('Enter an optional cash tip in dollars, with up to two decimal places.');return;}
    let attempt=saveAttempt;
    if(!attempt){
      if(!menu)return;
      const order:FoodRegisterOrderInput={expectedMenuId:menu.id,channel,note,tipCents,lines:cart.map(x=>x.line),...(stopContext?{stopMenu:{stopId:stopContext.stopId,planRevision:stopContext.planRevision,windowStart:stopContext.windowStart,windowEnd:stopContext.windowEnd}}:{})};
      try{attempt={id:key(),order,quote:quoteRegisterMenuSelection(menu.definition,order),...(slot&&stopContext?{pickup:{stopId:stopContext.stopId,planRevision:stopContext.planRevision,slotStart:slot}}:{})};sessionStorage.setItem(scheduledKey,JSON.stringify(attempt));if(!readHeldAttemptMarker(sessionStorage.getItem(scheduledKey),stationId,drawer.id))throw Error('Could not retain original hold');}
      catch{setFault('Could not price this exact ticket. Review the menu and item choices before holding it.');return;}
    }
    const original=attempt;
    const directCash=!!cashTrigger&&!saveAttempt&&!original.pickup;
    await run(async()=>{
      setNotice('');setSaveAttempt(original);
      let held:FoodRegisterOrder|null=null;
      try {
        if(original.pickup){
          const p=original.pickup,r=await api.createPickupPreorder(tenant,p.stopId,stationId,drawer.id,original.id,{order:original.order,planRevision:p.planRevision,slotStart:p.slotStart,reviewed:true});
          if(getActiveTenantId()!==tenant||r.commandId!==original.id||r.orderId!==original.id||r.stationId!==stationId||r.drawerId!==drawer.id||r.stopId!==p.stopId||
            r.allocation.action!=='allocate'||r.allocation.revision!==1||r.allocation.planRevision!==p.planRevision||r.allocation.localStart!==p.slotStart)throw Error('Original held pickup slot not confirmed. Retry the same reference.');
        }
        const order=original.pickup?await api.order(tenant,drawer.id,original.id):await api.create(tenant,drawer.id,original.id,original.order);
        if(getActiveTenantId()!==tenant||!exactHeldQuote(order,original,stationId,drawer.id))
          throw new Error('Could not verify this exact held ticket. Keep the original draft and check again.');
        const stillHeld=!order.voidedAt&&order.remainingCents>0;
        setOrders(value=>stillHeld?[order,...value.filter(o=>o.id!==original.id)]:value.filter(o=>o.id!==original.id));
        if(original.pickup){sessionStorage.removeItem(scheduledKey);setNotice('Held pickup ticket and reviewed slot saved together. No cash recorded.');}
        clearHeldDraft();
        if(stillHeld)held=order;
        if(!stillHeld)setNotice('The original ticket is no longer payable. Checking it did not record cash.');
      } catch(error) {
        const reason=code(error);
        if(['REGISTER_MENU_CHANGED','REGISTER_INVALID_ORDER','REGISTER_ITEM_SOLD_OUT','REGISTER_STOP_MENU_CHANGED','REGISTER_NATIVE_CAPACITY','REGISTER_NATIVE_CAP_SCOPE','PICKUP_ALLOCATION_FULL','PICKUP_ALLOCATION_PLAN','PICKUP_ALLOCATION_MENU','PICKUP_ALLOCATION_OFFLINE'].includes(String(reason))){
          sessionStorage.removeItem(scheduledKey);if(original.pickup){setPickupChoices(null);setPickupSlot('');}
          setSaveAttempt(null);
        }
        if(reason==='REGISTER_STOP_MENU_CHANGED'||reason==='REGISTER_NATIVE_CAP_SCOPE'&&stopContext||reason==='REGISTER_MENU_CHANGED'&&stopContext)setStopInvalid(true);
        if(reason==='REGISTER_MENU_CHANGED'||reason==='REGISTER_ITEM_SOLD_OUT')refreshMenu();
        throw error;
      }
      if(!directCash||!cashTrigger||!held)return;
      // A successful hold is already durable. A second, fresh exact read is
      // required before exposing tender controls; failure does not undo it.
      const originalHeld=held;
      const controller=new AbortController();
      resumeRequest.current?.abort();resumeFocus.current=null;resumeRequest.current=controller;
      const currentRequest=()=>!controller.signal.aborted&&resumeRequest.current===controller&&getActiveTenantId()===tenant;
      setTicket(null);setCashValue('');setChange(null);setReceipt(null);
      try{
        const current=await api.order(tenant,drawer.id,originalHeld.id,controller.signal);
        if(!currentRequest())return;
        if(!exactHeldQuote(current,original,stationId,drawer.id)||current.version<originalHeld.version)
          throw new Error('Could not verify this exact held ticket.');
        if(current.voidedAt||current.remainingCents===0){
          setOrders(value=>value.filter(item=>item.id!==originalHeld.id));
          setNotice('This held ticket is no longer payable. No cash was recorded.');return;
        }
        setOrders(value=>value.map(item=>item.id===originalHeld.id?current:item));
        if(current.version!==1||originalHeld.version!==1||current.remainingCents!==originalHeld.remainingCents){
          setNotice('Ticket held, but its balance changed. Resume it from Held tickets before taking cash.');return;
        }
        resumeFocus.current={controller,ticket:current,trigger:cashTrigger};
        setTicket(current);setNotice('Ticket held. Confirm the cash received before recording it.');
      }catch{
        if(currentRequest())setNotice('Ticket held. Could not verify its current balance. Resume it from Held tickets before taking cash.');
      }
    });
  }
  function discountApplied(approval:FoodRegisterDiscountAudit) {
    const update=(order:FoodRegisterOrder)=>order.id===approval.orderId&&order.version<approval.version
      ?{...order,quote:approval.discountedQuote,version:approval.version,remainingCents:approval.discountedQuote.totalCents}:order;
    setOrders(current=>current.map(update));
    setTicket(current=>current?update(current):current);
    setCashValue('');
  }
  function resumeHeldOrder(selection:FoodRegisterOrder,trigger:HTMLButtonElement){
    if(operation.current||closing||closePending!==null||recovery.command||recovery.unreadable||voidBlocked||savedDraft||saveAttempt||draftBlocked||scheduledUnreadable)return;
    setTicket(null);setCashValue('');setChange(null);setReceipt(null);setNotice('');
    const controller=new AbortController();
    resumeRequest.current?.abort();
    resumeFocus.current=null;
    resumeRequest.current=controller;
    const currentRequest=()=>!controller.signal.aborted&&resumeRequest.current===controller;
    void run(async()=>{
      let current:Awaited<ReturnType<typeof api.order>>;
      try{current=await api.order(tenant,drawer.id,selection.id,controller.signal);}
      catch(error){
        if(!currentRequest())return;
        if(code(error)==='REGISTER_ORDER_NOT_FOUND'){
          setOrders(value=>value.filter(item=>item.id!==selection.id));
          setNotice('This ticket is no longer available on this drawer.');
          return;
        }
        throw error;
      }
      if(!currentRequest())return;
      if(!current||current.id!==selection.id||current.stationId!==stationId||current.drawerId!==drawer.id||
        !Number.isSafeInteger(current.version)||current.version<selection.version||
        !Number.isSafeInteger(current.remainingCents)||current.remainingCents<0||!Array.isArray(current.quote?.lines))
        throw new Error('Could not verify this exact held ticket. Refresh before taking cash.');
      if(current.voidedAt||current.remainingCents===0){
        setOrders(value=>value.filter(item=>item.id!==selection.id));
        setNotice('This ticket is no longer payable. No cash was recorded.');
        return;
      }
      setOrders(value=>value.map(item=>item.id===selection.id?current:item));
      if(current.version===selection.version&&current.remainingCents===selection.remainingCents)resumeFocus.current={controller,ticket:current,trigger};
      setTicket(current);
      if(current.version!==selection.version||current.remainingCents!==selection.remainingCents)
        setNotice('This ticket changed. Check the current balance before taking cash.');
    });
  }
  async function finishCorrection(marker:CorrectionMarker,value:FoodHeldCorrectionRecorded|FoodHeldCorrectionCancelled){
    const outcome=verifyCorrectionOutcome(value,marker);
    if(!outcome||getActiveTenantId()!==tenant)throw Error('Could not verify the exact original correction. Keep its saved reference.');
    clearCorrectionMarker(marker);setCorrectionRecovery({marker:null,blocked:false});setTicket(null);setCashValue('');setChange(null);onCloseChange();
    await reloadHeldOrders();setNotice(outcome==='cancelled'?'Original uncertain correction was cancelled; its delayed command cannot replace the ticket. Review the refreshed held list.':
      outcome==='different-replacement'?'A different correction replaced the original ticket. Review the refreshed held list before taking cash.':
        'Corrected replacement held. Original ticket was superseded atomically; no cash was recorded.');
  }
  function beginCorrection(input:FoodHeldCorrectionInput){
    if(!ticket||ticket.version!==input.expectedVersion||ticket.remainingCents!==ticket.quote.totalCents||voidBlocked||recovery.command||recovery.unreadable||closing||closePending!==null||operation.current)return;
    const marker:CorrectionMarker={tenant,station:stationId,drawer:drawer.id,originalId:ticket.id,commandId:crypto.randomUUID(),expectedVersion:input.expectedVersion,expectedTotalCents:input.expectedTotalCents};
    void run(async()=>{
      try{retainCorrectionMarker(marker);}catch(error){setCorrectionRecovery(readCorrectionMarker(tenant,stationId,drawer.id));throw error;}
      setCorrectionRecovery({marker,blocked:false});setNotice('');onCloseChange();
      const result=await api.replaceHeld(tenant,drawer.id,marker.originalId,marker.commandId,input);
      await finishCorrection(marker,result);
    });
  }
  function recoverCorrection(cancel=false){
    const marker=correctionRecovery.marker;if(!marker||operation.current||getActiveTenantId()!==tenant)return;
    void run(async()=>{
      if(cancel){const result=await api.cancelHeldCorrection(tenant,drawer.id,marker.originalId,marker.commandId,marker.expectedVersion);await finishCorrection(marker,result);return;}
      const result=await api.heldCorrection(tenant,drawer.id,marker.originalId,marker.commandId);
      if(result.state==='replaced'||result.state==='cancelled'){await finishCorrection(marker,result);return;}
      if(result.originalId!==marker.originalId||result.drawerId!==marker.drawer||result.stationId!==marker.station)throw Error('Original correction identity changed.');
      setNotice('No replacement is confirmed at this check. Cancel the original command to safely prevent a delayed replacement before resuming work.');
    });
  }
  async function refreshHeldOrder(orderId:string) {
    const updated=await api.order(tenant,drawer.id,orderId);
    if(updated.voidedAt||updated.remainingCents===0){
      setOrders(current=>current.filter(item=>item.id!==orderId));
      setTicket(null);
    }else{
      setOrders(current=>current.map(item=>item.id===orderId?updated:item));
      setTicket(updated);
    }
    setCashValue('');
  }
  async function postOriginalCash(pending:PendingCash,initial:boolean) {
    const cannotVerify='Could not verify this exact cash result. Do not take the cash again.';
    if(getActiveTenantId()!==tenant)throw new Error(cannotVerify);
    let result:Awaited<ReturnType<typeof api.cash>>;
    try{result=await api.cash(tenant,drawer.id,pending.orderId,pending.command);}
    catch(error){
      if(getActiveTenantId()!==tenant)throw new Error(cannotVerify);
      const refusal=code(error);
      // These explicit app refusals occur only after checking for a committed
      // replay, so this reference cannot have posted any cash. Transport or
      // receipt-read failures still retain the stored original command.
      if(initial&&(refusal==='REGISTER_VERSION_CONFLICT'||refusal==='REGISTER_DISCOUNT_REQUIRES_FULL_TENDER')){
        sessionStorage.removeItem(cashStorage(tenant,drawer.id));
        setRecovery({command:null,unreadable:false});setCashValue('');
        if(refusal==='REGISTER_VERSION_CONFLICT')await refreshHeldOrder(pending.orderId);
      }
      throw error;
    }
    await acceptCashResult(result,pending,!initial,false);
  }
  async function acceptCashResult(result:FoodRegisterCashResult,pending:PendingCash,readback:boolean,checked=true){
    const cannotVerify='Could not verify this exact cash result. Do not take the cash again.';
    const samePending=()=>{
      const stored=loadCash(tenant,drawer.id);
      return getActiveTenantId()===tenant&&!stored.unreadable&&JSON.stringify(stored.command)===JSON.stringify(pending);
    };
    if(!samePending()||!exactCashResult(result,pending,drawer.id))throw new Error(cannotVerify);
    if(result.receiptId) {
      const saved=await api.receipt(tenant,drawer.id,result.receiptId);
      if(!samePending()||!exactCashReceipt(saved,result,pending,stationId,drawer.id))throw new Error(cannotVerify);
      setReceipt(saved);
      setTicket(null);setOrders(value=>value.filter(o=>o.id!==pending.orderId));
    } else if(readback) {
      // The original installment is immutable; never open the next tender from
      // its old amount if the ticket changed meanwhile.
      const current=await api.order(tenant,drawer.id,pending.orderId);
      if(!samePending()||current.id!==pending.orderId||current.drawerId!==drawer.id||current.stationId!==stationId||
         current.voidedAt||current.version!==result.version||current.remainingCents!==result.remainingCents||
         (pending.totalCents!==undefined&&current.quote.totalCents!==pending.totalCents))
        throw Error('Original installment is recorded, but the ticket no longer matches. Keep this reference and ask a manager to review; do not take cash again.');
      setOrders(value=>value.map(order=>order.id===current.id?current:order));
      setTicket(current);
    } else {
      const current=(order:FoodRegisterOrder)=>order.id===pending.orderId&&order.version<=result.version
        ?{...order,version:result.version,remainingCents:result.remainingCents}:order;
      setOrders(value=>value.map(current));
      setTicket(value=>{
        const resumed=value??orders.find(o=>o.id===pending.orderId);
        return resumed?current(resumed):null;
      });
    }
    setCashSplitPlan(plan=>advanceCashSplitPlan(plan,result));
    setChange(result.changeCents);setCashValue('');
    sessionStorage.removeItem(cashStorage(tenant,drawer.id));
    setRecovery({command:null,unreadable:false});setRetryCashReference(null);
    if(readback)setNotice(checked?'Original cash result verified. No additional cash was posted by the check.':'Original cash posting confirmed.');
  }
  async function checkOriginalCash(pending:PendingCash,retry=false){
    const cannotVerify='Could not verify this exact cash result. Do not take the cash again.';
    setRetryCashReference(null);setNotice('');
    const stored=loadCash(tenant,drawer.id);
    if(getActiveTenantId()!==tenant||stored.unreadable||JSON.stringify(stored.command)!==JSON.stringify(pending))
      throw Error(cannotVerify);
    const found=await api.cashReadback(tenant,drawer.id,pending.orderId,pending.command.operationId);
    const after=loadCash(tenant,drawer.id);
    if(getActiveTenantId()!==tenant||after.unreadable||JSON.stringify(after.command)!==JSON.stringify(pending)||
       !found||found.stationId!==stationId||found.drawerId!==drawer.id||found.orderId!==pending.orderId||
       found.operationId!==pending.command.operationId)throw Error(cannotVerify);
    if(found.state==='recorded'){await acceptCashResult(found.result,pending,true);return;}
    if(found.state!=='absent'||found.drawerOpen!==true||found.voided!==false||
       found.version!==pending.command.expectedVersion||!cashInteger(found.remainingCents)||found.remainingCents<1||
       pending.balanceCents===undefined||found.remainingCents!==pending.balanceCents||
       typeof found.discounted!=='boolean'||found.discounted&&found.discountSplitAllowed!==true&&pending.command.receivedCents<found.remainingCents)
      throw Error('Original cash is not confirmed and the ticket basis changed. Keep this reference and ask a manager to review; do not take cash again.');
    if(retry){
      await postOriginalCash(pending,false);
      return;
    }
    setRetryCashReference(pending.command.operationId);
    setNotice('No matching posting is recorded at this check. Only retry the saved amount if you already received this exact cash. Do not take it again.');
  }
  async function record(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(!ticket||recovery.command||recovery.unreadable||voidBlocked||closing||closePending!==null)return;
    const amount=cents(cashValue);
    if(!amount){setFault('Enter the cash received, greater than zero.');return;}
    if(cashFullOnly&&amount<ticket.remainingCents){
      setFault('Refresh this adjusted ticket to verify split cash, or use one full tender. No cash was posted.');return;
    }
    await run(async()=>{
      const pending={orderId:ticket.id,balanceCents:ticket.remainingCents,totalCents:ticket.quote.totalCents,
        command:{operationId:key(),expectedVersion:ticket.version,receivedCents:amount}};
      // Store only the cash command, not credentials, notes or receipt data.
      // Never send a new charge if a refresh would lose its retry reference.
      sessionStorage.setItem(cashStorage(tenant,drawer.id),JSON.stringify(pending));
      const saved=loadCash(tenant,drawer.id);
      if(saved.unreadable||JSON.stringify(saved.command)!==JSON.stringify(pending))throw Error('Could not preserve the original cash command. No cash posting was sent.');
      setRecovery({command:pending,unreadable:false});setRetryCashReference(null);
      await postOriginalCash(pending,true);
    });
  }
  async function checkSavedMovement(){
    if(!movementPending||getActiveTenantId()!==tenant||movement.unreadable)return;
    const pending=movementPending;
    await run(async()=>{
      const saved=await api.savedMovement(tenant,drawer.id,pending.id);
      if(getActiveTenantId()!==tenant||saved.id!==pending.id||saved.kind!==pending.kind||saved.amountCents!==pending.amountCents||typeof saved.reason!=='string'||
        typeof saved.movedAt!=='string'||!Number.isFinite(Date.parse(saved.movedAt))||await movementReasonDigest(pending.id,saved.reason)!==pending.reasonDigest)
        throw Error('Original movement could not be verified. Do not move cash again.');
      if(getActiveTenantId()!==tenant)return;
      sessionStorage.removeItem(movementKey);setMovement({pending:null,unreadable:false});resetMovementCount();setNotice('Original cash movement confirmed. No new cash movement was recorded.');
    });
  }
  async function move(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(closing||recovery.command||recovery.unreadable||voidBlocked||closePending!==null||movement.unreadable)return;
    const form=e.currentTarget, values=new FormData(form);
    const amount=movementPending?.amountCents??dollar(values,'movementAmount'), reason=text(values,'movementReason').trim(),
      kind=movementPending?.kind??text(values,'kind');
    if(!amount||!reason||reason.length>240||!movementKind(kind)){
      setFault('Enter a movement type, positive amount and reason.');return;
    }
    await run(async()=>{
      setNotice('');
      const command={kind,amountCents:amount,reason} satisfies FoodRegisterMovementInput;
      const id=movementPending?.id??key();
      const reasonDigest=await movementReasonDigest(id,reason);
      if(movementPending&&reasonDigest!==movementPending.reasonDigest){
        throw new Error('Enter the original movement reason; the cash may already be recorded.');
      }
      const pending={id,kind,amountCents:amount,reasonDigest};
      // Persist before sending; a storage failure must not create an unrecoverable write.
      sessionStorage.setItem(movementKey,JSON.stringify(pending));
      setMovement({pending,unreadable:false});
      try {
        const saved=await api.move(tenant,drawer.id,id,command);
        if(saved?.id!==id||saved.kind!==kind||saved.amountCents!==amount||saved.reason!==reason||
          typeof saved.movedAt!=='string'||!Number.isFinite(Date.parse(saved.movedAt))){
          throw new Error('Could not verify the original cash movement. Retry the original details.');
        }
      } catch(error){
        // These refusals are only possible after the scoped transaction checks for this exact operation.
        if(['REGISTER_MOVEMENT_EXCEEDS_CASH','REGISTER_MOVEMENT_LIMIT'].includes(String(code(error)))){
          sessionStorage.removeItem(movementKey);
          setMovement({pending:null,unreadable:false});
        }
        throw error;
      }
      sessionStorage.removeItem(movementKey);
      setMovement({pending:null,unreadable:false});form.reset();resetMovementCount();setNotice('Cash movement recorded.');
    });
  }
  const closingMarker=(count:number):DrawerCloseMarker=>({tenant,station:stationId,drawerId:drawer.id,openingFloatCents:drawer.floatCents,countedCents:count,
    ...((recoveredClose?.reviewBasis??blindReview?.basis)?{reviewBasis:recoveredClose?.reviewBasis??blindReview?.basis}:{})});
  async function prepareBlindClose(){
    if(operation.current||closing||closePending!==null||getActiveTenantId()!==tenant)return;
    setBlindRequested(true);setBlindReview(null);setCountedCash('');setBlindCountEpoch(n=>n+1);
    await run(async()=>{
      const review=await api.reviewBlindClose(tenant,drawer.id);
      if(getActiveTenantId()!==tenant||review.drawerId!==drawer.id||!/^[a-f0-9]{64}$/.test(review.basis)||
        !Number.isSafeInteger(review.heldTickets)||review.heldTickets<0||(review.pendingPickupCodes!==undefined&&(!Array.isArray(review.pendingPickupCodes)||review.pendingPickupCodes.some(c=>!/^[2-9A-HJKMNP-Z]{6}$/.test(c))))||(review.unadmittedPickupCount!==undefined&&(!Number.isSafeInteger(review.unadmittedPickupCount)||review.unadmittedPickupCount<=0))||(review.pendingRefundRequests!==undefined&&(!Number.isSafeInteger(review.pendingRefundRequests)||review.pendingRefundRequests<=0))||review.ready!==(review.heldTickets===0&&!review.offlinePending&&!(review.pendingPickupCodes?.length)&&!review.pendingRefundRequests))
        throw Error('The exact drawer close review could not be verified.');
      setBlindReview(review);
    });
  }
  function showExactDrawerClose(record:FoodRegisterCloseReceipt,count:number){
    if(getActiveTenantId()!==tenant||!exactDrawerCloseReceipt(record,closingMarker(count)))
      throw new Error('Could not verify this exact drawer close. Check the saved closing count.');
    sessionStorage.removeItem(drawerCloseMarkerKey(tenant,stationId));
    setClosing(record);setTicket(null);setClosePending(null);onSeal();onCloseChange();
  }
  async function checkSavedClose(){
    if(closing||closePending===null||getActiveTenantId()!==tenant)return;
    const count=closePending;
    await run(async()=>{showExactDrawerClose(await api.savedClose(tenant,drawer.id),count);});
  }
  async function close(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(closing||recovery.command||recovery.unreadable||voidBlocked||movementBlocked||saveAttempt||
      (closePending===null&&(savedDraft||draftBlocked||scheduledUnreadable||!draftReady||!pendingLoaded||orders.length>0||cart.length>0||(blindRequested&&!blindReview?.ready))))return;
    const trigger=document.activeElement,heldBasis=heldRequest.current;
    const amount=dollar(new FormData(e.currentTarget),'count');
    if(amount===null){setFault('Enter counted cash with up to two decimal places.');return;}
    await run(async()=>{
      setNotice('');
      const count=closePending??amount;
      if(count!==amount)throw new Error('Retry with the original count to recover the closing result.');
      // Store the blind physical count before the immutable request. If storage fails,
      // do not send a closing command that this tab cannot recover after reload.
      const basis=closingMarker(count);
      sessionStorage.setItem(drawerCloseMarkerKey(tenant,stationId),JSON.stringify(basis));
      setClosePending(count);onCloseChange();
      try{showExactDrawerClose(await api.close(tenant,drawer.id,count,basis.reviewBasis),count);}
      catch(error){
        if(code(error)==='REGISTER_DRAWER_CLOSE_REVIEW_CHANGED'||code(error)==='REGISTER_DRAWER_PICKUPS_PENDING'||code(error)==='REGISTER_DRAWER_REFUND_REQUESTS_PENDING'){
          sessionStorage.removeItem(drawerCloseMarkerKey(tenant,stationId));setClosePending(null);setBlindReview(null);setBlindRequested(true);setCountedCash('');setBlindCountEpoch(n=>n+1);onCloseChange();throw error;
        }
        if(code(error)==='REGISTER_DRAWER_ORDERS_PENDING'){
          sessionStorage.removeItem(drawerCloseMarkerKey(tenant,stationId));
          setClosePending(null);onCloseChange();
          setFault(message(error));
          if(heldBasis&&heldRequest.current===heldBasis&&!heldBasis.signal.aborted){
            const request=await reloadHeldOrders();
            if(request)heldFocus.current={request,trigger};
          }
          return;
        }
        throw error;
      }
    });
  }
  async function finishVoidRead(basis:FoodVoidBasis,expected?:{voidedAt:string}){
    const unknown='Could not verify the original void. Check its saved status before taking cash or closing.';
    if(getActiveTenantId()!==tenant)throw Error(unknown);
    const current=await api.order(tenant,drawer.id,basis.orderId);
    if(getActiveTenantId()!==tenant)throw Error(unknown);
    const outcome=currentFoodVoidOutcome(current,basis);
    if(outcome==='unknown'||(expected&&(outcome!=='voided'||current.version!==basis.version+1||current.voidedAt!==expected.voidedAt)))throw Error(unknown);
    if(outcome==='unchanged')throw Error('The original ticket still appears unpaid. Retry only the original void with its original reason.');
    const stored=loadVoidRecovery(tenant,stationId,drawer.id);
    if(stored.unreadable||JSON.stringify(stored.marker)!==JSON.stringify(basis))throw Error(unknown);
    sessionStorage.removeItem(foodVoidMarkerKey(tenant,stationId,drawer.id));
    setVoidRecovery({marker:null,unreadable:false});onCloseChange();
    setTicket(null);setCashValue('');setChange(null);
    // An authoritative current ticket is no longer payable or its version changed.
    // Never automatically replay a write or open payment against a stale version.
    await reloadHeldOrders();
    setNotice(outcome==='voided'?(expected?'Unpaid ticket voided.':'Original ticket confirmed voided. No cash was recorded by this check.'):
      'The original ticket changed. Review the refreshed held tickets or original receipts before taking cash.');
  }
  async function checkSavedVoid(){
    if(!voidRecovery.marker||operation.current)return;
    const basis=voidRecovery.marker;setNotice('');
    await run(async()=>{await finishVoidRead(basis);});
  }
  async function voidTicket(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(operation.current||closing||closePending!==null||recovery.command||recovery.unreadable||voidRecovery.unreadable||correctionBlocked||getActiveTenantId()!==tenant)return;
    const reason=text(new FormData(e.currentTarget),'voidReason').trim();
    if(!reason||reason.length>240){setFault('Enter why this ticket should be voided.');return;}
    const pending=voidRecovery.marker;
    if(!pending&&(!ticket||ticket.remainingCents!==ticket.quote.totalCents||ticket.remainingCents<=0))return;
    const id=pending?.orderId??ticket!.id,version=pending?.version??ticket!.version;
    await run(async()=>{
      setNotice('');
      const reasonDigest=await movementReasonDigest(id,reason);
      if(pending&&reasonDigest!==pending.reasonDigest)throw Error('Enter the original void reason. The ticket may already be voided.');
      if(getActiveTenantId()!==tenant)throw Error('The active register changed.');
      const basis:FoodVoidBasis=pending??{tenant,station:stationId,drawer:drawer.id,orderId:id,version,reasonDigest};
      const storage=foodVoidMarkerKey(tenant,stationId,drawer.id);
      // Save only scoped identity, version and reason digest before any write.
      const raw=JSON.stringify(basis);
      // Validate before persistence as well as after; invalid data never creates a pending write.
      readFoodVoidMarker(raw,tenant,stationId,drawer.id);
      sessionStorage.setItem(storage,raw);
      const verified=readFoodVoidMarker(sessionStorage.getItem(storage),tenant,stationId,drawer.id);
      if(JSON.stringify(verified)!==JSON.stringify(basis))throw Error('Could not preserve the original void command; no void was sent.');
      setVoidRecovery({marker:basis,unreadable:false});onCloseChange();
      const result=await api.void(tenant,drawer.id,id,version,reason);
      const receipt=exactFoodVoidReceipt(result,basis,reason);
      if(!receipt||getActiveTenantId()!==tenant)throw Error('Could not verify the original void. Check its saved status before retrying.');
      await finishVoidRead(basis,receipt);
    });
  }

  const term=search.trim().toLowerCase();
  const hasQuickPicks=menu?.definition.items.some(item=>item.quickPickBadge);
  const quickPicksOnly=Boolean(hasQuickPicks&&quickPickMenu===menu?.id);
  const availableOnly=Boolean(menu&&availableMenu===menu.id);
  const matchesMenuSearch=foodRegisterMenuMatcher(search);
  const matching=menu?.definition.items.filter(item=>(!quickPicksOnly||item.quickPickBadge)&&
    (!availableOnly||!soldOut.has(item.id))&&
    matchesMenuSearch(item,item.quickPickBadge?{kind:item.quickPickBadge.kind,label:quickPickName(item.quickPickBadge)}:undefined))??[];
  const favorites=menu?.definition.favoriteItemIds??[];
  const sorted=[...favorites.flatMap(id=>matching.filter(item=>item.id===id)),...matching.filter(item=>!favorites.includes(item.id))];
  const composing=draftReady&&!savedDraft&&!draftBlocked&&!scheduledUnreadable&&!closing&&closePending===null&&!ticket&&!recovery.command&&!recovery.unreadable&&!voidBlocked;
  // The quantity applies to one exact tap/key only, never a subsequent order.
  // Any other cart edit, menu change, recovery, checkout or close cancels it.
  useEffect(()=>setQuickQuantity(null),[cart,menu?.id,composing]);
  const nextQuickQuantity=quickQuantity?.menuId===menu?.id?quickQuantity?.value??1:1;
  const lastDraftLine=cart.at(-1);
  const draftUnits=cart.reduce((sum,{line})=>sum+line.quantity,0);
  // Show the same exact-cent pricing algorithm as native hold, but only from
  // the current non-stale menu and complete draft. Never infer a held price.
  const draftTip=cashTip.trim()===''?0:cents(cashTip);
  let draftQuote:ReturnType<typeof quoteRegisterMenuSelection>|null=null;
  if(menu&&cart.length&&composing&&!saveAttempt&&!outdatedDraft&&!unavailableInCart&&!stopMenuMismatch&&draftTip!==null){
    try{draftQuote=quoteRegisterMenuSelection(menu.definition,{lines:cart.map(entry=>entry.line),tipCents:draftTip});}catch{/* An invalid or incomplete draft has no reliable price. */}
  }

  const simpleDraftItems=new Set((menu?.definition.items??[]).filter(item=>item.variants.length===1&&
    item.modifierGroups.length===0&&!item.allergyNotes&&!soldOut.has(item.id)&&cart.filter(entry=>entry.line.itemId===item.id).every(entry=>entry.line.variantId===item.variants[0].id)).map(item=>item.id));
  const compactDraft=compactSimpleFoodDraft(cart,simpleDraftItems);
  const canUndoDraft=!!removedDraft&&composing&&!!menu&&!busy&&!choice&&!saveAttempt&&removedDraft.after===cart&&
    removedDraft.menuId===menu.id&&removedDraft.stop===stopContext&&!stopMenuMismatch&&!outdatedDraft&&!soldOut.has(removedDraft.entry.line.itemId)&&!unavailableInCart;
  useEffect(()=>{
    if(removedDraft&&(removedDraft.after!==cart||removedDraft.menuId!==menu?.id||removedDraft.stop!==stopContext||!composing||saveAttempt))setRemovedDraft(null);
    if(clearDraftReview&&(clearDraftReview.cart!==cart||clearDraftReview.menuId!==menu?.id||clearDraftReview.stop!==stopContext||!composing||saveAttempt))setClearDraftReview(null);
  },[cart,menu?.id,stopContext,composing,saveAttempt,removedDraft,clearDraftReview]);
  function removeUnsentDraftLine(index:number,focusSearch=false){
    const original=cart[index];
    if(!composing||busy||operation.current||choice||saveAttempt||!original||!menu)return;
    const after=cart.filter((_,i)=>i!==index);
    // Restore only the exact removed row, not the previous tip or note.
    if(cart.length===1){setCashTip('');setDraftMenuId(null);}
    setRemovedDraft(!outdatedDraft&&!stopMenuMismatch?{entry:original,index,after,menuId:menu.id,stop:stopContext}:null);
    setClearDraftReview(null);setCart(after);
    setQuickPickStatus(original.label+' removed from the ticket draft.');
    if(focusSearch)searchBox.current?.focus();
  }
  function removeLastDraftLine(){removeUnsentDraftLine(cart.length-1,true);}
  function undoUnsentDraftRemoval(){
    if(!canUndoDraft||!removedDraft||!menu||operation.current||getActiveTenantId()!==tenant)return;
    const item=menu.definition.items.find(x=>x.id===removedDraft.entry.line.itemId),entry=item?foodDraftEntry(item,removedDraft.entry.line):null;
    if(!entry)return;
    const restored=[...cart.slice(0,removedDraft.index),entry,...cart.slice(removedDraft.index)];
    if(restored.length>50||draftTip===null)return;
    try{quoteRegisterMenuSelection(menu.definition,{lines:restored.map(e=>e.line),tipCents:draftTip});}catch{setFault('The removed item no longer fits the native ticket limits.');return;}
    setCart(restored);setDraftMenuId(menu.id);setRemovedDraft(null);setQuickPickStatus(entry.label+' restored to its original draft position. Recheck any requested tip.');
  }
  function confirmClearUnsentDraft(){
    if(!clearDraftReview||clearDraftReview.cart!==cart||clearDraftReview.menuId!==menu?.id||clearDraftReview.stop!==stopContext||
      !composing||busy||operation.current||choice||saveAttempt||getActiveTenantId()!==tenant)return;
    try{if(readHeldAttemptMarker(sessionStorage.getItem(scheduledKey),stationId,drawer.id))throw Error('The original hold needs review.');sessionStorage.removeItem(draftKey);}
    catch{setFault('Could not safely discard the unsent draft. Check original saved references before repeating.');return;}
    setCart([]);setDraftMenuId(null);setCashTip('');setNote('');setChannel('walk-up');setPickupChoices(null);setPickupSlot('');
    setRemovedDraft(null);setClearDraftReview(null);setQuickPickStatus('Unsent ticket discarded. No order, cash or stock booking was recorded.');searchBox.current?.focus();
  }
  const canRepeat=!!receipt&&!!menu&&composing&&!busy&&!cart.length&&!choice&&!saveAttempt&&!stopMenuMismatch&&pendingLoaded;
  async function reviewRepeatReceipt(){
    if(!canRepeat||!receipt||!menu||operation.current)return;
    const source=receipt,active=menu;setRepeatDraft(null);
    await run(async()=>{
      const r=await api.repeatReceiptSelections(tenant,drawer.id,source.id);
      if(getActiveTenantId()!==tenant||r.receiptId!==source.id||r.orderId!==source.orderId||r.drawerId!==drawer.id||r.stationId!==stationId||
        !Array.isArray(r.lines)||!r.lines.length||r.lines.length>50)throw Error('Original paid receipt selections could not be verified.');
      const entries=r.lines.map(line=>{const item=active.definition.items.find(x=>x.id===line.itemId);return item&&!soldOut.has(item.id)?foodDraftEntry(item,line):null;});
      if(entries.some(x=>!x))throw Error('An original selection is unavailable on the current menu. Ring a fresh ticket instead.');
      const quote=quoteRegisterMenuSelection(active.definition,{tipCents:0,lines:r.lines});
      setRepeatDraft({receiptId:source.id,menuId:active.id,entries:entries as FoodDraftEntry[],totalCents:quote.totalCents});
    });
  }
  function applyRepeatReceipt(){
    if(!canRepeat||!repeatDraft||!menu||receipt?.id!==repeatDraft.receiptId||menu.id!==repeatDraft.menuId||!repeatDraft.entries.every(e=>!soldOut.has(e.line.itemId)))return;
    // This is a new unsent draft, never a new receipt, charge or copied discount.
    setCart(repeatDraft.entries);setDraftMenuId(menu.id);setChannel('walk-up');setNote('');setCashTip('');setPickupChoices(null);setPickupSlot('');
    setRepeatDraft(null);setNotice('New ticket draft prepared at current menu prices. No stock or cash recorded.');requestAnimationFrame(()=>draftHeading.current?.focus());
  }
  const keypadEnabled=menu?.definition.items.some(item=>item.quickPickBadge&&item.quickPickBadge.kind!=='icon');
  const touchPicks=orderedFoodQuickPicks(menu?.definition.items.flatMap(item=>item.quickPickBadge?[{item,badge:item.quickPickBadge}]:[])??[]);
  const visibleTouchPicks=availableOnly?touchPicks.filter(({item})=>!soldOut.has(item.id)):touchPicks;
  const quickActionLocked=busy||!!choice||!!saveAttempt||outdatedDraft||stopMenuMismatch||cart.length>=50;
  function startItem(item:FoodRegisterItem,source:'tile'|'keyboard'|'repeat'|'pad',pad?:HTMLButtonElement){
    if(!menu||!composing||busy||operation.current||choice||saveAttempt||outdatedDraft||stopMenuMismatch||soldOut.has(item.id)||cart.length>=50)return;
    const keyboard=source==='keyboard',quick=keyboard||source==='pad';
    const quantity=quick?nextQuickQuantity:1;
    setQuickQuantity(null);
    if(item.variants.length===1&&item.modifierGroups.length===0&&!item.allergyNotes){
      const selection={itemId:item.id,variantId:item.variants[0].id,quantity,modifierIds:[]};
      if(quantity>1){
        try{quoteRegisterMenuSelection(menu.definition,{tipCents:0,lines:[...cart.map(e=>e.line),selection]});}
        catch{setQuickPickStatus('That quantity exceeds the allowed current ticket amount. Nothing was added.');return;}
      }
      if(!add(item,selection))return;
      if(source==='tile'||keyboard)setSearch('');
      if(quick)setQuickPickStatus(quantity===1?item.name+' added to the ticket draft.':quantity+' × '+item.name+' added to the ticket draft.');
    }else{
      setChoice({item,menuId:menu.id,keyboard,pad,quickQuantity:quantity});
      if(keyboard)setSearch('');
    }
  }
  function pickFromKeyboard(event:KeyboardEvent<HTMLInputElement>){
    if(event.key!=='Enter'||event.repeat||event.nativeEvent.isComposing||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    if(!menu||!keypadEnabled||!/^([a-z]|[1-9][0-9]?)$/.test(term))return;
    const hits=menu.definition.items.filter(item=>item.quickPickBadge&&item.quickPickBadge.kind!=='icon'&&
      String(item.quickPickBadge.value).toLowerCase()===term);
    if(!hits.length)return;
    event.preventDefault();
    if(hits.length!==1){setQuickPickStatus('This quick pick is not unique. Choose a menu tile.');return;}
    if(choice){setQuickPickStatus('Finish or cancel the open item choices first.');return;}
    if(soldOut.has(hits[0].id)){setQuickQuantity(null);setQuickPickStatus(hits[0].name+' is sold out. Nothing was added.');return;}
    startItem(hits[0],'keyboard');
  }
  const recoveryNeeded=!!recovery.command||recovery.unreadable||voidBlocked||movementBlocked||!!saveAttempt||!!savedDraft||draftBlocked||scheduledUnreadable||closePending!==null;
  const deskId=(area:string)=>'counter-'+drawer.id+'-'+area;
  return <div style={{display:'grid',gap:12,minWidth:0}}>
    <section aria-label="Current cash counter" style={{...counterPanel,borderTop:'3px solid #ffbf6b'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'start',gap:10,flexWrap:'wrap'}}>
        <div><small style={{fontWeight:800,color:'#ffbf6b'}}>CURRENT DRAWER</small><h3 style={{margin:'4px 0'}}>{closing?'Shift finished':recoveryNeeded?'Reconcile original reference':ticket?'Review cash payment':'Ring and serve'}</h3><p style={{margin:0}}>Drawer {closing?'closed':'open'} · {usd(drawer.floatCents)} opening float</p></div>
        <div style={{display:'grid',gap:4,textAlign:'end'}}><small>{recoveryNeeded?'Original reference needs review':ticket?'Original balance due':pendingLoaded?'Verified held tickets':'Held tickets not verified'}</small><strong style={{fontSize:26,fontVariantNumeric:'tabular-nums'}}>{recoveryNeeded?'—':ticket?usd(ticket.remainingCents):pendingLoaded?orders.length:'—'}</strong></div>
      </div>
      <div role="group" aria-label="Current drawer shortcuts" style={counterGrid}>
        {composing&&menu&&<button type="button" style={touchPicks.length?counterKey:counterPrimary} onClick={()=>focusCounterDesk(deskId('menu'))}>Go to ring items</button>}
        {composing&&touchPicks.length>0&&<button type="button" style={counterPrimary} onClick={()=>focusCounterDesk(deskId('quick'),true)}>Go to quick picks</button>}
        {composing&&cart.length>0&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk(ticketDraftId)}>Go to draft ({draftUnits})</button>}
        {!closing&&closePending===null&&ticket&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&<button type="button" style={counterPrimary} onClick={()=>focusCounterDesk(deskId('pay'))}>Go to cash payment</button>}
        {!closing&&closePending===null&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk(deskId('held'))}>Go to held tickets</button>}
        {!closing&&!recovery.command&&!recovery.unreadable&&<button type="button" style={counterKey} onClick={()=>focusCounterDesk(deskId('close'))}>Go to shift close</button>}
      </div>
      {recoveryNeeded&&<small style={{color:'#ffbf6b'}}>A saved operation or cart needs review. Navigation does not confirm cash or clear a recovery marker.</small>}
    </section>
    {canManage&&!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&
      <FoodTruckDiscountDesk tenant={tenant} drawer={drawer.id} onApplied={discountApplied}/>}
    {canManage&&!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&<FoodTruckVoidRequestDesk tenant={tenant} drawer={drawer.id} refresh={()=>void reloadHeldOrders()}/>}
    {notice&&<p role="status">{notice}</p>}
    {fault&&<p role="alert">{fault}</p>}
    {recovery.unreadable&&<p role="alert">This tab cannot verify its last cash command. Do not take another payment; check this drawer’s original receipts.</p>}
    {recovery.command&&<div>
      <p role="status">Cash result unconfirmed. Do not take the cash again.</p>
      <button type="button" style={primary} disabled={busy} onClick={()=>void run(()=>checkOriginalCash(recovery.command!))}>Check original cash result</button>
      {retryCashReference===recovery.command.command.operationId&&<button type="button" style={button} disabled={busy}
        onClick={()=>void run(()=>checkOriginalCash(recovery.command!,true))}>Retry original cash posting {usd(recovery.command.command.receivedCents)}</button>}
    </div>}
    {correctionRecovery.blocked&&<p role="alert">This tab cannot verify its saved correction command. Do not take cash or close this drawer; ask a manager to review the original held tickets.</p>}
    {correctionRecovery.marker&&<section aria-label="Original held correction recovery" style={section}>
      <h3>Original correction unconfirmed</h3><p>Do not take payment on the original ticket. Check the server for its exact saved outcome, or cancel the unconfirmed command before continuing.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>recoverCorrection()}>Check original held correction</button>
      <button type="button" style={button} disabled={busy} onClick={()=>recoverCorrection(true)}>Cancel unconfirmed correction</button>
    </section>}
    {voidRecovery.unreadable&&<p role="alert">This tab cannot verify its original void command. Ask a manager to review this drawer before taking cash or closing.</p>}
    {voidRecovery.marker&&<section aria-label="Original unpaid void recovery" style={section}>
      <h3 style={{margin:0}}>Original unpaid void unconfirmed</h3>
      <p role="status">Ticket {voidRecovery.marker.orderId} may already be voided. Check its saved status before taking cash or closing this drawer.</p>
      <button type="button" style={primary} disabled={busy} onClick={()=>void checkSavedVoid()}>Check saved void status</button>
      {!recovery.command&&!recovery.unreadable&&!closing&&closePending===null&&<details><summary>Retry original void</summary>
        <form onSubmit={e=>void voidTicket(e)} style={{display:'grid',gap:8}}>
          <label>Original void reason<input name="voidReason" style={input} required maxLength={240} autoComplete="off" disabled={busy}/></label>
          <button style={button} disabled={busy}>Retry original void command</button>
        </form>
      </details>}
    </section>}
    {receipt&&<article aria-label="Receipt" style={section}>
      <h3 style={{margin:0}}>Original receipt</h3>
      <p style={{overflowWrap:'anywhere'}}>Receipt {receipt.id}</p>
      {pickupDisplayAvailable&&!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&
        receipt.channel==='pickup'&&receipt.stationId===stationId&&receipt.drawerId===drawer.id&&
        <><FoodTruckPaidPickupHandoff key={'paid-pickup:'+receipt.id} tenant={tenant} station={stationId} receiptId={receipt.id}/>
          {customerStatusAvailable&&<FoodTruckCustomerPickupGrant key={'customer-status:'+receipt.id} tenant={tenant} station={stationId} receiptId={receipt.id}/>}</>}
      {!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&receipt.stationId===stationId&&receipt.drawerId===drawer.id&&receipt.quote.lines.some(l=>l.prepLane==='hot'||l.prepLane==='cold')&&
        <FoodTruckPackingInstructions key={'packing:'+receipt.id} tenant={tenant} station={stationId} drawer={drawer.id} receipt={receipt.id} order={receipt.orderId} disabled={busy}/>}
      {!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&receipt.channel==='walk-up'&&receipt.stationId===stationId&&receipt.drawerId===drawer.id&&
        <FoodTruckCashierWalkUpHandoff key={'walk-up:'+receipt.id} tenant={tenant} station={stationId} drawer={drawer.id} receipt={receipt.id} order={receipt.orderId} disabled={busy}/>}
      {receipt.quote.lines.map((line,i)=><div key={i}>
        {line.quantity} × {line.name}{line.variantName?' · '+line.variantName:''} · {usd(line.lineCents)}
        {!!line.modifiers?.length&&<div>{line.modifiers.map(mod=>mod.name+' '+usd(mod.cents)).join(' · ')}</div>}
      </div>)}
      {(receipt.quote.discountCents??0)>0&&<p>{receipt.quote.compLineIndex===undefined?'Approved discount':'Comped item: '+(receipt.quote.lines[receipt.quote.compLineIndex]?.name??'one item')} {usd(receipt.quote.discountCents??0)}</p>}
      <p>Tax {usd(receipt.quote.taxCents)} · Total {usd(receipt.totalCents)}</p>
      {receipt.tenders.map((tender,i)=><p key={i}>Cash {usd(tender.receivedCents)} · Applied {usd(tender.appliedCents)} · Change {usd(tender.changeCents)}</p>)}
      <button style={button} onClick={()=>{setReceipt(null);setRepeatDraft(null);}}>Hide receipt</button>
      {composing&&!cart.length&&!choice&&!saveAttempt&&<section aria-label="Repeat original receipt selections" style={section}>
        <h4 style={{margin:0}}>Ring another order like this</h4><p>Review current menu choices and prices. The original receipt stays unchanged; no previous tip, discount, notes or pickup window is copied.</p>
        <button type="button" style={button} disabled={!canRepeat} onClick={()=>void reviewRepeatReceipt()}>Review selections for a new order</button>
        {repeatDraft&&repeatDraft.receiptId===receipt.id&&<><ul>{repeatDraft.entries.map((e,i)=><li key={i}>{e.line.quantity} x {e.label}{e.choiceLabel?' - '+e.choiceLabel:''}</li>)}</ul>
        <p>Estimated current total {usd(repeatDraft.totalCents)} with no tip or discount.</p>
        <button type="button" style={primary} disabled={!canRepeat||menu?.id!==repeatDraft.menuId||repeatDraft.entries.some(e=>soldOut.has(e.line.itemId))} onClick={applyRepeatReceipt}>Start new ticket with these choices</button>
        <button type="button" style={button} onClick={()=>setRepeatDraft(null)}>Cancel repeat order</button></>}
      </section>}
      <FoodTruckReceiptPrint key={receipt.id} receipt={receipt}/>
      {canManage&&<FoodTruckPaidWaste key={'waste-'+receipt.id} tenant={tenant} station={stationId} drawer={drawer.id} receipt={receipt.id}/>}
      {!voidBlocked&&<FoodTruckCashRefunds key={stationId+':'+receipt.id} tenant={tenant} station={stationId} drawer={drawer.id} receipt={receipt.id} manager={false}/>}
    </article>}
    {change!==null&&change>0&&<p role="status">Change due {usd(change)}</p>}
    {!closing&&closePending===null&&ticket&&!recovery.command&&!recovery.unreadable&&!voidBlocked&&<section id={deskId('pay')} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}} aria-label="Open ticket">
      <h3 ref={paymentHeading} tabIndex={-1} style={{margin:0}}>Balance due {usd(ticket.remainingCents)}</h3>
      {ticket.quote.tipCents>0&&<p>Original cash tip {usd(ticket.quote.tipCents)} · Original tax {usd(ticket.quote.taxCents)}</p>}
      {(ticket.quote.discountCents??0)>0&&<p>{ticket.quote.compLineIndex===undefined?'Manager discount':'Manager item comp'} {usd(ticket.quote.discountCents??0)} · {cashFullOnly?'Refresh the ticket to verify split cash; one tender only until verified.':'Verified adjusted total may be paid in cash installments.'}</p>}
      {ticket.quote.lines.map((line,i)=><div key={i}>
        <p style={{margin:0}}>{line.quantity} × {line.name}{line.variantName?' · '+line.variantName:''} · {usd(line.lineCents)}</p>
        {!!line.modifiers?.length&&<p style={{margin:0}}>{line.modifiers.map(mod=>mod.name+' '+usd(mod.cents)).join(' · ')}</p>}
      </div>)}
      {ticket.remainingCents<ticket.quote.totalCents&&<FoodTruckPartialCash key={ticket.id+':'+ticket.version}
        tenant={tenant} station={stationId} drawer={drawer.id} ticket={ticket}/>}
      <form onSubmit={e=>void record(e)} style={{display:'grid',gap:8}}>
        <label>Cash received<input style={input} inputMode="decimal" value={cashValue} disabled={busy} onChange={e=>setCashValue(e.target.value)} required/></label>
        <div role="group" aria-label="Quick cash tender" style={{...tiles,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,92px),1fr))'}}>
          {quickCashTenders(ticket.remainingCents,cashFullOnly,activeCashPresets?.amounts).map(pick=><button key={pick.cents} type="button"
            aria-pressed={cents(cashValue)===pick.cents} style={cents(cashValue)===pick.cents?primary:button} disabled={busy}
            onClick={()=>{if(!operation.current&&getActiveTenantId()===tenant)setCashValue((pick.cents/100).toFixed(2));}}>
            {pick.kind==='exact'?'Exact cash '+usd(pick.cents):usd(pick.cents)}
          </button>)}
        </div>
        {activeCashPresets&&<small>Station-programmed cash shortcuts · revision {activeCashPresets.revision}. Actual cash must still be counted.</small>}
        <button type="button" style={button} disabled={busy} onClick={()=>setCashPresetRefresh(n=>n+1)}>Refresh station cash shortcuts</button>
        {!cashFullOnly&&<FoodTruckCashSplitPlan key={'split:'+ticket.id} ticket={ticket} plan={cashSplitPlan} disabled={busy} onPlan={plan=>{if(!operation.current&&getActiveTenantId()===tenant&&(!plan||cashSplitMatches(plan,ticket)))setCashSplitPlan(plan);}} onUse={value=>{if(!operation.current&&getActiveTenantId()===tenant&&cashSplitPlan&&cashSplitMatches(cashSplitPlan,ticket))setCashValue(value);}}/>}
        <FoodTruckTenderCountPad key={'tender:'+ticket.id+':'+ticket.version} balance={ticket.remainingCents} fullOnly={cashFullOnly} disabled={busy} onUse={value=>{if(!operation.current&&getActiveTenantId()===tenant)setCashValue(value);}}/>
        {cashEstimate&&<p aria-live="polite" style={{margin:0}}>{cashEstimate.kind==='remaining'?'Estimated remaining balance '+usd(cashEstimate.cents):
          cashEstimate.kind==='change'?'Estimated change '+usd(cashEstimate.cents):'Exact tender — no change'}. Cash is not recorded yet.</p>}
        {cashEstimate?.kind==='change'&&cashEstimate.cents>0&&<FoodTruckPreparedChange key={ticket.id+':'+ticket.version+':'+cashValue+':'+cashEstimate.cents} changeDue={cashEstimate.cents} disabled={busy}/> }
        <div style={row}><button style={primary} disabled={busy}>Record cash</button>
          <button type="button" style={button} disabled={busy} onClick={()=>{setTicket(null);setCashValue('');}}>Return to held tickets</button></div>
      </form>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>refreshHeldOrder(ticket.id))}>Refresh ticket price</button>
      {ticket.remainingCents===ticket.quote.totalCents&&(ticket.quote.discountCents??0)===0&&
        <FoodTruckHeldCorrection key={'correction:'+ticket.id+':'+ticket.version} tenant={tenant} station={stationId} drawer={drawer.id} ticket={ticket} menu={menu} disabled={busy} onCommit={beginCorrection}/>}
      {ticket.remainingCents===ticket.quote.totalCents&&(ticket.quote.discountCents??0)===0&&
        <FoodTruckDiscountRequest key={ticket.id+':'+ticket.version} tenant={tenant} drawer={drawer.id} order={ticket} refresh={()=>void run(()=>refreshHeldOrder(ticket.id))}/>}
      {ticket.remainingCents===ticket.quote.totalCents&&<FoodTruckVoidRequest key={'void-request:'+ticket.id+':'+ticket.version} tenant={tenant} drawer={drawer.id} ticket={ticket} refresh={()=>void run(()=>refreshHeldOrder(ticket.id))}/>}
      {ticket.remainingCents===ticket.quote.totalCents&&<details><summary>Void unpaid ticket</summary>
        <form onSubmit={e=>void voidTicket(e)} style={{display:'grid',gap:8}}>
          <label>Void reason<input name="voidReason" style={input} required maxLength={240}/></label>
          <div><button style={button} disabled={busy}>Confirm void</button></div>
        </form>
      </details>}
    </section>}
    {composing&&choice&&!activeChoice&&<div role="group" aria-label="Unavailable item choice" style={section}>
      <p role="status" style={{margin:0}}>{choice.item.name} changed or is no longer available. It was not added.</p>
      <div><button type="button" style={button} onClick={cancelChoice}>Discard item choice</button></div>
    </div>}
    {composing&&menu&&<div id={deskId('menu')} tabIndex={-1} style={{display:'grid',gap:12,minWidth:0,scrollMarginTop:16}}>
      <header style={{...counterPanel,borderLeft:'4px solid #ffbf6b',padding:'12px 14px'}}><small style={{color:'#ffbf6b',fontWeight:900}}>RING ITEMS / CURRENT MENU</small><h3 style={{margin:0}}>{menu.definition.label}</h3><small>{stopContext?'Current stop: '+stopContext.title+(stopMenuMismatch?' · Recheck menu before new tickets':''):'Ordinary station register'}</small></header>
      {stopContext&&!stopMenuMismatch&&<FoodTruckNativeAvailability key={JSON.stringify([tenant,stationId,stopContext])}
        tenant={tenant} station={stationId} stop={stopContext} menu={menu.definition.items}
        cart={cart.map(({line})=>({itemId:line.itemId,quantity:line.quantity}))} disabled={busy||!!saveAttempt}
        onChoose={channel==='pickup'&&!saveAttempt?(windows,slot)=>{
          setPickupChoices({planRevision:stopContext.planRevision,choices:windows.filter(w=>w.future&&w.remaining>0).map(({start,end,limit})=>({start,end,limit}))});
          setPickupSlot(slot);setNotice('Current pickup window selected. Review the ticket and hold to reserve it; availability is rechecked.');
        }:undefined}/>}
      <div role="group" aria-label="Register menu view" style={row}>
        {hasQuickPicks&&<>
          <button type="button" style={quickPicksOnly?button:primary} aria-pressed={!quickPicksOnly}
            onClick={()=>{setQuickPickMenu(null);setQuickPickStatus('');}}>All menu items</button>
          <button type="button" style={quickPicksOnly?primary:button} aria-pressed={quickPicksOnly}
            onClick={()=>{setQuickPickMenu(menu.id);setQuickPickStatus('');}}>Quick picks only</button>
        </>}
        <button type="button" style={availableOnly?primary:button} aria-pressed={availableOnly}
          onClick={()=>{setAvailableMenu(availableOnly?null:menu.id);setQuickPickStatus('');}}>Show available items only</button>
      </div>
      {touchPicks.length>0&&<details id={deskId('quick')} tabIndex={-1} key={menu.id} style={{...counterPanel,padding:10,borderLeft:'4px solid #ffbf6b',scrollMarginTop:16}}>
        <summary style={{cursor:'pointer',minHeight:44,paddingBlock:10,fontWeight:900,color:'#ffbf6b'}}>Quick-pick pad · {visibleTouchPicks.length}</summary>
        <section aria-label="One-time quick-pick quantity" style={{display:'grid',gap:6}}>
          <strong>Next quick pick: {nextQuickQuantity} {nextQuickQuantity===1?'item':'items'}</strong>
          <div role="group" aria-label="Quantity for next quick pick" style={{display:'grid',gap:4,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,44px),1fr))'}}>
            {[1,2,3,5,10].map(n=><button key={n} type="button" style={{...(nextQuickQuantity===n?counterPrimary:counterKey),padding:'6px 2px',minWidth:0}} aria-label={'Next quick pick quantity '+n} aria-pressed={nextQuickQuantity===n} disabled={quickActionLocked} onClick={()=>setQuickQuantity(n===1?null:{menuId:menu.id,value:n})}>{n}×</button>)}
          </div><small>Applies once to the next touch or keyboard quick pick. Required choices and allergy notes still open for review. Then returns to one.</small>
        </section>
        <div role="group" aria-label="Touch quick picks" style={{display:'grid',gap:6,
          gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 106px),1fr))'}}>
          {!visibleTouchPicks.length&&<p style={{margin:0,gridColumn:'1 / -1'}}>No quick picks are currently available.</p>}
          {visibleTouchPicks.map(({item,badge},index)=>{
            const unavailable=soldOut.has(item.id);
            const preview=quickPickPreview(item),detailId=touchPickDetails+'-'+index;
            const detail=preview.baseCents===null?'Price unavailable':
              (preview.review?(preview.from?'Base from ':'Base '):'')+usd(preview.baseCents);
            const description=unavailable?'Sold out':detail+' · '+(preview.review?(nextQuickQuantity===1?'Review item choices':'Review '+nextQuickQuantity+' item choices'):(nextQuickQuantity===1?'Adds one':'Adds '+nextQuickQuantity+' · '+(preview.baseCents===null?'Price unavailable':usd(preview.baseCents*nextQuickQuantity))+' before tax'));
            return <button type="button" key={item.id} style={{...counterKey,minHeight:96,minWidth:0,padding:10,overflowWrap:'anywhere',borderColor:unavailable?'#73808b':'#8b9aa5',background:unavailable?'#202a34':'#233341',textAlign:'left'}}
              aria-label={['Add quick pick '+quickPickName(badge),item.name,unavailable?'Sold out':null].filter(Boolean).join(' · ')}
              aria-describedby={detailId}
              disabled={quickActionLocked||unavailable}
              onClick={event=>{setQuickPickStatus('');startItem(item,'pad',event.currentTarget);}}>
              <FoodTruckQuickPick badge={badge} counter/><span style={{display:'block',marginTop:6,fontWeight:800}}>{item.name}</span>
              <small id={detailId} style={{display:'block',marginTop:4,fontWeight:500,color:unavailable?'#ffcf93':'#e6edf2'}}>{description}</small>
            </button>;
          })}
        </div>
      </details>}
      <section aria-label="Reviewed stop register" style={section}>
        <h4 style={{margin:0}}>Service stop</h4>
        {stopContext?<><p><strong>{stopContext.title}</strong> — exact reviewed plan {stopContext.planRevision}</p>
          <p>Window {stopContext.windowStart.slice(0,16).replace('T',' ')} to {stopContext.windowEnd.slice(0,16).replace('T',' ')} UTC.</p>
          {stopMenuMismatch&&<p role="status">The stop menu must be refreshed or rechecked before starting new tickets. Existing tickets retain their prices.</p>}
          <button type="button" style={button} disabled={busy||!!cart.length||!!choice||!!saveAttempt} onClick={()=>{setStopContext(null);setStopInvalid(false);setNotice('Ordinary station register selected. No stop was attached to a new ticket.');}}>Use ordinary register</button></>:<p>Ordinary station register. Select the manager-reviewed current stop to bind new tickets to its exact active menu. This does not reserve a pickup slot.</p>}
        <button type="button" style={button} disabled={busy||!!cart.length||!!choice||!!saveAttempt} onClick={()=>void selectReviewedStop()}>{stopContext?'Recheck current reviewed stop':'Use current reviewed stop'}</button>
      </section>
      <label>Find a menu item<input ref={searchBox} style={input} type="search" value={search} placeholder="Item, size or quick pick"
        aria-describedby={keypadEnabled?quickPickHint:undefined} onKeyDown={pickFromKeyboard}
        onChange={e=>{setSearch(e.target.value);setQuickPickStatus('');}}/></label>
      {keypadEnabled&&<p id={quickPickHint} style={{margin:0}}>With a keyboard, type a quick pick number or letter here and press Enter.</p>}
      {nextQuickQuantity>1&&<div role="status" style={row}><strong>Next touch or keyboard quick pick: {nextQuickQuantity} items.</strong><button type="button" style={button} onClick={()=>setQuickQuantity(null)}>Reset quick-pick quantity to one</button></div>}
      {lastDraftLine&&<div style={row}>
        <button type="button" style={{...button,minHeight:44}} aria-controls={ticketDraftId}
          disabled={!!choice} onClick={()=>draftHeading.current?.focus()}>
          Review draft · {draftUnits} {draftUnits===1?'item':'items'}
        </button>
        <button type="button" style={{...button,minHeight:44}} disabled={busy||!!choice||!!saveAttempt}
          onClick={removeLastDraftLine}>Remove last added line</button>
        <span>{lastDraftLine.line.quantity} × {lastDraftLine.label}{lastDraftLine.choiceLabel?' · '+lastDraftLine.choiceLabel:''}</span>
      </div>}
      {canUndoDraft&&<div role="group" aria-label="Undo removed draft item" style={row}><span>{removedDraft!.entry.line.quantity} × {removedDraft!.entry.label} removed.</span><button type="button" style={{...counterKey,minHeight:46}} onClick={undoUnsentDraftRemoval}>Undo removed draft line</button></div>}
      {quickPickStatus&&<p role="status" style={{margin:0}}>{quickPickStatus}</p>}
      {availableOnly&&<p style={{margin:0}}>Hides items marked sold out. It doesn’t change your ticket.</p>}
      {!sorted.length&&<div style={{display:'grid',gap:8,justifyItems:'start'}}>
        <p style={{margin:0}}>{availableOnly?(quickPicksOnly?'No available quick picks match.':'No available menu items match.'):
          quickPicksOnly?'No matching quick picks. Show all items to search the full menu.':'No matching items.'}</p>
        {(term||quickPicksOnly||availableOnly)&&<button type="button" style={{...button,minHeight:44}} onClick={()=>{
          setSearch('');setQuickPickMenu(null);setAvailableMenu(null);setQuickPickStatus('');
          searchBox.current?.focus();
        }}>Reset menu filters</button>}
      </div>}
      <div style={tiles} role="group" aria-label="Menu tiles">{sorted.map(item=><button key={item.id} style={{...counterKey,minHeight:78,textAlign:'left',padding:10,overflowWrap:'anywhere'}}
        aria-label={item.quickPickBadge?['Quick pick '+quickPickName(item.quickPickBadge),item.name,
          soldOut.has(item.id)?'Sold out':null,(item.variants.length>1?'From ':'')+usd(Math.min(...item.variants.map(v=>v.priceCents)))].filter(Boolean).join(' · '):undefined}
        disabled={busy||!!choice||!!saveAttempt||outdatedDraft||stopMenuMismatch||soldOut.has(item.id)||cart.length>=50}
        onClick={()=>{setQuickPickStatus('');startItem(item,'tile');}}>
        {item.quickPickBadge&&<FoodTruckQuickPick badge={item.quickPickBadge} counter/>}
        <strong style={{display:'block',marginTop:4}}>{item.name}</strong><span style={{display:'block',color:'#ffbf6b',marginTop:4,fontVariantNumeric:'tabular-nums'}}>{soldOut.has(item.id)?'Sold out · ':''}{item.variants.length>1?'From ':''}{usd(Math.min(...item.variants.map(v=>v.priceCents)))}</span>
      </button>)}</div>
      {activeChoice&&<ItemChoice item={activeChoice.item} key={activeChoice.item.id} cancel={cancelChoice}
        focusHeading={activeChoice.keyboard||!!activeChoice.pad||!!activeChoice.edit||!!activeChoice.copy} blocked={busy||!!saveAttempt||stopMenuMismatch}
        initial={activeChoice.copy?{...activeChoice.copy.line,quantity:1}:activeChoice.edit?{...activeChoice.edit.line,quantity:activeChoice.oneOnly?1:activeChoice.edit.line.quantity}:undefined} initialQuantity={activeChoice.quickQuantity} oneOnly={activeChoice.oneOnly} copyMode={!!activeChoice.copy}
        add={line=>{
          if(busy||operation.current||saveAttempt)return;
          if(activeChoice.copy){
            if(!menu||!composing||outdatedDraft||stopMenuMismatch||unavailableInCart||cart.length>=50||!cart.includes(activeChoice.copy)||
              !foodDraftEntry(activeChoice.item,line))return;
            try{quoteRegisterMenuSelection(menu.definition,{lines:[...cart.map(e=>e.line),line],tipCents:draftTip??0});}catch{setFault('This configured copy exceeds the native ticket limits. Nothing was added.');return;}
            if(!add(activeChoice.item,line))return;
            setQuickPickStatus('Separate configured item added. Original draft line remains unchanged.');draftHeading.current?.focus();return;
          }
          if(activeChoice.edit){
            if(!composing||outdatedDraft||stopMenuMismatch||soldOut.has(activeChoice.item.id)||!cart.includes(activeChoice.edit))return;
            const revised=reviseFoodDraftEntry(cart,activeChoice.edit,activeChoice.item,line,!!activeChoice.oneOnly);
            if(revised===cart){setFault('The exact original draft line is no longer available for editing.');return;}
            setCart(current=>reviseFoodDraftEntry(current,activeChoice.edit!,activeChoice.item,line,!!activeChoice.oneOnly));
            setChoice(null);setQuickPickStatus(activeChoice.oneOnly?'One item separated with its own reviewed choices.':'Original draft line updated.');draftHeading.current?.focus();return;
          }
          if(!add(activeChoice.item,line))return;
          if(!activeChoice.pad)setSearch('');
          returnFromChoice(activeChoice);
        }}/>}
      {cart.length>0&&<section id={ticketDraftId} tabIndex={-1} style={{...counterPanel,scrollMarginTop:16}} aria-label="Ticket draft">
        <h3 ref={draftHeading} tabIndex={-1} style={{margin:0,scrollMarginTop:96}}>New ticket</h3>
        <div><button type="button" style={{...button,minHeight:44}} disabled={!!choice}
          onClick={()=>searchBox.current?.focus()}>Back to menu search</button></div>
        {outdatedDraft&&!saveAttempt&&<p role="status">The menu changed. Remove the old draft items and add them again to review current prices and modifiers.</p>}
        {unavailableInCart&&!saveAttempt&&<p role="status">Remove sold-out items before holding this ticket.</p>}
        {compactDraft!==cart&&!outdatedDraft&&!stopMenuMismatch&&<section aria-label="Combine identical simple items" style={section}>
          <strong>Combine {cart.length-compactDraft.length} duplicate simple {cart.length-compactDraft.length===1?'row':'rows'}</strong>
          <p style={{margin:0}}>Keep the same {draftUnits} items and prices in fewer draft rows. Customized or allergen-note items stay separate.</p>
          <button type="button" style={counterKey} disabled={busy||!!choice||!!saveAttempt||unavailableInCart}
            onClick={()=>{if(operation.current||busy||choice||saveAttempt||outdatedDraft||stopMenuMismatch||unavailableInCart)return;
              setCart(current=>current===cart?compactDraft:current);setQuickPickStatus('Identical simple items combined in the unsent draft. Review before holding.');}}>Combine identical simple items</button>
        </section>}
        {cart.map((entry,i)=>{
          const {itemId,variantId,quantity,modifierIds}=entry.line;
          const item=menu.definition.items.find(candidate=>candidate.id===itemId);
          const repeatable=item?.quickPickBadge&&item.variants.length===1&&item.variants[0].id===variantId&&
            item.modifierGroups.length===0&&!item.allergyNotes&&quantity===1&&modifierIds.length===0&&
            cart.findIndex(prior=>prior.line.itemId===itemId)===i;
          const editLocked=busy||!!saveAttempt||!!choice||outdatedDraft||soldOut.has(itemId);
          const revise=(next:number)=>{
            if(editLocked||operation.current)return;
            setCart(current=>changeFoodDraftQuantity(current,entry,next));
          };
          return <div key={i} style={row}>
            <div style={{flex:'1 1 160px',minWidth:0}}>
              <span>{quantity>1?quantity+' × ':''}{entry.label}{soldOut.has(itemId)?' · Sold out':''}</span>
              {entry.choiceLabel&&<small style={{display:'block',color:semantic.textMuted,overflowWrap:'anywhere'}}>{entry.choiceLabel}</small>}
              {draftQuote&&<small style={{display:'block',fontVariantNumeric:'tabular-nums'}}>Draft line {usd(draftQuote.lines[i].lineCents)} before tax</small>}
            </div>
            <div role="group" aria-label={'Quantity for '+entry.label+' line '+(i+1)} style={{...row,alignItems:'center'}}>
              <button type="button" style={{...button,minWidth:44}} disabled={editLocked||quantity<=1}
                aria-label={'Decrease quantity for '+entry.label+' line '+(i+1)} onClick={()=>revise(quantity-1)}>−</button>
              <span aria-live="polite">{quantity}</span>
              <button type="button" style={{...button,minWidth:44}} disabled={editLocked||quantity>=100}
                aria-label={'Increase quantity for '+entry.label+' line '+(i+1)} onClick={()=>revise(quantity+1)}>+</button>
            </div>
            <DraftQuantityPad key={i+':'+quantity+':'+itemId+':'+variantId+':'+modifierIds.join(',')} label={entry.label} index={i+1} quantity={quantity}
              disabled={editLocked||stopMenuMismatch||unavailableInCart} apply={next=>{
                if(editLocked||operation.current||stopMenuMismatch||unavailableInCart||!menu||!cart.includes(entry))return false;
                const changed=changeFoodDraftQuantity(cart,entry,next);
                if(changed===cart)return false;
                try{quoteRegisterMenuSelection(menu.definition,{lines:changed.map(x=>x.line),tipCents:draftTip??0});}
                catch{setFault('That quantity exceeds the native ticket price or quantity limits. Nothing changed.');return false;}
                setCart(current=>current===cart?changed:current);
                setQuickPickStatus('Updated '+entry.label+' to '+next+' with its existing reviewed choices.');
                return true;
              }}/>
            {item&&(item.variants.length>1||item.modifierGroups.length>0||!!item.allergyNotes)&&<button type="button" style={button}
              disabled={editLocked||stopMenuMismatch} aria-label={'Edit choices for '+entry.label+' line '+(i+1)}
              onClick={()=>{if(!menu||!composing||operation.current||editLocked)return;setChoice({item,menuId:menu.id,edit:entry});}}>Edit choices</button>}
            {item&&(item.variants.length>1||item.modifierGroups.length>0||!!item.allergyNotes)&&<button type="button" style={{...button,minHeight:46}}
              disabled={editLocked||stopMenuMismatch||unavailableInCart||cart.length>=50} aria-label={'Copy choices from '+entry.label+' line '+(i+1)}
              onClick={()=>{if(!menu||!composing||operation.current||editLocked||cart.length>=50||!cart.includes(entry))return;
                setChoice({item,menuId:menu.id,copy:entry});}}>Copy choices to new line</button>}
            {item&&quantity>1&&(item.variants.length>1||item.modifierGroups.length>0)&&<button type="button" style={button}
              disabled={editLocked||stopMenuMismatch||cart.length>=50} aria-label={'Customize one '+entry.label+' from line '+(i+1)}
              onClick={()=>{if(!menu||!composing||operation.current||editLocked||cart.length>=50)return;setChoice({item,menuId:menu.id,edit:entry,oneOnly:true});}}>Customize one</button>}
            {item&&repeatable&&<button type="button" style={button}
              disabled={busy||!!saveAttempt||!!choice||outdatedDraft||soldOut.has(itemId)||cart.length>=50}
              aria-label={'Add one more '+item.name} onClick={()=>{if(!choice)startItem(item,'repeat');}}>Add one more</button>}
            <button style={button} disabled={busy||!!saveAttempt||!!choice}
              aria-label={'Remove '+entry.label+' '+(i+1)} onClick={()=>removeUnsentDraftLine(i)}>Remove</button>
          </div>;
        })}
        {!saveAttempt&&<div style={row}>{clearDraftReview?.cart===cart?<section aria-label="Confirm discard unsent ticket" style={section}>
          <strong>Discard all {draftUnits} unsent {draftUnits===1?'item':'items'}?</strong>
          <p>No held ticket exists. This clears the draft lines, note, requested tip and selected pickup slot only.</p>
          <button type="button" style={counterKey} disabled={busy||!!choice} onClick={confirmClearUnsentDraft}>Confirm discard unsent ticket</button>
          <button type="button" style={button} disabled={busy} onClick={()=>setClearDraftReview(null)}>Keep current ticket draft</button>
        </section>:<button type="button" style={{...button,minHeight:46}} disabled={busy||!!choice} onClick={()=>setClearDraftReview({cart,menuId:menu.id,stop:stopContext})}>Discard entire unsent ticket</button>}</div>}
        <label>Order type<select style={input} value={channel} disabled={busy||!!saveAttempt}
          onChange={e=>setChannel(e.target.value==='pickup'?'pickup':'walk-up')}><option value="walk-up">Walk-up</option><option value="pickup">Pickup</option></select></label>
        <label>Optional cash tip (dollars)<input style={input} inputMode="decimal" maxLength={10}
          value={cashTip} disabled={busy||!!saveAttempt} onChange={e=>setCashTip(e.currentTarget.value)}/></label>
        <p>Enter a cash tip only if the customer requests it. Leave blank for no tip. The tip is separate from tax; holding the ticket does not record cash.</p>
        {draftQuote?<section aria-label="Current draft price review" style={{...section,display:'grid',gap:6}}>
          <strong style={{fontSize:24,fontVariantNumeric:'tabular-nums'}} aria-live="polite">Estimated total {usd(draftQuote.totalCents)}</strong>
          <span>Items {usd(draftQuote.subtotalCents)} · Tax {usd(draftQuote.taxCents)} · Requested tip {usd(draftQuote.tipCents)}</span>
          <small>Current menu estimate only. Holding verifies the exact server-priced ticket; no cash has been recorded.</small>
        </section>:!saveAttempt&&composing&&<p role="status">Draft price unavailable until all selections, current availability and requested tip can be verified.</p>}

        <label>Ticket note<input style={input} maxLength={300} value={note} disabled={busy||!!saveAttempt} onChange={e=>setNote(e.target.value)}/></label>
        {channel==='pickup'&&stopContext&&!saveAttempt&&<section aria-label="Scheduled pickup hold" style={section}>
          <p>Hold this exact pickup ticket and one reviewed pickup window together. No cash or kitchen admission is recorded.</p>
          <button type="button" style={button} disabled={busy||stopMenuMismatch} onClick={()=>void loadPickupChoices()}>Load reviewed pickup windows</button>
          {pickupChoices&&<><label>Reviewed pickup window<select style={input} value={pickupSlot} disabled={busy} onChange={e=>setPickupSlot(e.target.value)}><option value="">Choose a window</option>{pickupChoices.choices.map(c=><option key={c.start} value={c.start}>{c.start} to {c.end}</option>)}</select></label>
            <button type="button" style={primary} disabled={busy||!pickupSlot||!!choice||!pendingLoaded||unavailableInCart||outdatedDraft||stopMenuMismatch||scheduledUnreadable} onClick={()=>void hold(undefined,pickupSlot)}>Hold pickup and reserve reviewed window</button></>}
        </section>}
        {saveAttempt&&<p role="status">The hold is unconfirmed. Check for the original ticket before ringing it again.</p>}
        <div style={row}>
          {saveAttempt&&<button type="button" style={button} disabled={busy} onClick={checkOriginalHold}>Check original hold</button>}
          {!saveAttempt&&<button style={primary} disabled={busy||!!choice||!pendingLoaded||unavailableInCart||outdatedDraft||stopMenuMismatch}
            onClick={event=>void hold(event.currentTarget)}>Hold &amp; take cash</button>}
          <button style={saveAttempt?primary:button} disabled={busy||!!choice||!pendingLoaded||(!saveAttempt&&(unavailableInCart||outdatedDraft||stopMenuMismatch))} onClick={()=>void hold()}>{saveAttempt?'Retry holding ticket':'Hold ticket'}</button>
        </div>
      </section>}
    </div>}
    {scheduledUnreadable&&<p role="alert">Saved ticket hold reference cannot be verified. Reopen the drawer and reconcile before holding another ticket.</p>}
    {draftBlocked&&!saveAttempt&&<p role="alert">Saved unsent cart storage cannot be verified. Do not start a new ticket until the original draft is checked or discarded.</p>}
    {savedDraft&&!saveAttempt&&<section aria-label="Saved unsent cart" style={section}><h3>Restore an unsent cart</h3><p>{savedDraft.lines.length} original item lines. No ticket, stock booking or payment was recorded. The original menu and any reviewed stop must still match.</p>{menu&&menu.id!==savedDraft.menuId&&<p role="alert">The menu changed. Review current prices before creating a replacement.</p>}<button type="button" style={primary} disabled={busy||draftBlocked||scheduledUnreadable||!pendingLoaded||menu?.id!==savedDraft.menuId||!!closing||closePending!==null||!!ticket||!!recovery.command||recovery.unreadable||voidBlocked} onClick={()=>void restoreUnsentCart()}>Restore exact unsent cart</button>
      {subsetPossible&&<section aria-label="Review available saved cart lines" style={section}>
        <h4>Keep available original selections</h4><p>{recoverableCount} of {recoveryPreview.length} original lines can be kept under the same menu. Check the quantity and choices below. Unavailable lines will be removed only with your confirmation; any tip must be entered again.</p>
        <ul>{recoveryPreview.map(row=><li key={row.index}>{row.line.quantity} × {row.label}{row.entry?.choiceLabel?' · '+row.entry.choiceLabel:''} — {row.entry?'Keep':'Unavailable; remove'}</li>)}</ul>
        <label><input type="checkbox" checked={subsetReview===subsetBasis} disabled={busy} onChange={e=>setSubsetReview(e.target.checked?subsetBasis:'')}/> I reviewed every retained and removed original line.</label>
        <button type="button" style={primary} disabled={subsetReview!==subsetBasis||busy||draftBlocked||scheduledUnreadable||!pendingLoaded||!!closing||closePending!==null||!!ticket||!!recovery.command||recovery.unreadable||voidBlocked} onClick={()=>void restoreUnsentCart(true)}>Restore available original lines</button>
      </section>}
      <button type="button" style={button} disabled={busy||scheduledUnreadable} onClick={discardUnsentCart}>Discard unsent cart</button></section>}
    {draftBlocked&&!savedDraft&&!saveAttempt&&!scheduledUnreadable&&<button type="button" style={button} disabled={busy} onClick={discardUnsentCart}>Discard unreadable unsent cart</button>}
    {saveAttempt&&!saveAttempt.pickup&&cart.length===0&&<section aria-label="Original held ticket recovery" style={section}><p>Original ticket hold is unconfirmed. Do not create a second ticket.</p><button type="button" style={button} disabled={busy||!pendingLoaded} onClick={checkOriginalHold}>Check original hold</button><button type="button" style={button} disabled={busy||!pendingLoaded} onClick={()=>void hold()}>Retry holding ticket</button></section>}
    {saveAttempt?.pickup&&cart.length===0&&<section aria-label="Scheduled pickup recovery" style={section}><p>Original scheduled pickup hold is unconfirmed. Do not create a second ticket.</p><button type="button" style={button} disabled={busy||!pendingLoaded} onClick={()=>void hold()}>Retry original scheduled pickup hold</button></section>}
    {!closing&&closePending===null&&<section id={deskId('held')} tabIndex={-1} aria-label="Held tickets" style={{...counterPanel,scrollMarginTop:16}}>
      <h3 ref={heldHeading} tabIndex={-1} style={{margin:0}}>Held tickets</h3>
      {heldRead==='loading'&&<p role="status">Checking this drawer’s held tickets…</p>}
      {heldRead==='unavailable'&&<p role="alert">Could not verify this drawer’s held tickets.</p>}
      {pendingLoaded&&!orders.length&&<p>No held tickets.</p>}
      {pendingLoaded&&orders.length>0&&<>
        <label>Find held ticket<input ref={heldSearch} type="search" style={input} value={heldQuery} maxLength={100}
          placeholder="Item, size, add-on or #code" autoCapitalize="none" autoComplete="off" spellCheck={false} enterKeyHint="search"
          onChange={event=>setHeldQuery(event.currentTarget.value)}/></label>
        {heldQuery&&<div style={row}>
          <button type="button" style={button} onClick={()=>{setHeldQuery('');heldSearch.current?.focus();}}>Clear held ticket search</button>
          <p aria-live="polite">{heldLookup.notice||(!heldLookup.matches.length?'No held ticket matches this search.':
            'Showing '+heldLookup.matches.length+' of '+orders.length+' held tickets.')}</p>
        </div>}
      </>}
      {pendingLoaded&&heldLookup.matches.map(order=>{
        const short=heldTicketCode(order.id);
        const reference=short&&(shortCodeCounts.get(short)??0)>1?order.id:short;
        return <button key={order.id} style={{...button,overflowWrap:'anywhere'}} disabled={busy||!!recovery.command||recovery.unreadable||voidBlocked||!!savedDraft||!!saveAttempt||draftBlocked||scheduledUnreadable}
          onClick={event=>resumeHeldOrder(order,event.currentTarget)}>
          Resume {order.quote.lines[0]?.name??'ticket'} · {usd(order.remainingCents)}{reference?' · #'+reference:''}
        </button>;
      })}
    </section>}
    {movement.unreadable&&<p role="alert">This tab cannot verify the last cash movement. Ask a manager to reconcile the drawer before closing.</p>}
    {!closing&&closePending===null&&!recovery.command&&!recovery.unreadable&&!movement.unreadable&&!voidBlocked&&
      <details open={movementPending?true:undefined}><summary>Cash movements</summary>
      {movementPending&&<><p role="status">Last cash movement unconfirmed. Do not move the cash again. Check the original receipt first; retry only with the exact original reason if it cannot be confirmed.</p><button type="button" style={primary} disabled={busy} onClick={()=>void checkSavedMovement()}>Check original cash movement receipt</button></>}
      <form aria-label="Record physical cash movement" onSubmit={e=>void move(e)} style={{display:'grid',gap:8}}>
        <label>Movement type<select name="kind" style={input} key={movementPending?.id??'new'} defaultValue={movementPending?.kind} disabled={busy||!!movementPending}>
          <option value="pay-in">Pay in</option><option value="pay-out">Pay out</option><option value="drop">Safe drop</option>
        </select></label>
        {!movementPending&&<CashDenominationCounter touchCount purpose="movement" key={tenant+':'+stationId+':'+drawer.id+':movement:'+movementCountEpoch} maximumCents={999_999_999} disabled={busy} onUse={setMovementAmount}/>}
        <label>Movement amount<input name="movementAmount" style={input} inputMode="decimal" required readOnly={busy||!!movementPending}
          value={movementPending?(movementPending.amountCents/100).toFixed(2):movementAmount} onChange={e=>setMovementAmount(e.currentTarget.value)}/></label>
        <label>Movement reason<input name="movementReason" style={input} required maxLength={240} autoComplete="off" disabled={busy}/></label>
        <div><button style={button} disabled={busy}>{movementPending?'Retry original cash movement':'Record cash movement'}</button></div>
      </form>
    </details>}
    {!closing&&!recovery.command&&!recovery.unreadable&&<form id={deskId('close')} tabIndex={-1} aria-label="Blind cash count" style={{...counterPanel,scrollMarginTop:16}} onSubmit={e=>void close(e)}>
      {closePending===null&&<section aria-label="Blind close readiness" style={{...section,gap:8}}>
        <h3>Prepare a reviewed blind close</h3><p>Check the exact drawer before counting notes and coins. The expected cash stays hidden. A changed ledger requires a new physical count.</p>
        <button type="button" style={primary} disabled={busy||voidBlocked||movementBlocked||!!saveAttempt||!!savedDraft||draftBlocked||scheduledUnreadable||!draftReady||cart.length>0}
          onClick={()=>void prepareBlindClose()}>{blindReview?'Refresh blind close review':'Prepare blind close'}</button>
        {blindReview&&<p role="status">{blindReview.ready?'Ready to count physical cash.':(blindReview.heldTickets+' unfinished tickets'+(blindReview.offlinePending?' and offline cash awaiting reconciliation':'')+(blindReview.pendingPickupCodes?.length?' and '+blindReview.pendingPickupCodes.length+' active paid pickups':'')+(blindReview.pendingRefundRequests?' and '+blindReview.pendingRefundRequests+' pending cash refund decisions':'')+'. Finish these before counting.')}</p>}
        {!!blindReview?.pendingRefundRequests&&<p role="alert">Ask a different authorized manager to review the pending refund requests from this truck's manager desk. Do not hand out cash again. Refresh the blind review before counting.</p>}
        {!!blindReview?.unadmittedPickupCount&&<div style={section}><strong>Review paid pickups without a code before closing</strong><p>{blindReview.unadmittedPickupCount} currently eligible paid pickup {blindReview.unadmittedPickupCount===1?'receipt has':'receipts have'} no anonymous code. If the customer still needs pickup, resolve the original receipt before closing. If already served manually, do not invent a pickup code or collection.</p>{pickupDisplayAvailable&&<button type="button" style={button} onClick={()=>{focusCounterDesk('pickup-close-desk-'+stationId);const desk=document.getElementById('pickup-close-desk-'+stationId);const summary=Array.from(desk?.querySelectorAll('summary')??[]).find(s=>s.textContent==='Find paid pickups missing a code');if(summary?.parentElement instanceof HTMLDetailsElement){summary.parentElement.open=true;summary.scrollIntoView({block:'start'});summary.focus();}}}>Review missing pickup codes at this station</button>}<small>This is an advisory, not a readiness or payment claim. Refresh the blind review after changing any pickup code. Existing active code dispositions still must be resolved before closure.</small></div>}
        {!!blindReview?.pendingPickupCodes?.length&&<div style={section}><strong>Complete paid customer handoff before drawer closure</strong><p>These anonymous pickup codes would otherwise lose their current staff pickup availability: {blindReview.pendingPickupCodes.join(', ')}. Complete actual collection when ready or record the reviewed noncollection reason; do not record fictitious collection or refund.</p>{pickupDisplayAvailable&&<a href={'#pickup-close-desk-'+stationId} style={{...button,display:'inline-block'}}>Open exact station pickup desk</a>}<small>Refresh this blind review after disposition and physically count again.</small></div>}
        {blindRequested&&!blindReview&&<p>Load a fresh close review before counting.</p>}
      </section>}
      {closePending===null&&<CashDenominationCounter touchCount key={tenant+':'+stationId+':'+drawer.id+':'+blindCountEpoch}
        disabled={busy||voidBlocked||movementBlocked||!pendingLoaded||orders.length>0||cart.length>0||!!saveAttempt||!!savedDraft||draftBlocked||scheduledUnreadable||!draftReady||(blindRequested&&!blindReview?.ready)} maximumCents={999_999_999} onUse={setCountedCash}/>}
      <label>Counted cash<input name="count" style={input} inputMode="decimal" required
        value={countedCash} readOnly={closePending!==null||voidBlocked||(blindRequested&&!blindReview?.ready)} onChange={e=>setCountedCash(e.currentTarget.value)}/></label>
      {closePending!==null&&<p role="status">Closing count unconfirmed. Check the saved close before taking more orders.</p>}
      <div style={row}><button style={button} disabled={busy||voidBlocked||movementBlocked||(closePending===null&&(!!savedDraft||draftBlocked||scheduledUnreadable||!draftReady||!pendingLoaded||orders.length>0||cart.length>0||!!saveAttempt||(blindRequested&&!blindReview?.ready)))}>
        {closePending===null?'Close drawer':'Recover closing count'}
      </button>
      {closePending!==null&&<button type="button" style={button} disabled={busy} onClick={()=>void checkSavedClose()}>Check saved drawer close</button>}
      {closePending===null&&<button type="button" style={button} disabled={busy}
        onClick={()=>void run(async()=>{await reloadHeldOrders();})}>Refresh held tickets</button>}</div>
      {orders.length>0&&<p>Finish held tickets or void an unpaid ticket before closing.</p>}
    </form>}
    {closing&&<section aria-label="Drawer reconciliation" style={section}>
      <h3 style={{margin:0}}>Drawer closed</h3>
      <div>Counted {usd(closing.countedCents)}</div><div>Expected {usd(closing.expectedCents)}</div>
      {(closing.refundedCashCents??0)>0&&<div>Cash refunds {usd(closing.refundedCashCents)}</div>}
      <div>{closing.varianceCents===0?'Balanced':(closing.varianceCents<0?'Short ':'Over ')+usd(Math.abs(closing.varianceCents))}</div>
    </section>}
    <details><summary>Original receipts</summary>
      <button style={button} disabled={busy} onClick={()=>void run(async()=>setReceipts((await api.receipts(tenant,drawer.id)).receipts))}>Find recent receipts</button>
      {receipts.map(entry=><button key={entry.id} style={button} disabled={busy}
        onClick={()=>void run(async()=>{setReceipt(await api.receipt(tenant,drawer.id,entry.id));setChange(null);})}>
        Receipt {entry.id.slice(0,8)} · {usd(entry.totalCents)}
      </button>)}
    </details>
  </div>;
}

function DraftQuantityPad({label,index,quantity,disabled,apply}:{label:string;index:number;quantity:number;disabled:boolean;apply:(next:number)=>boolean}){
  const [raw,setRaw]=useState(String(quantity));
  const next=Number(raw),valid=/^\d{1,3}$/.test(raw)&&next>=1&&next<=100&&next!==quantity;
  return <details style={{flex:'1 1 100%',minWidth:0}}>
    <summary>Set exact quantity for {label} line {index}</summary>
    <form aria-label={'Set exact quantity for '+label+' line '+index} onSubmit={event=>{event.preventDefault();if(valid&&!disabled)apply(next);}} style={{display:'grid',gap:6,minWidth:0}}>
      <p style={{margin:0}}>Apply the same reviewed variant and modifier choices to all units on this draft line.</p>
      <label>New exact quantity<input style={input} inputMode="numeric" value={raw} maxLength={3} disabled={disabled} onChange={event=>setRaw(event.target.value)}/></label>
      <div style={counterGrid} role="group" aria-label="Set draft quantity shortcuts">
        {[1,2,3,5,10,20,50,100].map(n=><button type="button" key={n} style={next===n?counterPrimary:counterKey} disabled={disabled}
          aria-label={'Quantity '+n} aria-pressed={next===n} onClick={()=>setRaw(String(n))}>{n}</button>)}
      </div>
      <button type="submit" style={primary} disabled={disabled||!valid}>Apply exact quantity</button>
    </form>
  </details>;
}
function ItemChoice({item,cancel,add,focusHeading,blocked,initial,initialQuantity,oneOnly,copyMode}:{item:FoodRegisterItem;cancel:()=>void;add:(line:FoodRegisterSelection)=>void;focusHeading?:boolean;blocked:boolean;initial?:FoodRegisterSelection;initialQuantity?:number;oneOnly?:boolean;copyMode?:boolean}) {
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(focusHeading)heading.current?.focus();},[focusHeading]);
  const [variant,setVariant]=useState(initial?.variantId??item.variants[0].id);
  const [selected,setSelected]=useState<string[]>(initial?.modifierIds??[]);
  const [quantityText,setQuantityText]=useState(String(initial?.quantity??initialQuantity??1));
  const quantity=Number(quantityText);
  const validQuantity=/^[0-9]{1,3}$/.test(quantityText)&&quantity>=1&&quantity<=100;
  const hintId=useId();
  const restrictions=item.modifierGroups.flatMap(group=>{
    const count=group.options.filter(option=>selected.includes(option.id)).length;
    if(count<group.minimum)return [group.name+': choose '+(group.minimum-count)+' more.'];
    if(count>group.maximum)return [group.name+': remove '+(count-group.maximum)+'.'];
    return [];
  });
  if(!validQuantity)restrictions.unshift('Enter a whole quantity from 1 to 100.');
  let linePrice:{unitCents:number;lineCents:number}|undefined;
  if(!restrictions.length){
    try{
      const price=item.variants.find(option=>option.id===variant)?.priceCents;
      if(price===undefined)throw new Error('Missing variant');
      linePrice=quoteOrder([{name:item.name,unitCents:price,quantity,modifierGroups:item.modifierGroups,
        selectedModifierIds:selected}],{discountCents:0,tipCents:0,taxBasisPoints:0}).lines[0];
    }catch{restrictions.push('The selected item price or quantity exceeds the allowed amount.');}
  }
  const valid=restrictions.length===0&&!!linePrice;
  const unavailable=blocked||!valid;
  const hint=blocked?'This choice cannot be added right now.':restrictions.join(' ');
  return <form style={section} onSubmit={e=>{e.preventDefault();if(valid&&!blocked)add({itemId:item.id,variantId:variant,quantity,modifierIds:selected});}}>
    <h3 ref={heading} tabIndex={focusHeading?-1:undefined} style={{margin:0}}>{item.name}</h3>
    {copyMode&&<p>Original variant and choices are prefilled for one new item. Review or change them for this customer, then add a separate line; the original line remains unchanged.</p>}
    {item.allergyNotes&&<p>Allergy note: {item.allergyNotes}</p>}
    <label>Variant<select style={input} value={variant} onChange={e=>setVariant(e.target.value)}>
      {item.variants.map(option=><option key={option.id} value={option.id}>{option.name} · {usd(option.priceCents)}</option>)}
    </select></label>
    <div>
      {oneOnly?<p>Customize exactly one unit; the other units retain their original choices.</p>:<>
      <div style={{...row,alignItems:'end'}}>
        <button type="button" style={{...button,minWidth:46}} aria-label="Decrease quantity"
          disabled={blocked||!validQuantity||quantity<=1} onClick={()=>setQuantityText(String(quantity-1))}>−</button>
        <label>Quantity<input type="number" min={1} max={100} step={1} inputMode="numeric" style={{...input,width:88}}
          value={quantityText} disabled={blocked} onChange={e=>setQuantityText(e.currentTarget.value)} /></label>
        <button type="button" style={{...button,minWidth:46}} aria-label="Increase quantity"
          disabled={blocked||!validQuantity||quantity>=100} onClick={()=>setQuantityText(String(quantity+1))}>+</button>
      </div>
      <div role="group" aria-label="Quick quantity" style={{...row,marginTop:6}}>
        {[1,2,3,5,10].map(value=><button key={value} type="button" style={{...(validQuantity&&quantity===value?primary:button),minWidth:44}}
          aria-pressed={validQuantity&&quantity===value} aria-label={'Set quantity to '+value} disabled={blocked} onClick={()=>setQuantityText(String(value))}>{value}</button>)}
      </div>
      {item.modifierGroups.length>0&&<p style={{margin:'4px 0 0'}}>The same choices apply to every item in this quantity.</p>}</>}
    </div>
    {item.modifierGroups.map(g=><fieldset key={g.id} style={{minWidth:0,border:'1px solid '+semantic.border}}>
      <legend>{g.name} ({g.minimum===g.maximum?g.maximum:g.minimum+'–'+g.maximum})</legend>
      {g.options.map(option=><label key={option.id} style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}>
        <input type="checkbox" checked={selected.includes(option.id)} onChange={e=>{const checked=e.target.checked;setSelected(values=>{
          if(!checked)return values.filter(id=>id!==option.id);
          const rest=g.maximum===1?values.filter(id=>!g.options.some(o=>o.id===id)):values;
          return [...rest,option.id];
        });}}/>{option.name} {option.cents>0&&'+'+usd(option.cents)}
      </label>)}
    </fieldset>)}
    {linePrice&&<p aria-live="polite" style={{margin:0}}>Selected line before tax: {usd(linePrice.unitCents)} each · {usd(linePrice.lineCents)} total.</p>}
    {unavailable&&<p id={hintId} role="status" style={{margin:0,overflowWrap:'anywhere'}}>{hint}</p>}
    <div style={row}><button style={unavailable?{...button,color:semantic.textMuted,cursor:'not-allowed'}:primary}
      disabled={unavailable} aria-describedby={unavailable?hintId:undefined}>{copyMode?'Add separate configured item':oneOnly?'Save separate item':initial?'Update draft choices':'Add to ticket'}</button>
      <button type="button" style={button} onClick={cancel}>Cancel</button></div>
  </form>;
}
