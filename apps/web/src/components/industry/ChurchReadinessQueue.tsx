'use client';

import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
import {churchReadinessDueDay,churchReadinessInRange,type ChurchReadinessRange} from './church-readiness-due';
import type {IndustryRecord} from './useIndustryRecords';

export type ChurchBlockerTarget={tenantId:string;serviceId:string;serviceVersion:number;blockerId:string;blockerVersion:number};
const pageSize=12;
const version=(v:number)=>Number.isSafeInteger(v)&&v>0;
const recorded=(value:unknown)=>typeof value==='string'&&value.trim()?value:null;
const filterKey=(value:string|null)=>JSON.stringify(value);
const choices=(values:(string|null)[])=>[...new Set(values)].sort((a,b)=>a===null?1:b===null?-1:a.localeCompare(b));
export default function ChurchReadinessQueue({tenantId,records,today,disabled,onOpen}:{
  tenantId:string;records:IndustryRecord[];today:string;disabled:boolean;onOpen:(target:ChurchBlockerTarget)=>void;
}){
  const [date,setDate]=useState(today),[range,setRange]=useState<ChurchReadinessRange>('current'),[offset,setOffset]=useState(0);
  const [locationFilter,setLocationFilter]=useState(''),[ownerFilter,setOwnerFilter]=useState('');
  const locationInput=useRef<HTMLSelectElement>(null);
  const clearFilters=()=>{setLocationFilter('');setOwnerFilter('');setOffset(0);};
  const allowed=!disabled&&getActiveTenantId()===tenantId;
  const anchor=churchReadinessDueDay(date);
  const undated=range==='undated';
  const services=new Map(records.filter(row=>row.tenantId===tenantId&&row.kind==='service'&&row.status==='planned'&&version(row.version))
    .map(row=>[row.id,row]));
  const eligible=allowed&&(undated||Number.isFinite(anchor))?records.flatMap(blocker=>{
    if(blocker.tenantId!==tenantId||blocker.kind!=='service_blocker'||blocker.status!=='open'||
      !version(blocker.version)||typeof blocker.data.serviceId!=='string')return [];
    const service=services.get(blocker.data.serviceId),due=churchReadinessDueDay(blocker.data.due);
    if(!service||!churchReadinessInRange(blocker.data.due,anchor,range))return [];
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
        <label>Readiness review date <input type="date" value={date} disabled={undated} onChange={e=>{setDate(e.target.value);clearFilters();}}/></label>
        <label>Blockers due <select value={range} onChange={e=>{setRange(e.target.value as ChurchReadinessRange);clearFilters();}}>
          <option value="current">Due on or before review date</option>
          <option value="overdue">Overdue before review date</option>
          <option value="today">Due on review date only</option>
          <option value="week">Next 7 calendar days after review date</option>
          <option value="undated">Missing or invalid due date</option>
        </select></label>
        {undated&&<p style={{color:semantic.textMuted}}>These open blockers still need review. No date or urgency is assumed.</p>}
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
        {!undated&&!Number.isFinite(anchor)?<p>Choose a calendar date to view due blockers.</p>:!eligible.length?
          <p>{undated?'No loaded open blockers have missing or invalid due dates.':'No loaded open blockers are due in this range.'}</p>:!visible.length?
          <p role="status">No loaded blockers match these filters.</p>:<>
            <p role="status">{visible.length} open {visible.length===1?'blocker':'blockers'} {locationFilter||ownerFilter?'match these filters':'in this range'}</p>
            <ul>{visible.slice(start,start+pageSize).map(({blocker,service,due,location,owner})=>{
              return <li key={blocker.id}>
                <p>{undated?<strong style={{color:semantic.accentWarning}}>Due date needs review</strong>:<>
                  {due===anchor?'Due on review date':due<anchor?'Overdue as of review date':'Upcoming'} · {String(blocker.data.due)}</>}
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
