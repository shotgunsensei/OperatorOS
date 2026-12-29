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

// A private review draft only: assign exactly the chosen, currently unallocated
// held tickets to the earliest future windows that fit the observed admissions.
// Never move existing allocations or claim capacity before the locked native write.
export function proposeUnallocatedPickupWindows(desk:FoodPickupAllocationDesk,orderedKeys:string[]):Record<string,string>|null{
  if(!desk.canAllocate||orderedKeys.length<2||orderedKeys.length>12||new Set(orderedKeys).size!==orderedKeys.length)return null;
  const occupancy=currentPickupOccupancy(desk);if(!occupancy)return null;
  const slots=occupancy.filter(r=>r.future).sort((a,b)=>Date.parse(a.windowStart)-Date.parse(b.windowStart));
  if(slots.some((r,i)=>i>0&&Date.parse(slots[i-1].windowEnd)>Date.parse(r.windowStart)))return null;
  const ticketKey=(t:FoodPickupAllocationDesk['tickets'][number])=>t.drawerId+':'+t.orderId;
  if(new Set(desk.tickets.map(ticketKey)).size!==desk.tickets.length||orderedKeys.some(k=>!desk.tickets.some(t=>ticketKey(t)===k&&t.allocation===null&&t.availableForMenu&&!t.assignedElsewhere&&!t.stockClaimPending)))return null;
  const remaining=slots.map(s=>s.remaining),result:Record<string,string>={};
  for(const k of orderedKeys){const next=remaining.findIndex(n=>n>0);if(next<0)return null;remaining[next]--;result[k]='allocate:'+slots[next].start;}
  return result;
}
