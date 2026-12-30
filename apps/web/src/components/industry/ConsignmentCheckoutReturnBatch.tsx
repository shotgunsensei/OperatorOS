'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {eligibleReturnLines} from './consignment-exact-return-evidence';
import {matchConsignmentTag} from './consignment-label';
import type {ReturnBatchStart} from './ConsignmentReturnCounter';
import type {IndustryRecord} from './useIndustryRecords';
const path='/api/modules/consignment/industry-operations/checkout-line-return-batch',panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const cents=(s:string)=>{const v=s.trim();return /^\d{1,6}(?:\.\d{1,2})?$/.test(v)?Number(v.split('.')[0])*100+Number((v.split('.')[1]??'').padEnd(2,'0')):-1;};
type Pin={stockId:string;expectedVersion:number;sku:string;proceedsCents:number;scanned?:true};type Move={checkoutId:string;stockId:string;expectedVersion:number;originalReference:string;refundReference:string;returnDate:string;refundedItemCents:number;disposition:'quarantine';reason:string;reviewed:true};type Command={commandId:string;moves:Move[]};
export default function ConsignmentCheckoutReturnBatch({receipt,stock,canEdit,today,onRecorded,onBusy,initialBatchStart}:{receipt:IndustryRecord;stock:IndustryRecord[];canEdit:boolean;today:string;onRecorded:()=>void;onBusy:(b:boolean)=>void;initialBatchStart?:ReturnBatchStart}){
 const tenantId=receipt.tenantId,[pins,setPins]=useState<Pin[]>([]),[date,setDate]=useState(''),[reason,setReason]=useState(''),[refs,setRefs]=useState<Record<string,string>>({}),[amounts,setAmounts]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[enabled,setEnabled]=useState(false),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');const gate=useRef(false),scanInput=useRef<HTMLInputElement>(null);
 const details=useRef<HTMLDetailsElement>(null),carried=useRef<ReturnBatchStart|undefined>(undefined);
 const [scan,setScan]=useState(''),[scanNotice,setScanNotice]=useState('');
 const eligible=eligibleReturnLines(receipt,stock),locked=!canEdit||busy||!!pending||getActiveTenantId()!==tenantId,originalReference=String(receipt.data.tenderReference??''),originalDate=String(receipt.data.recordedOn??''),ref=(id:string)=>(refs[id]??'').trim();const available=receipt.data.externalTaxCents===0&&typeof receipt.data.drawerShiftId!=='string';
 const current=available&&pins.every(p=>eligible.some(l=>l.id===p.stockId&&l.sku===p.sku&&l.proceedsCents===p.proceedsCents)&&stock.some(r=>r.id===p.stockId&&r.tenantId===tenantId&&r.version===p.expectedVersion&&r.status==='sold')&&(!p.scanned||exactTag(p.sku)?.id===p.stockId));
 const ready=!locked&&enabled&&current&&!scan.trim()&&pins.length>=2&&date>=originalDate&&date<=today&&reason.trim().length>=8&&pins.every(p=>ref(p.stockId).length>=1&&ref(p.stockId).toLowerCase()!==originalReference.toLowerCase()&&cents(amounts[p.stockId]??'')===p.proceedsCents)&&new Set(pins.map(p=>ref(p.stockId).toLowerCase())).size===pins.length&&confirmed;
 function exactTag(tag:string){
  const matches=matchConsignmentTag(stock.filter(r=>r.tenantId===tenantId&&(r.kind==='stock_item'||r.kind==='owned_stock_item')),tag);
  if(matches.length!==1)return null;const row=matches[0];
  return row.kind==='stock_item'&&row.status==='sold'&&row.data.checkoutReceiptId===receipt.id&&eligible.some(l=>l.id===row.id&&l.sku===row.data.sku)?row:null;
 }
 useEffect(()=>{
  if(!initialBatchStart||carried.current===initialBatchStart)return;
  if(locked||gate.current)return;
  carried.current=initialBatchStart;
  if(pins.length||Object.keys(refs).length||Object.keys(amounts).length||date||reason||scan.trim()){
   setScanNotice('An existing batch draft is open. The newly located item did not replace it.');return;
  }
  const p=initialBatchStart,row=exactTag(p.sku),line=row&&eligible.find(l=>l.id===row.id);
  if(!available||eligible.length<2||receipt.version!==p.receiptVersion||!row||row.id!==p.stockId||row.version!==p.stockVersion||!line||line.proceedsCents!==p.proceedsCents){
   setScanNotice('The original counter tag changed. No return line was staged.');return;
  }
  setPins([{stockId:p.stockId,expectedVersion:p.stockVersion,sku:p.sku,proceedsCents:p.proceedsCents,scanned:true}]);setConfirmed(false);
  setScanNotice(p.sku+' carried from exact original counter lookup. Add any other physical tags and record only verified completed outside refund evidence.');
  if(details.current){details.current.open=true;details.current.scrollIntoView({block:'nearest'});scanInput.current?.focus();}
 },[initialBatchStart,locked,receipt.version,stock]);
 function addScannedTag(){
  if(locked||gate.current||!available||!scan.trim())return;const row=exactTag(scan),line=row&&eligible.find(l=>l.id===row.id);
  setConfirmed(false);
  if(!row||!line){setScanNotice('No unique eligible physical tag on this exact original receipt. Check the receipt and try again.');scanInput.current?.select();return;}
  const old=pins.find(p=>p.stockId===row.id);
  if(old&&old.expectedVersion!==row.version){setScanNotice('The selected original item changed. Remove that line and review current evidence before scanning again.');return;}
  if(old){setPins(prev=>prev.map(p=>p.stockId===row.id?{...p,scanned:true}:p));setScanNotice(line.sku+' is already in this return draft; no duplicate added.');}
  else{setPins(prev=>prev.some(p=>p.stockId===row.id)?prev:[...prev,{stockId:row.id,expectedVersion:row.version,sku:line.sku,proceedsCents:line.proceedsCents,scanned:true}]);setScanNotice(line.sku+' matched the original sale. Enter the actual completed refund evidence.');}
  setScan('');scanInput.current?.focus();
 }
 function removePin(id:string){
  setPins(prev=>prev.filter(p=>p.stockId!==id));setRefs(prev=>Object.fromEntries(Object.entries(prev).filter(([k])=>k!==id)));setAmounts(prev=>Object.fromEntries(Object.entries(prev).filter(([k])=>k!==id)));setScanNotice('');setConfirmed(false);
 }
 async function run(action:'readiness'|'record'|'check'){
  if(gate.current||getActiveTenantId()!==tenantId||action==='readiness'&&!canEdit||action==='record'&&!ready||action==='check'&&!pending)return;gate.current=true;setBusy(true);setError('');setMessage('');const command=action==='record'?{commandId:crypto.randomUUID(),moves:pins.map(p=>({checkoutId:receipt.id,stockId:p.stockId,expectedVersion:p.expectedVersion,originalReference,refundReference:ref(p.stockId),returnDate:date,refundedItemCents:cents(amounts[p.stockId]),disposition:'quarantine' as const,reason:reason.trim(),reviewed:true as const}))}:pending;
  async function call(suffix:string,body?:object){const r=await fetch(path+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok)throw Error('Exact return batch not confirmed.');return r.json();}
  try{if(action==='readiness'){const r=await call('/readiness');if(getActiveTenantId()===tenantId){setEnabled(r.writeEnabled===true);setMessage(r.writeEnabled===true?'Reviewed outside refund batch is available.':'New return batch recording is not enabled.');}return;}if(!command)throw Error();setPending(command);onBusy(true);if(action==='record'){try{await call('',command);}catch{/* verify immutable receipt without any automatic write retry */}}const r=await call('/receipt?'+new URLSearchParams({commandId:command.commandId}));if(getActiveTenantId()!==tenantId)return;if(r.commandId!==command.commandId||typeof r.receiptId!=='string'||!Array.isArray(r.children)||r.children.length!==command.moves.length||!command.moves.every(m=>r.children.filter((c:Move&{id:string})=>c.checkoutId===m.checkoutId&&c.stockId===m.stockId&&c.refundReference===m.refundReference&&c.refundedItemCents===m.refundedItemCents&&c.returnDate===m.returnDate&&c.disposition===m.disposition&&typeof c.id==='string').length===1))throw Error();setPending(null);setPins([]);setConfirmed(false);setRefs({});setAmounts({});setScan('');setScanNotice('');setMessage(`Confirmed ${command.moves.length} original native line returns. No refund was sent by OperatorOS.`);onBusy(false);onRecorded();}
  catch{if(getActiveTenantId()===tenantId)setError(action==='readiness'?'Return batch readiness unavailable.':'Original return batch not confirmed. Check exact saved receipt before recording any return again.');}finally{gate.current=false;setBusy(false);}
 }
 if((eligible.length<2||!available)&&!pending&&!message)return null;
 return <details ref={details} style={panel}><summary>Record multiple completed outside refunds on this receipt</summary><p>Manager only. Select two or more original untaxed, drawer-unlinked sold items, enter each actual completed full refund and its distinct line reference, and confirm each item is physically quarantined. This does not refund money or change the original sale receipt.</p><button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>void run('readiness')}>Check return batch readiness</button><p>Original checkout {originalReference}</p><section style={panel} aria-label="Scan physical items into return batch"><strong>Scan the actual returned tags</strong><small>Scan and match each original native receipt item; this only prepares the draft. Confirm the completed outside refunds and observed quarantine below.</small><label>Physical return batch tag<input ref={scanInput} maxLength={48} autoComplete="off" disabled={locked} value={scan} onChange={e=>{setScan(e.target.value);setConfirmed(false);setScanNotice('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addScannedTag();}}}/></label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={locked||!scan.trim()} onClick={addScannedTag}>Match returned tag to this receipt</button>{scanNotice&&<p role="status">{scanNotice}</p>}<span>{pins.length} exact items selected; {pins.filter(p=>p.scanned).length} physical tag matches</span></section>
 {eligible.map(l=><label key={l.id}><input type="checkbox" checked={pins.some(p=>p.stockId===l.id)} disabled={locked} onChange={e=>{setConfirmed(false);const row=stock.find(r=>r.id===l.id&&r.tenantId===tenantId);if(e.target.checked&&row)setPins(p=>p.some(x=>x.stockId===l.id)?p:[...p,{stockId:l.id,expectedVersion:row.version,sku:l.sku,proceedsCents:l.proceedsCents}]);else removePin(l.id);}}/> {l.sku} - {l.title} - ${(l.proceedsCents/100).toFixed(2)} original net</label>)}
 {pins.map(p=><section key={p.stockId} style={panel}><strong>{p.sku}</strong>{p.scanned&&<small>Physical tag matched to this receipt</small>}<label>Completed outside refund reference for {p.sku}<input value={refs[p.stockId]??''} maxLength={90} disabled={locked} onChange={e=>{setConfirmed(false);setRefs(r=>({...r,[p.stockId]:e.target.value}));}}/></label><label>Actual outside refund USD for {p.sku}<input inputMode="decimal" maxLength={10} value={amounts[p.stockId]??''} disabled={locked} onChange={e=>{setConfirmed(false);setAmounts(a=>({...a,[p.stockId]:e.target.value}));}}/></label></section>)}
 <label>Actual external refund UTC date<input type="date" min={originalDate} max={today} value={date} disabled={locked} onChange={e=>{setConfirmed(false);setDate(e.target.value);}}/></label><label>Completed refund evidence note<textarea value={reason} maxLength={180} disabled={locked} onChange={e=>{setConfirmed(false);setReason(e.target.value);}}/></label>{!current&&<p role="alert">Original return eligibility changed. Reload before proceeding.</p>}
 <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I verified each actual completed outside refund, the full original net amount, and each physically quarantined item.</label><button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>void run('record')}>Record exact original return batch</button>
 {pending&&<><small>Original command {pending.commandId}</small><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run('check')}>Check exact original return batch</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPending(null);setPins([]);setConfirmed(false);onBusy(false);onRecorded();}}>Exit and reload original receipt</button></>}{message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}</details>;
}
