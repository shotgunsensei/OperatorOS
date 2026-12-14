'use client';

import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodRegisterStation,type FoodStationPair,type FoodStationPairInput} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const panel={...cardStyle,minWidth:0,display:'grid',gap:8,padding:12,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.secondary,minHeight:46} as const;
const field={display:'block',width:'100%',minHeight:44} as const;
const USD=(value:string)=>{
  const n=BigInt(value),a=n<0n?-n:n;
  return (n<0n?'−':'')+'$'+(a/100n).toLocaleString('en-US')+'.'+(a%100n).toString().padStart(2,'0');
};
const labels={reviewed:'Reviewed',other_station:'Mixed or missing station evidence',refunds_unallocated:'Recorded refund; totals withheld',
  needs_review:'Current signed reconciliation missing',overlap:'Drawer overlap or invalid window'};
type Side='left'|'right';
export default function FoodTruckStationPair({tenant}:{tenant:string}){
  const [stations,setStations]=useState<FoodRegisterStation[]>([]),[after,setAfter]=useState<string|null>();
  const [filter,setFilter]=useState<FoodStationPairInput|null>(null),[discovery,setDiscovery]=useState<FoodStationPair|null>(null);
  const [report,setReport]=useState<FoodStationPair|null>(null),[picks,setPicks]=useState<Record<Side,string[]>>({left:[],right:[]});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const running=useRef(false);
  const run=async(task:()=>Promise<void>)=>{
    if(running.current)return;running.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e&&typeof e==='object'&&'error' in e&&typeof e.error==='string'?e.error:'Could not verify both stations.');}
    finally{running.current=false;setBusy(false);}
  };
  const load=()=>void run(async()=>{
    const page=await api.stations(tenant,after??undefined);
    setStations(current=>[...current,...page.stations.filter(s=>!current.some(old=>old.id===s.id))]);setAfter(page.nextCursor);
  });
  function clear(){setFilter(null);setDiscovery(null);setReport(null);setPicks({left:[],right:[]});}
  function find(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const values=new FormData(event.currentTarget),get=(key:string)=>String(values.get(key)??'');
    const input={left:get('left'),right:get('right'),from:get('from'),through:get('through')};
    clear();
    if(input.left===input.right){setError('Choose two different stations.');return;}
    void run(async()=>{const response=await api.compareFoodStationPair(tenant,input);setFilter(input);setDiscovery(response);});
  }
  function compare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!filter||!picks.left.length||!picks.right.length)return;
    setReport(null);
    void run(async()=>setReport(await api.compareFoodStationPair(tenant,filter,picks)));
  }
  return <details><summary>Compare two stations</summary>
    <section aria-label="Compare two stations" style={panel}>
      <h3>Compare two stations</h3>
      <p>See reviewed cash closeouts for the same recorded local dates. Select specific stops for both trucks. This is not whole-stop profit or card revenue.</p>
      {error&&<p role="alert">{error}</p>}
      {(after===undefined||after)&&<button type="button" style={button} disabled={busy} onClick={load}>{after?'More stations':'Load truck stations'}</button>}
      {stations.length>=2&&<form aria-label="Find stops for two stations" onSubmit={find} onChange={clear} style={panel}>
        {(['left','right'] as const).map((side,i)=><label key={side}>Station {i+1}
          <select name={side} style={field} required disabled={busy} defaultValue=""><option value="">Choose a truck register</option>
          {stations.map(station=><option key={station.id} value={station.id}>{station.label}</option>)}</select>
        </label>)}
        <label>From local date<input name="from" type="date" style={field} required disabled={busy}/></label>
        <label>Through local date<input name="through" type="date" style={field} required disabled={busy}/></label>
        <button style={button} disabled={busy}>Find closed stops for both stations</button>
      </form>}
      {discovery&&<form aria-label="Select stops for both stations" onSubmit={compare} style={panel}>
        <p>Select one to four closed stops for each station. A blocked stop withholds both sets of totals.</p>
        {(['left','right'] as const).map(side=><fieldset key={side} style={panel}>
          <legend>{discovery[side].station.label}</legend>
          {!discovery[side].candidates.length&&<p>No linked closed stops in this date range.</p>}
          {discovery[side].truncated&&<p>Latest 50 stops only. Narrow the dates to find older stops.</p>}
          {discovery[side].candidates.map(row=><label key={row.id}>
            <input type="checkbox" checked={picks[side].includes(row.id)}
              disabled={busy||picks[side==='left'?'right':'left'].includes(row.id)||(picks[side].length>=4&&!picks[side].includes(row.id))}
              onChange={e=>{const add=e.currentTarget.checked;setReport(null);setPicks(old=>({...old,[side]:add?[...old[side],row.id]:old[side].filter(id=>id!==row.id)}));}}/>
            {' '}{row.localDate} · {row.title}
          </label>)}
        </fieldset>)}
        <button style={button} disabled={busy||!picks.left.length||!picks.right.length}>Compare selected stations</button>
      </form>}
      {report&&<>
        <p role="status">{report.state==='reviewed'?'Both stations have current reviewed closeouts.':report.identityFailure==='receipt_limit'?'Both totals withheld. Narrow the period or select fewer stops.':
          report.identityFailure==='identity_conflict'?'Both totals withheld. The selected stations share or lack exact drawer or receipt evidence.':
          'Both totals withheld. Check the flagged stops.'}</p>
        {(['left','right'] as const).map(side=>{
          const column=report[side];
          return <article key={side} aria-label={column.station.label+' comparison'} style={panel}>
            <h4>{column.station.label}</h4><p>{report.window.from} through {report.window.through}</p>
            {column.totals&&<dl>
              <dt>Original applied cash</dt><dd>{USD(column.totals.grossCents)}</dd>
              <dt>Original sales before tax and tips</dt><dd>{USD(column.totals.beforeTaxAndTipsCents)}</dd>
              <dt>Original tax</dt><dd>{USD(column.totals.taxCents)}</dd>
              <dt>Original tips</dt><dd>{USD(column.totals.tipCents)}</dd>
              <dt>Reviewed register contribution</dt><dd>{USD(column.totals.reviewedContributionCents)}</dd>
            </dl>}
            <ul>{column.rows.map(row=><li key={row.id}>{row.localDate} · {row.title} · {labels[row.status]}</li>)}</ul>
          </article>;
        })}
      </>}
    </section>
  </details>;
}
