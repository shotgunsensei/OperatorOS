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

type Terminal='collected'|'dismissed';
export type PickupDispositionCommand={action:Terminal;commandId:string;expectedActorId?:string};
type Scope={tenant:string;station:string;code:string;command:PickupDispositionCommand};
export type PickupDispositionMarker=Scope&{command:PickupDispositionCommand&{expectedActorId:string}};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exactKeys=(v:Record<string,unknown>,keys:string)=>Object.keys(v).sort().join(',')===keys;
const storageKey=(tenant:string)=>'operatoros-food-pickup-disposition-v1:'+tenant;
export function pickupDispositionMarker(raw:string,tenant:string):PickupDispositionMarker|null{
  try{
    const v:unknown=JSON.parse(raw);
    if(!object(v)||!exactKeys(v,'code,command,station,tenant')||v.tenant!==tenant||!uuid(tenant)||!uuid(v.station)||
      typeof v.code!=='string'||!pickupCodePattern.test(v.code)||!object(v.command)||!exactKeys(v.command,'action,commandId,expectedActorId')||
      (v.command.action!=='collected'&&v.command.action!=='dismissed')||!uuid(v.command.commandId)||!uuid(v.command.expectedActorId))return null;
    return {tenant,station:v.station,code:v.code,command:{action:v.command.action,commandId:v.command.commandId,expectedActorId:v.command.expectedActorId}};
  }catch{return null;}
}
export function readPickupDispositionMarker(tenant:string):{marker:PickupDispositionMarker|null;blocked:boolean}{
  try{const raw=sessionStorage.getItem(storageKey(tenant));if(raw===null)return {marker:null,blocked:false};
    const marker=pickupDispositionMarker(raw,tenant);return {marker,blocked:!marker};}
  catch{return {marker:null,blocked:true};}
}
const same=(a:PickupDispositionMarker,b:PickupDispositionMarker)=>a.tenant===b.tenant&&a.station===b.station&&a.code===b.code&&
  a.command.commandId===b.command.commandId&&a.command.action===b.command.action&&a.command.expectedActorId===b.command.expectedActorId;
export function retainPickupDispositionMarker(marker:PickupDispositionMarker){
  const prior=readPickupDispositionMarker(marker.tenant);
  if(prior.blocked||(prior.marker&&!same(prior.marker,marker)))throw new Error('Another pickup action must be resolved first.');
  sessionStorage.setItem(storageKey(marker.tenant),JSON.stringify(marker));
  const saved=readPickupDispositionMarker(marker.tenant);
  if(saved.blocked||!saved.marker||!same(saved.marker,marker))throw new Error('Cannot retain the exact pickup action.');
}
export function clearPickupDispositionMarker(marker:PickupDispositionMarker){
  const prior=readPickupDispositionMarker(marker.tenant);
  if(prior.blocked||!prior.marker||!same(prior.marker,marker))throw new Error('Saved pickup action changed. Ask your manager.');
  sessionStorage.removeItem(storageKey(marker.tenant));
  if(sessionStorage.getItem(storageKey(marker.tenant))!==null)throw new Error('Saved pickup action could not be cleared.');
}
export function verifyPickupDisposition(value:unknown,scope:Scope):value is {actorId:string;state:'recorded'|'not_recorded';retryAllowed:boolean}{
  return object(value)&&exactKeys(value,'action,actorId,code,commandId,retryAllowed,state,stationId,tenantId')&&
    value.tenantId===scope.tenant&&value.stationId===scope.station&&value.code===scope.code&&
    value.commandId===scope.command.commandId&&value.action===scope.command.action&&uuid(value.actorId)&&
    (scope.command.expectedActorId===undefined||value.actorId===scope.command.expectedActorId)&&
    typeof value.retryAllowed==='boolean'&&(value.state==='not_recorded'||(value.state==='recorded'&&!value.retryAllowed));
}
