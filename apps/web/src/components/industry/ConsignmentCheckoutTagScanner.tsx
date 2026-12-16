'use client';

import {useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
import {matchConsignmentTag} from './consignment-label';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function evidence(item:IndustryRecord) {
  return JSON.stringify([item.id,item.tenantId,item.version,item.status,item.title,item.data.sku,
    item.data.askingPriceCents,item.data.holdUntil,item.data.heldByMe]);
}

export default function ConsignmentCheckoutTagScanner({stock,tenantId,canEdit,basketIds,onAdd}:{
  stock:IndustryRecord[];tenantId:string;canEdit:boolean;basketIds:string[];
  onAdd:(record:IndustryRecord)=>Promise<boolean>;
}) {
  const [entered,setEntered]=useState('');
  const [lookup,setLookup]=useState<{tag:string;basis:string|null}|null>(null);
  const [notice,setNotice]=useState('');
  const [saving,setSaving]=useState(false);
  const savingNow=useRef(false);
  const section=useRef<HTMLElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const matches=lookup?matchConsignmentTag(stock,lookup.tag):[];
  const item=matches.length===1&&matches[0].tenantId===tenantId?matches[0]:null;
  const price=item?.data.askingPriceCents;
  const validPrice=typeof price==='number'&&Number.isSafeInteger(price)&&price>=1&&price<=99_999_999;
  const eligible=item&&(item.status==='on_floor'||(item.status==='held'&&item.data.heldByMe===true&&
    typeof item.data.holdUntil==='string'&&Date.parse(item.data.holdUntil)>Date.now()));
  const pinned=!!(item&&lookup?.basis===evidence(item));
  const alreadyIn=!!item&&basketIds.includes(item.id);
  const full=basketIds.length>=8;

  async function add() {
    if(!item||!pinned||!eligible||!validPrice||alreadyIn||full||!canEdit||savingNow.current)return;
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

  return <section ref={section} aria-label="Checkout tag scanner"
    style={{...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
    <form style={{display:'flex',alignItems:'end',flexWrap:'wrap',gap:space.sm}} onSubmit={event=>{
      event.preventDefault();
      const tag=entered.trim();if(!tag||savingNow.current||!canEdit)return;
      const found=matchConsignmentTag(stock,tag);
      setLookup({tag,basis:found.length===1&&found[0].tenantId===tenantId?evidence(found[0]):null});
      setNotice('');
    }}>
      <label style={{display:'grid',gap:4,flex:'1 1 12rem',minWidth:0}}>Scan or enter checkout tag
        <input ref={input} value={entered} onChange={event=>{
          setEntered(event.target.value);setLookup(null);setNotice('');
        }} readOnly={saving} maxLength={48} enterKeyHint="search" autoComplete="off"
        autoCapitalize="none" autoCorrect="off" spellCheck={false} style={{boxSizing:'border-box',width:'100%',minHeight:44}}/>
      </label>
      <button type="submit" style={buttonStyles.secondary} disabled={!entered.trim()||saving||!canEdit}>Find checkout tag</button>
    </form>
    {notice&&<p role="status" style={{margin:0}}>{notice}</p>}
    {lookup&&<div role="status">
      {matches.length===0?'No exact tag match.':matches.length>1?'Multiple items share this tag. Nothing can be added.':
        alreadyIn?'This item is already in this basket.':
        !pinned?'This tag result changed. Find it again before adding.':item&&<>
          <strong>{item.title}</strong><br/>
          {String(item.data.sku)} · {validPrice?usd.format(price/100)+' asking':'Price unavailable'}<br/>
          {!eligible?'This item is not available to add.':full?'This basket already has eight items.':null}
        </>}
    </div>}
    {pinned&&eligible&&validPrice&&!alreadyIn&&!full&&<button type="button" onClick={()=>void add()}
      style={buttonStyles.primary} disabled={!canEdit||saving}>{item?.status==='held'?'Add held scanned item':'Hold and add scanned item'}</button>}
  </section>;
}
