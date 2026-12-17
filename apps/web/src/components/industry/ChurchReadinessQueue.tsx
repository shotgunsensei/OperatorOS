'use client';

import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

export type ChurchBlockerTarget={tenantId:string;serviceId:string;serviceVersion:number;blockerId:string;blockerVersion:number};
const pageSize=12;
const version=(v:number)=>Number.isSafeInteger(v)&&v>0;
const recorded=(value:unknown)=>typeof value==='string'&&value.trim()?value:null;
const filterKey=(value:string|null)=>JSON.stringify(value);
const choices=(values:(string|null)[])=>[...new Set(values)].sort((a,b)=>a===null?1:b===null?-1:a.localeCompare(b));
function utcDay(v:unknown){
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return NaN;
  const n=Date.parse(v+'T00:00:00.000Z');
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v?n:NaN;
}

export default function ChurchReadinessQueue({tenantId,records,today,disabled,onOpen}:{
  tenantId:string;records:IndustryRecord[];today:string;disabled:boolean;onOpen:(target:ChurchBlockerTarget)=>void;
}){
  const [date,setDate]=useState(today),[range,setRange]=useState('current'),[offset,setOffset]=useState(0);
  const [locationFilter,setLocationFilter]=useState(''),[ownerFilter,setOwnerFilter]=useState('');
  const locationInput=useRef<HTMLSelectElement>(null);
  const clearFilters=()=>{setLocationFilter('');setOwnerFilter('');setOffset(0);};
  const allowed=!disabled&&getActiveTenantId()===tenantId;
  const anchor=utcDay(date);
  const services=new Map(records.filter(row=>row.tenantId===tenantId&&row.kind==='service'&&row.status==='planned'&&version(row.version))
    .map(row=>[row.id,row]));
  const eligible=allowed&&Number.isFinite(anchor)?records.flatMap(blocker=>{
    if(blocker.tenantId!==tenantId||blocker.kind!=='service_blocker'||blocker.status!=='open'||
      !version(blocker.version)||typeof blocker.data.serviceId!=='string')return [];
    const service=services.get(blocker.data.serviceId),due=utcDay(blocker.data.due);
    if(!service||!Number.isFinite(due)||(range==='week'?due<=anchor||due>anchor+7*86_400_000:due>anchor))return [];
    return [{blocker,service,due,location:recorded(service.data.location),owner:recorded(blocker.data.owner)}];
  }).sort((a,b)=>a.due-b.due||a.service.title.localeCompare(b.service.title)||
    a.blocker.title.localeCompare(b.blocker.title)||a.blocker.id.localeCompare(b.blocker.id)):[];
  const locations=choices(eligible.map(row=>row.location)),owners=choices(eligible.map(row=>row.owner));
  const visible=eligible.filter(row=>(!locationFilter||filterKey(row.location)===locationFilter)&&
    (!ownerFilter||filterKey(row.owner)===ownerFilter));
  const start=Math.min(offset,Math.max(0,Math.ceil(visible.length/pageSize)-1)*pageSize);
  return <details style={{...cardStyle,padding:space.sm,overflowWrap:'anywhere'}}>
    <summary>Readiness blocker queue</summary>
    <section aria-label="Readiness blocker queue" style={{display:'grid',gap:space.sm,minWidth:0}}>
      <p>Open blockers from the service plans loaded in this workspace, across locations. Opening one does not change its status or notify anyone.</p>
      {!allowed?<p role="status">Refresh or reselect this workspace to check open blockers.</p>:<>
        <label>Readiness review date <input type="date" value={date} onChange={e=>{setDate(e.target.value);clearFilters();}}/></label>
        <label>Blockers due <select value={range} onChange={e=>{setRange(e.target.value);clearFilters();}}>
          <option value="current">Due on or before review date</option>
          <option value="week">Next 7 calendar days after review date</option>
        </select></label>
        {eligible.length>0&&<>
          <label>Loaded service location <select ref={locationInput} value={locationFilter} onChange={e=>{setLocationFilter(e.target.value);setOffset(0);}}>
            <option value="">All loaded locations</option>
            {locations.map(location=><option key={filterKey(location)} value={filterKey(location)}>{location??'Location not recorded'}</option>)}
          </select></label>
          <label>Recorded blocker owner <select value={ownerFilter} onChange={e=>{setOwnerFilter(e.target.value);setOffset(0);}}>
            <option value="">All loaded owners</option>
            {owners.map(owner=><option key={filterKey(owner)} value={filterKey(owner)}>{owner??'Owner not recorded'}</option>)}
          </select></label>
          {(locationFilter||ownerFilter)&&<button type="button" onClick={()=>{clearFilters();locationInput.current?.focus();}}>Clear blocker filters</button>}
        </>}
        {!Number.isFinite(anchor)?<p>Choose a calendar date to view due blockers.</p>:!eligible.length?
          <p>No loaded open blockers are due in this range.</p>:!visible.length?
          <p role="status">No loaded blockers match these filters.</p>:<>
            <p role="status">{visible.length} open {visible.length===1?'blocker':'blockers'} {locationFilter||ownerFilter?'match these filters':'in this range'}</p>
            <ul>{visible.slice(start,start+pageSize).map(({blocker,service,due,location,owner})=>{
              return <li key={blocker.id}>
                <p>{due===anchor?'Due on review date':due<anchor?'Overdue as of review date':'Upcoming'} · {String(blocker.data.due)}
                  {owner?' · '+owner:''}</p>
                <button type="button" style={buttonStyles.secondary} onClick={()=>{
                  if(getActiveTenantId()===tenantId)onOpen({tenantId,serviceId:service.id,serviceVersion:service.version,
                    blockerId:blocker.id,blockerVersion:blocker.version});
                }}>Open {blocker.title} · {service.title} · {location??'Location not recorded'}</button>
              </li>;
            })}</ul>
            {start>0&&<button type="button" onClick={()=>setOffset(start-pageSize)}>Previous blockers</button>}
            {start+pageSize<visible.length&&<button type="button" onClick={()=>setOffset(start+pageSize)}>More blockers</button>}
          </>}
      </>}
    </section>
  </details>;
}
