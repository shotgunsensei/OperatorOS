'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentTenderLedger from './ConsignmentTenderLedger';
import {getActiveTenantId} from '@/lib/auth';

const path='/api/modules/consignment/industry-operations/period-journal';
const labels={sales:'Native sale receipts',returns:'Native outside return receipts',saleBasisCents:'Recorded item sale basis',externalTaxCents:'Entered external tax',drawerLinkedCashCents:'Drawer-linked recorded cash',unlinkedCashCents:'Unlinked recorded cash',externalCardCents:'Recorded external card',refundCents:'Outside refunds recorded',refundCashCents:'Reviewed outside cash',refundCardCents:'Reviewed outside card',refundCreditCents:'Documented outside credit',refundUnknownCents:'Unresolved refund medium',consignorReversalCents:'Recorded consignor share reversals',shopReversalCents:'Recorded shop share reversals'} as const;
type Totals=Record<keyof typeof labels,number>;
type Preview={from:string;through:string;digest:string;totals:Totals};
const today=()=>new Date().toISOString().slice(0,10);
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function valid(v:Preview,from:string,through:string){
  const t=v?.totals;
  return v?.from===from&&v.through===through&&/^[a-f0-9]{64}$/.test(v.digest)&&!!t&&Object.keys(labels).every(k=>Number.isSafeInteger(t[k as keyof Totals])&&t[k as keyof Totals]>=0)&&
    t.sales+t.returns<=500&&t.saleBasisCents+t.externalTaxCents===t.drawerLinkedCashCents+t.unlinkedCashCents+t.externalCardCents&&
    t.refundCents===t.refundCashCents+t.refundCardCents+t.refundCreditCents+t.refundUnknownCents&&t.refundCents===t.consignorReversalCents+t.shopReversalCents;
}
export default function ConsignmentPeriodJournal({tenantId}:{tenantId:string}){
  const [from,setFrom]=useState(today),[through,setThrough]=useState(today),[preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  function change(set:(v:string)=>void,v:string){active.current?.abort();set(v);setPreview(null);setError('');setBusy(false);}
  async function read(download:boolean){
    active.current?.abort();const controller=new AbortController();active.current=controller;setBusy(true);setError('');
    const p=preview;if(!download)setPreview(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Choose the original tenant again.');
      const q=new URLSearchParams({from,through});if(download){if(!p||!valid(p,from,through))throw new Error('Review this date window first.');q.set('digest',p.digest);}
      const res=await fetch(path+(download?'.csv':'')+'?'+q,{cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
      if(!res.ok){const value=await res.json().catch(()=>({}));throw new Error(value.error||'The exact native journal is unavailable.');}
      if(download&&p){
        const text=await res.text(),[head,window]=text.split('\r\n');
        if(!res.headers.get('content-type')?.startsWith('text/csv')||res.headers.get('x-consignment-journal-digest')!==p.digest||!head?.startsWith('kind,from_utc,through_utc,journal_sha256,')||!window?.startsWith(['window',from,through,p.digest].join(',')+','))throw new Error('Export does not match the reviewed original window.');
        if(getActiveTenantId()!==tenantId||controller.signal.aborted)return;
        const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='native-consignment-'+from+'-'+through+'.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
      }else{
        const v=await res.json();if(!valid(v,from,through))throw new Error('Journal totals or date scope do not match.');
        if(getActiveTenantId()===tenantId&&!controller.signal.aborted)setPreview(v);
      }
    }catch(e){if(!controller.signal.aborted){setPreview(null);setError(e instanceof Error?e.message:'Unable to check the original journal.');}}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  return <><section aria-label="Native sales and outside returns journal" style={{...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
    <h2>Native sales and outside returns journal</h2><p>Review up to 31 UTC days and 500 native records for your accountant. Original sale basis is recorded item proceeds, not pre-discount gross. Only native dated receipts are included; manual sales, imports, taxes on returns, fees, balances and settlement are outside this journal.</p>
    <p>Drawer-linked receipts are not a drawer close. Outside refunds are not subtracted from a cash count or assumed to use the original tender. Unknown refund medium remains separate. This report records no refund or accounting posting.</p>
    <label>From UTC <input type="date" value={from} max={today()} onChange={e=>change(setFrom,e.target.value)}/></label>
    <label>Through UTC <input type="date" value={through} min={from} max={today()} onChange={e=>change(setThrough,e.target.value)}/></label>
    <button type="button" style={buttonStyles.secondary} disabled={busy||!from||!through} onClick={()=>void read(false)}>Review exact native period</button>
    {busy&&<p role="status">Checking original evidence.</p>}{error&&<p role="alert">{error}</p>}
    {preview&&<><strong>Verified native records for this window</strong><dl>{Object.entries(labels).map(([key,label])=><div key={key}><dt>{label}</dt><dd>{key.endsWith('Cents')?usd.format(preview.totals[key as keyof Totals]/100):preview.totals[key as keyof Totals]}</dd></div>)}</dl>
      <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void read(true)}>Download verified native period CSV</button></>}
  </section><ConsignmentTenderLedger tenantId={tenantId}/></>;
}
