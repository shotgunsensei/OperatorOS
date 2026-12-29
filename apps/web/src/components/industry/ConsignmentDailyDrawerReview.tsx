'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/drawer-day-review';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'}),sha=/^[a-f0-9]{64}$/,id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Close={closeId:string;closeVersion:number;shiftOn:string;closedOn:string;receiptDigest:string;journalDigest:string;totals:{receiptCount:number;itemCount:number;saleBasisCents:number;externalTaxCents:number;cashTenderCents:number;openingCents:number;expectedCents:number;countedCents:number;varianceCents:number}};
type Row={shiftId:string;shiftVersion:number;state:'open'|'unverified'|'verified'|'voided';close:Close|null;voided?:{reference:string;voidedOn:string}};
type Totals={drawerCount:number;receiptCount:number;itemCount:number;saleBasisCents:number;externalTaxCents:number;cashTenderCents:number;shortageCents:number;overageCents:number};
type Preview={date:string;complete:boolean;digest:string|null;orphanCount:number;rows:Row[];totals:Totals|null};
const safe=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function verified(value:Preview,date:string){
 if(!value||value.date!==date||typeof value.complete!=='boolean'||!safe(value.orphanCount)||!Array.isArray(value.rows)||value.rows.length>50||new Set(value.rows.map(r=>r.shiftId)).size!==value.rows.length)return false;
 const sum:Totals={drawerCount:0,receiptCount:0,itemCount:0,saleBasisCents:0,externalTaxCents:0,cashTenderCents:0,shortageCents:0,overageCents:0};
 for(const row of value.rows){if(!id.test(row.shiftId)||!safe(row.shiftVersion))return false;if(row.state==='voided'){if(row.close!==null||row.shiftVersion!==2||!row.voided||!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(row.voided.reference)||!/^20\d{2}-\d{2}-\d{2}$/.test(row.voided.voidedOn)||row.voided.voidedOn<date)return false;continue;}if(row.state==='open'||row.state==='unverified'){if(row.close!==null||value.complete)return false;continue;}
  const c=row.close,t=c?.totals;if(row.state!=='verified'||!c||!t||!id.test(c.closeId)||!safe(c.closeVersion)||c.shiftOn!==date||!sha.test(c.journalDigest)||!sha.test(c.receiptDigest)||![t.receiptCount,t.itemCount,t.saleBasisCents,t.externalTaxCents,t.cashTenderCents,t.openingCents,t.expectedCents,t.countedCents].every(safe)||t.saleBasisCents+t.externalTaxCents!==t.cashTenderCents||t.expectedCents!==t.openingCents+t.cashTenderCents||t.varianceCents!==t.countedCents-t.expectedCents)return false;
  sum.drawerCount++;sum.receiptCount+=t.receiptCount;sum.itemCount+=t.itemCount;sum.saleBasisCents+=t.saleBasisCents;sum.externalTaxCents+=t.externalTaxCents;sum.cashTenderCents+=t.cashTenderCents;sum.shortageCents+=Math.max(0,-t.varianceCents);sum.overageCents+=Math.max(0,t.varianceCents);
 }
 return value.complete?!!value.totals&&value.orphanCount===0&&value.rows.length>0&&typeof value.digest==='string'&&sha.test(value.digest)&&Object.keys(sum).every(k=>value.totals![k as keyof Totals]===sum[k as keyof Totals]):value.digest===null&&value.totals===null;
}
export default function ConsignmentDailyDrawerReview({tenantId}:{tenantId:string}){
 const [date,setDate]=useState(new Date().toISOString().slice(0,10)),[preview,setPreview]=useState<Preview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef<AbortController|null>(null);useEffect(()=>()=>request.current?.abort(),[]);
 async function run(download=false){
  if(request.current||getActiveTenantId()!==tenantId||!date||(download&&(!preview?.complete||!preview.digest)))return;
  const ctl=new AbortController();request.current=ctl;setBusy(true);setError('');if(!download)setPreview(null);
  try{const params=new URLSearchParams({date,...(download?{digest:preview!.digest!}:{})});const response=await fetch(path+(download?'.csv':'')+'?'+params,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal});if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok)throw Error('Daily drawer evidence changed or could not be verified. Reopen the exact shift date.');
   if(!download){const value=await response.json();if(!verified(value,date))throw Error('Daily drawer response did not match exact evidence.');setPreview(value);return;}
   if(response.headers.get('X-Consignment-Day-Digest')!==preview!.digest)throw Error('The export does not match the reviewed daily digest.');
   const blob=await response.blob();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='consignment-drawer-day-'+date+'.csv';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenantId){setError(e instanceof Error?e.message:'Could not verify daily evidence.');if(download)setPreview(null);}}finally{if(request.current===ctl)request.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <details style={panel}><summary>Review all cash drawers for one shift day</summary><p>Use the original UTC shift date, not closing date. Only native drawer-linked receipts are included. Opening floats may be reused and are never summed as a deposit. Shortages and overages stay separate; this is not financial clearance.</p>
 <label>Original UTC shift date<input type="date" value={date} disabled={busy} onChange={e=>{setDate(e.target.value);setPreview(null);setError('');}}/></label>
 <button type="button" disabled={busy||!date} style={buttonStyles.secondary} onClick={()=>void run()}>Verify daily cash drawer evidence</button>
 {error&&<p role="alert">{error}</p>}{preview&&<section style={panel} aria-label="Daily cash drawer evidence"><strong>{preview.rows.length} original shift(s) · {preview.complete?'Complete retained source proof':'Incomplete or no retained shifts'}</strong>
 {!preview.complete&&<p role="status">Whole-day totals and export are withheld until every original shift closes or has verified empty-opening correction evidence. {preview.orphanCount>0?`${preview.orphanCount} unmatched source record(s) need review.`:''}</p>}
 {preview.rows.map(r=><section style={panel} key={r.shiftId}><strong>Shift {r.shiftId.slice(-8)} · {r.state}</strong>{r.voided&&<span>Empty opening voided without cash activity · {r.voided.reference} · {r.voided.voidedOn} UTC</span>}{r.close&&<><span>Closed {r.close.closedOn} · {r.close.totals.receiptCount} linked receipt(s)</span><span>Cash {usd(r.close.totals.cashTenderCents)} · counted {usd(r.close.totals.countedCents)} · variance {usd(r.close.totals.varianceCents)}</span></>}</section>)}
 {preview.totals&&<><strong>Recorded linked cash {usd(preview.totals.cashTenderCents)}</strong><span>Sale basis {usd(preview.totals.saleBasisCents)} · external tax {usd(preview.totals.externalTaxCents)}</span><span>Shortages {usd(preview.totals.shortageCents)} · overages {usd(preview.totals.overageCents)}</span><button type="button" disabled={busy} style={buttonStyles.primary} onClick={()=>void run(true)}>Download exact reviewed day CSV</button></>}
 </section>}</details>;
}
