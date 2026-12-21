/** Intersect verified saved appointment times with the selected half-open UTC window. */
export function clipCrewAppointment(startsAt:string,endsAt:string,windowStart:number,windowEnd:number){
 const start=Date.parse(startsAt),end=Date.parse(endsAt),span=windowEnd-windowStart;
 if(![start,end,windowStart,windowEnd].every(Number.isFinite)||span<=0||end<=start)return null;
 const from=Math.max(start,windowStart),to=Math.min(end,windowEnd);
 if(to<=from)return null;
 return {from,to,offsetPercent:100*(from-windowStart)/span,widthPercent:100*(to-from)/span,
   before:start<windowStart,after:end>windowEnd};
}

/** Export both the saved appointment and, when clipped, its intersection with the reviewed window. */
export function crewHandoffTiming(startsAt:string,endsAt:string,slice:NonNullable<ReturnType<typeof clipCrewAppointment>>){
 const stamp=(iso:string)=>iso.replace('T',' ').replace(/:00\.000Z$/,'').replace(/\.000Z$/,'').replace(/Z$/,'');
 const range=(from:string,to:string)=>stamp(from)+' to '+stamp(to)+' UTC';
 const lines=['Recorded appointment: '+range(startsAt,endsAt)];
 if(slice.before||slice.after)lines.push('Within this handoff window: '+
  range(new Date(slice.from).toISOString(),new Date(slice.to).toISOString())+
  (slice.before?' · Starts before window':'')+(slice.after?' · Continues after window':''));
 return lines;
}
