'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPickupMenuReview} from '@/lib/auth';
import type {PickupMenuBoard} from '@/lib/food-pickup-menu-board';
import FoodTruckNativePosCap from './FoodTruckNativePosCap';
import FoodTruckPickupMenuPreview from './FoodTruckPickupMenuPreview';
import {matchesStopMenuCommand,matchesStopMenuReadback} from './food-stop-menu-confirmation';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,padding:'clamp(10px,3vw,18px)',minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const messages:Record<FoodPickupMenuReview['status'],string>={
  plan_unavailable:'No current reviewed pickup plan is available. Reload the capacity desk.',
  awaiting_review:'No station menu has been reviewed for this pickup plan.',
  ambiguous_time:'At least one boundary does not have a unique local time. Review different windows before choosing a menu.',
  ended:'The reviewed pickup window has ended.',
  review_window_closed:'The pickup window has already started with no reviewed menu.',
  schedule_changed:'The station menu schedule changed. This review is withheld; review a new pickup plan revision before linking again.',
  overlapping_review:'Another current reviewed stop overlaps at this station. Adjust or pause the conflicting plan before confirming.',
  no_single_menu:'No single published station menu covers the complete window.',
  reviewed:'Reviewed station menu for this pickup plan.',
  candidate:'Scheduled candidate. Confirm the exact station menu before staff use it for planning.',
};
type Save=()=>Promise<void>;
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';

export default function FoodTruckPickupMenu({tenant,stop,station,revision,canManage,onConfirmed,initialReview}:{tenant:string;stop:string;station:string;revision:number;canManage:boolean;onConfirmed?:()=>void;initialReview?:FoodPickupMenuReview}){
  const [board,setBoard]=useState<PickupMenuBoard|null>(null);
  const boardLoad=useRef<AbortController|null>(null);
  useEffect(()=>{setBoard(null);return()=>boardLoad.current?.abort();},[tenant,stop,station,revision]);
  const [report,setReport]=useState<FoodPickupMenuReview|null>(()=>initialReview?.planRevision===revision?initialReview:null);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(initialReview?.planRevision===revision)heading.current?.focus();},[initialReview,revision]);
  const [pending,setPending]=useState<Save|null>(null);
  const [readbackOnly,setReadbackOnly]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef(false);
  const load=async()=>{
    boardLoad.current?.abort();setBoard(null);setReport(null);
    const next=await api.reviewStopPickupMenu(tenant,stop,station);
    if(next.planRevision!==revision)throw new Error('The pickup plan revision changed. Refresh the capacity desk.');
    setReport(next);
  };
  const run=async(work:Save)=>{
    if(active.current)return;active.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:e&&typeof e==='object'&&'error'in e&&typeof e.error==='string'?
      e.error:'Could not verify the scheduled pickup menu.');}
    finally{active.current=false;setBusy(false);}
  };
  async function loadBoard(){
    boardLoad.current?.abort();setBoard(null);
    const ac=new AbortController();boardLoad.current=ac;
    const value=await api.pickupMenuBoard(tenant,stop,station,ac.signal);
    if(ac.signal.aborted)return;
    if(value.planRevision!==revision)throw new Error('The pickup plan revision changed. Refresh the capacity desk.');
    setBoard(value);
  }
  function approve(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canManage||report?.status!=='candidate'||!report.menu||!report.windowStart||!report.windowEnd||pending||active.current)return;
    if(new FormData(event.currentTarget).get('confirmed')!=='on')return;
    const expected={planRevision:revision,menuId:report.menu.id,windowStart:report.windowStart,windowEnd:report.windowEnd};
    const command=crypto.randomUUID();
    let exactCommand=false;
    const work=async()=>{
      if(getActiveTenantId()!==tenant)throw new Error('The organization changed. Reopen the pickup plan.');
      if(!exactCommand){
        try{
          const result=await api.confirmStopPickupMenu(tenant,stop,station,command,{planRevision:revision,menuId:expected.menuId,reviewed:true});
          if(!matchesStopMenuCommand(result,expected))throw new Error('The save receipt was for a different menu or pickup plan. Retry the original review.');
          exactCommand=true;setReadbackOnly(true);
        }catch(e){
          const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
          if(code&&!code.endsWith('_RETRY')){setPending(null);setReport(null);}
          throw e;
        }
      }
      const current=await api.reviewStopPickupMenu(tenant,stop,station);
      if(getActiveTenantId()!==tenant||!matchesStopMenuReadback(current,expected))
        throw new Error('The menu review is not verified for this exact pickup window. Recheck without sending another save.');
      boardLoad.current?.abort();setBoard(null);setReport(current);setPending(null);setReadbackOnly(false);onConfirmed?.();
    };
    void run(async()=>{setPending(()=>work);await work();});
  }
  return <section aria-label="Pickup menu review" style={panel}>
    <h4 ref={heading} tabIndex={-1}>Pickup menu review</h4>
    <p>Private planning against the published station schedule. Not a stock check, menu activation, or public offer.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<div><p role="status">{readbackOnly?'The current menu review has not been verified. Recheck it without sending another save.':
      'Review unconfirmed. Retry the same review before submitting another.'}</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>
        {readbackOnly?'Recheck saved menu review':'Retry original menu review'}</button></div>}
    <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>
      {report?'Refresh pickup menu review':'Check scheduled pickup menu'}
    </button>
    {report&&<p role="status">{messages[report.status]}</p>}
    {report?.menu&&<>
      <p>Schedule version <code>{report.menu.id}</code></p>
      {report.windowStart&&report.windowEnd&&<p>Reviewed window: {utc(report.windowStart)} to {utc(report.windowEnd)}</p>}
      <ul>{report.menu.items.map((item,index)=><li key={index}>{item.name}{item.variants.length?' · '+item.variants.join(', '):''}</li>)}</ul>
    </>}
    {canManage&&report?.status==='reviewed'&&report.nativePosStockLimitsAvailable&&report.menu&&report.windowStart&&report.windowEnd&&<FoodTruckNativePosCap
      key={tenant+':'+station+':'+stop+':'+revision+':'+report.menu.id} tenant={tenant} stop={stop} station={station} revision={revision}
      menuId={report.menu.id} windowStart={report.windowStart} windowEnd={report.windowEnd}/>}
    <FoodTruckPickupMenuPreview key={tenant+':'+station+':'+stop+':'+revision} tenant={tenant} station={station} stop={stop}/>
    <section aria-label="Current and reviewed service menus" style={panel}>
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(loadBoard)}>
        {board?'Refresh staff menu board':'Show staff menu board'}
      </button>
      {board&&!board.service&&<p role="status">{board.status==='overlapping_review'
        ?'Board withheld: another current reviewed stop overlaps at this station. Check the stop plans.'
        :messages[board.status]}</p>}
      {board?.service&&<>
        <p>Read-only comparison as of {utc(board.observedAt)}. It does not change the register or held tickets.</p>
        <h5>Register menu now</h5>
        {board.now?<><p>Current published version <code>{board.now.id}</code></p>
          <ul>{board.now.items.map((item,index)=><li key={index}>{item.name} · {item.soldOut?'Marked sold out':'Not marked sold out'}
            {item.physicalCount?` · Counted ${item.physicalCount.units} at ${utc(item.physicalCount.at)} (observation only)`:' · No exact current-menu count'}</li>)}</ul>
        </>:<p>No published menu is currently effective at this station.</p>}
        <h5>{board.status==='in_reviewed_window'?'Reviewed service menu for this window':'Next reviewed service menu'}</h5>
        <p>Version <code>{board.service.id}</code> · {utc(board.service.start)} to {utc(board.service.end)}</p>
        <p>One published version covers the full reviewed window. Future stock is not inferred.</p>
        <ul>{board.service.items.map((item,index)=><li key={index}>{item.name} · {item.variants.join(', ')}</li>)}</ul>
      </>}
    </section>
    {canManage&&report?.status==='candidate'&&<form aria-label="Confirm pickup menu" onSubmit={approve} style={{display:'grid',gap:6}}>
      <label><input name="confirmed" type="checkbox" required disabled={busy||!!pending}/> I reviewed this published menu and exact pickup window.</label>
      <button type="submit" style={button} disabled={busy||!!pending}>Confirm scheduled pickup menu</button>
    </form>}
  </section>;
}
