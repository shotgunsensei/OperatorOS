import {z} from 'zod';

const next=z.number().int().min(1).max(999999999);
const note=z.string().trim().min(1).max(120).refine(value=>![...value].some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127||char==='@'));
export const reorderDraft=z.object({stockRevision:z.number().int().min(1).max(2147483647),targetQuantity:next,
  sourceRef:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/),note}).strict();
export const reorderReview=z.object({reason:note,reviewed:z.literal(true)}).strict();
export type ReorderDraft=z.infer<typeof reorderDraft>;
export type ReorderReview=z.infer<typeof reorderReview>;
export function exactReorderQuantity(onHand:number|null,threshold:number|null,target:number){
  if(onHand===null||threshold===null||
    ![onHand,threshold,target].every(value=>Number.isSafeInteger(value)&&value>=0&&value<=999999999)||
    onHand>threshold||target<=threshold)return null;
  return target-onHand;
}
