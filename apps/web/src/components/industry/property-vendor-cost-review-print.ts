/** A redacted, inert one-page record. Every inserted field is validated before interpolation. */
export type VendorCostReview={reviewId:string;jobId:string;quoteCents:number;invoiceCents:number;varianceCents:number;
 reviewedAt:string;sourceDigest:string;sourceSeal:string};
const id=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const time=/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const limit=100_000_000;
const money=(n:number)=>(n<0?'-':'')+'$'+Math.floor(Math.abs(n)/100)+'.'+String(Math.abs(n)%100).padStart(2,'0');
export function renderVendorCostReview(r:VendorCostReview):string{
 if(!r||typeof r.reviewId!=='string'||!id.test(r.reviewId)||typeof r.jobId!=='string'||!id.test(r.jobId)||
   typeof r.sourceDigest!=='string'||!hash.test(r.sourceDigest)||typeof r.sourceSeal!=='string'||!hash.test(r.sourceSeal)||
   typeof r.reviewedAt!=='string'||!time.test(r.reviewedAt)||!Number.isFinite(Date.parse(r.reviewedAt))||
   new Date(r.reviewedAt).toISOString()!==r.reviewedAt||!Number.isSafeInteger(r.quoteCents)||r.quoteCents<1||r.quoteCents>limit||
   !Number.isSafeInteger(r.invoiceCents)||r.invoiceCents<0||r.invoiceCents>limit||r.varianceCents!==r.invoiceCents-r.quoteCents){
   throw new Error('Invalid exact reviewed work-cost data');
 }
 return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Internal vendor work-cost review</title><style>body{margin:2rem auto;padding:0 1rem;max-width:46rem;font:15px system-ui;color:#161616}dt{font-weight:700}dd{margin:0 0 0.8rem;overflow-wrap:anywhere}header{border-bottom:1px solid #444}@media print{body{margin:0;padding:0}}</style></head>
<body><header><h1>Internal vendor work-cost review</h1><p>Independently reviewed. Authorized staff only.</p></header>
<main><dl><dt>Work reference</dt><dd>${r.jobId}</dd><dt>Closeout review reference</dt><dd>${r.reviewId}</dd>
<dt>Recorded quote (USD)</dt><dd>${money(r.quoteCents)}</dd><dt>Recorded invoice (USD)</dt><dd>${money(r.invoiceCents)}</dd>
<dt>Invoice minus quote (USD)</dt><dd>${money(r.varianceCents)}</dd><dt>Reviewed at UTC</dt><dd>${r.reviewedAt}</dd>
<dt>Exact comparison digest</dt><dd>${r.sourceDigest}</dd><dt>Internal evidence fingerprint</dt><dd>${r.sourceSeal}</dd></dl>
<p>This confirms internal review of the selected comparison only. No paid status, funds transfer, amount due, tax advice, or accounting entry is asserted.</p></main></body></html>`;
}
