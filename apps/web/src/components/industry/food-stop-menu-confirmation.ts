import type {FoodPickupMenuReview} from '@/lib/auth';

export type StopMenuConfirmation={planRevision:number;menuId:string;windowStart:string;windowEnd:string};

export function matchesStopMenuCommand(raw:unknown,expected:StopMenuConfirmation):boolean {
  if(!raw||typeof raw!=='object')return false;
  const row=raw as Record<string,unknown>;
  return row.planRevision===expected.planRevision&&row.menuId===expected.menuId;
}

function canonicalUtc(value:unknown):value is string {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value;
}

export function matchesStopMenuReadback(row:FoodPickupMenuReview|null|undefined,expected:StopMenuConfirmation):boolean {
  return row?.status==='reviewed'&&row.planRevision===expected.planRevision&&row.menu?.id===expected.menuId&&
    row.windowStart===expected.windowStart&&row.windowEnd===expected.windowEnd&&
    canonicalUtc(row.windowStart)&&canonicalUtc(row.windowEnd)&&row.windowStart<row.windowEnd&&canonicalUtc(row.reviewedAt);
}
