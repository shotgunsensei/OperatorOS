/** Resolve an explicit local business day to a unique UTC half-open window.
 * Do not silently guess an ambiguous or skipped midnight. Both API and UI use
 * this exact calendar calculation so a close cannot be shifted by the browser's zone. */
export function foodBusinessDayWindow(day:string,zone='UTC'):{start:string;end:string;timezone:string}|null{
 if(!/^20\d{2}-\d{2}-\d{2}$/.test(day)||zone.length>64||!/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(zone))return null;
 const first=Date.parse(day+'T00:00:00.000Z');
 if(!Number.isFinite(first)||new Date(first).toISOString().slice(0,10)!==day)return null;
 const next=new Date(first+86_400_000).toISOString().slice(0,10);
 try{
  const formatter=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  const timezone=formatter.resolvedOptions().timeZone;
  if(timezone==='UTC')return {start:new Date(first).toISOString(),end:new Date(first+86_400_000).toISOString(),timezone};
  function boundary(midnight:number,date:string){
   const matches:number[]=[];
   for(let offset=-14*60;offset<=14*60;offset++){
    const candidate=midnight+offset*60_000,m=Object.fromEntries(formatter.formatToParts(candidate).map(p=>[p.type,p.value]));
    if(m.year+'-'+m.month+'-'+m.day===date&&m.hour==='00'&&m.minute==='00'){matches.push(candidate);if(matches.length>1)return null;}
   }
   return matches.length===1?matches[0]:null;
  }
  const start=boundary(first,day),end=boundary(first+86_400_000,next);
  if(start===null||end===null||end<=start)return null;
  const hours=(end-start)/3_600_000;
  if(hours<22||hours>26)return null;
  return {start:new Date(start).toISOString(),end:new Date(end).toISOString(),timezone};
 }catch{return null;}
}
