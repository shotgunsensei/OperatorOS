// Explicit safe projection for the guided setup readback. Do not reuse a
// generic commercial serializer (it intentionally strips tenant identity).
type Row=Record<string,unknown>;
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function setupOrderView(row:Row|undefined,tenantId:string){
 if(!row)return null;
 const amount=typeof row.monthly_amount_cents==='string'&&/^\d+$/.test(row.monthly_amount_cents)?Number(row.monthly_amount_cents):row.monthly_amount_cents;
 if(!tenantId||row.tenant_id!==tenantId||!text(row.id)||!uuid.test(row.id)||!text(row.phone_e164)||!/^\+1[2-9]\d{9}$/.test(row.phone_e164)||
   !['local','toll_free'].includes(String(row.number_type))||!text(row.profile_id)||!text(row.flow_id)||
   !text(row.idempotency_key)||!/^[A-Za-z0-9._:+-]{8,160}$/.test(row.idempotency_key)||typeof amount!=='number'||!Number.isSafeInteger(amount)||amount<0||
   !['selected','awaiting_payment','provisioning','attention','ready'].includes(String(row.status))||
   ((row.status==='ready'||row.status==='attention')&&!text(row.channel_id)))throw new Error('Saved setup order could not be verified.');
 return {id:row.id,tenantId,phone:row.phone_e164,numberType:row.number_type,profileId:row.profile_id,flowId:row.flow_id,
   channelId:row.channel_id??null,status:row.status,monthlyAmountCents:amount,idempotencyKey:row.idempotency_key,
   lastErrorCode:row.last_error_code??null,expiresAt:row.expires_at??null,
   providerOrderExists:typeof row.provider_order_exists==='boolean'?row.provider_order_exists:null,
   selectionExpired:typeof row.selection_expired==='boolean'?row.selection_expired:null};
}

export function setupLookupKey(value:unknown):string|null{
 return typeof value==='string'&&/^[A-Za-z0-9._:+-]{8,160}$/.test(value)?value:null;
}
