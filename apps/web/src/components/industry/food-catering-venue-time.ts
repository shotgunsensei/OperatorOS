const shape=/^20\d\d-\d\d-\d\dT\d\d:\d\d$/;
const validMinute=(v:string)=>shape.test(v)&&Number.isFinite(Date.parse(v+':00.000Z'))&&new Date(v+':00.000Z').toISOString().slice(0,16)===v;
export type VenueTimeResult={state:'unique';utc:string;zone:string}|{state:'invalid'|'gap'|'ambiguous'};
/** Resolve a wall-clock minute only if it has exactly one UTC instant. Never use the browser's implicit time zone or guess a DST fold. */
export function resolveVenueTime(local:string,zone:string):VenueTimeResult{
 if(!validMinute(local)||zone.length>64||!/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(zone))return {state:'invalid'};
 try{
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  const exact=(date:Date)=>{const p=Object.fromEntries(fmt.formatToParts(date).map(i=>[i.type,i.value]));return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;};
  const target=Date.parse(local+':00.000Z'),matches:string[]=[];
  // Modern named-zone UTC offsets fit ±14 hours and are whole minutes.
  // Enumerating every minute catches even non-hour offset changes and folds.
  for(let offset=-14*60;offset<=14*60;offset++){
   const candidate=new Date(target+offset*60000);if(exact(candidate)!==local)continue;
   const utc=candidate.toISOString().slice(0,16);if(!validMinute(utc))return {state:'invalid'};
   matches.push(utc);if(matches.length>1)return {state:'ambiguous'};
  }
  return matches.length===1?{state:'unique',utc:matches[0],zone:fmt.resolvedOptions().timeZone}:{state:'gap'};
 }catch{return {state:'invalid'};}
}
export function cateringPrepDeadline(serviceUtc:string,hours:string,minutes:string):string|null{
 if(!/^20\d\d-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(serviceUtc)||!validMinute(serviceUtc.slice(0,16))||!/^\d{1,3}$/.test(hours)||!/^\d{1,2}$/.test(minutes))return null;
 const h=Number(hours),m=Number(minutes),lead=h*60+m;
 if(m>=60||lead<1||lead>720*60)return null;
 const deadline=new Date(Date.parse(serviceUtc)-lead*60000).toISOString().slice(0,16);
 return validMinute(deadline)?deadline:null;
}
