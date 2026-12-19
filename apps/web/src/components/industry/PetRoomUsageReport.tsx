'use client';

import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import {buildPetRoomUsage,filterPetRoomUsageDays,type PetRoomUsageDayFilter} from './pet-room-usage-report';

type Store=ReturnType<typeof useIndustryRecords>;
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  fields:{display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))'},
  field:{display:'grid',gap:4},
  input:{minHeight:40,width:'100%',boxSizing:'border-box',padding:8,color:semantic.text,background:semantic.bg,
    borderRadius:7,border:'1px solid '+semantic.border},
} satisfies Record<string,CSSProperties>;


const roomLoadKey=[
  {label:'No scheduled hold',background:semantic.bgHover},
  {label:'Some places held',background:semantic.accent},
  {label:'At capacity',background:semantic.accentWarning},
  {label:'Over capacity',background:`repeating-linear-gradient(135deg,${semantic.accentDanger} 0 5px,${semantic.bg} 5px 8px)`},
] as const;
type RoomTimeline=NonNullable<ReturnType<typeof buildPetRoomUsage>['days'][number]['timeline']>;
function RoomLoadTimeline({timeline,capacity,date}:{timeline:RoomTimeline;capacity:number;date:string}){
  const kind=(places:number)=>places===0?0:places<capacity?1:places===capacity?2:3;
  return <figure aria-label={'Recorded room load on '+date} style={{margin:'10px 0',minWidth:0}}>
    <figcaption style={{marginBlockEnd:4}}><strong>Recorded room load</strong> · Includes scheduled turnaround</figcaption>
    <div aria-hidden="true" style={{display:'flex',blockSize:22,overflow:'hidden',borderRadius:6,border:'1px solid '+semantic.border}}>
      {timeline.map(slot=><span key={slot.from} style={{flex:`${slot.minutes} 1 0`,minWidth:0,background:roomLoadKey[kind(slot.places)].background}}
        title={slot.from+'–'+slot.through+' · '+slot.places+' of '+capacity+' places'}/>)}
    </div>
    <div aria-hidden="true" style={{display:'flex',justifyContent:'space-between',color:semantic.textMuted,fontSize:12}}>
      <span>{timeline[0]?.from}</span><span>{timeline.at(-1)?.through}</span>
    </div>
    <ul aria-label="Room load legend" style={{display:'flex',flexWrap:'wrap',gap:'4px 12px',listStyle:'none',padding:0,fontSize:12}}>
      {roomLoadKey.map(item=><li key={item.label} style={{display:'inline-flex',alignItems:'center',gap:5}}>
        <span aria-hidden="true" style={{width:10,height:10,border:'1px solid '+semantic.border,background:item.background}}/>{item.label}
      </li>)}
    </ul>
    <details>
      <summary>Read exact room load intervals</summary>
      <ul aria-label="Exact room load intervals">
        {timeline.map(slot=><li key={slot.from}>{slot.from}–{slot.through} · {slot.places} of {capacity} places · {roomLoadKey[kind(slot.places)].label}</li>)}
      </ul>
    </details>
  </figure>;
}

export function PetRoomUsageReport({store,defaultDay,onInspect}:{store:Store;defaultDay:string;
  onInspect?(id:string,version:number,roomId:string,date:string):void;
}){
  const [roomId,setRoom]=useState('');
  const [dayFilter,setDayFilter]=useState<PetRoomUsageDayFilter>('all');
  const [expanded,setExpanded]=useState<Record<string,boolean>>({});
  const [from,setFrom]=useState(defaultDay),[through,setThrough]=useState(defaultDay);
  const [start,setStart]=useState('09:00'),[end,setEnd]=useState('17:00');
  if(!store.canManage)return null;
  const reportCurrent=!store.loading&&!store.working&&!store.refreshRequired&&!store.error;
  const rooms=store.records.filter(item=>item.kind==='pet_room');
  const chosen=rooms.filter(item=>item.id===roomId);
  const room=roomId?(chosen.length===1?chosen[0]:null):(rooms.length===1?rooms[0]:null);
  let report:ReturnType<typeof buildPetRoomUsage>|null=null,error='';
  try{if(room)report=buildPetRoomUsage(room,store.records,{from,through,start,end});}
  catch(failure){error=failure instanceof Error?failure.message:'Could not calculate room usage.';}
  const matchingDays=report?filterPetRoomUsageDays(report.days,dayFilter):[];
  const shownDates=new Set(matchingDays.map(day=>day.date));
  return <details aria-label="Managed room usage report" style={css.panel}>
    <summary>Managed room usage</summary>
    <p>Planning view only. These are scheduled seat-minutes for this room in the local window you choose, not hours actually worked, rental hours, or confirmed availability. Inspecting a booking does not change it. A seat-minute is one room place for one scheduled minute.</p>
    {rooms.length>0&&<label style={css.field}>Report room<select value={room?.id??''}
      onChange={event=>{setRoom(event.target.value);setDayFilter('all');setExpanded({});}} style={css.input}>
      <option value="">Choose a room</option>
      {rooms.map(item=><option key={item.id} value={item.id}>{item.data.roomLabel}{item.status==='retired'?' (retired)':''}</option>)}</select></label>}
    {!room?<p>{roomId?'The selected room is no longer available in this workspace view. Choose another room explicitly.':
      rooms.length?'Choose an exact managed room.':'Add a managed room to review its booking ledger.'}</p>:<>
      <div style={css.fields}>
        <label style={css.field}>Usage from date<input type="date" value={from} onChange={event=>setFrom(event.target.value)} style={css.input}/></label>
        <label style={css.field}>Usage through date<input type="date" value={through} onChange={event=>setThrough(event.target.value)} style={css.input}/></label>
        <label style={css.field}>Daily window starts<input type="time" value={start} onChange={event=>setStart(event.target.value)} style={css.input}/></label>
        <label style={css.field}>Daily window ends<input type="text" value={end} onChange={event=>setEnd(event.target.value)} style={css.input}
          inputMode="text" placeholder="17:00 or 24:00"/></label>
      </div>
      {room.status==='retired'&&<p>This room is retired. Use this report for historical review, not booking.</p>}
      {error&&<p role="alert">{error}</p>}
      {(store.loading||store.working||store.refreshRequired)&&<p role="status">Refresh the workspace before inspecting individual booking records.</p>}
      {reportCurrent&&report&&<section aria-label="Room usage evidence" style={css.panel}>
        <p>{report.capacity} places · {report.buffer} minute turnaround · {report.planningSeatMinutes} seat-minutes in the selected planning window.</p>
        <h3>{report.totals.scheduledSeatMinutes} scheduled + {report.totals.turnaroundSeatMinutes} turnaround seat-minutes</h3>
        <p>{report.totals.booked} booked · {report.totals.arrived} checked in · {report.totals.completed} completed · {
          report.totals.cancelled} cancelled · {report.totals.no_show} no-show</p>
        <p>Peak room load: {report.totals.peak} of {report.capacity} places.</p>
        {report.estimatedOpenSeatMinutes===null?<p role="alert">Unverified room records: {report.totals.unverified}. Remaining planning capacity cannot be estimated until these are reviewed.</p>
          :<p>{report.estimatedOpenSeatMinutes} seat-minutes not reserved in the selected window.</p>}
        {report.totals.overCapacitySeatMinutes>0&&<p role="alert">{report.totals.overCapacitySeatMinutes} seat-minutes exceed configured capacity in the verified blocks. Review the affected dates.</p>}
        <label style={css.field}>Show room usage days<select value={dayFilter} style={css.input}
          onChange={event=>setDayFilter(event.currentTarget.value as PetRoomUsageDayFilter)}>
          <option value="all">All days</option><option value="attention">Over capacity or unverified</option>
          <option value="held">With scheduled room holds</option>
        </select></label>
        {dayFilter!=='all'&&<p role="status">Days shown: {matchingDays.length} of {report.days.length}. Totals still cover the selected window.</p>}
        {!matchingDays.length&&<p>No dated room records match this view.</p>}
        {report.unmappedDates>0&&<p>{report.unmappedDates} unverified {report.unmappedDates===1?'record has':'records have'} no usable date and cannot appear in a daily list.</p>}
        {report.days.map(day=><details key={room.id+day.date} hidden={!shownDates.has(day.date)} onToggle={event=>{
          const open=event.currentTarget.open,key=room.id+day.date;
          setExpanded(prev=>prev[key]===open?prev:{...prev,[key]:open});
        }}>
          <summary>{day.date} · {day.scheduledSeatMinutes} scheduled · {day.turnaroundSeatMinutes} turnaround</summary>
          <p>{day.counts.booked} booked · {day.counts.arrived} checked in · {day.counts.completed} completed · {day.counts.cancelled} cancelled · {day.counts.no_show} no-show</p>
          <p>Peak {day.peak}{day.overCapacitySeatMinutes>0?' · '+day.overCapacitySeatMinutes+' seat-minutes over capacity':''}{
            day.unverified?' · '+day.unverified+' unverified records':''}.</p>
          {expanded[room.id+day.date]&&day.timeline&&<RoomLoadTimeline timeline={day.timeline} capacity={report.capacity} date={day.date}/>}
          {expanded[room.id+day.date]&&day.overCapacityWindows===null&&<p>Exact overcrowding windows are withheld while matching records are unverified.</p>}
          {expanded[room.id+day.date]&&!!day.overCapacityWindows?.length&&<ul aria-label="Recorded over-capacity windows">
            {day.overCapacityWindows.map(slot=><li key={slot.from}>{slot.from}–{slot.through} · Peak {slot.peak} of {report.capacity} places</li>)}
          </ul>}
          {expanded[room.id+day.date]&&!day.blocks.length&&<p>No verified appointment holds the room in this window.</p>}
          {expanded[room.id+day.date]&&day.blocks.map(block=><article key={block.id} style={{...css.panel,overflowWrap:'anywhere',marginBottom:8}}
            aria-label={block.title+' room block'}>
            <strong>{block.title}</strong>
            <p>{block.status==='arrived'?'Checked in':block.status==='completed'?'Completed':'Booked'} · {block.serviceFrom}–{block.serviceThrough}
              {' · '+block.serviceInWindow+' service min in this window'}</p>
            {block.turnaroundThrough!==block.serviceThrough&&<p>Turnaround to {block.turnaroundThrough} · {block.turnaroundInWindow} min in this window.</p>}
            {block.turnaroundMinutesAtCapacity===null?<p>Capacity at turnaround is unverified.</p>:
              block.turnaroundMinutesAtCapacity>0?<p>The room is at configured capacity for {block.turnaroundMinutesAtCapacity} min of this turnaround in the window.</p>:null}
            {onInspect&&block.version!==null&&<button type="button" style={buttonStyles.secondary}
              disabled={store.loading||store.working||store.refreshRequired} onClick={()=>{if(block.version!==null)onInspect(block.id,block.version,room.id,day.date);}}>
              Inspect in visit agenda
            </button>}
          </article>)}
        </details>)}
      </section>}
    </>}
  </details>;
}
