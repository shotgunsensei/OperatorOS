import {outCallScheduleScope,type OutCallScheduleScope,type OutCallScheduleRequest} from './outcall-exact-setup';

export type PendingOutCall={basis:OutCallScheduleScope;request:OutCallScheduleRequest};
type StorageBoundary=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type ReadState={kind:'empty'}|{kind:'pending';intent:PendingOutCall}|{kind:'blocked'};
const validId=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=120&&value.trim()===value;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

export function pendingOutCallOwnerKey(settings:unknown,tenantId:string|null):string|null{
  if(!object(settings)||!validId(tenantId)||settings.tenantId!==tenantId||!validId(settings.userId))return null;
  return 'operatoros:outcall:uncertain:v1:'+JSON.stringify([tenantId,settings.userId]);
}

function exactIntent(value:unknown,key:string):PendingOutCall|null{
  if(!object(value)||!object(value.basis)||!object(value.request)||Object.keys(value).length!==2)return null;
  const {basis,request}=value;
  if(Object.keys(basis).length!==4||pendingOutCallOwnerKey(basis,typeof basis.tenantId==='string'?basis.tenantId:null)!==key)return null;
  const scope=outCallScheduleScope(basis,basis.tenantId as string);
  if(!scope||!validId(request.profileId)||!validId(request.idempotencyKey))return null;
  if(Object.keys(request).length!==(Object.hasOwn(request,'runAt')?3:2))return null;
  if(Object.hasOwn(request,'runAt')&&(typeof request.runAt!=='string'||!Number.isFinite(Date.parse(request.runAt))))return null;
  return {basis:scope,request:{profileId:request.profileId,idempotencyKey:request.idempotencyKey,
    ...(typeof request.runAt==='string'?{runAt:request.runAt}:{})}};
}
export const samePendingOutCall=(a:PendingOutCall,b:PendingOutCall)=>JSON.stringify(a)===JSON.stringify(b);

export function readPendingOutCall(storage:StorageBoundary|null,key:string):ReadState{
  if(!storage)return {kind:'blocked'};
  try{
    const saved=storage.getItem(key);
    if(saved===null)return {kind:'empty'};
    const intent=exactIntent(JSON.parse(saved),key);
    return intent?{kind:'pending',intent}:{kind:'blocked'};
  }catch{return {kind:'blocked'};}
}

export function savePendingOutCall(storage:StorageBoundary|null,key:string,value:PendingOutCall):boolean{
  if(!storage)return false;
  const intent=exactIntent(value,key);
  if(!intent)return false;
  const prior=readPendingOutCall(storage,key);
  if(prior.kind==='blocked'||(prior.kind==='pending'&&!samePendingOutCall(prior.intent,intent)))return false;
  try{
    if(prior.kind==='empty')storage.setItem(key,JSON.stringify(intent));
    const verified=readPendingOutCall(storage,key);
    return verified.kind==='pending'&&samePendingOutCall(verified.intent,intent);
  }catch{return false;}
}

export function clearPendingOutCall(storage:StorageBoundary|null,key:string,value:PendingOutCall):boolean{
  if(!storage)return false;
  const intent=exactIntent(value,key),prior=readPendingOutCall(storage,key);
  if(!intent||prior.kind!=='pending'||!samePendingOutCall(prior.intent,intent))return false;
  try{storage.removeItem(key);return readPendingOutCall(storage,key).kind==='empty';}catch{return false;}
}
