import { churchCivilClock,churchCivilInstants } from './church-campus-civil.js';

const minute=60_000;
export type ChurchVolunteerWindow={civil:number;instant:number;duration:number;knownZone:boolean;from:string;through:string};

export function churchServiceWindowsIntersect(aStart:number,aDuration:number,bStart:number,bDuration:number) {
  if(!aDuration&&!bDuration)return aStart===bStart;
  if(!aDuration)return aStart>=bStart&&aStart<bStart+bDuration;
  if(!bDuration)return bStart>=aStart&&bStart<aStart+aDuration;
  return aStart<bStart+bDuration&&aStart+aDuration>bStart;
}
export function churchVolunteerWindow(data:Record<string,string|number|boolean|null>,timeZone?:string):ChurchVolunteerWindow|null {
  const from=String(data.date),time=String(data.time);
  const civil=Date.parse(from+'T'+time+':00Z'),minutes=Number(data.durationMinutes||0);
  if(!Number.isFinite(civil)||!Number.isInteger(minutes)||minutes<0||minutes>720)return null;
  const duration=minutes*minute;
  const instants=timeZone?churchCivilInstants(from,time,timeZone):[civil];
  if(instants.length!==1)return null;
  const instant=instants[0];
  const finalOccupied=instant+Math.max(0,duration-1);
  const through=timeZone?churchCivilClock(finalOccupied,timeZone).date:new Date(finalOccupied).toISOString().slice(0,10);
  return {civil,instant,duration,knownZone:!!timeZone,from,through};
}
export function churchVolunteerWindowsOverlap(a:ChurchVolunteerWindow,b:ChurchVolunteerWindow) {
  const useActual=a.knownZone&&b.knownZone;
  return churchServiceWindowsIntersect(useActual?a.instant:a.civil,a.duration,useActual?b.instant:b.civil,b.duration);
}
