import {z} from 'zod';

const version=z.number().int().min(0).max(2147483646);
export const cateringReadiness=z.discriminatedUnion('state',[
  z.object({state:z.literal('ready'),revision:version}).strict(),
  z.object({state:z.literal('needs_review'),revision:version}).strict(),
  z.object({state:z.literal('shortage'),revision:version,shortfall:z.number().int().min(1).max(5000)}).strict(),
]);
export type CateringReadiness=z.infer<typeof cateringReadiness>;
