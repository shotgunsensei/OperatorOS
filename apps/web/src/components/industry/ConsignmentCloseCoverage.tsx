'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
import {pinArchive,verifyPin,closeCoverage} from './consignment-close-coverage';

const whole=new Intl.NumberFormat('en-US');
function money(cents:number){const amount=BigInt(Math.abs(cents));return (cents<0?'-$':'$')+
  whole.format(amount/BigInt(100))+'.'+String(amount%BigInt(100)).padStart(2,'0');}
export default function ConsignmentCloseCoverage({tenantId,statements,onInspect}:{
  tenantId:string;statements:IndustryRecord[];onInspect:(id:string)=>void
}){
  const [month,setMonth]=useState('');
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
  const pins=selected.flatMap(id=>{const hit=unique.find(({pin})=>pin.id===id);return hit?[hit.pin]:[]});
  const key=JSON.stringify([tenantId,month,pins]);
  const currentKey=useRef(key);currentKey.current=key;
  const coverage=result?.key===key&&pins.length===selected.length?closeCoverage(pins,result.verified):null;
  useEffect(()=>{
    active.current?.abort();setWorking(false);setError('');
    return ()=>active.current?.abort();
  },[key]);
  async function run(){
    if(pins.length!==selected.length||!closeCoverage(pins,pins.map(()=>false)))return;
    active.current?.abort();setResult(undefined);setError('');
    if(getActiveTenantId()!==tenantId){setError('Reselect this shop before checking archived closes.');return;}
    const ctl=new AbortController();active.current=ctl;setWorking(true);
    try{
      const verified=await Promise.all(pins.map(async pin=>{
        try{
          const response=await fetch('/api/modules/consignment/industry-operations/payable-proof/'+encodeURIComponent(pin.id)+'?offset=0',{
            headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',signal:ctl.signal,
          });
          return response.ok&&verifyPin(pin,await response.json());
        }catch{return false;}
      }));
      if(ctl.signal.aborted||currentKey.current!==key)return;
      if(getActiveTenantId()!==tenantId){setError('The shop changed. Reselect it before checking archived closes.');return;}
      setResult({key,verified});
    }finally{if(!ctl.signal.aborted)setWorking(false);}
  }
  return <details>
    <summary>Compare archived closes across consignors</summary>
    <section aria-label="Selected archived close coverage">
      <p>Verify 2–8 distinct consignors for one closed month. This checks only the selected archives, not current amounts due, holds, or payout authority.</p>
      <label>Month for close coverage <select value={month} onChange={e=>{setMonth(e.target.value);setSelected([]);setResult(undefined);}}>
        <option value="">Choose a month</option>{months.map(value=><option key={value}>{value}</option>)}
      </select></label>
      {month&&<>
        <p>{rows.length} loaded archives in this month; {rows.length-unique.length} have missing or conflicting archive evidence and cannot be selected.</p>
        <fieldset><legend>Select archived closes</legend>
          {unique.map(({row})=><label key={row.id} style={{display:'block',overflowWrap:'anywhere'}}>
            <input type="checkbox" checked={selected.includes(row.id)} disabled={selected.length>=8&&!selected.includes(row.id)}
              onChange={e=>{const checked=e.target.checked;setResult(undefined);setSelected(old=>checked?[...old,row.id]:old.filter(id=>id!==row.id));}}/>
            {String(row.data.consignorTitle??'Consignor')}
          </label>)}
        </fieldset>
        {pins.length!==selected.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setSelected([]);setResult(undefined);}}>Clear changed selection</button>}
        <button type="button" style={buttonStyles.primary} disabled={working||pins.length<2||pins.length!==selected.length} onClick={()=>void run()}>
          Verify selected archived closes ({selected.length}/8)
        </button>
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
          {' '}<button type="button" style={buttonStyles.secondary} onClick={()=>onInspect(pin.id)}>Inspect statement sources</button>
        </li>)}</ul>
      </>}
    </section>
  </details>;
}
