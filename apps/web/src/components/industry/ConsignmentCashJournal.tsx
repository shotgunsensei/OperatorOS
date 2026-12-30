'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

const path='/api/modules/consignment/industry-operations/drawer-source-review';
const pane={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
type Archive={shiftOn:string;closedOn:string;receiptDigest:string;receiptCount:number;openingCents:number;recordedCashCents:number;
  expectedCents:number;countedCents:number;varianceCents:number;cashDropCount?:number;cashDropCents?:number};
type Journal={closeId:string;closeVersion:number;shiftOn:string;closedOn:string;receiptDigest:string;journalDigest:string;
  totals:{saleBasisCents:number;externalTaxCents:number;cashTenderCents:number;itemCount:number;receiptCount:number;
    openingCents:number;expectedCents:number;countedCents:number;varianceCents:number;cashDropCount?:number;cashDropCents?:number}};
type Props={tenantId:string;closeId:string;closeVersion:number;archive:Archive;expectedDayJournal?:{journalDigest:string;totals:Journal["totals"]}};

function matches(p:Props,v:Journal){
  const a=p.archive,t=v?.totals;
  return !!t&&v.closeId===p.closeId&&v.closeVersion===p.closeVersion&&v.receiptDigest===a.receiptDigest
    &&digest(v.journalDigest)&&v.shiftOn===a.shiftOn&&v.closedOn===a.closedOn
    &&cents(t.saleBasisCents)&&cents(t.externalTaxCents)&&cents(t.itemCount)&&t.itemCount<=a.receiptCount*8
    &&t.saleBasisCents+t.externalTaxCents===t.cashTenderCents&&t.cashTenderCents===a.recordedCashCents
    &&t.receiptCount===a.receiptCount&&t.openingCents===a.openingCents&&t.expectedCents===a.expectedCents
    &&t.countedCents===a.countedCents&&t.varianceCents===a.varianceCents&&t.cashDropCount===a.cashDropCount&&t.cashDropCents===a.cashDropCents
    &&(!p.expectedDayJournal||(v.journalDigest===p.expectedDayJournal.journalDigest&&Object.entries(p.expectedDayJournal.totals).every(([k,n])=>t[k as keyof Journal["totals"]]===n)));
}
export default function ConsignmentCashJournal(props:Props){
  const {tenantId,closeId,closeVersion,archive}=props;
  const [preview,setPreview]=useState<Journal|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  async function load(download:boolean){
    current.current?.abort();const ctl=new AbortController();current.current=ctl;setBusy(true);setError('');
    const source=preview; if(!download)setPreview(null);
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the original shop and drawer.');
      if(download&&(!source||!matches(props,source)))throw new Error('Review the exact journal before downloading.');
      const query=new URLSearchParams({version:String(closeVersion),receiptDigest:archive.receiptDigest});
      if(download&&source)query.set('journalDigest',source.journalDigest);
      const res=await fetch(path+'/'+encodeURIComponent(closeId)+(download?'/journal.csv':'/journal')+'?'+query,
        {credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId},signal:ctl.signal});
      if(!res.ok){const problem=await res.json().catch(()=>({}));throw new Error(typeof problem.error==='string'?problem.error:'The exact cash journal could not be verified.');}
      if(!download){
        const value=await res.json();
        if(!matches(props,value))throw new Error('The returned journal does not match this sealed drawer.');
        if(!ctl.signal.aborted&&getActiveTenantId()===tenantId)setPreview(value);
      }else if(source){
        const text=await res.text();
        const [header,summary]=text.split('\r\n');
        const pin=['drawer_summary',closeId,String(closeVersion),archive.receiptDigest,source.journalDigest,source.shiftOn,source.closedOn];
        if(!res.headers.get('Content-Type')?.startsWith('text/csv')||res.headers.get('X-Consignment-Journal-Digest')!==source.journalDigest
          ||!header?.startsWith('row_type,close_id,close_version,receipt_seal_sha256,journal_sha256,')
          ||!summary?.startsWith(pin.join(',')+',')||getActiveTenantId()!==tenantId||ctl.signal.aborted)
          throw new Error('The exact export no longer matches the reviewed journal. Reopen the proof.');
        const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
        const a=document.createElement('a');a.href=url;a.download='consignment-cash-journal-'+closeId+'.csv';
        document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
      }
    }catch(e){if(!ctl.signal.aborted){setPreview(null);setError(e instanceof Error?e.message:'The exact cash journal could not be verified.');}}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  const t=preview?.totals;
  return <section aria-label="Sealed cash receipt journal" style={pane}>
    <strong>Cash receipt journal</strong>
    <p style={{margin:0}}>Reconcile only the recorded cash receipts in this sealed drawer. This is not a shop-wide ledger or bank deposit confirmation.</p>
    <p style={{margin:0}}>Recorded item proceeds are the sale basis, not pre-markdown gross. Discounts are not captured; refunds, external cards, fees, consignor liability and bank settlement are outside this journal.</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void load(false)}>Review sealed cash journal</button>
    {busy&&<p role="status">Checking the exact retained journal.</p>}{error&&<p role="alert">{error}</p>}
    {t&&<div style={pane}>
      <strong>Verified journal for this drawer</strong>
      <ul><li>{t.receiptCount} original cash receipts / {t.itemCount} item lines</li>
        <li>Recorded item sale basis: {money(t.saleBasisCents)}</li><li>External tax recorded: {money(t.externalTaxCents)}</li>
        <li>Recorded cash tender: {money(t.cashTenderCents)}</li>
        <li>Opening float: {money(t.openingCents)}</li>{t.cashDropCount!==undefined&&<li>Confirmed cash drops: {money(t.cashDropCents??0)} · {t.cashDropCount} bags</li>}<li>Expected cash: {money(t.expectedCents)}</li>
        <li>Counted cash: {money(t.countedCents)}</li><li>Variance: {money(t.varianceCents)}</li></ul>
      <p style={{margin:0}}>The CSV preserves integer cents and the exact receipt seal and journal digest. It does not post an accounting entry or move funds.</p>
      <button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void load(true)}>Download verified cash journal CSV</button>
    </div>}
  </section>;
}
