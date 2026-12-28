import type {FoodCateringCase} from './auth';
import {cateringQuoteDocumentBasis} from './food-catering-quote-document';

type Deposit={revision:number;targetCents:number;dueAt:string;reference:string;recordedAt:string};
type Line={item:string;quantity:number;unitCents:number;lineCents:number};
export type CateringInvoiceDraft={tenantId:string;inquiryId:string;quoteId:string;inquiryReference:string;serviceAt:string;
  approvedAt:string;headcount:number;subtotalCents:number;lines:Line[];acceptance:{receiptId:string;reference:string;method:'in_person'|'phone';recordedAt:string};
  depositState:'planning_only'|'not_recorded'|'unavailable';deposit:Deposit|null;taxCents:null;feeCents:null;recordedReceivedCents:null;
  actualOutstandingCents:null;finalInvoiceCents:null;disposition:'internal_finance_draft_not_issued';reviewDigest:string;sourceRechecked:boolean};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ref=/^[A-Z0-9][A-Z0-9-]{5,39}$/;
const canonical=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const fail=()=>new Error('The exact finance draft could not be verified. Reopen the inquiry and review again.');

export function exactCateringInvoiceDraft(raw:CateringInvoiceDraft,tenant:string,source:FoodCateringCase,recheck:boolean){
  const q=cateringQuoteDocumentBasis(source);
  if(!raw||raw.tenantId!==tenant||raw.inquiryId!==q.inquiryId||raw.quoteId!==q.quoteId||raw.inquiryReference!==q.reference||
    raw.serviceAt!==q.serviceAt||raw.approvedAt!==q.approvedAt||raw.headcount!==q.headcount||raw.subtotalCents!==q.subtotalCents||
    raw.disposition!=='internal_finance_draft_not_issued'||raw.sourceRechecked!==recheck||!/^[a-f0-9]{64}$/.test(raw.reviewDigest)||
    [raw.taxCents,raw.feeCents,raw.recordedReceivedCents,raw.actualOutstandingCents,raw.finalInvoiceCents].some(v=>v!==null)||
    !Array.isArray(raw.lines)||raw.lines.length!==q.lines.length||raw.lines.some((l,i)=>!l||l.item!==q.lines[i].item||l.quantity!==q.lines[i].quantity||
      l.unitCents!==q.lines[i].unitCents||l.lineCents!==q.lines[i].lineCents))throw fail();
  const w=raw.acceptance,d=raw.deposit;
  if(!w||!uuid.test(w.receiptId)||!ref.test(w.reference)||!['in_person','phone'].includes(w.method)||!canonical(w.recordedAt)||
    w.recordedAt<q.approvedAt||w.recordedAt>=q.serviceAt||!['planning_only','not_recorded','unavailable'].includes(raw.depositState)||
    (raw.depositState==='planning_only')!==!!d||(!d&&raw.deposit!==null)||
    (d&&(!bounded(d.revision,1,2147483647)||!bounded(d.targetCents,1,q.subtotalCents)||!ref.test(d.reference)||
      !canonical(d.dueAt)||!canonical(d.recordedAt)||d.dueAt<=d.recordedAt||d.dueAt>=q.serviceAt)))throw fail();
  return raw;
}
export function sameCateringInvoiceDraft(before:CateringInvoiceDraft,after:CateringInvoiceDraft){
  return JSON.stringify({...before,sourceRechecked:false})===JSON.stringify({...after,sourceRechecked:false});
}
export const cateringDraftMoney=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const escape=(s:string)=>s.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]??ch));
const date=(s:string)=>s.slice(0,16).replace('T',' ')+' UTC';
/** Static printable handoff; no customer delivery, executable code, invoice number, payment or amount due. */
export function cateringInvoiceDraftDocument(d:CateringInvoiceDraft){
  if(!d.sourceRechecked)throw fail();
  const lines=d.lines.map((l,i)=>`<tr><td>${i+1}. ${escape(l.item)}</td><td>${l.quantity}</td><td>${cateringDraftMoney(l.unitCents)}</td><td>${cateringDraftMoney(l.lineCents)}</td></tr>`).join('');
  const deposit=d.deposit?`<p>Planned deposit target: <strong>${cateringDraftMoney(d.deposit.targetCents)}</strong> by ${date(d.deposit.dueAt)} (revision ${d.deposit.revision}, reference ${escape(d.deposit.reference)}). This target is not a received payment and has not been deducted.</p>`:
    `<p>Deposit planning: ${d.depositState==='unavailable'?'not available in this workspace':'no reviewed target recorded'}. Actual deposit received is unknown.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Internal finance draft ${escape(d.inquiryReference)}</title><style>@page{size:letter;margin:.55in}*{box-sizing:border-box}body{font:14px Arial,Helvetica,sans-serif;background:#eef2f4;color:#142631;margin:0;padding:14px}main{max-width:8.5in;background:white;border:1px solid #d5e0e6;padding:24px;margin:auto;overflow-wrap:anywhere}header{background:#173746;color:#fff;border-top:5px solid #ca9b4e;padding:16px}h1{margin:4px 0;font-size:26px}h2{font-size:18px}.alert{background:#fff5d7;border-left:4px solid #ca9b4e;padding:12px}.facts{display:grid;grid-template-columns:1fr 1fr;gap:8px}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #d5e0e6;text-align:left}th{background:#e5edf0}td:not(:first-child),th:not(:first-child){text-align:right}.subtotal{font-size:20px;background:#eef4f3;padding:12px;font-weight:bold}section,tr{break-inside:avoid}@media(max-width:520px){main{padding:10px}th,td{padding:4px;font-size:12px}.facts{grid-template-columns:1fr}}@media print{body{background:white;padding:0}main{border:0;padding:0}header,.alert,.subtotal{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body><main><header><small>Food truck catering · Finance preparation</small><h1>Internal invoice preparation draft — NOT ISSUED</h1></header>
<p class="alert">For internal finance review only. Not an invoice, payment request, customer signature, receipt, confirmed booking, or authorization to collect funds.</p><div class="facts"><p>Inquiry reference: <strong>${escape(d.inquiryReference)}</strong><br>Requested service: ${date(d.serviceAt)}<br>Requested headcount: ${d.headcount}</p><p>Frozen quote approval: ${date(d.approvedAt)}<br>Manager-witnessed acceptance: ${date(d.acceptance.recordedAt)} (${d.acceptance.method==='phone'?'phone':'in person'})<br>Acceptance reference: ${escape(d.acceptance.reference)}</p></div>
<h2>Witnessed quote lines</h2><table><thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Line amount</th></tr></thead><tbody>${lines}</tbody></table><p class="subtotal">Approved subtotal (USD): ${cateringDraftMoney(d.subtotalCents)}</p>
<h2>Deposit and unresolved billing terms</h2>${deposit}<ul><li>Taxes: unknown; not determined in the quote.</li><li>Fees: unknown; not determined in the quote.</li><li>Actual payments received: unverified.</li><li>Final invoice total and actual balance: unverified; no amount due stated.</li></ul><p>Finance must independently reconcile tax, fees, actual tender evidence, invoice terms and service status before issuing any invoice.</p><p>Original quote ID: ${escape(d.quoteId)}<br>Witness receipt ID: ${escape(d.acceptance.receiptId)}<br>Reviewed source digest: ${escape(d.reviewDigest)}</p></main></body></html>`;
}
