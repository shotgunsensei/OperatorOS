export type PrepWaitBand=0|5|10|15;
/** Approximate queue age; never a promised completion time or priority change. */
export function prepWaitMinutes(queuedAt:unknown,now:number):number|null{
 if(typeof queuedAt!=='string'||!Number.isFinite(now)||
   !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(queuedAt))return null;
 const date=Date.parse(queuedAt.slice(0,10)+'T00:00:00Z'),stamp=Date.parse(queuedAt);
 if(!Number.isFinite(date)||new Date(date).toISOString().slice(0,10)!==queuedAt.slice(0,10)||
   !Number.isFinite(stamp)||stamp>now)return null;
 return Math.floor((now-stamp)/60000);
}
export function prepWaitMatches(queuedAt:unknown,now:number,band:PrepWaitBand){
 if(!band)return true;
 const age=prepWaitMinutes(queuedAt,now);
 return age!==null&&age>=band;
}
export function prepWaitSummary(tickets:{queuedAt:unknown}[],now:number){
 const result:{oldest:number|null;unknown:number;counts:Record<5|10|15,number>}={oldest:null,unknown:0,counts:{5:0,10:0,15:0}};
 for(const ticket of tickets){
   const age=prepWaitMinutes(ticket.queuedAt,now);
   if(age===null){result.unknown++;continue;}
   result.oldest=Math.max(result.oldest??0,age);
   for(const band of [5,10,15] as const)if(age>=band)result.counts[band]++;
 }
 return result;
}
