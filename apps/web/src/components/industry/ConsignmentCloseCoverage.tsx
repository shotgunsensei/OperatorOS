'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {pinArchive,verifyPin,closeCoverage,recheckArchiveCoverage} from './consignment-close-coverage';

const whole=new Intl.NumberFormat('en-US');
function money(cents:number){const amount=BigInt(Math.abs(cents));return (cents<0?'-$':'$')+
  whole.format(amount/BigInt(100))+'.'+String(amount%BigInt(100)).padStart(2,'0');}
export default function ConsignmentCloseCoverage({tenantId,statements,onInspect}:{
  tenantId:string;statements:IndustryRecord[];onInspect:(id:string)=>void
}){
  const [month,setMonth]=useState('');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const [result,setResult]=useState<{key:string;verified:boolean[]}>();
  const [working,setWorking]=useState(false);
  const active=useRef<AbortController|null>(null);
  const [error,setError]=useState('');
  const scoped=statements.filter(row=>row.tenantId===tenantId);
  const rows=scoped.filter(row=>row.status==='closed'&&row.data.month===month);
  const months=[...new Set(scoped.flatMap(row=>typeof row.data.month==='string'&&/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(row.data.month)?[row.data.month]:[]))].sort().reverse();
  const pairs=rows.flatMap(row=>{const pin=pinArchive(row);return pin?[{row,pin}]:[]});
  const unique=pairs.filter(({pin})=>rows.filter(row=>row.data.consignorId===pin.consignorId).length===1);
  const suffixCounts=new Map<string,number>();
  for(const {pin} of unique){
    const suffix=pin.id.slice(-8);
    suffixCounts.set(suffix,(suffixCounts.get(suffix)??0)+1);
  }
  const archiveRef=(id:string)=>suffixCounts.get(id.slice(-8))===1?id.slice(-8):id;
  const term=query.trim().toLowerCase();
  const matches=unique.filter(({row,pin})=>!term||String(row.data.consignorTitle??'Consignor').toLowerCase().includes(term)||
    pin.id===term||(/^[a-f0-9]{6,12}$/.test(term)&&pin.id.endsWith(term)));
  const matchedIds=new Set(matches.map(({pin})=>pin.id));
  const visible=unique.filter(({pin})=>matchedIds.has(pin.id)||selected.includes(pin.id));
  const pins=selected.flatMap(id=>{const hit=unique.find(({pin})=>pin.id===id);return hit?[hit.pin]:[]});
  const key=JSON.stringify([tenantId,month,pins]);
  const currentKey=useRef(key);currentKey.current=key;
  const coverage=result?.key===key&&pins.length===selected.length?closeCoverage(pins,result.verified):null;
  useEffect(()=>{
    active.current?.abort();setWorking(false);setError('');
    return ()=>active.current?.abort();
  },[key]);
  async function run(onlyUnknown=false){
    if(pins.length!==selected.length||!closeCoverage(pins,pins.map(()=>false)))return;
    const prior=onlyUnknown&&result?.key===key&&coverage?.unknown?result.verified:undefined;
    if(onlyUnknown&&!prior)return;
    active.current?.abort();setResult(undefined);setError('');
    if(getActiveTenantId()!==tenantId){setError('Reselect this shop before checking archived closes.');return;}
    const ctl=new AbortController();active.current=ctl;setWorking(true);
    try{
      const checked=await recheckArchiveCoverage(pins,prior,async pin=>{
        try{
          const response=await fetch('/api/modules/consignment/industry-operations/payable-proof/'+encodeURIComponent(pin.id)+'?offset=0',{
            headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal,
          });
          if([401,403].includes(response.status))return 'denied';
          return response.ok&&verifyPin(pin,await response.json())?'verified':'unknown';
        }catch{return 'unknown';}
      });
      if(ctl.signal.aborted||currentKey.current!==key)return;
      if(getActiveTenantId()!==tenantId){setError('The shop changed. Reselect it before checking archived closes.');return;}
      if(checked.denied){setError('Access changed. No archive amounts were shown.');return;}
      setResult({key,verified:checked.verified});
    }finally{if(!ctl.signal.aborted)setWorking(false);}
  }
  return <details>
    <summary>Compare archived closes across consignors</summary>
    <section aria-label="Selected archived close coverage">
      <p>Verify 2–8 distinct consignors for one closed month. This checks only the selected archives, not current amounts due, holds, or payout authority.</p>
      <label>Month for close coverage <select value={month} onChange={e=>{setMonth(e.target.value);setQuery('');setSelected([]);setResult(undefined);}}>
        <option value="">Choose a month</option>{months.map(value=><option key={value}>{value}</option>)}
      </select></label>
      {month&&<>
        <p>{rows.length} loaded archives in this month; {rows.length-unique.length} have missing or conflicting archive evidence and cannot be selected.</p>
        <label style={{display:'grid',gap:4,maxWidth:420}}>Find archived closes
          <input type="search" value={query} maxLength={120} onChange={e=>setQuery(e.target.value)} placeholder="Consignor name or archive reference"
            style={{minHeight:44,minWidth:0,maxWidth:'100%'}}/>
        </label>
        <p role="status">{matches.length===0?'No matching archives in this month.':`${matches.length} matching ${matches.length===1?'archive':'archives'}`}{' '}Selected archives stay visible when filtered.</p>
        <fieldset><legend>Select archived closes</legend>
          {visible.map(({row})=><label key={row.id} style={{display:'flex',alignItems:'center',gap:8,minHeight:44,overflowWrap:'anywhere'}}>
            <input type="checkbox" checked={selected.includes(row.id)} disabled={selected.length>=8&&!selected.includes(row.id)}
              onChange={e=>{const checked=e.target.checked;setResult(undefined);setSelected(old=>checked?[...old,row.id]:old.filter(id=>id!==row.id));}}/>
            <span style={{minWidth:0}}>{String(row.data.consignorTitle??'Consignor')} · Archive {archiveRef(row.id)}
              {!matchedIds.has(row.id)&&<small style={{display:'block'}}>Selected outside this filter</small>}
            </span>
          </label>)}
        </fieldset>
        {pins.length!==selected.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setSelected([]);setResult(undefined);}}>Clear changed selection</button>}
        <button type="button" style={buttonStyles.primary} disabled={working||pins.length<2||pins.length!==selected.length} onClick={()=>void run()}>
          Verify selected archived closes ({selected.length}/8)
        </button>
        {!!coverage?.unknown&&<button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void run(true)}>
          Recheck only unknown archives
        </button>}
      </>}
      {working&&<p role="status">Checking retained archive evidence.</p>}
      {error&&<p role="alert">{error}</p>}
      {coverage&&result&&<>
        <p>{coverage.known} verified · {coverage.unknown} unknown of {selected.length} selected closes</p>
        {coverage.totals?<ul>
          <li>Verified positive archived closes: {money(coverage.totals.positive)}</li>
          <li>Verified negative archived closes: {money(coverage.totals.negative)}</li>
        </ul>:<p>Combined amounts withheld: not all selected evidence could support an exact total.</p>}
        <ul>{pins.map((pin,index)=><li key={pin.id}>
          {String(rows.find(row=>row.id===pin.id)?.data.consignorTitle??'Consignor')}: {result.verified[index]?'Verified archive':'Unknown evidence'}
          {' '}<button type="button" style={buttonStyles.secondary} aria-label={`Inspect statement sources for archive ${archiveRef(pin.id)}`} onClick={()=>onInspect(pin.id)}>Inspect statement sources <small>{archiveRef(pin.id)}</small></button>
        </li>)}</ul>
      </>}
    </section>
  </details>;
}
