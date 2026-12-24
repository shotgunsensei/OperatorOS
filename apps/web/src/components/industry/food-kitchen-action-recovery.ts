import type {FoodKitchenActionReceipt,FoodKitchenCommand,FoodKitchenCursor,FoodKitchenReceiptState,FoodRegisterPrepLane} from '@/lib/auth';

type Action=FoodKitchenCommand['action'];
export type KitchenActionMarker={tenant:string;station:string;lane:FoodRegisterPrepLane;actorId:string;
  ticket:FoodKitchenCursor;command:Omit<FoodKitchenCommand,'expectedActorId'>};
export type KitchenActionRecovery={loaded:boolean;marker:KitchenActionMarker|null;blocked:boolean};
const actions=new Set<Action>(['ready','recall','send-offline-to-prep','mark-offline-fulfilled']);
const id=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const keys=(v:Record<string,unknown>,expected:string)=>Object.keys(v).sort().join(',')===expected;
export const kitchenActionStorageKey=(tenant:string)=>'operatoros-food-kitchen-action-v1:'+tenant;
export const markerLane=(m:KitchenActionMarker)=>m.station+':'+m.lane;
export const pendingKitchenCommand=(m:KitchenActionMarker):FoodKitchenCommand=>({...m.command,expectedActorId:m.actorId});

export function parseKitchenMarker(raw:string,tenant:string):KitchenActionMarker|null{
  try{
    const v:unknown=JSON.parse(raw);
    if(!obj(v)||!keys(v,'actorId,command,lane,station,tenant,ticket')||v.tenant!==tenant||!id(tenant)||!id(v.station)||
      !id(v.actorId)||!(v.lane==='hot'||v.lane==='cold')||!obj(v.ticket)||!keys(v.ticket,'drawerId,orderId')||
      !id(v.ticket.drawerId)||!id(v.ticket.orderId)||!obj(v.command)||!keys(v.command,'action,commandId,revision')||
      !actions.has(v.command.action as Action)||!id(v.command.commandId)||typeof v.command.revision!=='number'||
      !Number.isSafeInteger(v.command.revision)||v.command.revision<0||v.command.revision>2147483646)return null;
    if((v.command.action==='send-offline-to-prep'||v.command.action==='mark-offline-fulfilled')&&v.command.revision!==0)return null;
    return {tenant,station:v.station,lane:v.lane,actorId:v.actorId,
      ticket:{drawerId:v.ticket.drawerId,orderId:v.ticket.orderId},
      command:{action:v.command.action as Action,commandId:v.command.commandId,revision:v.command.revision}};
  }catch{return null;}
}
const same=(a:KitchenActionMarker,b:KitchenActionMarker)=>a.tenant===b.tenant&&a.station===b.station&&a.lane===b.lane&&a.actorId===b.actorId&&
  a.ticket.drawerId===b.ticket.drawerId&&a.ticket.orderId===b.ticket.orderId&&a.command.action===b.command.action&&
  a.command.commandId===b.command.commandId&&a.command.revision===b.command.revision;
export function readKitchenActionMarker(tenant:string):KitchenActionRecovery{
  try{
    const raw=sessionStorage.getItem(kitchenActionStorageKey(tenant));
    if(raw===null)return {loaded:true,marker:null,blocked:false};
    const marker=parseKitchenMarker(raw,tenant);
    return {loaded:true,marker,blocked:!marker};
  }catch{return {loaded:true,marker:null,blocked:true};}
}
export function retainKitchenActionMarker(marker:KitchenActionMarker){
  const serialized=JSON.stringify(marker),parsed=parseKitchenMarker(serialized,marker.tenant),prior=readKitchenActionMarker(marker.tenant);
  if(!parsed||prior.blocked||(prior.marker&&!same(prior.marker,parsed)))throw new Error('A different or unreadable saved prep action must be resolved first.');
  sessionStorage.setItem(kitchenActionStorageKey(marker.tenant),serialized);
  const saved=readKitchenActionMarker(marker.tenant);
  if(saved.blocked||!saved.marker||!same(saved.marker,parsed))throw new Error('Could not retain the exact prep action in this browser.');
}
export function clearKitchenActionMarker(marker:KitchenActionMarker){
  const saved=readKitchenActionMarker(marker.tenant),parsed=parseKitchenMarker(JSON.stringify(marker),marker.tenant);
  if(saved.blocked||!saved.marker||!parsed||!same(saved.marker,parsed))throw new Error('Saved prep action changed; reopen the original lane.');
  sessionStorage.removeItem(kitchenActionStorageKey(marker.tenant));
  const after=readKitchenActionMarker(marker.tenant);
  if(after.blocked||after.marker)throw new Error('Could not clear the confirmed saved prep action.');
}
type Basis={station:string;lane:FoodRegisterPrepLane;ticket:FoodKitchenCursor;command:FoodKitchenCommand};
const identityMatches=(r:FoodKitchenActionReceipt|FoodKitchenReceiptState,b:Basis)=>!!r&&r.stationId===b.station&&r.lane===b.lane&&
  r.drawerId===b.ticket.drawerId&&r.orderId===b.ticket.orderId&&r.action===b.command.action&&r.commandId===b.command.commandId&&
  id(r.actorId)&&(b.command.expectedActorId===undefined||r.actorId===b.command.expectedActorId);
const validReadyTime=(r:FoodKitchenActionReceipt,b:Basis)=>b.command.action==='ready'?
  typeof r.readyAt==='string'&&Number.isFinite(Date.parse(r.readyAt)):r.readyAt===null;
export function verifyKitchenActionReceipt(r:FoodKitchenActionReceipt,b:Basis){
  return identityMatches(r,b)&&r.revision===b.command.revision+1&&validReadyTime(r,b);
}
export function verifyKitchenReceiptState(r:FoodKitchenReceiptState,b:Basis){
  return identityMatches(r,b)&&((r.state==='not_recorded'&&r.revision===b.command.revision)||
    (r.state==='recorded'&&verifyKitchenActionReceipt(r,b)));
}
