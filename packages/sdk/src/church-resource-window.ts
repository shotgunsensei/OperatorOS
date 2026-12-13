import { churchCivilInstants } from './church-campus-civil.js';

type Data=Record<string,string|number|boolean|null>;
export type ReservationWindow={setup:number;useStart:number;useEnd:number;reset:number;date:string;resetDate:string};
const day=86_400_000;
export function churchReservationNextDate(date:string) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return '';
  const epoch=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(epoch)||new Date(epoch).toISOString().slice(0,10)!==date)return '';
  return new Date(epoch+day).toISOString().slice(0,10);
}
export function churchResourceWindow(data:Data,timeZone?:string):ReservationWindow {
  const date=String(data.date??'');
  const useDate=String(data.useDate||date),useEndDate=String(data.useEndDate||date),resetDate=String(data.resetDate||date);
  const next=churchReservationNextDate(date);
  if(!next||[useDate,useEndDate,resetDate].some(value=>value!==date&&value!==next))
    throw new Error('Reservation phases must use the setup date or the following date.');
  if(!timeZone&&[useDate,useEndDate,resetDate].some(value=>value!==date))
    throw new Error('Overnight requests require a resource assigned to a campus clock. Legacy resources use one same-day window.');
  const entries=[[date,data.setupStart],[useDate,data.useStart],[useEndDate,data.useEnd],[resetDate,data.resetEnd]] as const;
  const resolved=entries.map(([dayPart,time])=>{
    if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(time)))throw new Error('Specify each setup, use and reset time.');
    const instants=timeZone?churchCivilInstants(dayPart,String(time),timeZone):[Date.parse(dayPart+'T'+String(time)+':00Z')];
    if(!instants.length||!Number.isFinite(instants[0]))throw new Error('A reservation phase uses a local time that does not exist on that campus date.');
    if(instants.length!==1)throw new Error('A reservation phase repeats in the campus clock. Choose an unambiguous time.');
    return instants[0];
  });
  const [setup,useStart,useEnd,reset]=resolved;
  if(setup>useStart||useStart>=useEnd||useEnd>reset)
    throw new Error('Enter an ordered setup, use and reset window. For a legacy same-day request, use one local date.');
  if(reset-setup>36*3_600_000)throw new Error('A reservation may hold the resource for at most 36 elapsed hours.');
  return {setup,useStart,useEnd,reset,date,resetDate};
}
export function churchResourceWindowsOverlap(a:ReservationWindow,b:ReservationWindow) {
  return a.setup<b.reset&&b.setup<a.reset;
}

export type ResourceOutageWindow={start:number;end:number};
export function churchResourceOutageWindow(data:Data,timeZone:string):ResourceOutageWindow {
  const startDate=String(data.startDate??''),endDate=String(data.endDate??'');
  const startTime=String(data.startTime??''),endTime=String(data.endTime??'');
  if(!churchReservationNextDate(startDate)||!churchReservationNextDate(endDate)||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(endTime))
    throw new Error('Choose valid local dates and times for the outage.');
  const starts=churchCivilInstants(startDate,startTime,timeZone),ends=churchCivilInstants(endDate,endTime,timeZone);
  if(starts.length!==1||ends.length!==1)
    throw new Error('An outage endpoint uses a missing or repeated campus-local time. Choose an unambiguous time.');
  if(ends[0]<=starts[0]||ends[0]-starts[0]>7*86_400_000)
    throw new Error('The temporary outage must end after its start and last at most seven elapsed days.');
  return {start:starts[0],end:ends[0]};
}
export function churchEffectiveResourceOutage(data:Data):ResourceOutageWindow {
  const start=Number(data.startEpoch),end=Number(data.endEpoch),release=data.releasedEpoch?Number(data.releasedEpoch):end;
  if(!/^\d{13}$/.test(String(data.startEpoch))||!/^\d{13}$/.test(String(data.endEpoch))||
    (data.releasedEpoch&&!/^\d{13}$/.test(String(data.releasedEpoch)))||end<=start||end-start>7*86_400_000)
    throw new Error('Stored outage timing requires review.');
  return {start,end:Math.min(end,release)};
}
export function churchResourceOutageOverlaps(outage:ResourceOutageWindow,booking:ReservationWindow) {
  return outage.end>outage.start&&outage.start<booking.reset&&booking.setup<outage.end;
}
