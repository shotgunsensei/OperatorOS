type RecordInput={id:string;kind:string;status:string;title?:string;version?:number;data:Record<string,unknown>};
type Status='booked'|'arrived'|'completed'|'cancelled'|'no_show';
type VisitBlock={id:string;version:number|null;title:string;status:Status;start:number;end:number;release:number;
  serviceInWindow:number;turnaroundInWindow:number};
type Day={date:string;blocks:VisitBlock[];counts:Record<Status,number>;scheduledSeatMinutes:number;turnaroundSeatMinutes:number;
  peak:number;openSeatMinutes:number;overCapacitySeatMinutes:number;unverified:number;events:Map<number,number>};
const oneDay=86400000;
export const roomClock=(value:number)=>String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
const reserved=['booked','arrived','completed'] as const;
const statuses=[...reserved,'cancelled','no_show'] as const;
const zero=():Record<Status,number>=>({booked:0,arrived:0,completed:0,cancelled:0,no_show:0});
function dayValue(date:string){
  const value=Date.parse(date+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value:NaN;
}
function minute(value:unknown,end=false){
  if(end&&value==='24:00')return 1440;
  if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return NaN;
  const [hour,min]=value.split(':').map(Number);
  return hour*60+min;
}
function overlap(left:number,right:number,start:number,end:number){
  return Math.max(0,Math.min(right,end)-Math.max(left,start));
}
export function buildPetRoomUsage(room:RecordInput,records:RecordInput[],window:{from:string;through:string;start:string;end:string}){
  const first=dayValue(window.from),last=dayValue(window.through),windowDays=(last-first)/oneDay+1;
  const start=minute(window.start),end=minute(window.end,true);
  if(!Number.isInteger(windowDays)||windowDays<1||windowDays>31||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)
    throw new Error('Choose 1–31 local dates and a daily interval with the end later than the start.');
  const capacity=room.data.capacity,buffer=room.data.turnaroundMinutes;
  if(room.kind!=='pet_room'||typeof capacity!=='number'||!Number.isInteger(capacity)||capacity<1||capacity>20||
    typeof buffer!=='number'||!Number.isInteger(buffer)||buffer<0||buffer>60)
    throw new Error('This managed room is missing valid capacity or turnaround settings.');
  const calendar=new Map<string,Day>();
  for(let offset=0;offset<windowDays;offset++){
    const date=new Date(first+offset*oneDay).toISOString().slice(0,10);
    calendar.set(date,{date,blocks:[],counts:zero(),scheduledSeatMinutes:0,turnaroundSeatMinutes:0,peak:0,openSeatMinutes:0,
      overCapacitySeatMinutes:0,unverified:0,events:new Map([[start,0],[end,0]])});
  }
  let unmappedDates=0;
  for(const item of records){
    if(item.kind!=='service_booking'||item.data.roomId!==room.id)continue;
    const date=String(item.data.date);
    const day=calendar.get(date);
    if(!day){if(!Number.isFinite(dayValue(date)))unmappedDates++;continue;}
    const status=statuses.find(candidate=>candidate===item.status);
    const visitStart=minute(item.data.startTime),duration=item.data.duration;
    if(!status||!Number.isFinite(visitStart)||typeof duration!=='number'||!Number.isInteger(duration)||duration<5||duration>480){
      day.unverified++;continue;
    }
    const visitEnd=visitStart+duration;
    const holdsRoom=reserved.some(value=>value===status),releaseTime=visitEnd+(holdsRoom?buffer:0);
    if(releaseTime>1440){day.unverified++;continue;}
    if(!overlap(visitStart,releaseTime,start,end))continue;
    day.counts[status]++;
    if(!holdsRoom)continue;
    const serviceInWindow=overlap(visitStart,visitEnd,start,end),turnaroundInWindow=overlap(visitEnd,releaseTime,start,end);
    day.scheduledSeatMinutes+=serviceInWindow;
    day.turnaroundSeatMinutes+=turnaroundInWindow;
    day.blocks.push({id:item.id,version:typeof item.version==='number'&&Number.isSafeInteger(item.version)?item.version:null,
      title:String(item.title??'Visit').replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,160)||'Visit',
      status,start:visitStart,end:visitEnd,release:releaseTime,serviceInWindow,turnaroundInWindow});
    const left=Math.max(start,visitStart),right=Math.min(end,releaseTime);
    day.events.set(left,(day.events.get(left)??0)+1);
    day.events.set(right,(day.events.get(right)??0)-1);
  }
  const planningSeatMinutes=windowDays*capacity*(end-start);
  const totals={...zero(),scheduledSeatMinutes:0,turnaroundSeatMinutes:0,openSeatMinutes:0,overCapacitySeatMinutes:0,peak:0,unverified:unmappedDates};
  const days=[...calendar.values()].map(({events,...day})=>{
    let cursor=start,load=0;
    const timeline:Array<{start:number;end:number;places:number}>=[];
    const atCapacity:Array<{start:number;end:number}>=[];
    const overCapacity:Array<{start:number;end:number;peak:number}>=[];
    for(const [time,change] of [...events.entries()].sort((a,b)=>a[0]-b[0])){
      const span=time-cursor;
      if(span>0){
        const preceding=timeline.at(-1);
        if(preceding?.end===cursor&&preceding.places===load)preceding.end=time;
        else timeline.push({start:cursor,end:time,places:load});
        if(load>=capacity)atCapacity.push({start:cursor,end:time});
        if(load>capacity){
          const prior=overCapacity.at(-1);
          if(prior?.end===cursor){prior.end=time;prior.peak=Math.max(prior.peak,load);}
          else overCapacity.push({start:cursor,end:time,peak:load});
        }
        day.peak=Math.max(day.peak,load);
        day.openSeatMinutes+=Math.max(0,capacity-load)*span;
        day.overCapacitySeatMinutes+=Math.max(0,load-capacity)*span;
      }
      cursor=time;
      load+=change; // One net count at an edge keeps exact-touch appointments half-open.
    }
    for(const status of statuses)totals[status]+=day.counts[status];
    totals.scheduledSeatMinutes+=day.scheduledSeatMinutes;totals.turnaroundSeatMinutes+=day.turnaroundSeatMinutes;
    totals.openSeatMinutes+=day.openSeatMinutes;totals.overCapacitySeatMinutes+=day.overCapacitySeatMinutes;
    totals.peak=Math.max(totals.peak,day.peak);totals.unverified+=day.unverified;
    const fullPrefix=new Uint16Array(1441);
    for(const range of atCapacity)for(let m=range.start;m<range.end;m++)fullPrefix[m+1]=1;
    for(let m=1;m<fullPrefix.length;m++)fullPrefix[m]+=fullPrefix[m-1];
    const clamped=(value:number)=>Math.max(start,Math.min(end,value));
    const blocks=day.blocks.sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id)).map(({start:visitStart,end:visitEnd,release,...block})=>({
      ...block,serviceFrom:roomClock(visitStart),serviceThrough:roomClock(visitEnd),turnaroundThrough:roomClock(release),
      turnaroundMinutesAtCapacity:day.unverified||unmappedDates ? null : fullPrefix[clamped(release)]-fullPrefix[clamped(visitEnd)],
    }));
    const overCapacityWindows=day.unverified||unmappedDates?null:overCapacity.map(({start,end,peak})=>({from:roomClock(start),through:roomClock(end),peak}));
    const exactTimeline=day.unverified||unmappedDates?null:timeline.map(({start,end,places})=>({
      from:roomClock(start),through:roomClock(end),minutes:end-start,places,
    }));
    return {...day,blocks,overCapacityWindows,timeline:exactTimeline};
  });
  return {days,capacity,buffer,planningSeatMinutes,unmappedDates,totals,
    estimatedOpenSeatMinutes:totals.unverified?null:totals.openSeatMinutes};
}

export type PetRoomUsageDayFilter='all'|'attention'|'held';
type ReportDay=ReturnType<typeof buildPetRoomUsage>['days'][number];
export function filterPetRoomUsageDays(days:ReportDay[],filter:PetRoomUsageDayFilter){
  return days.filter(day=>filter==='all'||(filter==='attention'
    ? day.unverified>0||day.overCapacitySeatMinutes>0
    : day.blocks.length>0));
}
