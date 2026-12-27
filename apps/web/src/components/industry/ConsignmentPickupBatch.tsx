'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId,type IndustryRecord} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {findHandoffTag} from './consignment-handoff-tag';

type Line={id:string;version:number;sku:string};
type Command={requestId:string;consignorId:string;bin:string;handoffOn:string;handoffReference:string;handoffRecipient:string;selection:Line[]};
type Evidence=Line&{noticeOn:string;due:string;termsId:string;binTransferId:string;title:string;resultingVersion?:number};
type Result={tenantId:string;requestId:string;consignorId:string;bin:string;previewDigest:string;lines:Evidence[];receiptId?:string;handoffOn?:string};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const path='/api/modules/consignment/industry-operations/pickup-batch';
const panel={display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere' as const};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const bin=(v:unknown)=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v)?v:'';
function eligible(row:IndustryRecord){return row.status==='withdrawn'&&typeof row.data.sku==='string'&&uuid.test(String(row.data.consignorId))&&uuid.test(String(row.data.custodyTermsId))&&uuid.test(String(row.data.binTransferId))&&!!bin(row.data.binCode)&&typeof row.data.noticeReference==='string'&&!!row.data.noticeReference&&typeof row.data.pickupDueOn==='string'&&typeof row.data.noticeSentOn==='string';}
function verified(result:Result,tenant:string,requestId:string,command?:Command,receipt=false){
 return result?.tenantId===tenant&&result.requestId===requestId&&uuid.test(result.consignorId)&&!!bin(result.bin)&&/^[a-f0-9]{64}$/.test(result.previewDigest)&&Array.isArray(result.lines)&&result.lines.length>=2&&result.lines.length<=8&&new Set(result.lines.map(x=>x.id)).size===result.lines.length&&result.lines.every(x=>uuid.test(x.id)&&Number.isSafeInteger(x.version)&&x.version>0&&typeof x.sku==='string'&&typeof x.title==='string'&&(!receipt||x.resultingVersion===x.version+1))&&(!receipt||!!result.receiptId&&uuid.test(result.receiptId))&&(!command||result.consignorId===command.consignorId&&result.bin===command.bin&&result.lines.length===command.selection.length&&result.lines.every((x,i)=>x.id===command.selection[i].id&&x.version===command.selection[i].version&&x.sku===command.selection[i].sku)&&(!receipt||result.handoffOn===command.handoffOn));
}
export default function ConsignmentPickupBatch({tenantId,stock,disabled,onReload}:{tenantId:string;stock:IndustryRecord[];disabled:boolean;onReload:()=>void}){
 const [tag,setTag]=useState(''),[selection,setSelection]=useState<Line[]>([]),[date,setDate]=useState(new Date().toISOString().slice(0,10)),[reference,setReference]=useState(''),[recipient,setRecipient]=useState('');
 const [pending,setPending]=useState<{command:Command;preview:Result}|null>(null),[uncertain,setUncertain]=useState(false),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<Result|null>(null),[lookup,setLookup]=useState('');
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
 const rows=stock.filter(r=>r.tenantId===tenantId&&r.kind==='stock_item'),current=selection.map(l=>rows.find(r=>r.id===l.id&&r.version===l.version&&r.data.sku===l.sku&&eligible(r))),first=current[0];
 const fresh=selection.length>=2&&current.every(r=>!!r&&r.data.consignorId===first?.data.consignorId&&r.data.binCode===first?.data.binCode);
 const ready=!disabled&&!busy&&getActiveTenantId()===tenantId,locked=!ready||!!pending;
 function scan(value:string){
  if(locked||selection.length>=8)return;const tags=rows.filter(r=>typeof r.data.sku==='string').map(r=>({id:r.id,sku:String(r.data.sku)})),match=findHandoffTag(tags,value.trim());
  if(match.status!=='unique'){setMessage('Scan one unique exact loaded tag.');return;}
  const row=rows.find(r=>r.id===match.id);if(!row||!eligible(row)||selection.some(l=>l.id===row.id)||selection.length&&(!first||first.data.consignorId!==row.data.consignorId||first.data.binCode!==row.data.binCode)){setMessage('Choose another outstanding item for the same consignor and named bin with frozen custody evidence.');return;}
  setSelection(prev=>[...prev,{id:row.id,version:row.version,sku:String(row.data.sku)}]);setTag('');setMessage('');
 }
 async function work(mode:'preview'|'save'|'check'){
  if(!ready||ctl.current)return;
  const command=mode==='preview'&&fresh&&first&&!pending?{requestId:crypto.randomUUID(),consignorId:String(first.data.consignorId),bin:String(first.data.binCode),handoffOn:date,handoffReference:reference.trim(),handoffRecipient:recipient.trim(),selection}:pending?.command;
  if(mode==='preview'&&(!command||!date||!reference.trim()||!recipient.trim())||mode==='save'&&(!pending||!command||!checked||uncertain||!fresh))return;
  const requestId=mode==='check'?(pending?.command.requestId??lookup.trim()):command!.requestId;if(!uuid.test(requestId))return;
  const abort=new AbortController();ctl.current=abort;setBusy(true);setMessage('');
  try{
   const res=await fetch(path+(mode==='preview'?'/preview':mode==='check'?'?requestId='+encodeURIComponent(requestId):''),{credentials:'same-origin',cache:'no-store',signal:abort.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(mode==='check'?{}:{method:'POST',body:JSON.stringify(mode==='preview'?command:{command,previewDigest:pending!.preview.previewDigest,confirmed:true})})});
   const body=await res.json();if(abort.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok){if(mode==='save'&&[400,401,403,404,409].includes(res.status)){setPending(null);setChecked(false);setMessage('The exact handback was rejected. Refresh and review current custody.');return;}throw new Error('Unconfirmed');}
   if(!verified(body,tenantId,requestId,command,mode!=='preview')||mode!=='preview'&&pending&&body.previewDigest!==pending.preview.previewDigest)throw new Error('Unverified');
   if(mode==='preview'){setPending({command:command!,preview:body});setChecked(false);return;}
   setReceipt(body);setPending(null);setUncertain(false);setChecked(false);setSelection([]);setReference('');setRecipient('');setLookup('');setMessage('Exact original pickup receipt verified. This is a completed handback record, not current inventory.');onReload();
  }catch{if(!abort.signal.aborted){if(mode==='save')setUncertain(true);setMessage(mode==='preview'?'Could not verify current custody. Nothing was recorded.':'Original receipt not confirmed. Check the original request without repeating the handback.');}}
  finally{ctl.current=null;if(!abort.signal.aborted)setBusy(false);}
 }
 return <details style={panel}><summary>Record multiple pickups together (2–8)</summary><p>Manager only. Scan items physically handed to the same authorized recipient for one consignor and the same last recorded named bin. Frozen written terms and original notice are required. No notice, donation or payment.</p>
  <form style={panel} onSubmit={e=>{e.preventDefault();scan(tag);}}><label>Scan another exact pickup tag <input value={tag} disabled={locked||selection.length>=8} maxLength={48} autoComplete="off" onChange={e=>setTag(e.target.value)}/></label><button type="submit" style={button} disabled={locked||!tag.trim()||selection.length>=8}>Add pickup tag</button></form>
  {selection.length>0&&<><p>Selected bin: {first?String(first.data.binCode):'Refresh original custody'}</p><ul>{selection.map((line,i)=><li key={line.id}>{line.sku} — {current[i]?.title??'Changed; remove and rescan'} <button type="button" style={button} disabled={locked} onClick={()=>setSelection(prev=>prev.filter(x=>x.id!==line.id))}>Remove {line.sku}</button></li>)}</ul></>}
  <label>Actual handback date (UTC) <input type="date" value={date} disabled={locked} onChange={e=>setDate(e.target.value)}/></label><label>Actual handback reference <input value={reference} maxLength={90} disabled={locked} onChange={e=>setReference(e.target.value)}/></label><label>Actual authorized recipient <input value={recipient} maxLength={80} disabled={locked} onChange={e=>setRecipient(e.target.value)}/></label>
  {!pending&&<button type="button" style={button} disabled={locked||!fresh||!date||!reference.trim()||!recipient.trim()} onClick={()=>void work('preview')}>Review exact pickup batch</button>}
  {pending&&<section style={panel}><strong>Verified original pickup evidence</strong><p>{pending.command.handoffOn} UTC · {pending.command.handoffReference} · {pending.command.handoffRecipient}</p><ul>{pending.preview.lines.map(line=><li key={line.id}>{line.sku} — {line.title} · notice {line.noticeOn} · due {line.due}</li>)}</ul><label><input type="checkbox" checked={checked} disabled={!ready||uncertain||!fresh} onChange={e=>setChecked(e.target.checked)}/> I verified each physical tag and authorized recipient; all listed items were actually handed back.</label><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready||!checked||uncertain||!fresh} onClick={()=>void work('save')}>Record {pending.command.selection.length} pickups atomically</button><small>Original request: {pending.command.requestId}</small>{uncertain?<button type="button" style={button} disabled={!ready} onClick={()=>void work('check')}>Check original pickup receipt</button>:<button type="button" style={button} disabled={!ready} onClick={()=>{setPending(null);setChecked(false);}}>Cancel review</button>}</section>}
  {!pending&&<><label>Original pickup request ID <input value={lookup} onChange={e=>setLookup(e.target.value)} disabled={!ready}/></label><button type="button" style={button} disabled={!ready||!uuid.test(lookup.trim())} onClick={()=>void work('check')}>Load original pickup receipt</button></>}
  {message&&<p>{message}</p>}{receipt&&<section><strong>Recorded pickup receipt {receipt.receiptId}</strong><p>Historical handback: {receipt.handoffOn} UTC · bin {receipt.bin} · request {receipt.requestId}</p><ul>{receipt.lines.map(line=><li key={line.id}>{line.sku} — recorded custody version {line.resultingVersion}</li>)}</ul></section>}
 </details>;
}
