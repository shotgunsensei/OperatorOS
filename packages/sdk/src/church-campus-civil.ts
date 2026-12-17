export type ChurchCivilClock={date:string;time:string};
const civilParts=(epoch:number,timeZone:string)=>new Intl.DateTimeFormat('en-CA',{
  timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
}).formatToParts(epoch);
export function churchCivilClock(epoch:number,timeZone:string):ChurchCivilClock {
  const map=Object.fromEntries(civilParts(epoch,timeZone).map(part=>[part.type,part.value]));
  return {date:`${map.year}-${map.month}-${map.day}`,time:`${map.hour}:${map.minute}`};
}
export function churchCivilWeekday(date:string) {
  return new Date(date+'T00:00:00Z').getUTCDay();
}
/** A weekly series is pinned to local wall-clock time. No UTC-conversion rule silently moves a service.
 * Reject missing or repeated civil times and ask the planner for an explicit one-date time override. */
export function churchCivilInstants(date:string,time:string,timeZone:string):number[] {
  const localGuess=Date.parse(date+'T'+time+':00Z');
  if(!Number.isFinite(localGuess))return [];
  const offsets=new Set<number>();
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,timeZoneName:'longOffset'});
  for(let sample=-36;sample<=36;sample+=6) {
    const label=formatter.formatToParts(localGuess+sample*3_600_000).find(part=>part.type==='timeZoneName')?.value;
    if(label==='GMT'){offsets.add(0);continue;}
    const found=label?.match(/^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/);
    if(found)offsets.add((found[1]==='-'?-1:1)*(Number(found[2])*3600+Number(found[3])*60+Number(found[4]??0))*1000);
  }
  return [...offsets].map(offset=>localGuess-offset).filter(epoch=>{
    const candidate=churchCivilClock(epoch,timeZone);
    return candidate.date===date&&candidate.time===time;
  });
}
export function countChurchCivilInstants(date:string,time:string,timeZone:string) {
  return churchCivilInstants(date,time,timeZone).length;
}
