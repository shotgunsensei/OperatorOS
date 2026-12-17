'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodReorderDesk,type FoodReorderDraft,type FoodReorderWorksheet} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={display:'block',width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const status={draft:'Draft',reviewed:'Reviewed worksheet',stale:'Stale worksheet · inventory changed'} as const;
const local=(value:string)=>new Date(value).toLocaleString();
type Work=()=>Promise<void>;
type ReceiptCheck=(row:FoodReorderWorksheet|undefined)=>boolean;
const immutable=['worksheetId','ingredientLabel','unit','physicalCountId','countedAt','countedQuantity',
  'stockRevision','onHand','lowStockAt','targetQuantity','reorderQuantity','sourceRef','note','createdAt'] as const;
const verifiedTime=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));

export default function FoodTruckReorderWorksheet({tenant,station,ingredient}:{tenant:string;station:string;ingredient:string}){
  const [desk,setDesk]=useState<FoodReorderDesk|null>(null);
  const [target,setTarget]=useState('');
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [epoch,setEpoch]=useState(0);
  const lock=useRef(false);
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
      setPending(null);setTarget('');setEpoch(i=>i+1);setNotice(message);
      if(retained)setDesk(retained);else await load();
    };
    void run(async()=>{setNotice('');setPending(()=>same);await same();});
  }
  const validTarget=/^\d{1,9}$/.test(target)&&desk?.current.lowStockAt!==null&&
    desk?.current.lowStockAt!==undefined&&Number(target)>desk.current.lowStockAt;
  const preview=validTarget&&desk?.current.onHand!==null&&desk?.current.onHand!==undefined?Number(target)-desk.current.onHand:null;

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
  return <details><summary>Private reorder worksheet</summary>
    <section aria-label="Private reorder worksheet" style={panel}>
      <h4>Private reorder worksheet</h4>
      <p>Plan a replenishment from measured stock and a private source reference. This never places an order, sends a message, or adds stock.</p>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original worksheet action</button>}
      <button type="button" style={button} disabled={disabled} onClick={()=>void run(load)}>
        {desk?'Refresh reorder worksheets':'Load reorder worksheets'}
      </button>
      {desk&&<>
        <p>Current ledger stock: {desk.current.onHand===null?'Not counted':desk.current.onHand+' '+desk.current.unit}</p>
        {desk.basis&&<p>Latest physical count: {desk.basis.countedQuantity} {desk.current.unit} · {local(desk.basis.countedAt)}</p>}
        {!desk.eligible&&<p>Draft unavailable: a physical count and a current balance at or below the low-stock threshold are required.</p>}
        {desk.eligible&&<form aria-label="Build reorder worksheet" key={epoch} style={panel} onSubmit={draft}>
          <label>Target quantity ({desk.current.unit})<input style={input} value={target} inputMode="numeric" maxLength={9} required disabled={disabled}
            onChange={e=>setTarget(e.currentTarget.value)}/></label>
          <label>Internal source reference<input name="source" style={input} maxLength={48} required disabled={disabled}/></label>
          <label>Private planning note<input name="note" style={input} maxLength={120} required disabled={disabled} placeholder="No personal details"/></label>
          {preview!==null&&<p>Planned amount {preview} {desk.current.unit}</p>}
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
