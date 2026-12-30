import type {FoodCateringCase} from './auth';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const canonicalTime=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const whole=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
const escapes:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escape=(text:string)=>text.replace(/[&<>"']/g,value=>escapes[value]??value);
const usd=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const date=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
const fail=()=>new Error('The exact approved quote could not be verified. Reopen the inquiry before printing or downloading.');

/** Only the native immutable quote/inquiry fields; never project private costing, actors or prep readiness. */
export function cateringQuoteDocumentBasis(value:FoodCateringCase){
  const i=value?.inquiry,q=value?.quote;
  if(!i||!q||value.withdrawal||!uuid.test(i.id)||!uuid.test(q.requestId)||!q.managerApproved||q.managerApproved!==true||
    typeof i.reference!=='string'||! /^[A-Z0-9][A-Z0-9-]{1,39}$/.test(i.reference)||!whole(i.headcount,1,5000)||
    !canonicalTime(i.createdAt)||!canonicalTime(i.serviceAt)||!canonicalTime(q.approvedAt)||!canonicalTime(q.prepDueAt)||
    i.createdAt>q.approvedAt||q.approvedAt>=q.prepDueAt||q.prepDueAt>=i.serviceAt||
    !Array.isArray(q.lines)||q.lines.length<1||q.lines.length>20||!whole(q.subtotalCents,1,100_000_000))throw fail();
  const lines=q.lines.map(line=>{
    if(!line||typeof line.item!=='string'||line.item.trim()!==line.item||!line.item.length||line.item.length>60||
       /[\x00-\x1f\x7f@]/.test(line.item)||!['hot','cold','pack'].includes(line.lane)||!whole(line.quantity,1,5000)||!whole(line.unitCents,0,999999))throw fail();
    return {item:line.item,lane:line.lane,quantity:line.quantity,unitCents:line.unitCents,lineCents:line.quantity*line.unitCents};
  });
  if(lines.reduce((sum,line)=>sum+BigInt(line.lineCents),0n)!==BigInt(q.subtotalCents))throw fail();
  return {inquiryId:i.id,reference:i.reference,headcount:i.headcount,createdAt:i.createdAt,serviceAt:i.serviceAt,quoteId:q.requestId,
    approvedAt:q.approvedAt,prepDueAt:q.prepDueAt,subtotalCents:q.subtotalCents,lines};
}
export type CateringQuoteDocumentBasis=ReturnType<typeof cateringQuoteDocumentBasis>;
export function exactCateringQuoteDocument(expected:FoodCateringCase,observed:FoodCateringCase){
  const prior=cateringQuoteDocumentBasis(expected),fresh=cateringQuoteDocumentBasis(observed);
  if(JSON.stringify(prior)!==JSON.stringify(fresh))throw fail();
  return fresh;
}

/** Safe standalone document with print layout. Date/time and money come exclusively from the verified approved source. */
export function foodCateringQuoteDocument(basis:CateringQuoteDocumentBasis){
  const rows=basis.lines.map((line,index)=>`<tr><td><span class="index">${index+1}.</span> ${escape(line.item)}</td><td class="num" data-label="Quantity">${line.quantity}</td><td class="num" data-label="Unit price">${usd(line.unitCents)}</td><td class="amount num" data-label="Line amount">${usd(line.lineCents)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Catering quote ${escape(basis.reference)}</title><style>
@page{size:letter;margin:0.55in}*{box-sizing:border-box}html{background:#eef2f4;color:#142631;font:14px Arial,Helvetica,sans-serif}body{margin:0;padding:18px}.sheet{max-width:8.5in;padding:28px;margin:auto;background:#fff;border:1px solid #d5e0e6;border-radius:10px;overflow-wrap:anywhere}.header{background:#173746;color:#fff;padding:22px;border-top:5px solid #ca9b4e;border-radius:5px;display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px}.header small{display:block;color:#e5edf0;font-weight:bold;letter-spacing:1px;text-transform:uppercase}h1{font-size:30px;margin:5px 0 0;line-height:1.1}.badge{border:1px solid #d4b675;padding:7px 12px;color:#fff;font-size:12px;font-weight:bold;letter-spacing:.5px}.facts{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:22px 0}.fact{border-left:3px solid #ca9b4e;padding:8px 10px;background:#f5f7f8}.fact span{display:block;font-size:12px;color:#4c616e;margin-bottom:4px}.fact strong{font-size:14px}.version{font-size:11px;color:#536774;margin:10px 0 22px}h2{margin:0 0 10px;font-size:18px}table{width:100%;border-collapse:collapse;table-layout:fixed}th{background:#e5edf0;color:#233d4b;font-weight:bold;text-align:left;font-size:12px;padding:10px}td{padding:12px 10px;border-bottom:1px solid #d9e3e7;vertical-align:top}.index{color:#5b6c76;font-size:11px}.num{text-align:right;font-variant-numeric:tabular-nums}.amount{font-weight:bold}th:first-child{width:46%}th:nth-child(2){width:12%}th:nth-child(3),th:nth-child(4){width:21%}.subtotal{margin:18px 0;padding:16px;background:#eef4f3;border-left:5px solid #2d766b;display:flex;justify-content:space-between;gap:12px;align-items:center;font-weight:bold}.subtotal strong{font-size:22px;white-space:nowrap}.notes{background:#f6f7f8;border:1px solid #d5e0e6;padding:16px;margin:18px 0 0;border-radius:5px;line-height:1.5}.notes p{margin:6px 0}.footer{font-size:11px;color:#576c77;margin:18px 0 0}.notes,.subtotal,tr{break-inside:avoid}thead{display:table-header-group}
@media screen and (max-width:520px){body{padding:5px}.sheet{padding:10px;border-radius:0}.header{padding:14px}h1{font-size:23px}.facts{grid-template-columns:1fr;gap:6px;margin:14px 0}.subtotal{flex-wrap:wrap}.subtotal strong{font-size:20px}table,tbody{display:block}thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}tr{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;padding:9px 0;border-bottom:1px solid #d9e3e7}td{border:0;padding:2px;min-width:0;text-align:left!important;font-size:12px}td:first-child{grid-column:1/-1;font-size:14px;font-weight:bold}td[data-label]:before{content:attr(data-label);display:block;color:#536774;font-size:10px;font-weight:normal;margin-bottom:2px}}
@media print{html,body{background:#fff;padding:0;margin:0}.sheet{border:0;padding:0;max-width:none;border-radius:0}.header,.fact,th,.subtotal,.notes{-webkit-print-color-adjust:exact;print-color-adjust:exact}.header{break-inside:avoid}}
</style></head><body><main class="sheet"><header class="header"><div><small>Food truck catering</small><h1>Catering quote</h1></div><span class="badge">USD · QUOTE ONLY</span></header>
<section class="facts" aria-label="Quote details"><div class="fact"><span>Quote reference</span><strong>${escape(basis.reference)}</strong></div><div class="fact"><span>Internally approved</span><strong>${date(basis.approvedAt)}</strong></div><div class="fact"><span>Requested service</span><strong>${date(basis.serviceAt)}</strong></div><div class="fact"><span>Requested headcount</span><strong>${basis.headcount}</strong></div></section>
<p class="version">Immutable approved quote ID: ${escape(basis.quoteId)}</p><h2>Itemized quote</h2><table aria-label="Approved quote items"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line amount</th></tr></thead><tbody>${rows}</tbody></table>
<div class="subtotal"><span>Approved quote subtotal (USD)</span><strong>${usd(basis.subtotalCents)}</strong></div><section class="notes" aria-label="Quote limitations"><h2>Quote information</h2><p>Expiration date: not recorded. The requested service date is not confirmed booking or proof of quote validity.</p><p>Taxes and fees: not included or determined in this approved subtotal. No final amount due is stated.</p><p>This document is a quote only, not an invoice, payment or deposit receipt, signature, or customer acceptance. It does not establish that any money is due or was received.</p></section><p class="footer">Generated from the immutable approved quote. Retain the reference and quote ID for review.</p></main></body></html>`;
}
