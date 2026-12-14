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
const selectedPair=z.string().max(147).transform(value=>value.split(',')).pipe(z.array(id).min(1).max(4))
  .refine(values=>new Set(values).size===values.length);
export const stationPairInput=z.object({left:id,right:id,from:isoDay,through:isoDay,leftStops:selectedPair.optional(),rightStops:selectedPair.optional()})
  .strict().refine(q=>q.left!==q.right&&q.from<=q.through&&Date.parse(q.through+'T00:00:00Z')-Date.parse(q.from+'T00:00:00Z')<=30*86400000&&
    (!!q.leftStops===!!q.rightStops)&&!(q.leftStops??[]).some(stop=>q.rightStops?.includes(stop)));
export type StationPairFilter=z.infer<typeof stationPairInput>;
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
export function pairIdentityFailure(rows:{side:string;drawerId:string;receiptId:string|null}[]){
  if(rows.length>400)return 'receipt_limit' as const;
  const drawers=new Map<string,string>(),receipts=new Set<string>();
  for(const row of rows){
    const owner=drawers.get(row.drawerId);
    if((owner&&owner!==row.side)||(row.receiptId!==null&&receipts.has(row.receiptId)))return 'identity_conflict' as const;
    drawers.set(row.drawerId,row.side);
    if(row.receiptId!==null)receipts.add(row.receiptId);
  }
  return ['left','right'].every(side=>[...drawers.values()].includes(side))?null:'identity_conflict' as const;
}
export const compareSum=(values:number[])=>values.reduce((sum,value)=>sum+BigInt(value),0n).toString();
