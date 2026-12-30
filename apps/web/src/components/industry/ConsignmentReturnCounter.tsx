'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {eligibleReturnLines,type ReturnLine} from './consignment-exact-return-evidence';
import type {IndustryRecord} from './useIndustryRecords';
import {ConsignmentReturnFinanceIntake} from './ConsignmentReturnFinanceCase';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const safe=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=180&&!/[\x00-\x1f\x7f]/.test(v);
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=800000000;
export type ReturnBatchStart={stockId:string;stockVersion:number;receiptVersion:number;sku:string;proceedsCents:number};
type Match={stock:IndustryRecord;receipt:IndustryRecord;line:ReturnLine;returnable:boolean;reason:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,bin=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const utcDay=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
type Placement={id:string;sequence:number;destination:string;previousBin:string|null;condition:string;movedOn:string;reference:string;inspection?:boolean;physicalTag?:string};
type Custody={returnId:string;returnVersion:number;stockVersion:number;returnedOn:string;canRecord:boolean;physicalBasis:{sku:string;consignorReference:string};storage?:{canRecord:boolean;history:Placement[]};handoff:{id:string;handoffOn:string;reference:string;physicalTag?:string;consignorReference?:string}|null};
function sourceReturn(records:IndustryRecord[],tenant:string,m:Match){
 const id=m.stock.data.returnReceiptId;if(m.stock.status!=='sale_returned'||typeof id!=='string'||!uuid.test(id))return null;
 const rows=records.filter(r=>r.tenantId===tenant&&r.id===id&&r.kind==='checkout_line_return'&&r.status==='recorded'&&r.version===1&&r.data.stockId===m.stock.id&&r.data.checkoutId===m.receipt.id&&r.data.sku===m.stock.data.sku&&r.data.disposition==='quarantine'&&r.data.originalReference===m.receipt.data.tenderReference&&r.data.refundedItemCents===m.line.proceedsCents&&r.data.expectedVersion===m.stock.version-1&&utcDay(r.data.returnDate));
 return rows.length===1?rows[0]:null;
}
function verifiedCustody(value:Custody,record:IndustryRecord,m:Match){
 if(!value||value.returnId!==record.id||value.returnVersion!==record.version||value.stockVersion!==m.stock.version||value.returnedOn!==record.data.returnDate||!utcDay(value.returnedOn)||typeof value.canRecord!=='boolean'||value.physicalBasis?.sku!==m.line.sku||!safe(value.physicalBasis?.consignorReference))return false;
 if(value.storage!==undefined&&(!value.storage||typeof value.storage.canRecord!=="boolean"||!Array.isArray(value.storage.history)))return false;const history=value.storage?.history??[];if(!Array.isArray(history)||history.length>20||new Set(history.map(p=>p.id)).size!==history.length||!history.every((p,i)=>uuid.test(p.id)&&uuid.test(p.reference)&&p.sequence===i+1&&bin.test(p.destination)&&p.previousBin===(history[i-1]?.destination??null)&&(p.inspection===true?i>0&&p.destination===p.previousBin&&p.condition!==history[i-1].condition&&p.physicalTag===m.line.sku:p.inspection===undefined&&p.physicalTag===undefined&&p.destination!==p.previousBin)&&['inspection_pending','damaged','ready_for_consignor'].includes(p.condition)&&utcDay(p.movedOn)&&p.movedOn>=(history[i-1]?.movedOn??value.returnedOn)&&p.movedOn<=new Date().toISOString().slice(0,10)))return false;
 const h=value.handoff;return h===null||!!h&&value.canRecord===false&&uuid.test(h.id)&&uuid.test(h.reference)&&utcDay(h.handoffOn)&&h.handoffOn>=(history.at(-1)?.movedOn??value.returnedOn)&&h.handoffOn<=new Date().toISOString().slice(0,10)&&(h.physicalTag===undefined&&h.consignorReference===undefined||h.physicalTag===m.line.sku&&h.consignorReference===value.physicalBasis.consignorReference);
}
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
export default function ConsignmentReturnCounter({tenantId,records,ready,manager,canWrite=false,onOpen}:{tenantId:string;records:IndustryRecord[];ready:boolean;manager:boolean;canWrite?:boolean;onOpen:(receiptId:string,reference:string,stockId:string,returnPin?:{id:string;version:number;stockId:string;stockVersion:number},batchStart?:ReturnBatchStart)=>void}){
 const [input,setInput]=useState(''),[tag,setTag]=useState(''),[notice,setNotice]=useState(''),[pinned,setPinned]=useState(''),[custody,setCustody]=useState<Custody|null>(null),[custodyBusy,setCustodyBusy]=useState(false),[custodyError,setCustodyError]=useState(""),[custodyPin,setCustodyPin]=useState("");
 const scan=useRef<HTMLInputElement>(null),custodyRequest=useRef<AbortController|null>(null),latest=useRef(""),active=()=>ready&&getActiveTenantId()===tenantId;
 const current=tag&&active()?find(records,tenantId,tag):null;
 function basis(match:Match){return JSON.stringify([match.stock.id,match.stock.version,match.stock.status,match.receipt.id,match.receipt.version,match.receipt.data.tenderReference,match.line.proceedsCents]);}
 function clearCustody(){custodyRequest.current?.abort();custodyRequest.current=null;setCustody(null);setCustodyPin("");setCustodyError("");setCustodyBusy(false);}
 function lookup(){if(!active())return;clearCustody();const found=find(records,tenantId,input);setTag(input);setPinned(found?basis(found):'');setNotice(found?'':'No unique current consigned tag with exact original checkout evidence was confirmed. Find the original external reference instead.');}
 const exact=!!current&&pinned===basis(current),returned=exact&&manager&&current?sourceReturn(records,tenantId,current):null;
 latest.current=returned&&current&&active()?JSON.stringify([pinned,returned.id,returned.version,returned.data.returnDate]):"";
 useEffect(()=>{clearCustody();},[pinned,returned?.id,returned?.version,returned?.data.returnDate,manager,ready,exact]);
 useEffect(()=>()=>custodyRequest.current?.abort(),[]);
 async function readCustody(){if(!returned||!current||!exact||!manager||!active()||custodyRequest.current)return;const pin=latest.current,ctl=new AbortController();custodyRequest.current=ctl;setCustody(null);setCustodyError("");setCustodyBusy(true);try{const r=await fetch("/api/modules/consignment/industry-operations/return-quarantine/"+encodeURIComponent(returned.id),{credentials:"same-origin",cache:"no-store",headers:{"X-Tenant-Id":tenantId},signal:ctl.signal}),value=await r.json();if(ctl.signal.aborted||!active()||latest.current!==pin)return;if(!r.ok||!verifiedCustody(value,returned,current))throw Error("Exact original return custody could not be verified. Refresh the returned item before acting.");setCustody(value);setCustodyPin(pin);}catch(e){if(!ctl.signal.aborted&&active()&&latest.current===pin)setCustodyError(e instanceof Error?e.message:"Original return custody unavailable.");}finally{if(custodyRequest.current===ctl){custodyRequest.current=null;setCustodyBusy(false);}}}
 useEffect(()=>{if(tag&&pinned&&!exact)setNotice('Original stock or receipt changed. Scan the exact tag again before opening.');},[tag,pinned,exact]);
 function openBatch(){
  if(!active()||!manager||!current||!exact||!current.returnable)return;
  const checked=find(records,tenantId,tag);
  if(!checked||basis(checked)!==pinned||!checked.returnable||eligibleReturnLines(checked.receipt,records).length<2)return;
  onOpen(checked.receipt.id,String(checked.receipt.data.tenderReference),'',undefined,{stockId:checked.stock.id,stockVersion:checked.stock.version,receiptVersion:checked.receipt.version,sku:checked.line.sku,proceedsCents:checked.line.proceedsCents});
  setInput('');setTag('');setPinned('');setNotice('');clearCustody();
 }
 function open(custodyDesk=false){if(!active()||!current||!exact)return;const checked=find(records,tenantId,tag);if(!checked||basis(checked)!==pinned)return;
 const original=custodyDesk&&manager&&custody&&latest.current===custodyPin?sourceReturn(records,tenantId,checked):null;if(custodyDesk&&(!original||!custody||!verifiedCustody(custody,original,checked)))return;
 if(original)onOpen(checked.receipt.id,String(checked.receipt.data.tenderReference),'',{id:original.id,version:original.version,stockId:checked.stock.id,stockVersion:checked.stock.version});else onOpen(checked.receipt.id,String(checked.receipt.data.tenderReference),manager&&checked.returnable?checked.stock.id:'');setInput('');setTag('');setPinned('');setNotice('');clearCustody();scan.current?.focus();}
 return <details style={panel}><summary>Return counter · scan physical item tag</summary><div style={{display:'grid',gap:space.sm,minWidth:0}}><p>Locate the original checkout from the physical consigned item when the customer does not know the reference. No refund, credit, or inventory change occurs here.</p>
 <label>Scan sold or returned item tag<input ref={scan} value={input} disabled={!ready} maxLength={48} onChange={e=>{clearCustody();setInput(e.target.value);setTag('');setPinned('');setNotice('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();lookup();}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!ready||!input.trim()} onClick={lookup}>Find original checkout for tag</button>
 {notice&&<p role="alert">{notice}</p>}{current&&exact&&<article style={panel}><strong>{current.line.sku} · {current.line.title}</strong><span>Original reference: {String(current.receipt.data.tenderReference)}</span><span>Original line proceeds {usd.format(current.line.proceedsCents/100)} · {String(current.receipt.data.recordedOn)}</span><span>Native stock state: {current.stock.status.replaceAll('_',' ')}</span><small>{current.reason}</small>{canWrite&&['sold','settled'].includes(current.stock.status)&&<ConsignmentReturnFinanceIntake key={tenantId+':'+pinned} tenantId={tenantId} pin={{stockId:current.stock.id,stockVersion:current.stock.version,receiptId:current.receipt.id,receiptVersion:current.receipt.version}} canEdit={ready&&canWrite}/>}{returned&&<section aria-label="Exact returned tag custody evidence" style={panel}><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={custodyBusy} onClick={()=>void readCustody()}>Verify original quarantine custody</button>{custodyError&&<p role="alert">{custodyError}</p>}{custody&&latest.current===custodyPin&&<><strong>{custody.handoff?"Original physical handback recorded":"Original quarantine custody verified"}</strong><small>Return receipt {custody.returnId} · {custody.returnedOn} UTC</small>{custody.storage?.history.length?<p>{custody.handoff?"Last recorded bin before handback":"Current recorded quarantine bin"}: {custody.storage.history.at(-1)!.destination} · {custody.storage.history.at(-1)!.condition.replaceAll("_"," ")} · {custody.storage.history.at(-1)!.movedOn} UTC{custody.storage.history.at(-1)!.inspection?' · witnessed same-bin condition inspection':''}</p>:<p>No retained named bin placement. Do not assume physical location.</p>}{custody.handoff&&<small>Handoff {custody.handoff.id} · {custody.handoff.handoffOn} UTC · evidence {custody.handoff.reference}</small>}<p>This is historical/native recorded custody, not an independent physical inspection or refund/handback authorization.</p><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>open(true)}>Open exact original quarantine custody desk</button></>}</section>}<button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>open()}>{manager&&current.returnable?'Open exact original line for manager review':'Open original recorded receipt'}</button>{manager&&current.returnable&&eligibleReturnLines(current.receipt,records).length>=2&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!ready} onClick={openBatch}>Start multi-item return review with this exact tag</button>}</article>}
 </div></details>;
}
