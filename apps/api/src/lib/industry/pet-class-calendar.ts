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

export function planPetClassSeries(startsOn:string,startTime:string,timeZone:string,sessions:number,durationMinutes=0) {
  const startDay=Date.parse(startsOn+'T00:00:00Z');
  if(!Number.isFinite(startDay)||new Date(startDay).toISOString().slice(0,10)!==startsOn||
    startsOn<'2026-01-01'||startsOn>'2100-12-31'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)||
    !Number.isInteger(sessions)||sessions<2||sessions>12||!Number.isInteger(durationMinutes)||durationMinutes<0||durationMinutes>480)
    throw new Error('Choose 2–12 weekly dates and a valid local schedule from 2026 through 2100.');
  const format=formatter(timeZone);
  function civil(instant:number){
    const parts=Object.fromEntries(format.formatToParts(instant).map(p=>[p.type,Number(p.value)]));
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute);
  }
  return Array.from({length:sessions},(_,i)=>{
    const date=new Date(startDay+i*7*day).toISOString().slice(0,10);
    if(date>'2100-12-31')throw new Error('The last class must fall in 2100 or earlier.');
    const target=Date.parse(date+'T'+startTime+':00Z');
    // Find the observed time-zone offsets either side of a transition, including
    // zones with quarter-hour offsets. Verify each candidate by exact round-trip.
    const offsets=new Set<number>();
    for(let hrs=-30;hrs<=30;hrs+=3){
      const sample=target+hrs*60*minute;
      offsets.add(civil(sample)-sample);
    }
    const matches=[...offsets].map(offset=>target-offset).filter(instant=>civil(instant)===target);
    if(!matches.length)throw new Error(date+' at '+startTime+' does not exist in this time zone.');
    if(matches.length>1)throw new Error(date+' at '+startTime+' occurs twice in this time zone.');
    if(civil(matches[0]+durationMinutes*minute)!==target+durationMinutes*minute)
      throw new Error(date+' crosses a daylight-saving clock change during the class.');
    return {date,startsAtUtc:new Date(matches[0]).toISOString()};
  });
}
