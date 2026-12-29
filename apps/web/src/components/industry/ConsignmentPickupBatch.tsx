'use client';
import {useEffect,useImperativeHandle,useRef,useState,type Ref} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {findHandoffTag} from './consignment-handoff-tag';

export type PickupStageLine={id:string;version:number;sku:string};
type Line=PickupStageLine;
export type PickupStageHandle={stage:(consignorId:string,bin:string,lines:PickupStageLine[])=>boolean};
type Command={requestId:string;consignorId:string;bin:string;handoffOn:string;handoffReference:string;handoffRecipient:string;selection:Line[];donationAuthorization?:string};
type Evidence=Line&{noticeOn:string;due:string;termsId:string;binTransferId:string;title:string;resultingVersion?:number;expiresOn?:string;noticeReference?:string;termsReference?:string};
type Result={tenantId:string;requestId:string;consignorId:string;bin:string;previewDigest:string;lines:Evidence[];receiptId?:string;handoffOn?:string;disposition?:'donated';donationAuthorization?:string};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const path='/api/modules/consignment/industry-operations/pickup-batch';
const panel={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const bin=(v:unknown)=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v)?v:'';
function eligible(row:IndustryRecord){return row.status==='withdrawn'&&typeof row.data.sku==='string'&&uuid.test(String(row.data.consignorId))&&uuid.test(String(row.data.custodyTermsId))&&uuid.test(String(row.data.binTransferId))&&!!bin(row.data.binCode)&&typeof row.data.noticeReference==='string'&&!!row.data.noticeReference&&typeof row.data.pickupDueOn==='string'&&typeof row.data.noticeSentOn==='string';}
function verified(result:Result,tenant:string,requestId:string,command?:Command,receipt=false){
 const donation=result?.disposition==='donated';
 return (!result?.disposition||donation)&&(!donation||typeof result.donationAuthorization==='string'&&!!result.donationAuthorization&&result.lines?.every(line=>typeof line.expiresOn==='string'&&typeof line.noticeReference==='string'&&typeof line.termsReference==='string'))&&(!command||(donation?result.donationAuthorization===command.donationAuthorization:!command.donationAuthorization))&&result?.tenantId===tenant&&result.requestId===requestId&&uuid.test(result.consignorId)&&!!bin(result.bin)&&/^[a-f0-9]{64}$/.test(result.previewDigest)&&Array.isArray(result.lines)&&result.lines.length>=(donation?2:1)&&result.lines.length<=8&&new Set(result.lines.map(x=>x.id)).size===result.lines.length&&result.lines.every(x=>uuid.test(x.id)&&Number.isSafeInteger(x.version)&&x.version>0&&typeof x.sku==='string'&&typeof x.title==='string'&&(!receipt||x.resultingVersion===x.version+1))&&(!receipt||!!result.receiptId&&uuid.test(result.receiptId))&&(!command||result.consignorId===command.consignorId&&result.bin===command.bin&&result.lines.length===command.selection.length&&result.lines.every((x,i)=>x.id===command.selection[i].id&&x.version===command.selection[i].version&&x.sku===command.selection[i].sku)&&(!receipt||result.handoffOn===command.handoffOn));
}
export default function ConsignmentPickupBatch({tenantId,stock,disabled,onReload,donationEnabled=false,stageRef}:{tenantId:string;stock:IndustryRecord[];disabled:boolean;onReload:()=>void;donationEnabled?:boolean;stageRef?:Ref<PickupStageHandle>}){
 const [tag,setTag]=useState(''),[selection,setSelection]=useState<Line[]>([]),[date,setDate]=useState(new Date().toISOString().slice(0,10)),[reference,setReference]=useState(''),[recipient,setRecipient]=useState(''),[donation,setDonation]=useState(false),[authorization,setAuthorization]=useState('');
 const [receiptTag,setReceiptTag]=useState('');
 const [pending,setPending]=useState<{command:Command;preview:Result}|null>(null),[uncertain,setUncertain]=useState(false),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<Result|null>(null),[lookup,setLookup]=useState('');
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
 const rows=stock.filter(r=>r.tenantId===tenantId&&r.kind==='stock_item'),current=selection.map(l=>rows.find(r=>r.id===l.id&&r.version===l.version&&r.data.sku===l.sku&&eligible(r))),first=current[0];
 const fresh=selection.length>=(donation&&donationEnabled?2:1)&&current.every(r=>!!r&&r.data.consignorId===first?.data.consignorId&&r.data.binCode===first?.data.binCode);
 const donationMode=donation&&donationEnabled;
 const ready=!disabled&&!busy&&getActiveTenantId()===tenantId,locked=!ready||!!pending;
 const desk=useRef<HTMLDetailsElement>(null);
 useImperativeHandle(stageRef,()=>({stage:(consignorId,sourceBin,lines)=>{
  if(locked||ctl.current||uncertain||selection.length||donationMode||authorization||reference.trim()||recipient.trim()||tag.trim()||
    lines.length<1||lines.length>8||new Set(lines.map(l=>l.id)).size!==lines.length||!uuid.test(consignorId)||!bin(sourceBin))return false;
  const tags=stock.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)&&typeof r.data.sku==='string').map(r=>({id:r.id,sku:String(r.data.sku)}));
  if(!lines.every(l=>{const matched=findHandoffTag(tags,l.sku),row=rows.find(r=>r.id===l.id&&r.version===l.version&&r.data.sku===l.sku);return matched.status==='unique'&&matched.id===l.id&&!!row&&eligible(row)&&row.data.consignorId===consignorId&&row.data.binCode===sourceBin;}))return false;
  setSelection(lines.map(l=>({...l})));setChecked(false);setReceipt(null);setMessage('Retrieved tags staged for separate pickup review. Confirm the actual recipient, reference and physical handback before recording.');
  if(desk.current){desk.current.open=true;desk.current.scrollIntoView({block:'nearest'});}
  return true;
 }}));
 function scan(value:string){
  if(locked||selection.length>=8)return;const tags=stock.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)&&typeof r.data.sku==='string').map(r=>({id:r.id,sku:String(r.data.sku)})),match=findHandoffTag(tags,value.trim());
  if(match.status!=='unique'){setMessage('Scan one unique exact loaded tag.');return;}
  const row=rows.find(r=>r.id===match.id);if(!row||!eligible(row)||selection.some(l=>l.id===row.id)||selection.length&&(!first||first.data.consignorId!==row.data.consignorId||first.data.binCode!==row.data.binCode)){setMessage('Choose another outstanding item for the same consignor and named bin with frozen custody evidence.');return;}
  setSelection(prev=>[...prev,{id:row.id,version:row.version,sku:String(row.data.sku)}]);setTag('');setMessage('');
 }
 async function lookupCompletedTag(){
  if(!ready||pending||ctl.current||!receiptTag.trim())return;
  const all=stock.filter(r=>r.tenantId===tenantId&&(r.kind==='stock_item'||r.kind==='owned_stock_item')&&typeof r.data.sku==='string');
  const matched=findHandoffTag(all.map(r=>({id:r.id,sku:String(r.data.sku)})),receiptTag);
  const row=matched.status==='unique'?all.find(r=>r.id===matched.id):null;
  if(!row||row.kind!=='stock_item'||!['picked_up','donated'].includes(row.status)){setReceipt(null);setMessage('Scan a unique completed pickup or donation tag.');return;}
  const abort=new AbortController();ctl.current=abort;setBusy(true);setReceipt(null);setMessage('');
  try{
   const res=await fetch(path+'?'+new URLSearchParams({stockId:row.id,stockVersion:String(row.version)}),{credentials:'same-origin',cache:'no-store',signal:abort.signal,headers:{'X-Tenant-Id':tenantId}});
   const body=await res.json();if(abort.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok||!uuid.test(body.requestId)||!verified(body,tenantId,body.requestId,undefined,true)||body.consignorId!==row.data.consignorId||body.bin!==row.data.binCode||body.handoffOn!==row.data.handoffOn||(body.disposition==='donated')!==(row.status==='donated')||body.lines.filter((l:Evidence)=>l.id===row.id&&l.sku===row.data.sku&&l.resultingVersion===row.version).length!==1)throw Error('Unverified');
   setReceipt(body);setReceiptTag('');setMessage('Exact original custody receipt recovered from the completed tag. Nothing was changed.');
  }catch{if(!abort.signal.aborted&&getActiveTenantId()===tenantId)setMessage('The original batch receipt was not confirmed for this tag. No stock was changed.');}
  finally{ctl.current=null;if(!abort.signal.aborted)setBusy(false);}
 }
 async function work(mode:'preview'|'save'|'check'){
  if(!ready||ctl.current)return;
  const command=mode==='preview'&&fresh&&first&&!pending?{requestId:crypto.randomUUID(),consignorId:String(first.data.consignorId),bin:String(first.data.binCode),handoffOn:date,handoffReference:reference.trim(),handoffRecipient:recipient.trim(),selection,...(donationMode?{donationAuthorization:authorization.trim()}:{})}:pending?.command;
  if(mode==='preview'&&(!command||!date||!reference.trim()||!recipient.trim()||donationMode&&!authorization.trim())||mode==='save'&&(!pending||!command||!checked||uncertain||!fresh||!!command.donationAuthorization&&!donationEnabled))return;
  const requestId=mode==='check'?(pending?.command.requestId??lookup.trim()):command!.requestId;if(!uuid.test(requestId))return;
  const abort=new AbortController();ctl.current=abort;setBusy(true);setMessage('');
  try{
   const operation=mode!=='check'&&command?.selection.length===1?path.replace(/-batch$/,'-single'):path;
   const res=await fetch(operation+(mode==='preview'?'/preview':mode==='check'?'?requestId='+encodeURIComponent(requestId):''),{credentials:'same-origin',cache:'no-store',signal:abort.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(mode==='check'?{}:{method:'POST',body:JSON.stringify(mode==='preview'?command:{command,previewDigest:pending!.preview.previewDigest,confirmed:true})})});
   const body=await res.json();if(abort.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok){if(mode==='save'&&[400,401,403,404,409].includes(res.status)){setPending(null);setChecked(false);setMessage('The exact handback was rejected. Refresh and review current custody.');return;}throw new Error('Unconfirmed');}
   if(!verified(body,tenantId,requestId,command,mode!=='preview')||mode!=='preview'&&pending&&body.previewDigest!==pending.preview.previewDigest)throw new Error('Unverified');
   if(mode==='preview'){setPending({command:command!,preview:body});setChecked(false);return;}
   setReceipt(body);setPending(null);setUncertain(false);setChecked(false);setSelection([]);setReference('');setRecipient('');setLookup('');setAuthorization('');setDonation(false);setMessage(body.disposition==='donated'?'Exact original donation receipt verified. This is historical custody, not a tax certificate.':'Exact original pickup receipt verified. This is a completed handback record, not current inventory.');onReload();
  }catch{if(!abort.signal.aborted){if(mode==='save')setUncertain(true);setMessage(mode==='preview'?'Could not verify current custody. Nothing was recorded.':'Original receipt not confirmed. Check the original request without repeating the handback.');}}
  finally{ctl.current=null;if(!abort.signal.aborted)setBusy(false);}
 }
 return <details ref={desk} style={panel}><summary>Record multiple pickups together (2–8)</summary><p>Single-tag pickup is also supported with the same exact preview and evidence; donations still require two or more. Manager only. Scan items physically handed to the same authorized recipient for one consignor and the same last recorded named bin. Frozen written terms and original notice are required. No notice or payment. Donation requires elapsed original expiry, separate written approval and an actual completed handoff.</p>
  {donationEnabled?<label><input type="checkbox" checked={donationMode} disabled={locked} onChange={e=>{setDonation(e.target.checked);setAuthorization('');setMessage('');}}/> Record authorized donation instead of pickup</label>:<p>Reviewed donation batches are not enabled. Previously recorded receipts remain readable.</p>}
  <form style={panel} onSubmit={e=>{e.preventDefault();scan(tag);}}><label>Scan another exact pickup tag <input value={tag} disabled={locked||selection.length>=8} maxLength={48} autoComplete="off" onChange={e=>setTag(e.target.value)}/></label><button type="submit" style={button} disabled={locked||!tag.trim()||selection.length>=8}>Add pickup tag</button></form>
  {selection.length>0&&<><p>Selected bin: {first?String(first.data.binCode):'Refresh original custody'}</p><ul>{selection.map((line,i)=><li key={line.id}>{line.sku} — {current[i]?.title??'Changed; remove and rescan'} <button type="button" style={button} disabled={locked} onClick={()=>setSelection(prev=>prev.filter(x=>x.id!==line.id))}>Remove {line.sku}</button></li>)}</ul></>}
  <label>Actual handback date (UTC) <input type="date" value={date} disabled={locked} onChange={e=>setDate(e.target.value)}/></label><label>Actual handback reference <input value={reference} maxLength={90} disabled={locked} onChange={e=>setReference(e.target.value)}/></label><label>Actual authorized recipient <input value={recipient} maxLength={80} disabled={locked} onChange={e=>setRecipient(e.target.value)}/></label>
  {donationMode&&<label>Written donation authorization reference covering every selected tag <input value={authorization} maxLength={90} disabled={locked} onChange={e=>setAuthorization(e.target.value)}/></label>}
  {!pending&&<button type="button" style={button} disabled={locked||!fresh||!date||!reference.trim()||!recipient.trim()||donationMode&&!authorization.trim()} onClick={()=>void work('preview')}>{donationMode?'Review exact donation batch':'Review exact pickup batch'}</button>}
  {pending&&<section style={panel}><strong>{pending.command.donationAuthorization?'Verified original donation evidence':'Verified original pickup evidence'}</strong><p>{pending.command.handoffOn} UTC · {pending.command.handoffReference} · {pending.command.handoffRecipient}</p><ul>{pending.preview.lines.map(line=><li key={line.id}>{line.sku} — {line.title} · notice {line.noticeOn} · due {line.due}{pending.command.donationAuthorization&&<>; original expiry {line.expiresOn}; terms {line.termsReference}; notice record {line.noticeReference}</>}</li>)}</ul>{pending.command.donationAuthorization&&<p>Written authorization: {pending.command.donationAuthorization}. Actual custody only, not a legal or tax certificate.</p>}<label><input type="checkbox" checked={checked} disabled={!ready||uncertain||!fresh||!!pending.command.donationAuthorization&&!donationEnabled} onChange={e=>setChecked(e.target.checked)}/> {pending.command.donationAuthorization?'I verified separate written authorization for every tag, the original terms and actual completed donation to this recipient.':'I verified each physical tag and authorized recipient; all listed items were actually handed back.'}</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||!checked||uncertain||!fresh||!!pending.command.donationAuthorization&&!donationEnabled} onClick={()=>void work('save')}>Record {pending.command.selection.length} {pending.command.donationAuthorization?'donations':'pickups'} atomically</button><small>Original request: {pending.command.requestId}</small>{uncertain?<button type="button" style={button} disabled={!ready} onClick={()=>void work('check')}>{pending.command.donationAuthorization?'Check original donation receipt':'Check original pickup receipt'}</button>:<button type="button" style={button} disabled={!ready} onClick={()=>{setPending(null);setChecked(false);}}>Cancel review</button>}</section>}
  {!pending&&<><form style={panel} onSubmit={e=>{e.preventDefault();void lookupCompletedTag();}}><label>Scan completed custody tag for original receipt <input value={receiptTag} onChange={e=>setReceiptTag(e.target.value)} maxLength={48} disabled={!ready} autoComplete='off'/></label><button type='submit' style={button} disabled={!ready||!receiptTag.trim()}>Recover original pickup receipt by tag</button></form><label>Original pickup request ID <input value={lookup} onChange={e=>setLookup(e.target.value)} disabled={!ready}/></label><button type="button" style={button} disabled={!ready||!uuid.test(lookup.trim())} onClick={()=>void work('check')}>Load original pickup receipt</button></>}
  {message&&<p>{message}</p>}{receipt&&<section><strong>Recorded {receipt.disposition==='donated'?'donation':'pickup'} receipt {receipt.receiptId}</strong><p>{receipt.disposition==='donated'?'Historical donation:':'Historical handback:'} {receipt.handoffOn} UTC · bin {receipt.bin} · request {receipt.requestId}</p><ul>{receipt.lines.map(line=><li key={line.id}>{line.sku} — recorded custody version {line.resultingVersion}{receipt.disposition==='donated'&&<>; original expiry {line.expiresOn}; terms {line.termsReference}; notice {line.noticeReference}</>}</li>)}</ul>{receipt.disposition==='donated'&&<p>Written authorization: {receipt.donationAuthorization}. Historical custody only, no tax certificate.</p>}</section>}
 </details>;
}
