import {createHash} from 'node:crypto';

type Seat={id:string;version:number;seatCount?:number};
type Observation={id:string;registrationId:string;registrationVersion:number;eventVersion:number;date:string;effectiveId:string;
  outcome:'attended'|'no-show';revision:number;openReviews:number};
export function churchEventCloseoutBasis(event:{id:string;version:number;date:string},seats:readonly Seat[],observations:readonly Observation[]){
  if(seats.length>200||observations.length>400||new Set(seats.map(row=>row.id)).size!==seats.length||
    new Set(observations.map(row=>row.id)).size!==observations.length)throw new Error('Review incomplete or duplicated attendance evidence.');
  const active=new Map(seats.map(row=>[row.id,row.version]));
  if(seats.some(s=>s.seatCount!==undefined&&(!Number.isSafeInteger(s.seatCount)||s.seatCount<1||s.seatCount>6)))throw new Error('Invalid confirmed seat count.');
  const total=seats.reduce((n,s)=>n+(s.seatCount??1),0);if(total>200)throw new Error('Too many confirmed seats.');
  const counts={confirmed:total,attended:0,noShow:0,unobserved:total,historicalUnmatched:0,pendingReviews:0};
  const matched=new Set<string>();
  for(const row of observations){
    if(row.eventVersion!==event.version||row.date!==event.date||active.get(row.registrationId)!==row.registrationVersion){
      counts.historicalUnmatched++;continue;
    }
    if(matched.has(row.registrationId))throw new Error('Review duplicated observations before closing attendance.');
    matched.add(row.registrationId);counts.unobserved--;counts.pendingReviews+=row.openReviews;
    if(row.outcome==='attended')counts.attended++;else counts.noShow++;
  }
  const byId=(a:{id:string},b:{id:string})=>a.id<b.id?-1:a.id>b.id?1:0;
  const digest=createHash('sha256').update(JSON.stringify(['church-free-event-closeout-v1',event.id,event.version,event.date,
    [...seats].sort(byId).map(s=>s.seatCount&&s.seatCount>1?[s.id,s.version,s.seatCount]:[s.id,s.version]),[...observations].sort(byId).map(r=>[
      r.id,r.registrationId,r.registrationVersion,r.eventVersion,r.date,r.effectiveId,r.outcome,r.revision,r.openReviews,
    ])])).digest('hex');
  return {digest,counts};
}
