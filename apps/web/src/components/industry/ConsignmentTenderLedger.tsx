'use client';
import {useState,useRef,useEffect} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
const path='/api/modules/consignment/industry-operations/period-journal/tender-ledger',today=()=>new Date().toISOString().slice(0,10);
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}),money=(n:number)=>usd.format(n/100);
const fields={listedCents:'Original listed items',discountCents:'Recorded discounts',saleBasisCents:'Net item sale basis',externalTaxCents:'Recorded tax',drawerLinkedCashCents:'Drawer-linked cash',unlinkedCashCents:'Unlinked cash',externalCardCents:'Recorded card tender',consignorSalesCents:'Consignor sales share',shopSalesCents:'Shop sales share',refundCents:'Recorded outside refunds',consignorReversalCents:'Consignor share reversals',shopReversalCents:'Shop share reversals',netConsignorMovementCents:'Net consignor share movement',netShopMovementCents:'Net shop share movement'} as const;
type Totals=Record<keyof typeof fields,number>&{sales:number;returns:number;refundCashCents:number;refundCardCents:number;refundCreditCents:number;refundUnknownCents:number};
type Party={consignorId:string;saleCents:number;refundCents:number;shareSalesCents:number;shareReversalCents:number;netShareMovementCents:number};
type Preview={from:string;through:string;digest:string;totals:Totals;consignors:Party[]};
const safe=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n);
function verified(p:Preview,from:string,through:string){
 const t=p?.totals,parties=p?.consignors;
 if(p?.from!==from||p.through!==through||! /^[a-f0-9]{64}$/.test(p.digest)||!t||!Array.isArray(parties)||parties.length>4000||new Set(parties.map(r=>r.consignorId)).size!==parties.length||
   !Object.keys(fields).every(k=>safe(t[k as keyof Totals])&&(k.startsWith('net')||t[k as keyof Totals]>=0))||![t.sales,t.returns,t.refundCashCents,t.refundCardCents,t.refundCreditCents,t.refundUnknownCents].every(n=>safe(n)&&n>=0)||t.sales+t.returns>500)return false;
 const sum=(key:keyof Party)=>parties.reduce((n,r)=>n+Number(r[key]),0);
 return parties.every(r=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.consignorId)&&[r.saleCents,r.refundCents,r.shareSalesCents,r.shareReversalCents].every(n=>safe(n)&&n>=0)&&safe(r.netShareMovementCents)&&r.shareSalesCents-r.shareReversalCents===r.netShareMovementCents)&&
   t.listedCents-t.discountCents===t.saleBasisCents&&t.saleBasisCents+t.externalTaxCents===t.drawerLinkedCashCents+t.unlinkedCashCents+t.externalCardCents&&t.consignorSalesCents+t.shopSalesCents===t.saleBasisCents&&
   t.refundCents===t.refundCashCents+t.refundCardCents+t.refundCreditCents+t.refundUnknownCents&&t.consignorReversalCents+t.shopReversalCents===t.refundCents&&
   t.consignorSalesCents-t.consignorReversalCents===t.netConsignorMovementCents&&t.shopSalesCents-t.shopReversalCents===t.netShopMovementCents&&
   sum('saleCents')===t.saleBasisCents&&sum('refundCents')===t.refundCents&&sum('shareSalesCents')===t.consignorSalesCents&&sum('shareReversalCents')===t.consignorReversalCents&&sum('netShareMovementCents')===t.netConsignorMovementCents;
}
export default function ConsignmentTenderLedger({tenantId}:{tenantId:string}){
 const [from,setFrom]=useState(today),[through,setThrough]=useState(today),[preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const change=(fn:(v:string)=>void,v:string)=>{active.current?.abort();fn(v);setPreview(null);setBusy(false);setError('');};
 async function request(download:boolean){
  if(busy||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setError('');setBusy(true);const p=preview;if(!download)setPreview(null);
  try{
   const q=new URLSearchParams({from,through});if(download){if(!p||!verified(p,from,through))throw new Error('Review exact source movements first.');q.set('digest',p.digest);}
   const res=await fetch(path+(download?'.csv':'')+'?'+q,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
   if(!res.ok)throw new Error('Exact native tender or liability evidence changed or could not be verified. No partial export.');
   if(download&&p){
    const text=await res.text(),[header,window]=text.split('\r\n');
    if(!res.headers.get('content-type')?.startsWith('text/csv')||res.headers.get('x-consignment-ledger-digest')!==p.digest||!header?.startsWith('kind,from_utc,through_utc,ledger_sha256,')||window!==['window',from,through,p.digest].join(','))throw new Error('Export did not match this exact reviewed ledger.');
    if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
    const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='native-tender-ledger-'+from+'-'+through+'.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
   }else{
    const value=await res.json();if(!verified(value,from,through))throw new Error('Tender, shared ledger totals or date scope do not reconcile.');if(!ctl.signal.aborted&&getActiveTenantId()===tenantId)setPreview(value);
   }
  }catch(e){if(!ctl.signal.aborted){setPreview(null);setError(e instanceof Error?e.message:'Exact ledger unavailable.');}}
  finally{if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section aria-label="Native tender-to-ledger reconciliation" style={panel}>
  <h2>Native tender-to-ledger reconciliation</h2><p>One exact period export connects recorded tender, original list price, discounts, tax, net item proceeds and frozen consignor/shop allocation; recorded returns reverse the original shares. Receipt-level tender and item-level allocations are separate rows, so tax and tender are not counted twice.</p>
  <p>This is recorded native activity, not a bank reconciliation, closing payable balance, payout authorization or accounting posting. Manual and imported sales, fees, payouts and unsupported refunds remain outside this report.</p>
  <label>Ledger from UTC <input type="date" value={from} max={today()} onChange={e=>change(setFrom,e.target.value)}/></label>
  <label>Ledger through UTC <input type="date" value={through} min={from} max={today()} onChange={e=>change(setThrough,e.target.value)}/></label>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!from||!through} onClick={()=>void request(false)}>Review exact tender ledger</button>
  {busy&&<p role="status">Verifying original native allocations.</p>}{error&&<p role="alert">{error}</p>}
  {preview&&<><h3>Verified native movement totals</h3><dl>{Object.entries(fields).map(([k,label])=><div key={k}><dt>{label}</dt><dd>{money(preview.totals[k as keyof Totals])}</dd></div>)}</dl>
    <details><summary>Per-consignor share movements ({preview.consignors.length})</summary>{preview.consignors.map(r=><article key={r.consignorId} style={panel}><strong>Consignor {r.consignorId}</strong><span>Sales share {money(r.shareSalesCents)}; original reversals {money(r.shareReversalCents)}; net movement {money(r.netShareMovementCents)}.</span></article>)}</details>
    <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void request(true)}>Download verified tender ledger CSV</button></>}
 </section>;
}
