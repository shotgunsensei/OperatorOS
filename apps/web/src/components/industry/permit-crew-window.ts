/** Intersect verified saved appointment times with the selected half-open UTC window. */
export function clipCrewAppointment(startsAt:string,endsAt:string,windowStart:number,windowEnd:number){
 const start=Date.parse(startsAt),end=Date.parse(endsAt),span=windowEnd-windowStart;
 if(![start,end,windowStart,windowEnd].every(Number.isFinite)||span<=0||end<=start)return null;
 const from=Math.max(start,windowStart),to=Math.min(end,windowEnd);
 if(to<=from)return null;
 return {from,to,offsetPercent:100*(from-windowStart)/span,widthPercent:100*(to-from)/span,
   before:start<windowStart,after:end>windowEnd};
}
