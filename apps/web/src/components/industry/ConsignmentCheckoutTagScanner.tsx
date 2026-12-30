'use client';

import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
import {matchConsignmentTag} from './consignment-label';
import ConsignmentCameraScan from './ConsignmentCameraScan';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const endOfHold=(item:IndustryRecord)=>typeof item.data.holdUntil==='string'?Date.parse(item.data.holdUntil):NaN;
const isOwnHold=(item:IndustryRecord,now:number)=>item.status==='held'&&item.data.heldByMe===true&&endOfHold(item)>now;
const validAsking=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=99_999_999;
const tagKey=(value:unknown)=>typeof value==='string'?value.trim().toUpperCase():'';
function evidence(item:IndustryRecord) {
  return JSON.stringify([item.id,item.tenantId,item.version,item.status,item.title,item.data.sku,
    item.data.askingPriceCents,item.data.holdUntil,item.data.heldByMe]);
}

export default function ConsignmentCheckoutTagScanner({stock,tenantId,canEdit,basketIds,onAdd,onRemove}:{
  stock:IndustryRecord[];tenantId:string;canEdit:boolean;basketIds:string[];
  onAdd:(record:IndustryRecord)=>Promise<boolean>;onRemove?:(record:IndustryRecord)=>Promise<boolean>;
}) {
  const [entered,setEntered]=useState('');
  const [lookup,setLookup]=useState<{tag:string;basis:string|null}|null>(null);
  const [notice,setNotice]=useState(''),[releaseBasis,setReleaseBasis]=useState('');
  const [saving,setSaving]=useState(false);
  const [,tickHoldClock]=useState(0);
  const savingNow=useRef(false);
  const section=useRef<HTMLElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const addButton=useRef<HTMLButtonElement>(null);
  const now=Date.now();
  const skuCounts=new Map<string,number>();
  for(const record of stock){
    const key=tagKey(record.data.sku);
    if(key)skuCounts.set(key,(skuCounts.get(key)??0)+1);
  }
  const holds=stock.filter(record=>record.tenantId===tenantId&&record.kind==='stock_item'&&isOwnHold(record,now)&&validAsking(record.data.askingPriceCents)&&
    skuCounts.get(tagKey(record.data.sku))===1&&!basketIds.includes(record.id))
    .sort((a,b)=>endOfHold(a)-endOfHold(b)||a.id.localeCompare(b.id));
  const matches=lookup?matchConsignmentTag(stock,lookup.tag):[];
  const item=matches.length===1&&matches[0].tenantId===tenantId&&matches[0].kind==='stock_item'?matches[0]:null;
  const price=item?.data.askingPriceCents;
  const validPrice=validAsking(price);
  const eligible=item&&(item.status==='on_floor'||isOwnHold(item,now));
  const pinned=!!(item&&lookup?.basis===evidence(item));
  const alreadyIn=!!item&&basketIds.includes(item.id);
  const full=basketIds.length>=8;
  const expiryCandidates=[...(holds[0]?[endOfHold(holds[0])]:[]),...(item&&isOwnHold(item,now)?[endOfHold(item)]:[])],earliest=expiryCandidates.length?Math.min(...expiryCandidates):null;
  const removable=!!onRemove&&!!item&&pinned&&alreadyIn&&isOwnHold(item,now)&&validPrice;
  const releaseReviewed=removable&&releaseBasis===lookup?.basis;
  useEffect(()=>{
    if(earliest===null)return;
    const timer=setTimeout(()=>tickHoldClock(value=>value+1),Math.min(2_147_483_647,Math.max(1,earliest-Date.now()+1)));
    return ()=>clearTimeout(timer);
  },[earliest]);

  function reviewHold(record:IndustryRecord){
    if(!canEdit||savingNow.current||full||basketIds.includes(record.id)||!isOwnHold(record,Date.now()))return;
    const tag=String(record.data.sku),matches=matchConsignmentTag(stock,tag);
    if(matches.length!==1||matches[0].tenantId!==tenantId||evidence(matches[0])!==evidence(record))return;
    const trigger=document.activeElement;
    setEntered(tag);setLookup({tag,basis:evidence(record)});setReleaseBasis('');setNotice('');
    requestAnimationFrame(()=>{
      if(document.activeElement===trigger)addButton.current?.focus();
    });
  }

  async function add() {
    if(!item||!pinned||!eligible||!validPrice||alreadyIn||full||!canEdit||savingNow.current)return;
    if(item.status==='held'&&!isOwnHold(item,Date.now())){
      setLookup(null);setNotice('This hold expired. Find the tag again before adding it.');return;
    }
    savingNow.current=true;
    setSaving(true);
    try {
      if(!await onAdd(item))return;
      setEntered('');setLookup(null);setNotice(item.title+' added. Ready for the next tag.');
      requestAnimationFrame(()=>{
        const focused=document.activeElement;
        if(section.current&&(focused===document.body||section.current.contains(focused)))input.current?.focus();
      });
    } finally {
      savingNow.current=false;setSaving(false);
    }
  }

  async function remove(){
    if(!item||!onRemove||!removable||!releaseReviewed||!canEdit||savingNow.current||!isOwnHold(item,Date.now()))return;
    const current=matchConsignmentTag(stock,String(item.data.sku));
    if(current.length!==1||current[0].kind!=='stock_item'||evidence(current[0])!==lookup?.basis||!basketIds.includes(item.id))return;
    savingNow.current=true;setSaving(true);setReleaseBasis('');
    try{
      if(!await onRemove(item))return;
      setEntered('');setLookup(null);setNotice(item.title+' released from this unpaid basket. Ready for the next tag.');
      requestAnimationFrame(()=>{const focused=document.activeElement;if(section.current&&(focused===document.body||section.current.contains(focused)))input.current?.focus();});
    }finally{savingNow.current=false;setSaving(false);}
  }

  return <section ref={section} aria-label="Checkout tag scanner"
    style={{...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
    <form style={{display:'flex',alignItems:'end',flexWrap:'wrap',gap:space.sm}} onSubmit={event=>{
      event.preventDefault();
      const tag=entered.trim();if(!tag||savingNow.current||!canEdit)return;
      const found=matchConsignmentTag(stock,tag);
      setLookup({tag,basis:found.length===1&&found[0].tenantId===tenantId&&found[0].kind==='stock_item'?evidence(found[0]):null});setReleaseBasis('');
      setNotice('');
    }}>
      <label style={{display:'grid',gap:4,flex:'1 1 12rem',minWidth:0}}>Scan or enter checkout tag
        <input ref={input} value={entered} onChange={event=>{
          setEntered(event.target.value);setLookup(null);setReleaseBasis('');setNotice('');
        }} readOnly={saving} maxLength={48} enterKeyHint="search" autoComplete="off"
        autoCapitalize="none" autoCorrect="off" spellCheck={false} style={{boxSizing:'border-box',width:'100%',minHeight:44}}/>
      </label>
      <button type="submit" style={buttonStyles.secondary} disabled={!entered.trim()||saving||!canEdit}>Find checkout tag</button>
    </form>
    <ConsignmentCameraScan tenantId={tenantId} disabled={!canEdit||saving} onTag={tag=>{if(!canEdit||savingNow.current)return;const found=matchConsignmentTag(stock,tag);setEntered(tag);setLookup({tag,basis:found.length===1&&found[0].tenantId===tenantId&&found[0].kind==='stock_item'?evidence(found[0]):null});setReleaseBasis('');setNotice('');}}/>
    {notice&&<p role="status" style={{margin:0}}>{notice}</p>}
    {lookup&&<div role="status">
      {matches.length===0?'No exact tag match.':matches.length>1?'Multiple items share this tag. Nothing can be added.':
        alreadyIn?<><strong>{item?.title}</strong><br/>{String(item?.data.sku)} · {validPrice?usd.format(price/100):'Price unavailable'}<br/>This item is already in this basket.</>:item===null?'This tag is not an eligible consigned checkout item.':
        !pinned?'This tag result changed. Find it again before adding.':item&&<>
          <strong>{item.title}</strong><br/>
          {String(item.data.sku)} · {validPrice?usd.format(price/100)+' asking':'Price unavailable'}<br/>
          {!eligible?'This item is not available to add.':full?'This basket already has eight items.':null}
        </>}
    </div>}
    {pinned&&eligible&&validPrice&&!alreadyIn&&!full&&<button ref={addButton} type="button" onClick={()=>void add()}
      style={buttonStyles.primary} disabled={!canEdit||saving}>{item?.status==='held'?'Add held scanned item':'Hold and add scanned item'}</button>}
    {removable&&<section style={{...cardStyle,padding:space.sm,display:'grid',gap:space.sm}} aria-label="Reviewed scanned unpaid item release">
      <label><input type="checkbox" checked={releaseReviewed} disabled={!canEdit||saving} onChange={e=>setReleaseBasis(e.target.checked?lookup?.basis??'':'')}/> I confirmed the customer does not want this exact item, no tender was accepted, and its physical tag is returned to available stock.</label>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||saving||!releaseReviewed} onClick={()=>void remove()}>Release scanned item from unpaid basket</button>
    </section>}
    <details style={{minWidth:0}}>
      <summary style={{minHeight:44,alignContent:'center'}}>My active holds ({holds.length})</summary>
      <section aria-label="My active checkout holds" style={{display:'grid',gap:space.sm}}>
        <small>Review an existing hold, then add it to this basket. This does not restart the hold or record a tender.</small>
        {holds.length===0&&<p>No eligible unstaged holds.</p>}
        {full&&holds.length>0&&<p>This basket already has eight items.</p>}
        {holds.length>8&&<p>Showing the eight soonest to expire. Scan any other hold by its exact tag.</p>}
        <ul style={{display:'grid',gap:space.sm,listStyle:'none',padding:0,margin:0}}>
          {holds.slice(0,8).map(record=><li key={record.id}>
            <button type="button" disabled={saving||!canEdit||full} onClick={()=>reviewHold(record)}
              style={{...buttonStyles.secondary,minHeight:44,maxWidth:'100%',whiteSpace:'normal',overflowWrap:'anywhere'}}>
              Review held {record.title} · {String(record.data.sku)}
            </button>
            <br/><small>Expires {new Date(endOfHold(record)).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</small>
          </li>)}
        </ul>
      </section>
    </details>
  </section>;
}
