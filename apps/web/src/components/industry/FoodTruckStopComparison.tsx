'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodRegisterStation,type FoodStopComparison,type FoodStopComparisonFilter} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {exactReviewedComparisonTotals} from './food-stop-comparison-totals';
import FoodTruckStationPair from './FoodTruckStationPair';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const input={display:'block',width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const money=(cents:string|number|null)=>{
  if(cents===null||!/^-?\d+$/.test(String(cents)))return 'Not available';
  const n=BigInt(cents),a=n<0n?-n:n;
  return (n<0n?'−':'')+'$'+(a/100n).toLocaleString('en-US')+'.'+(a%100n).toString().padStart(2,'0');
};
const reasons={
  reviewed:'Current manager-reviewed register closeout.',
  other_station:'Withheld: this stop also uses a different or missing station drawer.',
  refunds_unallocated:'Withheld: cash refunds cannot be separated into item sales, tax and tips.',
  needs_review:'Withheld: this stop lacks a current, reconciled manager review.',
  overlap:'Withheld: drawer windows overlap, repeat, or are invalid.',
} as const;

export default function FoodTruckStopComparison({tenant}:{tenant:string}){
  const [stations,setStations]=useState<FoodRegisterStation[]|null>(null);
  const [next,setNext]=useState<string|null>(null);
  const [discovery,setDiscovery]=useState<FoodStopComparison|null>(null);
  const [filter,setFilter]=useState<FoodStopComparisonFilter|null>(null);
  const [selected,setSelected]=useState<string[]>([]);
  const [report,setReport]=useState<FoodStopComparison|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const run=async(task:()=>Promise<void>)=>{
    if(lock.current)return;lock.current=true;setError('');setBusy(true);
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not verify selected closeouts.');}
    finally{lock.current=false;setBusy(false);}
  };
  function loadStations(after?:string){void run(async()=>{
    const result=await api.stations(tenant,after);
    setStations(before=>after?[...(before??[]),...result.stations]:result.stations);setNext(result.nextCursor);
  });}
  const clear=()=>{setDiscovery(null);setFilter(null);setSelected([]);setReport(null);};
  function discover(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=new FormData(e.currentTarget),input={
      stationId:String(form.get('station')??''),from:String(form.get('from')??''),through:String(form.get('through')??''),
    };
    clear();
    void run(async()=>{const data=await api.compareFoodStops(tenant,input);setFilter(input);setDiscovery(data);});
  }
  function compare(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!filter||selected.length<2||selected.length>8)return;
    setReport(null);
    void run(async()=>{setReport(await api.compareFoodStops(tenant,filter,selected));});
  }
  return <><FoodTruckStationPair tenant={tenant}/><details><summary>Compare closed stops</summary>
    <section aria-label="Compare closed stops" style={panel}>
      <h3>Compare closed stops</h3>
      <p>Compare current reviewed cash closeouts from one truck register (station). Dates are the recorded local stop dates. This is register cash, not whole-stop profit or card revenue.</p>
      {error&&<p role="alert">{error}</p>}
      {!stations&&<button type="button" style={button} disabled={busy} onClick={()=>loadStations()}>Load comparison stations</button>}
      {stations?.length===0&&<p>No register stations are available.</p>}
      {next&&<button type="button" style={button} disabled={busy} onClick={()=>loadStations(next)}>More comparison stations</button>}
      {!!stations?.length&&<form aria-label="Find stops to compare" style={panel} onSubmit={discover} onChange={clear}>
        <label>Comparison station<select name="station" style={input} defaultValue="" required disabled={busy}>
          <option value="">Choose a truck register</option>{stations.map(station=><option key={station.id} value={station.id}>{station.label}</option>)}
        </select></label>
        <label>From local date<input name="from" type="date" style={input} required disabled={busy}/></label>
        <label>Through local date<input name="through" type="date" style={input} required disabled={busy}/></label>
        <button style={button} disabled={busy}>Find closed stops</button>
      </form>}
      {discovery&&<>
        <p>{discovery.window.from} through {discovery.window.through} · {discovery.station.label}</p>
        {discovery.truncated&&<p>Showing the latest 50 closed stops. Narrow the dates to find an older stop.</p>}
        {discovery.candidates.length<2?<p>Find at least two closed stops with links to this station.</p>:
          <form aria-label="Choose closed stops" style={panel} onSubmit={compare}>
            <p>Select 2–8 stops. A blocked stop prevents a combined result.</p>
            {discovery.candidates.map(stop=><label key={stop.id}>
              <input type="checkbox" checked={selected.includes(stop.id)} disabled={busy||(selected.length>=8&&!selected.includes(stop.id))}
                onChange={e=>{const checked=e.currentTarget.checked;setReport(null);setSelected(values=>checked?[...values,stop.id]:values.filter(id=>id!==stop.id));}}/>
              {' '}{stop.localDate} · {stop.title}
            </label>)}
            <button style={button} disabled={busy||selected.length<2}>Compare selected stops</button>
          </form>}
      </>}
      {report&&<>
        <p role="status">{exactReviewedComparisonTotals(report.totals)?'All selected closeouts are reviewed and non-overlapping.':'Combined totals withheld. Review the flagged stops below.'}</p>
        {exactReviewedComparisonTotals(report.totals)&&<section aria-label="Reviewed comparison totals">
          <h4>Reviewed comparison totals</h4>
          <dl>
            <dt>Original applied cash</dt><dd>{money(report.totals.grossCents)}</dd>
            <dt>Cash refunds</dt><dd>{money(report.totals.refundCents)}</dd>
            <dt>Cash after refunds</dt><dd>{money(report.totals.netAfterRefundsCents)}</dd>
            <dt>Original sales before taxes and tips</dt><dd>{money(report.totals.originalItemSalesCents)}</dd><dt>Original taxes</dt><dd>{money(report.totals.originalTaxCents)}</dd><dt>Original tips</dt><dd>{money(report.totals.originalTipCents)}</dd>
            <dt>Classified item / tax / tip refunds</dt><dd>{money(report.totals.refundItemCents)} / {money(report.totals.refundTaxCents)} / {money(report.totals.refundTipCents)}</dd>
            <dt>Net item sales before tax and tips</dt><dd>{money(report.totals.beforeTaxAndTipsCents)}</dd><dt>Net tax</dt><dd>{money(report.totals.taxCents)}</dd><dt>Net tips</dt><dd>{money(report.totals.tipCents)}</dd>
            <dt>Recorded direct food</dt><dd>{money(report.totals.foodCents)}</dd><dt>Recorded labor</dt><dd>{money(report.totals.laborCents)}</dd><dt>Recorded direct fees</dt><dd>{money(report.totals.feesCents)}</dd>
            <dt>Existing reviewed register contribution</dt><dd>{money(report.totals.reviewedContributionCents)}</dd>
          </dl>
        </section>}
        {report.rows.map(row=><article key={row.id} aria-label={row.title+' register closeout'} style={panel}>
          <h4>{row.title}</h4>
          <p>{row.localDate} · {row.drawerCount} closed {row.drawerCount===1?'drawer':'drawers'}</p>
          <p>{reasons[row.status]}</p>
          {row.cash?<dl>
            <dt>Original applied cash</dt><dd>{money(row.cash.grossCents)}</dd>
            <dt>Cash refunds</dt><dd>{money(row.cash.refundCents)}</dd>
            <dt>Net taxes</dt><dd>{money(row.cash.taxCents)}</dd>
            <dt>Net tips</dt><dd>{money(row.cash.tipCents)}</dd>
            <dt>Reviewed register contribution</dt><dd>{money(row.reviewedContributionCents)}</dd>
          </dl>:row.status==='refunds_unallocated'&&row.separatelyRecordedRefundCents!==null&&
            <p>Cash refunds recorded separately: {money(row.separatelyRecordedRefundCents)}</p>}
        </article>)}
      </>}
    </section>
  </details></>;
}
