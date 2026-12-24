export const pickupCodePattern=/^[2-9A-HJKMNP-Z]{6}$/;
export function pickupCode(input:unknown):string|null {
  if(typeof input!=='string')return null;
  const normalized=input.trim().toUpperCase();
  return pickupCodePattern.test(normalized)?normalized:null;
}
export function confirmsPickupDisposition(receipt:unknown,expected:{code:string;action:'collected'|'dismissed'}):boolean{
  if(!receipt||typeof receipt!=='object'||Array.isArray(receipt))return false;
  return 'code' in receipt&&receipt.code===expected.code&&'action' in receipt&&receipt.action===expected.action;
}

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export type PickupTerminal='collected'|'dismissed';
const terminal=(v:unknown):v is PickupTerminal=>v==='collected'||v==='dismissed';
export type PickupDispositionMarker={tenant:string;station:string;actorId:string;code:string;command:{action:PickupTerminal;commandId:string}};
export const pickupDispositionMarkerKey=(tenant:string,station:string)=>'operatoros-food-pickup-disposition-v1:'+tenant+':'+station;
// Same-tab storage only, for one anonymous pickup operation. Never accept a
// malformed value as an empty register or silently discard an unresolved code.
export function readPickupDispositionMarker(raw:string|null,tenant:string,station:string):PickupDispositionMarker|null {
  if(raw===null)return null;
  try{
    if(raw.length>500)throw new Error();
    const v:unknown=JSON.parse(raw);
    if(!obj(v)||Object.keys(v).sort().join(',')!=='actorId,code,command,station,tenant'||
      !id(tenant)||!id(station)||v.tenant!==tenant||v.station!==station||!id(v.actorId)||
      typeof v.code!=='string'||!pickupCodePattern.test(v.code)||!obj(v.command)||
      Object.keys(v.command).sort().join(',')!=='action,commandId'||!terminal(v.command.action)||!id(v.command.commandId))throw new Error();
    return {tenant,station,actorId:v.actorId,code:v.code,command:{action:v.command.action,commandId:v.command.commandId}};
  }catch{throw new Error('PICKUP_DISPOSITION_STORAGE_UNVERIFIED');}
}
export function samePickupDisposition(a:PickupDispositionMarker|null,b:PickupDispositionMarker):boolean {
  return !!a&&a.tenant===b.tenant&&a.station===b.station&&a.actorId===b.actorId&&a.code===b.code&&
    a.command.action===b.command.action&&a.command.commandId===b.command.commandId;
}
export function readPickupDispositionReceipt(value:unknown,expected:{code:string;action:PickupTerminal;commandId:string;actorId?:string}):
 {state:'recorded'|'not_recorded';actorId:string}|null {
  if(!obj(value)||Object.keys(value).sort().join(',')!=='action,actorId,code,commandId,state'||
    value.code!==expected.code||value.action!==expected.action||value.commandId!==expected.commandId||
    !id(value.actorId)||(expected.actorId!==undefined&&value.actorId!==expected.actorId)||
    (value.state!=='recorded'&&value.state!=='not_recorded'))return null;
  return {state:value.state,actorId:value.actorId};
}
