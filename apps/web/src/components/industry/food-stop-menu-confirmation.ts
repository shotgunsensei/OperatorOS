import type {FoodPickupMenuReview} from '@/lib/auth';

export type StopMenuConfirmation={planRevision:number;menuId:string;windowStart:string;windowEnd:string};

export function matchesStopMenuCommand(raw:unknown,expected:StopMenuConfirmation):boolean {
  if(!raw||typeof raw!=='object')return false;
  const row=raw as Record<string,unknown>;
  return row.planRevision===expected.planRevision&&row.menuId===expected.menuId;
}

export function matchesStopMenuReadback(row:FoodPickupMenuReview|null|undefined,expected:StopMenuConfirmation):boolean {
  return row?.status==='reviewed'&&row.planRevision===expected.planRevision&&row.menu?.id===expected.menuId&&
    row.windowStart===expected.windowStart&&row.windowEnd===expected.windowEnd&&
    typeof row.reviewedAt==='string'&&Number.isFinite(Date.parse(row.reviewedAt));
}
