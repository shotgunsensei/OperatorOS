'use client';
import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import {stationMoney,stationCloseDayCsv,type StationCloseDay} from '@/lib/food-station-close-day';
import FoodTruckDrawerHandoffBatch from './FoodTruckDrawerHandoffBatch';
import FoodTruckShiftDiscrepancy from './FoodTruckShiftDiscrepancy';
import {buttonStyles} from '@/lib/design-tokens';
import {foodBusinessDayWindow} from '@operatoros/sdk/food-register-pricing';
const button={...buttonStyles.secondary,minHeight:44} as const;
const labels={opening:'Opening cash',cash:'Cash applied',movements:'Net cash movements',refunds:'Cash refunds',expected:'Expected cash',
  counted:'Cashier counted',variance:'Count difference'} as const;
const fields=Object.keys(labels) as (keyof typeof labels)[];
const show=(x:string)=>x.replace('T',' ').replace(/\.\d{3}Z$/,' UTC');
export default function FoodTruckStationDayClose({tenant,station}:{tenant:string;station:string}){
  const [day,setDay]=useState(new Date().toISOString().slice(0,10)),[report,setReport]=useState<StationCloseDay|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [mode,setMode]=useState<'utc'|'local'>('utc'),[zone,setZone]=useState('');
  const timezone=mode==='local'?zone.trim():undefined;
  const range=useMemo(()=>mode==='local'&&!timezone?null:foodBusinessDayWindow(day,timezone),[day,mode,timezone]);
  function invalidate(){request.current?.abort();setBusy(false);setReport(null);setError('');}
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[tenant,station]);
  async function load(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!range)return;request.current?.abort();setReport(null);setError('');
    const selected=day,ac=new AbortController();request.current=ac;setBusy(true);
    try{
      const result=await api.stationDailyClose(tenant,station,selected,ac.signal,timezone);
      if(ac.signal.aborted)return;
      if(getActiveTenantId()!==tenant||result.stationId!==station||result.start!==range.start||result.end!==range.end||(timezone&&(result.localDay!==selected||result.timezone!==range.timezone)))throw new Error('Close comparison does not match the selected station and date.');
      setReport(result);
    }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not verify station cash counts.');}
    finally{if(!ac.signal.aborted)setBusy(false);}
  }
  const csv=useMemo(()=>report?stationCloseDayCsv(report,station,day,timezone):null,[report,station,day,timezone]);
  // Never use partial amounts or offset one drawer's discrepancy against another.
  const gross=csv&&report?report.sealed.reduce((basis,row)=>{
    const variance=BigInt(row.variance);
    if(variance<0n){basis.short++;basis.shortage-=variance;}
    if(variance>0n){basis.over++;basis.overage+=variance;}
    return basis;
  },{short:0,over:0,shortage:0n,overage:0n}):null;
  function download(){
    if(!csv)return;
    if(getActiveTenantId()!==tenant){setReport(null);setError('The workspace changed. Reload the station close comparison.');return;}
    const href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');link.href=href;link.download='station-cash-close-'+day+(timezone&&range?'-'+range.timezone.replace(/[^A-Za-z0-9_-]/g,'_'):'')+'.csv';document.body.append(link);
    try{link.click();}finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),60_000);}
  }
  return <details><summary>Station daily cash close</summary>
    <section aria-label="Station daily cash close" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      <p>Compares drawers by their recorded close instant in the explicitly reviewed calendar window. Not proof of a bank deposit or settlement.</p>
      <form onSubmit={e=>void load(e)} style={{display:'grid',gap:6}}>
        <label>Close calendar basis<select value={mode} disabled={busy} onChange={e=>{invalidate();setMode(e.target.value as 'utc'|'local');}}><option value="utc">UTC calendar day</option><option value="local">Named business time zone</option></select></label>
        {mode==='local'&&<><label>Named business time zone<input autoComplete="off" maxLength={64} value={zone} placeholder="America/New_York" disabled={busy} onChange={e=>{invalidate();setZone(e.target.value);}}/></label>
          <div style={{display:'flex',flexWrap:'wrap',gap:6}}>{['America/New_York','America/Chicago','America/Denver','America/Los_Angeles'].map(z=><button type="button" key={z} style={button} disabled={busy} onClick={()=>{invalidate();setZone(z);}}>{z.split('/')[1].replaceAll('_',' ')}</button>)}</div></>}
        <label>{mode==='utc'?'Close date (UTC)':'Close date (business time zone)'} <input type="date" required value={day} onChange={e=>{invalidate();setDay(e.currentTarget.value);}}/></label>
        {range?<p>Reviewed UTC window: {show(range.start)} to {show(range.end)} (end excluded) · {range.timezone}.</p>:<p role="alert">Choose a valid date and explicit named zone. Missing or repeated midnight boundaries are withheld; use UTC or another verified business day.</p>}
        <button type="submit" style={button} disabled={busy||!range}>Compare sealed drawers</button>
      </form>
      {error&&<p role="alert">{error}</p>}
      <FoodTruckDrawerHandoffBatch tenant={tenant} station={station} report={csv?report:null}/>
      {report&&<>
        {report.localDay&&report.timezone&&<strong>Business day {report.localDay} · {report.timezone}</strong>}
        <p>{show(report.start)} to {show(report.end)} (end excluded) · Checked {show(report.observedAt)}</p>
        {report.totals?<dl aria-label="Verified sealed totals">
          {fields.map(key=><div key={key}><dt>{labels[key]}</dt><dd>{stationMoney(report.totals![key])}</dd></div>)}
        </dl>:<p>{report.status==='too_many_drawers'?'Comparison withheld: more than 200 drawers match.':
          report.status==='unverified_drawers'?'Comparison withheld: one or more drawer seals did not reconcile.':'No verified sealed drawers in this reviewed window.'}</p>}
        {csv?<div>
          <button type="button" style={button} onClick={download}>Download verified station cash CSV</button>
          <p>Snapshot at the check time. Only verified sealed cash drawers are exported; open drawers are counted separately, not included in amounts.</p>
        </div>:report.totals?<p>CSV unavailable: the selected station, window, and drawer amounts could not all be verified.</p>:null}
        {gross&&(gross.short>0||gross.over>0)&&<section aria-label="Drawer discrepancies">
          <h4>Review shortages and overages separately</h4>
          <p>{gross.short} short {gross.short===1?'drawer':'drawers'} · {stationMoney(gross.shortage.toString())} total shortage</p>
          <p>{gross.over} over {gross.over===1?'drawer':'drawers'} · {stationMoney(gross.overage.toString())} total overage</p>
          <p>An overage in one drawer does not explain a shortage in another. Document each drawer against its own seal.</p>
        </section>}
        <h4>Verified sealed drawers ({report.sealed.length})</h4>
        {report.sealed.map(row=><article key={row.drawerId}>
          <p>Drawer {row.drawerId} · closed {show(row.closedAt)}</p>
          <p>Expected cash {stationMoney(row.expected)} · Cashier counted {stationMoney(row.counted)} · Difference {stationMoney(row.variance)}</p>
          {csv&&row.variance!=='0'&&<FoodTruckShiftDiscrepancy tenant={tenant} station={station} drawer={row.drawerId} stationSeal={row}/>}
        </article>)}
        <h4>Still open, not counted ({report.open.length})</h4>
        {report.open.map(row=><p key={row.drawerId}>Drawer {row.drawerId} · opened {show(row.openedAt)}{row.isCarryIn?' · Opened before this UTC window':''}</p>)}
        <h4>Unverified, not counted ({report.unverified.length})</h4>
        {report.unverified.map(row=><p key={row.drawerId}>Drawer {row.drawerId} · close or ledger evidence did not match</p>)}
      </>}
    </section>
  </details>;
}
