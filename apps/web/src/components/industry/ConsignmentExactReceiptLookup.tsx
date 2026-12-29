'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {consignmentReceiptCopy} from './consignment-receipt-copy';
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
type Mode='external_reference'|'receipt_id'|'sold_tag';
type Receipt=Parameters<typeof consignmentReceiptCopy>[0];
type Snapshot={receipt:Receipt;snapshotDigest:string};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,sha=/^[a-f0-9]{64}$/;
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
export default function ConsignmentExactReceiptLookup({tenantId,ready,loadedIds,onOpen}:{tenantId:string;ready:boolean;loadedIds:string[];onOpen:(id:string,reference:string)=>void}){
 const [mode,setMode]=useState<Mode>('external_reference'),[reference,setReference]=useState(''),[snapshot,setSnapshot]=useState<Snapshot|null>(null),[format,setFormat]=useState<'standard'|'thermal'>('thermal'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef<AbortController|null>(null);useEffect(()=>()=>running.current?.abort(),[]);
 const exact=mode==='receipt_id'?reference.trim().toLowerCase():reference.trim(),enabled=ready&&getActiveTenantId()===tenantId&&!busy;
 function tagMatches(receipt:Receipt,tag:string){try{const rows=JSON.parse(String(receipt.data.receiptLines));return Array.isArray(rows)&&rows.filter(l=>typeof l.sku==='string'&&l.sku.trim().toUpperCase()===tag.toUpperCase()).length===1;}catch{return false;}}
 function clear(){setSnapshot(null);setError('');setNotice('');}
 async function request(mode:Mode,reference:string,ctl:AbortController){
  const r=await fetch('/api/modules/consignment/industry-operations/checkout-receipt-lookup',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({mode,reference})});
  const d:Snapshot=await r.json();if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!d||!sha.test(d.snapshotDigest)||!d.receipt||!uuid.test(d.receipt.id)||d.receipt.tenantId!==tenantId||(mode==='receipt_id'?d.receipt.id!==reference:mode==='sold_tag'?!tagMatches(d.receipt,reference):String(d.receipt.data.tenderReference).toLowerCase()!==reference.toLowerCase())||!consignmentReceiptCopy(d.receipt,tenantId,format))throw Error('No unique verified original checkout receipt. Check the exact reference, not another tender.');
  return d;
 }
 async function work(download=false){
  if(!enabled||running.current||download&&!snapshot||!download&&(!exact||mode==='receipt_id'&&!uuid.test(exact)||mode==='sold_tag'&&exact.length>48))return;
  const ctl=new AbortController();running.current=ctl;setBusy(true);setError('');setNotice('');
  const original=snapshot;
  if(!download)setSnapshot(null);
  try{const d=await request(download&&mode!=='sold_tag'?'receipt_id':mode,download&&mode!=='sold_tag'?original!.receipt.id:exact,ctl);if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(download){if(d.snapshotDigest!==original!.snapshotDigest)throw Error('Original receipt evidence changed. Reopen and review before downloading.');const doc=consignmentReceiptCopy(d.receipt,tenantId,format);if(!doc)throw Error('Original receipt cannot be printed.');const url=URL.createObjectURL(new Blob([doc],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='original-checkout-copy-'+d.receipt.id+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setNotice('Fresh native original receipt verified and downloaded. Open the local copy to print at actual size.');}
   setSnapshot(d);
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId){setSnapshot(null);setError(e instanceof Error?e.message:'Original receipt unavailable.');}}finally{if(running.current===ctl){running.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 return <section style={panel} aria-label="Exact original receipt lookup" data-testid="consignment-exact-receipt-lookup"><strong>Find and reprint an original checkout anywhere in this shop</strong><small>Search the native saved receipt, not just the currently loaded list. If the customer has no receipt reference, use the exact original sold or returned item tag. Read-only and freshly verified; no register, refund or payment action.</small>
 <form onSubmit={e=>{e.preventDefault();void work();}} style={{display:'grid',gap:8}}><label>Lookup by<select style={field} value={mode} disabled={!enabled} onChange={e=>{clear();setMode(e.target.value as Mode);setReference('');}}><option value="external_reference">Exact external receipt reference</option><option value="receipt_id">Original OperatorOS receipt ID</option><option value="sold_tag">Exact sold or returned item tag</option></select></label><label>Original receipt reference or ID<input style={field} value={reference} maxLength={mode==='sold_tag'?48:90} disabled={!enabled} onChange={e=>{clear();setReference(e.target.value);}} autoComplete="off"/></label><button type="submit" style={{...buttonStyles.primary,minHeight:44}} disabled={!enabled||!exact||mode==='receipt_id'&&!uuid.test(exact)}>{busy?'Verifying original receipt…':'Find exact native receipt'}</button></form>
 {snapshot&&ready&&<section style={panel}><strong>{String(snapshot.receipt.data.tenderReference)} · {String(snapshot.receipt.data.recordedOn)} UTC</strong><span>{String(snapshot.receipt.data.itemCount)} items · {money(Number(snapshot.receipt.data.recordedTenderCents))} originally recorded</span><small>Original native sale record. This does not show the current amount due, payment settlement, or return eligibility.</small><label>Copy format<select style={field} value={format} disabled={!enabled} onChange={e=>setFormat(e.target.value as 'standard'|'thermal')}><option value="thermal">80 mm receipt paper</option><option value="standard">Standard paper</option></select></label><button style={{...buttonStyles.secondary,minHeight:44}} type="button" disabled={!enabled} onClick={()=>void work(true)}>Reverify and download exact original receipt</button>{loadedIds.includes(snapshot.receipt.id)&&<button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>onOpen(snapshot.receipt.id,String(snapshot.receipt.data.tenderReference))}>Open loaded native receipt for review</button>}</section>}
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</section>;
}
