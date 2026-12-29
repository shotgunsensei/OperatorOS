'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {eligibleReturnLines,type ReturnLine} from './consignment-exact-return-evidence';
import type {IndustryRecord} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const safe=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=180&&!/[\x00-\x1f\x7f]/.test(v);
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=800000000;
type Match={stock:IndustryRecord;receipt:IndustryRecord;line:ReturnLine;returnable:boolean;reason:string};
function find(records:IndustryRecord[],tenantId:string,tag:string):Match|null{
 const scope=records.filter(r=>r.tenantId===tenantId),rows=matchConsignmentTag(scope.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),tag);
 if(rows.length!==1||rows[0].kind!=='stock_item')return null;
 const stock=rows[0],receiptId=stock.data.checkoutReceiptId;
 if(typeof receiptId!=='string')return null;
 const receipts=scope.filter(r=>r.kind==='recorded_cart'&&r.status==='recorded'&&r.id===receiptId);
 if(receipts.length!==1)return null;
 const receipt=receipts[0];
 let lines:ReturnLine[];try{lines=JSON.parse(String(receipt.data.receiptLines));if(!Array.isArray(lines)||lines.length<1||lines.length>8||new Set(lines.map(l=>l.id)).size!==lines.length||lines.some(l=>!safe(l.id)||!safe(l.sku)||!safe(l.title)||!cents(l.proceedsCents)||l.proceedsCents===0))return null;}catch{return null;}
 const matched=lines.filter(l=>l.id===stock.id&&l.sku===stock.data.sku);if(matched.length!==1||!safe(receipt.data.tenderReference)||!safe(receipt.data.recordedOn)||!cents(receipt.data.recordedTenderCents))return null;
 const line=matched[0],eligible=eligibleReturnLines(receipt,scope).some(l=>l.id===line.id);
 const reason=receipt.data.externalTaxCents!==0?'Taxed or unverified tax receipt: finance review required.':typeof receipt.data.drawerShiftId==='string'?'Drawer-linked receipt: finance review required.':!eligible?'Original item is not currently eligible for native line return. Review existing history.':'Manager can review the already completed original outside refund.';
 return {stock,receipt,line,returnable:eligible&&receipt.data.externalTaxCents===0&&typeof receipt.data.drawerShiftId!=='string',reason};
}
export default function ConsignmentReturnCounter({tenantId,records,ready,manager,onOpen}:{tenantId:string;records:IndustryRecord[];ready:boolean;manager:boolean;onOpen:(receiptId:string,reference:string,stockId:string)=>void}){
 const [input,setInput]=useState(''),[tag,setTag]=useState(''),[notice,setNotice]=useState(''),[pinned,setPinned]=useState('');
 const scan=useRef<HTMLInputElement>(null),active=()=>ready&&getActiveTenantId()===tenantId;
 const current=tag&&active()?find(records,tenantId,tag):null;
 function basis(match:Match){return JSON.stringify([match.stock.id,match.stock.version,match.stock.status,match.receipt.id,match.receipt.version,match.receipt.data.tenderReference,match.line.proceedsCents]);}
 function lookup(){if(!active())return;const found=find(records,tenantId,input);setTag(input);setPinned(found?basis(found):'');setNotice(found?'':'No unique current consigned tag with exact original checkout evidence was confirmed. Find the original external reference instead.');}
 const exact=!!current&&pinned===basis(current);
 useEffect(()=>{if(tag&&pinned&&!exact)setNotice('Original stock or receipt changed. Scan the exact tag again before opening.');},[tag,pinned,exact]);
 function open(){if(!active()||!current||!exact)return;const checked=find(records,tenantId,tag);if(!checked||basis(checked)!==pinned)return;
 onOpen(checked.receipt.id,String(checked.receipt.data.tenderReference),manager&&checked.returnable?checked.stock.id:'');setInput('');setTag('');setPinned('');setNotice('');scan.current?.focus();}
 return <details style={panel}><summary>Return counter · scan physical item tag</summary><div style={{display:'grid',gap:space.sm,minWidth:0}}><p>Locate the original checkout from the physical consigned item when the customer does not know the reference. No refund, credit, or inventory change occurs here.</p>
 <label>Scan sold or returned item tag<input ref={scan} value={input} disabled={!ready} maxLength={48} onChange={e=>{setInput(e.target.value);setTag('');setPinned('');setNotice('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();lookup();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!ready||!input.trim()} onClick={lookup}>Find original checkout for tag</button>
 {notice&&<p role="alert">{notice}</p>}{current&&exact&&<article style={panel}><strong>{current.line.sku} · {current.line.title}</strong><span>Original reference: {String(current.receipt.data.tenderReference)}</span><span>Original line proceeds {usd.format(current.line.proceedsCents/100)} · {String(current.receipt.data.recordedOn)}</span><span>Native stock state: {current.stock.status.replaceAll('_',' ')}</span><small>{current.reason}</small><button type="button" style={buttonStyles.primary} disabled={!ready} onClick={open}>{manager&&current.returnable?'Open exact original line for manager review':'Open original recorded receipt'}</button></article>}
 </div></details>;
}
