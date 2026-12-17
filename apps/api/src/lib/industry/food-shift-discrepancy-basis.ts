import {createHash} from 'node:crypto';
import {z} from 'zod';

export const discrepancyReview=z.object({
  revision:z.number().int().min(0).max(2147483646),basisDigest:z.string().regex(/^[a-f0-9]{64}$/),
  outcome:z.enum(['explained','followup_required']),
  reason:z.string().trim().min(5).max(240).refine(value=>![...value].some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127||char==='@')),
  sourceRef:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/).nullable(),reviewed:z.literal(true),
}).strict();
export type DiscrepancyInput=z.infer<typeof discrepancyReview>;
export type SealedClose={
  closeAt:string;drawerClosedAt:string;cashierId:string|null;openingFloatCents:number;appliedCashCents:string;
  movementNetCents:string;refundedCashCents:string;expectedCents:string;countedCents:number;varianceCents:string;
};
export function exactShiftBasis(tenant:string,station:string,drawer:string,source:SealedClose){
  const {closeAt,drawerClosedAt,cashierId,openingFloatCents,countedCents}=source;
  const values=[source.appliedCashCents,source.movementNetCents,source.refundedCashCents,source.expectedCents,source.varianceCents];
  if(closeAt!==drawerClosedAt||!Number.isFinite(Date.parse(closeAt))||
    !values.every(x=>typeof x==='string'&&/^(?:0|-?[1-9][0-9]{0,18})$/.test(x))||
    ![openingFloatCents,countedCents].every(value=>Number.isSafeInteger(value)&&value>=0&&value<=999999999))return null;
  const [paid,moved,refund,expected,variance]=values.map(value=>BigInt(value));
  if(paid<0n||refund<0n||expected<0n||BigInt(openingFloatCents)+paid+moved-refund!==expected||BigInt(countedCents)-expected!==variance)
    return null;
  const details={closeAt,openingFloatCents,appliedCashCents:paid.toString(),movementNetCents:moved.toString(),
    refundedCashCents:refund.toString(),expectedCents:expected.toString(),countedCents,varianceCents:variance.toString()};
  const digest=createHash('sha256').update(JSON.stringify(['food-shift-discrepancy-v1',tenant,station,drawer,cashierId,details])).digest('hex');
  return {details,digest,nonzero:variance!==0n};
}
