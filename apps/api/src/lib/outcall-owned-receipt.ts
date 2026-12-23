type Scope = {tenantId:string;userId:string};
type Row = Record<string,unknown>;

export function outCallOwnedIdentity(row:Row,scope:Scope):Scope|null {
  if(!scope.tenantId||!scope.userId||row.tenant_id!==scope.tenantId||row.user_id!==scope.userId)return null;
  return {tenantId:scope.tenantId,userId:scope.userId};
}

export function outCallOwnedReceipt(row:Row,scope:Scope){
  const identity=outCallOwnedIdentity(row,scope);
  if(!identity||row.source!=='web'||typeof row.id!=='string'||!row.id||
    typeof row.idempotency_key!=='string'||!row.idempotency_key)return null;
  // A receipt exposes the authenticated owner's exact request, never destination
  // fingerprints, ciphertext, private phrases or provider submission references.
  return {...identity,id:row.id,profileId:row.profile_id,destinationMasked:row.destination_masked,
    source:row.source,status:row.status,provider:row.provider,idempotencyKey:row.idempotency_key,
    scheduledAt:row.scheduled_at,startedAt:row.started_at,completedAt:row.completed_at,
    canceledAt:row.canceled_at,failureCode:row.failure_code,createdAt:row.created_at,updatedAt:row.updated_at};
}

export function outCallRequestLookupKey(value:unknown):string|null{
  return typeof value==='string'&&value.length>0&&value.length<=120&&value.trim()===value?value:null;
}
