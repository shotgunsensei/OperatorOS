import {z} from 'zod';

export const pickupCapacityId=z.string().uuid().transform(value=>value.toLowerCase());
const time=z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const localDate=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T00:00:00.000Z');
  return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
});
const zone=z.string().regex(/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/).max(64).transform((value,ctx)=>{
  try{return new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;}
  catch{ctx.addIssue({code:'custom',message:'Choose a valid named time zone.'});return z.NEVER;}
});
const slot=z.object({start:time,end:time,limit:z.number().int().min(1).max(200)}).strict();
export const pickupSlotPlan=z.object({
  stopVersion:z.number().int().min(1).max(2147483647),date:localDate,timezone:zone,
  baseRevision:z.number().int().min(0).max(2147483646),paused:z.boolean(),reviewed:z.literal(true),
  slots:z.array(slot).min(1).max(16).transform(slots=>[...slots].sort((left,right)=>left.start.localeCompare(right.start))),
}).strict().superRefine(({slots},ctx)=>{
  if(slots.some((slot,index)=>slot.start>=slot.end||(index>0&&slots[index-1].end>slot.start)))
    ctx.addIssue({code:'custom',message:'Use non-overlapping pickup slots in forward order.'});
});
export type PickupSlotPlan=z.infer<typeof pickupSlotPlan>;
