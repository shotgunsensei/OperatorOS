export const vendorWorkQueues=[
  {id:'all',label:'All loaded work'},
  {id:'proof_submitted',label:'Awaiting proof review'},
  {id:'dispatched',label:'Awaiting vendor proof'},
  {id:'accepted',label:'Accepted'},
  {id:'revoked',label:'Access revoked'},
] as const;
export type VendorWorkQueue=(typeof vendorWorkQueues)[number]['id'];

export function selectVendorWorkQueue<T extends {id:string;state:string;revokedAt?:string|null}>(
  rows:readonly T[],queue:VendorWorkQueue,pendingRevocations:ReadonlySet<string>,
):readonly T[]{
  if(queue==='all')return rows;
  return rows.filter(row=>pendingRevocations.has(row.id)||(queue==='revoked'?!!row.revokedAt:!row.revokedAt&&row.state===queue));
}
