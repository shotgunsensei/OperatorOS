type RecordInput={id:string;kind:string;status:string;data:Record<string,unknown>};
type Status='booked'|'arrived'|'completed'|'cancelled'|'no_show';
type Day={date:string;counts:Record<Status,number>;scheduledSeatMinutes:number;turnaroundSeatMinutes:number;
  peak:number;openSeatMinutes:number;overCapacitySeatMinutes:number;unverified:number;events:Map<number,number>};
const oneDay=86400000;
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
    calendar.set(date,{date,counts:zero(),scheduledSeatMinutes:0,turnaroundSeatMinutes:0,peak:0,openSeatMinutes:0,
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
    day.scheduledSeatMinutes+=overlap(visitStart,visitEnd,start,end);
    day.turnaroundSeatMinutes+=overlap(visitEnd,releaseTime,start,end);
    const left=Math.max(start,visitStart),right=Math.min(end,releaseTime);
    day.events.set(left,(day.events.get(left)??0)+1);
    day.events.set(right,(day.events.get(right)??0)-1);
  }
  const planningSeatMinutes=windowDays*capacity*(end-start);
  const totals={...zero(),scheduledSeatMinutes:0,turnaroundSeatMinutes:0,openSeatMinutes:0,overCapacitySeatMinutes:0,peak:0,unverified:unmappedDates};
  const days=[...calendar.values()].map(({events,...day})=>{
    let cursor=start,load=0;
    for(const [time,change] of [...events.entries()].sort((a,b)=>a[0]-b[0])){
      const span=time-cursor;
      if(span>0){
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
    return day;
  });
  return {days,capacity,buffer,planningSeatMinutes,unmappedDates,totals,
    estimatedOpenSeatMinutes:totals.unverified?null:totals.openSeatMinutes};
}
