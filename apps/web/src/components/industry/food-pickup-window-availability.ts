import type {FoodPickupAllocationDesk,FoodPickupCapacitySlot,FoodPickupWindowOccupancy} from '@/lib/auth';
export function currentPickupOccupancy(desk:FoodPickupAllocationDesk){
  const entries=desk.occupancy;
  if(!Array.isArray(entries)||entries.length!==desk.choices.length||new Set(entries.map(r=>r.start)).size!==entries.length||!desk.choices.every(s=>entries.some(r=>r.start===s.start&&r.end===s.end&&r.limit===s.limit&&Number.isSafeInteger(r.used)&&r.used>=0&&r.remaining===Math.max(0,r.limit-r.used)&&typeof r.future==='boolean'&&Number.isFinite(Date.parse(r.windowStart))&&Date.parse(r.windowEnd)>Date.parse(r.windowStart))))return null;
  return entries;
}
export function pickupChoiceAvailability(occupancy:FoodPickupWindowOccupancy[]|null,slot:FoodPickupCapacitySlot,ticket:FoodPickupAllocationDesk['tickets'][number]){
  const row=occupancy?.find(r=>r.start===slot.start);if(!row)return null;
  const prior=ticket.allocation;
  const ownOverlap=prior?.action==='allocate'&&Date.parse(prior.slotStart)<Date.parse(row.windowEnd)&&Date.parse(prior.slotEnd)>Date.parse(row.windowStart);
  // The native write excludes this same ticket from its overlap admission check.
  const remaining=Math.max(0,row.limit-row.used+Number(ownOverlap&&row.used>0));
  return {row,eligible:row.future&&remaining>0,remaining};
}
