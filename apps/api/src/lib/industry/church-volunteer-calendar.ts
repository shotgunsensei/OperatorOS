import { createHash } from 'node:crypto';
import { churchCivilInstants } from '@operatoros/sdk/church-campus-civil';

type Source={tenantId:string;coverageId:string;date:string;time:string;durationMinutes:string;
  timeZone:string;serviceVersion:number;acceptedAt:Date};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const missing=()=>new Error('CALENDAR_WINDOW_UNAVAILABLE');

function stamp(epoch:number) {
  if(!Number.isFinite(epoch))throw missing();
  const formatted=new Date(epoch).toISOString().slice(0,19);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(formatted))throw missing();
  return formatted.replace(/[-:]/g,'')+'Z';
}

/** Build an individual static calendar file from the authoritative prior acceptance.
 * No public URL, remote calendar, client clock, roster data, contact fields or free text. */
export function churchVolunteerCalendarAttachment(input:Source) {
  if(!uuid.test(input.tenantId)||!uuid.test(input.coverageId)||!/^\d{4}-\d{2}-\d{2}$/.test(input.date)||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time)||!/^[\w+-]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(input.timeZone)||
    !/^[1-9]\d{0,2}$/.test(input.durationMinutes)||Number(input.durationMinutes)>720||
    !Number.isSafeInteger(input.serviceVersion)||input.serviceVersion<1)throw missing();
  const canonical=new Date(input.date+'T00:00:00Z');
  if(!Number.isFinite(canonical.getTime())||canonical.toISOString().slice(0,10)!==input.date)throw missing();
  let known:number[];
  try{known=churchCivilInstants(input.date,input.time,input.timeZone);}
  catch{throw missing();}
  if(known.length!==1)throw missing();
  const uid=createHash('sha256').update('operatoros/church/volunteer-calendar/v1:'+input.tenantId+':'+input.coverageId).digest('hex').slice(0,40);
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//OperatorOS//Local Church Volunteer Service//EN',
    'CALSCALE:GREGORIAN','BEGIN:VEVENT','UID:'+uid+'@operatoros.invalid',
    'DTSTAMP:'+stamp(input.acceptedAt.getTime()),'DTSTART:'+stamp(known[0]),
    'DTEND:'+stamp(known[0]+Number(input.durationMinutes)*60_000),'SEQUENCE:'+input.serviceVersion,
    'SUMMARY:Volunteer service','STATUS:CONFIRMED','END:VEVENT','END:VCALENDAR',''].join('\r\n');
}
