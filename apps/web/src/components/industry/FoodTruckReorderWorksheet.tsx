'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodReorderDesk,type FoodReorderDraft,type FoodReorderWorksheet} from '@/lib/auth';
import {compareSupplierPackEstimates,supplierPackEstimate} from './food-supplier-pack-cost';
import {previousReviewedReorderTarget} from './food-reorder-target-reuse';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckReorderDelivery from './FoodTruckReorderDelivery';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={display:'block',width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const status={draft:'Draft',reviewed:'Reviewed worksheet',stale:'Stale worksheet · inventory changed'} as const;
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const local=(value:string)=>new Date(value).toLocaleString();
type Work=()=>Promise<void>;
type ReceiptCheck=(row:FoodReorderWorksheet|undefined)=>boolean;
const immutable=['worksheetId','ingredientLabel','unit','physicalCountId','countedAt','countedQuantity',
  'stockRevision','onHand','lowStockAt','targetQuantity','reorderQuantity','sourceRef','note','createdAt'] as const;
const verifiedTime=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));

const guideFrames=[
  {name:'worksheet',height:485,title:'Read the reviewed numbers',
    caption:'Counted 7 at the last physical count. The ledger now shows 4 on hand; use that current balance for the plan. A target of 20 minus 4 on hand means 16 to replenish.'},
  {name:'export',height:299,title:'Keep the plan as a reference',
    caption:'Download reviewed reorder plan rechecks the worksheet against current stock before saving a plain-text file. It does not place an order, send anything, or change inventory.'},
] as const;

function ReviewedReorderGuide(){
  const [open,setOpen]=useState(false);
  return <details style={{...panel,background:semantic.bg,color:semantic.text}}
    onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary style={{minHeight:44,alignContent:'center',cursor:'pointer',fontWeight:600}}>Show me how to read the reorder plan</summary>
    {open&&<>
      <p>Synthetic training example</p>
      <ol style={{display:'grid',gap:16,paddingInlineStart:'1.3rem'}}>
        {guideFrames.map(frame=><li key={frame.name} style={{minWidth:0}}>
          <figure style={{margin:0}}>
            <figcaption style={{display:'grid',gap:4}}><strong>{frame.title}</strong><span>{frame.caption}</span></figcaption>
            {/* Captions supply the text equivalent for these synthetic workflow screenshots. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={'/media/operatoros/workflows/food-truck-ops/reviewed-reorder-'+frame.name+'.webp'}
              width={350} height={frame.height} alt="" loading="lazy" decoding="async"
              style={{display:'block',marginBlockStart:8,maxWidth:'100%',height:'auto',borderRadius:8}}/>
          </figure>
        </li>)}
      </ol>
    </>}
  </details>;
}

export type PrepReorderTarget={requestId:string;ingredientId:string;name:string;unit:string;revision:number;onHand:number;required:number};
export default function FoodTruckReorderWorksheet({tenant,station,ingredient,prepTarget}:{tenant:string;station:string;ingredient:string;prepTarget?:PrepReorderTarget}){
  const [desk,setDesk]=useState<FoodReorderDesk|null>(null);
  const [target,setTarget]=useState('');
  const [packSize,setPackSize]=useState('');
  const [packQuote,setPackQuote]=useState('');
  const [comparisonSize,setComparisonSize]=useState('');
  const [comparisonQuote,setComparisonQuote]=useState('');
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [epoch,setEpoch]=useState(0);
  const lock=useRef(false);
  const section=useRef<HTMLElement>(null);
  const targetInput=useRef<HTMLInputElement>(null);
  const disclosure=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(prepTarget&&disclosure.current){disclosure.current.open=true;disclosure.current.querySelector('summary')?.focus();}},[prepTarget?.requestId]);
  const eligiblePrepTarget=prepTarget&&prepTarget.ingredientId===ingredient&&desk?.eligible&&desk.basis&&
    desk.current.name===prepTarget.name&&desk.current.unit===prepTarget.unit&&desk.current.revision===prepTarget.revision&&desk.current.onHand===prepTarget.onHand&&
    desk.current.lowStockAt!==null&&Number.isSafeInteger(prepTarget.required)&&prepTarget.required>desk.current.lowStockAt&&prepTarget.required>prepTarget.onHand&&prepTarget.required<=999999999;

  const reusableTarget=desk?.eligible&&desk.basis?previousReviewedReorderTarget(desk.current,desk.worksheets):null;
  const disabled=busy||!!pending;
  const run=async(task:Work)=>{
    if(lock.current)return;lock.current=true;setError('');setBusy(true);
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the worksheet.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async()=>setDesk(await api.reorderDesk(tenant,station,ingredient));
  function save(id:string,task:()=>Promise<FoodReorderWorksheet>,matches:ReceiptCheck,message:string){
    const same=async()=>{
      let retained:FoodReorderDesk|undefined;
      try{
        if(!matches(await task()))throw new Error('Different reorder receipt.');
      }catch(e){
        const status=e&&typeof e==='object'&&'status' in e?Number(e.status):0;
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(status>=400&&status<500&&![408,425,429].includes(status)&&!code.endsWith('_RETRY')){
          setPending(null);
          if([401,403,404,409].includes(status))setDesk(null);
          if(code==='STOCK_REORDER_CHANGED')await load();
          throw e;
        }
        try{
          const fresh=await api.reorderDesk(tenant,station,ingredient);
          const exact=Array.isArray(fresh?.worksheets)?fresh.worksheets.filter(item=>item?.worksheetId===id):[];
          if(exact.length!==1||!matches(exact[0]))throw new Error('Unconfirmed retained worksheet.');
          retained=fresh;
        }catch{
          setDesk(null);
          throw new Error('The exact worksheet receipt could not be verified. Nothing was retried automatically.');
        }
      }
      setPending(null);setTarget('');setPackSize('');setPackQuote('');setComparisonSize('');setComparisonQuote('');setEpoch(i=>i+1);setNotice(message);
      if(retained)setDesk(retained);else await load();
    };
    void run(async()=>{setNotice('');setPending(()=>same);await same();});
  }
  const validTarget=/^\d{1,9}$/.test(target)&&desk?.current.lowStockAt!==null&&
    desk?.current.lowStockAt!==undefined&&Number(target)>desk.current.lowStockAt;
  const preview=validTarget&&desk?.current.onHand!==null&&desk?.current.onHand!==undefined?Number(target)-desk.current.onHand:null;

  const packPlan=supplierPackEstimate(preview,packSize,packQuote);
  const packSubtotal=packPlan?.subtotalCents??null;
  const alternative=supplierPackEstimate(preview,comparisonSize,comparisonQuote);
  const difference=compareSupplierPackEstimates(packPlan,alternative);

  function draft(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!desk?.eligible||!desk.basis||desk.current.onHand===null||!validTarget||disabled)return;
    const f=new FormData(e.currentTarget),id=crypto.randomUUID(),{current,basis}=desk;
    const command:FoodReorderDraft={stockRevision:current.revision,targetQuantity:Number(target),
      sourceRef:text(f,'source'),note:text(f,'note')};
    save(id,()=>api.draftReorder(tenant,station,ingredient,id,command),row=>!!row&&current.onHand!==null&&
      row.worksheetId===id&&row.status==='draft'&&!row.reviewId&&row.reviewedAt===null&&row.reviewReason===null&&
      row.stockRevision===command.stockRevision&&row.targetQuantity===command.targetQuantity&&
      row.sourceRef===command.sourceRef&&row.note===command.note&&row.ingredientLabel===current.name&&row.unit===current.unit&&
      row.physicalCountId===basis.id&&row.countedAt===basis.countedAt&&row.countedQuantity===basis.countedQuantity&&
      row.onHand===current.onHand&&row.lowStockAt===current.lowStockAt&&
      row.reorderQuantity===command.targetQuantity-current.onHand&&verifiedTime(row.createdAt),
      'Private worksheet saved. No stock was changed.');
  }
  function review(e:FormEvent<HTMLFormElement>,row:FoodReorderWorksheet){
    e.preventDefault();
    if(disabled||row.status!=='draft')return;
    const f=new FormData(e.currentTarget),reason=text(f,'reason'),id=crypto.randomUUID();
    if(!reason||f.get('reviewed')!=='on')return;
    save(row.worksheetId,()=>api.reviewReorder(tenant,station,ingredient,row.worksheetId,id,{reason,reviewed:true}),
      receipt=>!!receipt&&immutable.every(field=>receipt[field]===row[field])&&receipt.status==='reviewed'&&
        receipt.reviewId===id&&receipt.reviewReason===reason&&verifiedTime(receipt.reviewedAt),
      'Marked reviewed. No purchase was placed or sent.');
  }
  function downloadPlan(row:FoodReorderWorksheet){
    if(disabled||row.status!=='reviewed')return;
    void run(async()=>{
      const refused='The current reviewed worksheet could not be verified. No file was downloaded.';
      setNotice('');
      const element=section.current;
      if(!element?.isConnected||getActiveTenantId()!==tenant){setDesk(null);throw new Error(refused);}
      let fresh:FoodReorderDesk;
      try{fresh=await api.reorderDesk(tenant,station,ingredient);}
      catch{setDesk(null);throw new Error(refused);}
      if(!element.isConnected||getActiveTenantId()!==tenant){setDesk(null);throw new Error(refused);}
      const rows=Array.isArray(fresh?.worksheets)?fresh.worksheets.filter(item=>item?.worksheetId===row.worksheetId):[];
      const exact=rows[0],stock=fresh?.current,basis=fresh?.basis;
      if(rows.length!==1||exact.status!=='reviewed'||!stock||!basis||!fresh.eligible||
        !exact.reviewId||exact.reviewId!==row.reviewId||exact.reviewReason!==row.reviewReason||
        exact.reviewedAt!==row.reviewedAt||!verifiedTime(exact.reviewedAt)||!verifiedTime(exact.countedAt)||
        !immutable.every(field=>exact[field]===row[field])||
        stock.revision!==exact.stockRevision||stock.name!==exact.ingredientLabel||stock.unit!==exact.unit||
        stock.onHand!==exact.onHand||stock.lowStockAt!==exact.lowStockAt||basis.id!==exact.physicalCountId||
        basis.countedAt!==exact.countedAt||basis.countedQuantity!==exact.countedQuantity||
        !['g','mL','each'].includes(exact.unit)||
        ![exact.onHand,exact.countedQuantity,exact.targetQuantity,exact.reorderQuantity].every(n=>Number.isSafeInteger(n)&&n>=0)||
        exact.reorderQuantity<=0||exact.targetQuantity-exact.onHand!==exact.reorderQuantity){
        setDesk(null);throw new Error(refused);
      }
      const ingredientName=exact.ingredientLabel.replace(/[\u0000-\u001f\u007f]/g,' ').trim();
      const file=[
        'Reviewed reorder plan',
        'Not a purchase order. Nothing was sent and no inventory was changed.',
        'Ingredient: '+ingredientName,
        'Latest physical count: '+exact.countedQuantity+' '+exact.unit,
        'Counted at (UTC): '+new Date(exact.countedAt).toISOString(),
        'Current on hand: '+exact.onHand+' '+exact.unit,
        'Target: '+exact.targetQuantity+' '+exact.unit,
        'Planned replenishment: '+exact.reorderQuantity+' '+exact.unit,
        'Reviewed at (UTC): '+new Date(exact.reviewedAt!).toISOString(),
        'Recheck availability before acting if stock changes.',
        '',
      ].join('\n');
      const href=URL.createObjectURL(new Blob([file],{type:'text/plain;charset=utf-8'}));
      const link=document.createElement('a');link.href=href;link.download='reviewed-reorder-plan.txt';
      link.click();window.setTimeout(()=>URL.revokeObjectURL(href),1000);
      setNotice('Downloaded the verified plan. Nothing was ordered or sent.');
    });
  }
  return <details ref={disclosure}><summary>Private reorder worksheet</summary>
    <section ref={section} aria-label="Private reorder worksheet" style={panel}>
      <h4>Private reorder worksheet</h4>
      <p>Plan a replenishment from measured stock and a private source reference. This never places an order, sends a message, or adds stock.</p>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original worksheet action</button>}
      <button type="button" style={button} disabled={disabled} onClick={()=>void run(load)}>
        {desk?'Refresh reorder worksheets':'Load reorder worksheets'}
      </button>
      {prepTarget&&<p>Reviewed prep requirement: {prepTarget.required} {prepTarget.unit}; recorded balance at plan {prepTarget.onHand} {prepTarget.unit}. Load the current worksheet before using this as a replenishment target.</p>}
      {desk&&<>
        {prepTarget&&!eligiblePrepTarget&&<p>Current reorder eligibility or stock basis does not support copying this target. Recalculate the prep plan, or review a valid current target separately.</p>}
        <p>Current ledger stock: {desk.current.onHand===null?'Not counted':desk.current.onHand+' '+desk.current.unit}</p>
        {desk.basis&&<p>Latest physical count: {desk.basis.countedQuantity} {desk.current.unit} · {local(desk.basis.countedAt)}</p>}
        {!desk.eligible&&<p>Draft unavailable: a physical count and a current balance at or below the low-stock threshold are required.</p>}
        {desk.eligible&&<form aria-label="Build reorder worksheet" key={epoch} style={panel} onSubmit={draft}>
          <label>Target quantity ({desk.current.unit})<input ref={targetInput} style={input} value={target} inputMode="numeric" maxLength={9} required disabled={disabled}
            onChange={e=>setTarget(e.currentTarget.value)}/></label>
          {eligiblePrepTarget&&prepTarget&&String(prepTarget.required)!==target&&<button type="button" style={button} disabled={disabled}
            onClick={()=>{if(getActiveTenantId()===tenant){setTarget(String(prepTarget.required));targetInput.current?.focus();}}}>
            Use reviewed prep requirement ({prepTarget.required} {prepTarget.unit}) as target
          </button>}
          {reusableTarget!==null&&String(reusableTarget)!==target&&<button type="button" style={button} disabled={disabled}
            onClick={()=>{if(getActiveTenantId()!==tenant)return;setTarget(String(reusableTarget));targetInput.current?.focus();}}>
            Copy prior reviewed target ({reusableTarget} {desk.current.unit})
          </button>}
          <label>Internal source reference<input name="source" style={input} maxLength={48} required disabled={disabled}/></label>
          <label>Private planning note<input name="note" style={input} maxLength={120} required disabled={disabled} placeholder="No personal details"/></label>
          {preview!==null&&<p>Planned amount {preview} {desk.current.unit}</p>}
          {preview!==null&&preview>0&&<details>
            <summary style={{minHeight:44,alignContent:'center',cursor:'pointer'}}>Estimate whole supplier packs</summary>
            <p>Preview only. Pack estimates do not change the target or get saved to the worksheet.</p>
            <label>Units per supplier pack ({desk.current.unit})<input style={input} value={packSize}
              inputMode="numeric" maxLength={9} disabled={disabled} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}
              onChange={e=>setPackSize(e.currentTarget.value)}/></label>
            {packPlan?<p role="status"><strong>{packPlan.packs} supplier {packPlan.packs===1?'pack':'packs'} to reach the target.</strong>{' '}
              {packPlan.units} {desk.current.unit} in whole packs · {packPlan.surplus} {desk.current.unit} above target.</p>:
              packSize&&<p role="status">Enter a whole pack size greater than zero.</p>}
            {packPlan&&<>
              <label>Quoted price per pack (USD, optional)<input style={input} value={packQuote} inputMode="decimal"
                maxLength={9} disabled={disabled} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}
                onChange={e=>setPackQuote(e.currentTarget.value)}/></label>
              {packSubtotal!==null?<p role="status"><strong>Estimated pack subtotal: {usd.format(packSubtotal/100)}</strong>
                {' '}before tax, fees, or delivery.</p>:packQuote&&<p role="status">Enter a USD price with up to two decimal places and a supported subtotal.</p>}
            </>}
            <details>
              <summary style={{minHeight:44,alignContent:'center',cursor:'pointer'}}>Compare a second pack quote</summary>
              <p>Compare both options against the same target. A lower subtotal may still leave more stock on the shelf.</p>
              <label>Second option units per pack ({desk.current.unit})<input style={input} value={comparisonSize}
                disabled={disabled} inputMode="numeric" maxLength={9} onChange={e=>setComparisonSize(e.currentTarget.value)}
                onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></label>
              <label>Second option price per pack (USD)<input style={input} value={comparisonQuote}
                disabled={disabled} inputMode="decimal" maxLength={9} onChange={e=>setComparisonQuote(e.currentTarget.value)}
                onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></label>
              {alternative?<p role="status">Second option: {alternative.packs} {alternative.packs===1?'pack':'packs'} · {alternative.units} {desk.current.unit} total · {alternative.surplus} {desk.current.unit} above target.
                {alternative.subtotalCents!==null?' Subtotal: '+usd.format(alternative.subtotalCents/100)+'.':
                  comparisonQuote?' Enter a supported USD price with up to two decimal places.':''}</p>:
                comparisonSize&&<p role="status">Enter a whole pack size greater than zero for the second option.</p>}
              {difference?<p role="status"><strong>{difference.lower==='same'?'Both options have the same subtotal.':
                (difference.lower==='first'?'First':'Second')+' option subtotal is '+usd.format(difference.differenceCents/100)+' lower.'}</strong>{' '}
                Before tax, fees, or delivery.</p>:<p>Enter a valid price and size for both options to compare subtotals.</p>}
            </details>
          </details>}
          <button style={button} disabled={disabled||!validTarget}>Save reorder worksheet</button>
        </form>}
        {desk.worksheets.length===0&&<p>No private reorder worksheets for this ingredient.</p>}
        {desk.more&&<p>Showing the 10 latest worksheets.</p>}
        {desk.worksheets.map(row=><article key={row.worksheetId} aria-label={status[row.status]} style={panel}>
          <h5>{status[row.status]}</h5>
          <p>{row.reorderQuantity} {row.unit} planned · {row.onHand} on hand → target {row.targetQuantity} · threshold {row.lowStockAt}</p>
          <p>Source {row.sourceRef} · Stock revision {row.stockRevision}</p>
          <p>Physical basis: counted {row.countedQuantity} {row.unit} at {local(row.countedAt)}</p>
          <p>{row.note}</p>
          {row.reviewedAt&&<p>Reviewed {local(row.reviewedAt)} · {row.reviewReason}</p>}
          {row.status==='reviewed'&&<button type="button" style={button} disabled={disabled}
            onClick={()=>downloadPlan(row)}>Download reviewed reorder plan</button>}
          {row.status==='reviewed'&&desk.worksheets.find(w=>w.status==='reviewed')?.worksheetId===row.worksheetId&&<ReviewedReorderGuide/>}
          {row.reviewId&&<FoodTruckReorderDelivery key={row.worksheetId+':delivery'} tenant={tenant} station={station} ingredient={ingredient} worksheet={row} refresh={load}/>}
          {row.status==='draft'&&<form aria-label="Mark reorder worksheet reviewed" style={panel} onSubmit={e=>review(e,row)}>
            <label>Review note<input name="reason" style={input} maxLength={120} required disabled={disabled}/></label>
            <label><input name="reviewed" type="checkbox" required disabled={disabled}/> I checked the counted stock, units, target and source.</label>
            <button style={button} disabled={disabled}>Mark worksheet reviewed</button>
          </form>}
        </article>)}
      </>}
    </section>
  </details>;
}
