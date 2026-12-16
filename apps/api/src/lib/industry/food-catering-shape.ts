import {z} from 'zod';

export const cateringId=z.string().uuid().transform(value=>value.toLowerCase());
const utc=z.string().regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z$/)
  .refine(value=>{const date=new Date(value);return Number.isFinite(date.valueOf())&&date.toISOString()===value;});
export const cateringInquiry=z.object({
  reference:z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/),serviceAt:utc,headcount:z.number().int().min(1).max(5000),
}).strict();
const cateringLine=z.object({
  item:z.string().trim().min(1).max(60).refine(value=>!/[\x00-\x1f\x7f@]/.test(value)),
  lane:z.enum(['hot','cold','pack']),quantity:z.number().int().min(1).max(5000),unitCents:z.number().int().min(0).max(999999),
}).strict();
export const cateringApproval=z.object({
  prepDueAt:utc,requestId:cateringId,managerApproved:z.literal(true),lines:z.array(cateringLine).min(1).max(20),
}).strict();
export type CateringInquiry=z.infer<typeof cateringInquiry>;
export type CateringApproval=z.infer<typeof cateringApproval>;

export function cateringSubtotal(lines:CateringApproval['lines']){
  const subtotal=lines.reduce((total,line)=>total+BigInt(line.quantity)*BigInt(line.unitCents),0n);
  return subtotal>0n&&subtotal<=100_000_000n?Number(subtotal):null;
}
