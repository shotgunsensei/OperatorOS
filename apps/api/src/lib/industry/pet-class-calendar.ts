const minute=60_000;
const day=1440*minute;
const zonePattern=/^(?:UTC|[a-z_]+(?:\/[a-z0-9_+-]+)+)$/i;

function formatter(timeZone:string) {
  if(!zonePattern.test(timeZone))throw new Error('Enter a valid IANA time zone.');
  try {
    return new Intl.DateTimeFormat('en-US',{timeZone,calendar:'gregory',numberingSystem:'latn',
      year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
  } catch { throw new Error('Enter a valid IANA time zone.'); }
}
export function normalizePetClassZone(timeZone:string) {
  return formatter(timeZone).resolvedOptions().timeZone;
}

// Verify the stored UTC instant against the published civil date and clock.
export function petClassAttendanceWindow(data:Record<string,unknown>){
  if(['seriesId','timeZone','startsAtUtc'].every(key=>data[key]===undefined))return 'legacy';
  const {seriesId,timeZone,startsAtUtc,date,startTime,duration}=data;
  if(Object.hasOwn(data,'seriesId')&&(typeof seriesId!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(seriesId)))||
    typeof timeZone!=='string'||typeof startsAtUtc!=='string'||!/T\d{2}:\d{2}:00\.000Z$/.test(startsAtUtc)||
    typeof date!=='string'||typeof startTime!=='string'||typeof duration!=='number'||
    !Number.isInteger(duration)||duration<5||duration>480||!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime))
    return null;
  const [hour,minuteOfHour]=startTime.split(':').map(Number);
  if(hour*60+minuteOfHour+duration>1440)return null;
  const start=Date.parse(startsAtUtc);
  if(!Number.isFinite(start)||new Date(start).toISOString()!==startsAtUtc)return null;
  try{
    const fmt=formatter(timeZone);
    const local=Object.fromEntries(fmt.formatToParts(start).map(part=>[part.type,part.value]));
    if(local.year+'-'+local.month+'-'+local.day!==date||local.hour+':'+local.minute!==startTime)return null;
    if(seriesId===undefined&&resolvePetOccurrence(date,startTime,timeZone,duration).startsAtUtc!==startsAtUtc)return null;
    return {start,end:start+duration*minute};
  }catch{return null;}
}

// A standalone legacy row has no authoritative time zone: require at least
// two UTC dates of headroom, rather than guessing a same-day start instant.
export function isDefinitelyUpcomingPetClass(data:Record<string,unknown>,now:number){
  if(!Number.isFinite(now))return false;
  const occurrence=petClassAttendanceWindow(data);
  if(occurrence!=='legacy')return occurrence!==null&&occurrence.start>now;
  const date=data.date;
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const civil=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(civil)&&new Date(civil).toISOString().slice(0,10)===date&&civil>=Math.floor(now/day)*day+2*day;
}

function civilStart(date:string,startTime:string,durationMinutes:number){
  const start=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(start)||new Date(start).toISOString().slice(0,10)!==date||
    date<'2026-01-01'||date>'2100-12-31'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)||
    !Number.isInteger(durationMinutes)||durationMinutes<0||durationMinutes>540)return NaN;
  return start;
}

function resolveOccurrence(date:string,startTime:string,format:Intl.DateTimeFormat,durationMinutes:number){
  function civil(instant:number){
    const parts=Object.fromEntries(format.formatToParts(instant).map(p=>[p.type,Number(p.value)]));
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute);
  }
  const target=Date.parse(date+'T'+startTime+':00Z');
  // Verify all observed offsets by round-trip; reject skipped and repeated wall times.
  const offsets=new Set<number>();
  for(let hrs=-30;hrs<=30;hrs+=3){
    const sample=target+hrs*60*minute;
    offsets.add(civil(sample)-sample);
  }
  const matches=[...offsets].map(offset=>target-offset).filter(instant=>civil(instant)===target);
  if(!matches.length)throw new Error(date+' at '+startTime+' does not exist in this time zone.');
  if(matches.length>1)throw new Error(date+' at '+startTime+' occurs twice in this time zone.');
  if(civil(matches[0]+durationMinutes*minute)!==target+durationMinutes*minute)
    throw new Error(date+' crosses a daylight-saving clock change during the scheduled interval.');
  return {date,startsAtUtc:new Date(matches[0]).toISOString()};
}

export function resolvePetOccurrence(date:string,startTime:string,timeZone:string,durationMinutes:number){
  if(!Number.isFinite(civilStart(date,startTime,durationMinutes)))throw new Error('Choose a valid date, local time and duration.');
  return resolveOccurrence(date,startTime,formatter(timeZone),durationMinutes);
}

export function planPetClassSeries(startsOn:string,startTime:string,timeZone:string,sessions:number,durationMinutes=0) {
  const startDay=civilStart(startsOn,startTime,durationMinutes);
  if(!Number.isFinite(startDay)||!Number.isInteger(sessions)||sessions<2||sessions>12)
    throw new Error('Choose 2–12 weekly dates and a valid local schedule from 2026 through 2100.');
  const format=formatter(timeZone);
  return Array.from({length:sessions},(_,i)=>{
    const date=new Date(startDay+i*7*day).toISOString().slice(0,10);
    if(date>'2100-12-31')throw new Error('The last class must fall in 2100 or earlier.');
    return resolveOccurrence(date,startTime,format,durationMinutes);
  });
}
