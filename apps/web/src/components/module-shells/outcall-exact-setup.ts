export function normalizeOutCallPhone(value:string):string|null{
  const normalized=value.trim().replace(/[\s().-]/g,'');
  return /^\+[1-9]\d{7,14}$/.test(normalized)?normalized:null;
}
export function maskedOutCallPhone(phone:string):string{
  return phone.length<6?'••••':phone.slice(0,3)+'••••'+phone.slice(-4);
}
export function exactVerificationReceipt(phone:string,value:unknown,kind:'started'|'verified'):boolean{
  if(!value||typeof value!=='object')return false;
  const receipt=value as Record<string,unknown>;
  return receipt[kind]===true&&receipt.phoneMasked===maskedOutCallPhone(phone);
}
export function initialCallbackProfile(profiles:ReadonlyArray<{id?:unknown}>):string{
  return profiles.length===1&&typeof profiles[0].id==='string'?profiles[0].id:'';
}
export function validCallbackProfile(profiles:ReadonlyArray<{id?:unknown}>,selected:string):boolean{
  return !!selected&&profiles.some(row=>row.id===selected);
}

export type OutCallScheduleScope={tenantId:string;userId:string;phoneMasked:string;phoneVerifiedAt:string};
export function callbackProfileRevision(profile:{version?:unknown}|undefined):number|null{
 const n=profile?.version;return typeof n==='number'&&Number.isInteger(n)&&n>=1&&n<=2147483647?n:null;
}
export function versionedCallbackKey(version:number|null,uuid:string):string{
 return version===null?uuid:'outcall-profile-v'+version+':'+uuid;
}
export type OutCallScheduleRequest={profileId:string;idempotencyKey:string;runAt?:string};
const finiteDate=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value));
export function outCallScheduleScope(settings:unknown,tenantId:string|null):OutCallScheduleScope|null{
 if(!settings||typeof settings!=='object'||!tenantId)return null;
 const row=settings as Record<string,unknown>;
 if(row.tenantId!==tenantId||typeof row.userId!=='string'||!row.userId||
    typeof row.phoneMasked!=='string'||!/^\+\d{1,3}••••\d{4}$/.test(row.phoneMasked)||!finiteDate(row.phoneVerifiedAt))return null;
 return {tenantId,userId:row.userId,phoneMasked:row.phoneMasked,phoneVerifiedAt:row.phoneVerifiedAt};
}
export function outCallScheduleOwnerMatches(basis:OutCallScheduleScope,settings:unknown,tenantId:string|null){
 if(!settings||typeof settings!=='object'||tenantId!==basis.tenantId)return false;
 const row=settings as Record<string,unknown>;
 return row.tenantId===basis.tenantId&&row.userId===basis.userId;
}
export function outCallScheduleScopeMatches(basis:OutCallScheduleScope,settings:unknown,tenantId:string|null){
 const current=outCallScheduleScope(settings,tenantId);
 return !!current&&basis.tenantId===current.tenantId&&basis.userId===current.userId&&basis.phoneMasked===current.phoneMasked&&
  Date.parse(basis.phoneVerifiedAt)===Date.parse(current.phoneVerifiedAt);
}
export function exactOutCallScheduleReceipt(basis:OutCallScheduleScope,request:OutCallScheduleRequest,value:unknown):boolean{
 if(!value||typeof value!=='object')return false;
 const receipt=value as {call?:Record<string,unknown>;replayed?:unknown},call=receipt.call;
 return !!call&&typeof call.id==='string'&&!!call.id&&typeof receipt.replayed==='boolean'&&
  call.tenantId===basis.tenantId&&call.userId===basis.userId&&call.destinationMasked===basis.phoneMasked&&
  call.profileId===request.profileId&&call.idempotencyKey===request.idempotencyKey&&call.source==='web'&&
  ['scheduled','processing','completed','failed','canceled'].includes(String(call.status))&&finiteDate(call.scheduledAt)&&
  (!request.runAt||(finiteDate(request.runAt)&&Date.parse(call.scheduledAt)===Date.parse(request.runAt)));
}

// Time selections are drafts only. A quick pick stores the exact instant even
// when daylight saving produces the same local clock value twice.
export function callbackLocalMinute(date:Date):string{
 const pad=(n:number)=>String(n).padStart(2,'0');
 return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function callbackQuickMinute(minutes:number,now=Date.now()):{local:string;iso:string}{
 const date=new Date(Math.ceil((now+minutes*60000)/60000)*60000);
 return {local:callbackLocalMinute(date),iso:date.toISOString()};
}
export type CallbackTimeDraft={kind:'immediate'}|{kind:'scheduled';iso:string}|{kind:'invalid'};
export function callbackTimeDraft(local:string,quickIso:string|null,now=Date.now()):CallbackTimeDraft{
 if(local==='')return quickIso?{kind:'invalid'}:{kind:'immediate'};
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local))return {kind:'invalid'};
 const date=new Date(quickIso??local);
 const ms=date.getTime();
 if(!Number.isFinite(ms)||callbackLocalMinute(date)!==local||ms<=now||ms>now+31*86400000)return {kind:'invalid'};
 return {kind:'scheduled',iso:date.toISOString()};
}
