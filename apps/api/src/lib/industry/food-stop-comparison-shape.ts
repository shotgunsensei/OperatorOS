import {z} from 'zod';

const isoDay=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(value+'T00:00:00.000Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
});
const id=z.string().uuid().transform(value=>value.toLowerCase());
const selected=z.string().max(295).transform(value=>value.split(',')).pipe(z.array(id).min(2).max(8))
  .refine(values=>new Set(values).size===values.length);
export const stopComparisonInput=z.object({stationId:id,from:isoDay,through:isoDay,stops:selected.optional()}).strict().refine(
  value=>value.from<=value.through&&Date.parse(value.through+'T00:00:00Z')-Date.parse(value.from+'T00:00:00Z')<=30*86400000,
  {message:'Select an inclusive period of at most 31 local dates.'});
export type ComparisonFilter=z.infer<typeof stopComparisonInput>;
type Window={drawerId:string;stopId:string;openedAt:string;closedAt:string};
export function withheldOverlaps(windows:Window[]):Set<string>{
  const blocked=new Set<string>(),orders=new Map<string,string>();
  const candidates:{start:number;end:number;stopId:string}[]=[];
  for(const row of windows){
    const start=Date.parse(row.openedAt),end=Date.parse(row.closedAt);
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)blocked.add(row.stopId);
    else candidates.push({start,end,stopId:row.stopId});
    const prior=orders.get(row.drawerId);
    if(prior!==undefined){blocked.add(prior);blocked.add(row.stopId);}
    orders.set(row.drawerId,row.stopId);
  }
  // At most 8 reviewed stops with up to 32 drawers each.
  candidates.sort((a,b)=>a.start-b.start);
  for(let i=0;i<candidates.length;i++)for(let j=i+1;j<candidates.length&&candidates[j].start<candidates[i].end;j++){
    blocked.add(candidates[i].stopId);blocked.add(candidates[j].stopId);
  }
  return blocked;
}
export const compareSum=(values:number[])=>values.reduce((sum,value)=>sum+BigInt(value),0n).toString();
