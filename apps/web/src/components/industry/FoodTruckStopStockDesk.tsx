'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api} from '@/lib/auth';
import type {StopStockDesk,StopStockTicket,StopStockAction,StopStockReview,StopStockReplan} from '@/lib/food-stock-stop-desk';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const utc=(s:string)=>s.slice(0,16).replace('T',' ')+' UTC';
const codes=new Set(['STOP_STOCK_NOT_FOUND','STOP_STOCK_STALE','STOP_STOCK_CONFLICT','STOP_STOCK_TENDER','STOP_STOCK_CAPACITY','PICKUP_PLAN_MANAGER_REQUIRED']);
const reasons:Record<string,string>={paused:'The pickup plan is paused.',plan_unavailable:'The stop or plan is no longer current.',
  plan_revision_changed:'The reviewed pickup plan revision changed.',menu_unconfirmed:'There is no exact reviewed service menu.',menu_changed:'The reviewed menu edition changed.',
  offline_pending:'Unreconciled offline work remains at this station.',no_exact_current_count:'No physical count matches the current reviewed menu.',
  count_revision_changed:'A different count revision now exists.',zero_count:'The latest exact observation is zero.',marked_sold_out:'The item is marked sold out.',
  unreleased_claims:'Prior planning claims have no exact release.'};
type Pending={kind:'review';id:string;date:string;countAt:string;body:StopStockReview}|{kind:'ticket';id:string;ticket:StopStockTicket;body:StopStockAction};

export default function FoodTruckStopStockDesk({tenant,stop,station,revision,canManage}:{
  tenant:string;stop:string;station:string;revision:number;canManage:boolean;
}){
  const [desk,setDesk]=useState<StopStockDesk|null>(null);
  const [replan,setReplan]=useState<StopStockReplan|null>(null);
  const [pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const lock=useRef(false),readRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>readRequest.current?.abort(),[tenant,stop,station,revision]);
  const run=async(work:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setProblem('');
    try{await work();}catch(e){setProblem(e instanceof Error?e.message:'Could not verify this private planning record.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async()=>{
    readRequest.current?.abort();setDesk(null);setReplan(null);
    const ac=new AbortController();readRequest.current=ac;
    const evidence=await api.stopStockDesk(tenant,stop,station,ac.signal);
    if(ac.signal.aborted)return;
    if(evidence.stopId!==stop||evidence.stationId!==station||evidence.planRevision!==revision)
      throw new Error('The selected stop, station or plan revision changed. Refresh the pickup plan.');
    setDesk(evidence);
  };
  const save=(entry:Pending)=>run(async()=>{
    setPending(entry);setNotice('');
    try{
      const mismatch=()=>new Error('The private planning result could not be verified. Retry the same command.');
      if(entry.kind==='review'){
        const result=await api.reviewStopStock(tenant,stop,station,entry.id,entry.body);
        const b=entry.body;
        if(!result||result.id!==entry.id||result.menuId!==b.menuId||result.itemId!==b.itemId||
          result.planRevision!==b.planRevision||result.countRevision!==b.countRevision||result.quantity!==b.quantity||
          result.date!==entry.date||result.countAt!==entry.countAt)throw mismatch();
      }else{
        const {ticket,body:b}=entry;
        const result=await api.writeStopStock(tenant,stop,station,ticket.drawerId,ticket.orderId,entry.id,b);
        if(!result||result.planningOnly!==true||result.id!==entry.id||result.stopId!==stop||result.stationId!==station||
          result.drawerId!==ticket.drawerId||result.orderId!==ticket.orderId||result.capId!==b.capId||
          result.action!==b.action||result.orderVersion!==b.orderVersion||result.quantity!==ticket.units||
          (b.action==='claim'?(result.claimId!==null||result.allocationRevision!==b.allocationRevision):result.claimId!==b.claimId))
          throw mismatch();
      }
    }catch(e){
      const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(codes.has(code)){
        setPending(null);setDesk(null);
        if(code==='STOP_STOCK_CAPACITY')throw new Error('The private plan does not have enough room. Reload the desk.');
      }
      throw e;
    }
    setPending(null);
    setNotice(entry.kind==='review'?'Private cap reviewed. No inventory changed.':entry.body.action==='release'?
      'Planning claim released. No physical stock was added.':'Private planning claim recorded. No stock or payment changed.');
    await load();
  });
  const inspect=(capId:string)=>run(async()=>{
    setReplan(null);readRequest.current?.abort();
    const ac=new AbortController();readRequest.current=ac;
    const record=await api.stopStockReplan(tenant,stop,station,capId,ac.signal);
    if(ac.signal.aborted)return;
    if(record.prior.id!==capId||record.currentPlanRevision!==revision||record.successorSupported!==false)
      throw new Error('This cap or plan changed. Refresh the pickup plan.');
    setReplan(record);
  });
  function review(event:FormEvent<HTMLFormElement>,row:StopStockDesk['candidates'][number]){
    event.preventDefault();if(!canManage||desk?.status!=='planning_only')return;
    const d=new FormData(event.currentTarget),raw=String(d.get('quantity')??'');
    if(!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>row.units||d.get('confirm')!=='yes'){
      setProblem('Enter a whole cap within the counted quantity and confirm the internal review.');return;
    }
    void save({kind:'review',id:crypto.randomUUID(),date:desk.date,countAt:row.countAt,body:{menuId:row.menuId,itemId:row.itemId,planRevision:row.planRevision,
      countRevision:row.countRevision,quantity:Number(raw),internalOnly:true}});
  }
  function change(ticket:StopStockTicket,action:'claim'|'release'){
    if(action==='claim'&&desk?.status==='planning_only'&&ticket.canClaim&&ticket.allocationRevision)
      void save({kind:'ticket',id:crypto.randomUUID(),ticket,body:{action,capId:ticket.capId,orderVersion:ticket.orderVersion,
        allocationRevision:ticket.allocationRevision}});
    if(action==='release'&&ticket.canRelease&&ticket.claimId)
      void save({kind:'ticket',id:crypto.randomUUID(),ticket,body:{action,capId:ticket.capId,orderVersion:ticket.orderVersion,claimId:ticket.claimId}});
  }
  return <details><summary>Private stop stock planning</summary>
    <section aria-label="Private stop stock planning" style={panel}>
      <p>Internal only. Counts are observations; claims do not change physical inventory, guarantee checkout stock, or take payment.</p>
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>Load stop stock planning</button>
      {notice&&<p role="status">{notice}</p>}{problem&&<p role="alert">{problem}</p>}
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry same stock planning command</button>}
      {desk&&<>
        <p>Service date {desk.date} · Pickup plan revision {desk.planRevision}</p>
        {desk.status==='plan_unavailable'&&<p>The reviewed plan or stock basis is paused, stale, or not available. No new claims can be made.</p>}
        {desk.status==='too_many'&&<p>This desk is too large to verify safely. No new claims can be made.</p>}
        <h4>Reviewed item caps</h4>
        {!desk.plans.length&&<p>No current reviewed item caps.</p>}
        {desk.plans.map(row=><p key={row.id}>{row.itemId} · Planning cap {row.quantity} · Count revision {row.countRevision}, {utc(row.countAt)}</p>)}
        {canManage&&desk.blockedCaps.map(row=><article key={row.id}>
          <p>{row.itemId}: prior count revision {row.countRevision} stays sealed. No new claims can use this cap.</p>
          <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void inspect(row.id)}>Why is this cap blocked?</button>
          {replan?.prior.id===row.id&&<section aria-label="Why replan is blocked">
            <p>Read-only evidence. No replacement is available; the prior cap and claims remain unchanged.</p>
            <ul>{replan.reasons.map(reason=><li key={reason}>{reasons[reason]??'A required source could not be verified.'}</li>)}</ul>
            {replan.latestObservedCount&&<p>Latest exact observation: {replan.latestObservedCount.units} units · Count revision {replan.latestObservedCount.revision}</p>}
            <p>Unreleased claims: {replan.outstanding.total} · Held {replan.outstanding.held} · Tendered {replan.outstanding.paidOrTendered} · Other {replan.outstanding.other}</p>
          </section>}
        </article>)}
        {canManage&&desk.status==='planning_only'&&desk.candidates.map(row=><form key={row.itemId+':'+row.countRevision} style={panel}
          aria-label={'Review private cap for '+row.itemName} onSubmit={event=>review(event,row)}>
          <p>{row.itemName} · Counted {row.units} at {utc(row.countAt)} · Count revision {row.countRevision}</p>
          <p>Exact menu edition <code>{row.menuId}</code></p>
          <label>Planned units <input name="quantity" type="number" inputMode="numeric" min={1} max={row.units} required/></label>
          <label><input name="confirm" value="yes" type="checkbox" required/> Review a private planning cap, not physical stock remaining.</label>
          <button type="submit" style={button} disabled={busy||!!pending}>Review counted cap</button>
        </form>)}
        <h4>Your allocated held tickets</h4>
        {!desk.tickets.length&&<p>No eligible allocated held tickets or open planning claims for your drawer.</p>}
        {desk.truncated&&<p>Showing the first 30 eligible ticket and item pairs.</p>}
        {desk.tickets.map(row=><article key={row.orderId+':'+row.capId}>
          <p>Ticket {row.orderId.slice(-6).toUpperCase()} · {row.itemId} · {row.units} units
            {row.localStart?' · Slot '+row.localStart+' local':''}</p>
          {row.canClaim&&desk.status==='planning_only'&&<button type="button" style={button} disabled={busy||!!pending} onClick={()=>change(row,'claim')}>Record planning claim</button>}
          {row.canRelease&&<button type="button" style={button} disabled={busy||!!pending} onClick={()=>change(row,'release')}>Release planning claim</button>}
        </article>)}
      </>}
    </section>
  </details>;
}
