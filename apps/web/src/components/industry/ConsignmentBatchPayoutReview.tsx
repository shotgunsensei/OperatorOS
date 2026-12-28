'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {latestPayoutStatement} from './consignment-payout-exact-receipt';

type Pin={statementId:string;version:number;sourceDigest:string};
type Row=Pin&{consignorId:string;consignorLabel:string;month:string;periodThrough:string;openingCents:number;
  salePayableCents:number;recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number;
  unpaidCents:number;paidAfterCents:number;reversedAfterCents:number;openItemCount:number};
type Packet={tenantId:string;asOf:string;snapshot:string;rows:Row[];totalUnpaidCents:number;disposition:'review-only'};
const url='/api/modules/consignment/industry-operations/payout-batch-review';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const exact=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&
  Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const archiveCents=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents'] as const;
const currentCents=['unpaidCents','paidAfterCents','reversedAfterCents','openItemCount'] as const;
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(c:number)=>usd.format(c/100);
const pin=(row:IndustryRecord):Pin|null=>uuid.test(row.id)&&row.version===1&&typeof row.data.sourceDigest==='string'&&sha.test(row.data.sourceDigest)?
  {statementId:row.id,version:row.version,sourceDigest:row.data.sourceDigest}:null;
function eligible(statements:IndustryRecord[],tenantId:string){
  const scoped=statements.filter(row=>row.tenantId===tenantId&&row.kind==='period_statement');
  const parties=[...new Set(scoped.flatMap(row=>typeof row.data.consignorId==='string'&&uuid.test(row.data.consignorId)?[row.data.consignorId]:[]))];
  return parties.flatMap(party=>{
    const row=latestPayoutStatement(scoped,tenantId,party);
    return row&&pin(row)&&archiveCents.every(key=>exact(row.data[key]))?[row]:[];
  }).sort((a,b)=>String(a.data.consignorTitle??'').localeCompare(String(b.data.consignorTitle??''))||a.id.localeCompare(b.id));
}
function verified(value:unknown,tenantId:string,selected:IndustryRecord[]):value is Packet{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const p=value as Partial<Packet>;
  if(Object.keys(p).length!==6||p.tenantId!==tenantId||p.disposition!=='review-only'||typeof p.snapshot!=='string'||!sha.test(p.snapshot)||
    !day(p.asOf)||!Array.isArray(p.rows)||p.rows.length!==selected.length||!exact(p.totalUnpaidCents)||p.totalUnpaidCents<0)return false;
  let total=BigInt(0);
  for(let i=0;i<selected.length;i++){
    const source=selected[i],r=p.rows[i],original=pin(source);
    if(!original||!r||Object.keys(r).length!==17||r.statementId!==original.statementId||r.version!==original.version||
      r.sourceDigest!==original.sourceDigest||r.consignorId!==source.data.consignorId||r.month!==source.data.month||
      r.periodThrough!==source.data.periodThrough||!day(r.periodThrough)||r.periodThrough>=p.asOf||
      typeof r.consignorLabel!=='string'||r.consignorLabel.length<1||r.consignorLabel.length>72||/[\x00-\x1f\x7f]/.test(r.consignorLabel)||
      !archiveCents.every(k=>exact(r[k])&&r[k]===source.data[k])||!currentCents.every(k=>exact(r[k])&&r[k]>=0)||
      r.adjustmentCents!==0||r.salePayableCents<0||r.recordedPaidCents<0||r.recordedReturnCents<0||r.closingCents<0||r.openItemCount>2000)return false;
    if(BigInt(r.openingCents)+BigInt(r.salePayableCents)-BigInt(r.recordedPaidCents)-BigInt(r.recordedReturnCents)+BigInt(r.adjustmentCents)!==BigInt(r.closingCents)||
      BigInt(r.unpaidCents)+BigInt(r.paidAfterCents)+BigInt(r.reversedAfterCents)!==BigInt(r.closingCents))return false;
    total+=BigInt(r.unpaidCents);
  }
  return total===BigInt(p.totalUnpaidCents);
}
function fileText(packet:Packet){
  const lines=['Consignment multi-consignor payout review working copy',
    'Not payout authorization. No funds were moved, recorded or sent.',
    'Only identified unpaid shares in these selected closed periods. Not an all-shop balance or a bank reconciliation.',
    'Verified UTC date: '+packet.asOf,'Snapshot SHA-256: '+packet.snapshot,''];
  for(const r of packet.rows){
    lines.push(r.consignorLabel+' · '+r.month,'Consignor: '+r.consignorId,'Archive: '+r.statementId+' · version '+r.version,
      'Source SHA-256: '+r.sourceDigest,'Closed through: '+r.periodThrough,
      'Opening payable: '+r.openingCents+' cents','Sale shares: '+r.salePayableCents+' cents',
      'Recorded external payouts through close: '+r.recordedPaidCents+' cents','Recorded returns through close: '+r.recordedReturnCents+' cents',
      'Corrections: '+r.adjustmentCents+' cents','Closed payable: '+r.closingCents+' cents',
      'Recorded payouts after close: '+r.paidAfterCents+' cents','Recorded reversals after close: '+r.reversedAfterCents+' cents',
      'Identified unpaid shares: '+r.unpaidCents+' cents ('+money(r.unpaidCents)+') · '+r.openItemCount+' items','');
  }
  lines.push('Verified selected unpaid shares: '+packet.totalUnpaidCents+' cents ('+money(packet.totalUnpaidCents)+')',
    'Recheck the current evidence and separate finance approval before any outside action. Do not use this file to record a payout.');
  return lines.join('\n')+'\n';
}
export default function ConsignmentBatchPayoutReview({tenantId,statements}:{tenantId:string;statements:IndustryRecord[]}){
  const [selected,setSelected]=useState<string[]>([]),[result,setResult]=useState<{key:string;packet:Packet}>(),
    [busy,setBusy]=useState(false),[error,setError]=useState('');
  const archives=eligible(statements,tenantId);
  const selectedRows=archives.filter(row=>selected.includes(row.id)).sort((a,b)=>a.id.localeCompare(b.id));
  const pins=selectedRows.map(row=>pin(row)!);
  const key=JSON.stringify([tenantId,pins]),current=useRef(key);current.current=key;
  const abort=useRef<AbortController|null>(null);
  const matching=selected.length===selectedRows.length;
  const packet=result?.key===key&&matching&&getActiveTenantId()===tenantId?result.packet:undefined;
  useEffect(()=>{abort.current?.abort();setBusy(false);setError('');return()=>abort.current?.abort();},[key]);
  function choose(id:string,checked:boolean){
    setResult(undefined);setSelected(old=>checked?[...old,id]:old.filter(value=>value!==id));
  }
  async function check(download=false){
    if(!matching||pins.length<2||pins.length>8||busy)return;
    const prior=download?packet:undefined;
    if(download&&!prior)return;
    abort.current?.abort();setResult(undefined);setError('');
    if(getActiveTenantId()!==tenantId){setError('Reselect this shop before opening its payout review.');return;}
    const ctl=new AbortController();abort.current=ctl;setBusy(true);
    try{
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},
        body:JSON.stringify({statements:pins,...(prior?{expectedSnapshot:prior.snapshot}:{})}),cache:'no-store',credentials:'same-origin',signal:ctl.signal});
      if(ctl.signal.aborted||current.current!==key)return;
      const payload:unknown=await response.json();
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Start a fresh review.');
      if(!response.ok)throw new Error(response.status===409?'Selected source evidence changed or requires finance review. No amounts returned.':
        'The exact review is unavailable. No amounts returned.');
      if(!verified(payload,tenantId,selectedRows)||prior&&payload.snapshot!==prior.snapshot)
        throw new Error('The response did not match these exact archives or the reviewed snapshot.');
      if(download){
        const href=URL.createObjectURL(new Blob([fileText(payload)],{type:'text/plain;charset=utf-8'}));
        const link=document.createElement('a');link.href=href;link.download='consignment-selected-payout-review.txt';
        link.hidden=true;document.body.append(link);link.click();setTimeout(()=>{URL.revokeObjectURL(href);link.remove();},1000);
      }
      setResult({key,packet:payload});
    }catch(e){if(!ctl.signal.aborted&&current.current===key)setError((download?'No file downloaded. ':'')+(e instanceof Error?e.message:'The exact review is unavailable.'));}
    finally{if(!ctl.signal.aborted&&current.current===key)setBusy(false);}
  }
  return <details>
    <summary>Review multiple consignor payout balances</summary>
    <section aria-label="Selected payout review" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
      <p>Verify 2–8 latest closed statements at once. Only identified unpaid sale shares in the selected closed periods are shown.
        Corrections, stale records and unresolved differences withhold the entire working copy. This is review only, not payment authorization.</p>
      {archives.length<2?<p>At least two distinct consignors with their current exact closed statements are needed.</p>:
        <fieldset style={{minWidth:0,display:'grid',gap:8}}><legend>Choose latest closed statements</legend>
          {archives.map(row=><label key={row.id} style={{display:'flex',alignItems:'center',gap:8,minHeight:44,minWidth:0}}>
            <input type="checkbox" checked={selected.includes(row.id)} disabled={selected.length>=8&&!selected.includes(row.id)}
              onChange={e=>choose(row.id,e.target.checked)}/>
            <span style={{minWidth:0}}>{String(row.data.consignorTitle??'Consignor')} · {String(row.data.month)} · Archive {row.id.slice(-8)}</span>
          </label>)}
        </fieldset>}
      {!matching&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setSelected([]);setResult(undefined);}}>Clear outdated selection</button>}
      <button type="button" style={buttonStyles.primary} disabled={busy||!matching||pins.length<2||pins.length>8} onClick={()=>void check()}>
        Verify selected payable balances
      </button>
      {busy&&<p role="status">Rechecking all selected source records.</p>}
      {error&&<p role="alert">{error}</p>}
      {packet&&<>
        <p role="status">Verified selected unpaid shares: {money(packet.totalUnpaidCents)}</p>
        <p>Matched {packet.rows.length} selected archives as of {packet.asOf} UTC. No money was moved.</p>
        {packet.rows.map(row=><article key={row.statementId} style={{...cardStyle,padding:space.sm,minWidth:0}}>
          <h3 style={{marginTop:0}}>{row.consignorLabel} · {row.month}</h3>
          <p>Archived close: {money(row.closingCents)}</p>
          <p>Recorded payouts after close: {money(row.paidAfterCents)} · Reversals after close: {money(row.reversedAfterCents)}</p>
          <p>Identified unpaid: {money(row.unpaidCents)} · {row.openItemCount} items</p>
          <details><summary>Exact source and version</summary><p>Archive {row.statementId} · version {row.version}</p><p>Source SHA-256 {row.sourceDigest}</p></details>
        </article>)}
        <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void check(true)}>Download verified working copy</button>
        <p>Every download rechecks the same retained source snapshot. No payout or posting action is available here.</p>
      </>}
    </section>
  </details>;
}
