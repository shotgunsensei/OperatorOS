import type {FoodShiftDiscrepancyClose,FoodShiftDiscrepancyInput,FoodShiftDiscrepancyReview} from '@/lib/auth';

const closeFields=[
 'closeAt','openingFloatCents','appliedCashCents','movementNetCents','refundedCashCents','expectedCents','countedCents','varianceCents',
] as const;

export function exactShiftDiscrepancyReceipt(saved:FoodShiftDiscrepancyReview|null,station:string,drawer:string,
 input:FoodShiftDiscrepancyInput,close:FoodShiftDiscrepancyClose){
 return Boolean(saved&&saved.drawerId===drawer&&saved.stationId===station&&saved.basisDigest===input.basisDigest&&
  saved.revision===input.revision+1&&saved.outcome===input.outcome&&saved.reason===input.reason&&saved.sourceRef===input.sourceRef&&
  typeof saved.reviewedAt==='string'&&Number.isFinite(Date.parse(saved.reviewedAt))&&saved.frozenClose&&
  closeFields.every(field=>saved.frozenClose[field]===close[field]));
}
