import type {FoodHeldCorrectionRecorded,FoodHeldCorrectionCancelled} from '@/lib/auth';
export type CorrectionMarker={tenant:string;station:string;drawer:string;originalId:string;commandId:string;expectedVersion:number;expectedTotalCents:number};
export type CorrectionRecovery={marker:CorrectionMarker|null;blocked:boolean};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const key=(tenant:string,station:string,drawer:string)=>'operatoros:register-correction:'+JSON.stringify([tenant,station,drawer]);
function decode(raw:string|null,tenant:string,station:string,drawer:string):CorrectionMarker|null{
  if(raw===null)return null;
  const r=JSON.parse(raw) as CorrectionMarker;
  if(!r||r.tenant!==tenant||r.station!==station||r.drawer!==drawer||!uuid(r.originalId)||!uuid(r.commandId)||r.originalId===r.commandId||
    !Number.isSafeInteger(r.expectedVersion)||r.expectedVersion<1||r.expectedVersion>2147483646||!Number.isSafeInteger(r.expectedTotalCents)||r.expectedTotalCents<1||r.expectedTotalCents>999999999)throw Error('Invalid saved correction');
  return r;
}
export function readCorrectionMarker(tenant:string,station:string,drawer:string):CorrectionRecovery{
  try{return {marker:decode(sessionStorage.getItem(key(tenant,station,drawer)),tenant,station,drawer),blocked:false};}catch{return {marker:null,blocked:true};}
}
export function retainCorrectionMarker(marker:CorrectionMarker){
  const k=key(marker.tenant,marker.station,marker.drawer),prior=readCorrectionMarker(marker.tenant,marker.station,marker.drawer);
  if(prior.blocked||prior.marker)throw Error('An original correction is unconfirmed. Check it before another correction.');
  const text=JSON.stringify(marker);decode(text,marker.tenant,marker.station,marker.drawer);sessionStorage.setItem(k,text);
  if(sessionStorage.getItem(k)!==text)throw Error('Could not retain the original correction. Nothing was sent.');
}
export function clearCorrectionMarker(marker:CorrectionMarker){
  const k=key(marker.tenant,marker.station,marker.drawer),prior=readCorrectionMarker(marker.tenant,marker.station,marker.drawer);
  if(prior.blocked||JSON.stringify(prior.marker)!==JSON.stringify(marker))throw Error('Saved correction changed. Ask your manager to verify this drawer.');
  sessionStorage.removeItem(k);if(sessionStorage.getItem(k)!==null)throw Error('Saved correction could not be cleared.');
}
export function verifyCorrectionOutcome(value:FoodHeldCorrectionRecorded|FoodHeldCorrectionCancelled,marker:CorrectionMarker){
  if(value.originalId!==marker.originalId||value.stationId!==marker.station||value.drawerId!==marker.drawer||value.expectedVersion!==marker.expectedVersion||!uuid(value.actorId))return null;
  if(value.state==='cancelled')return value.commandId===marker.commandId?'cancelled':null;
  if(!uuid(value.replacementId)||value.replacementId===marker.originalId||!Number.isFinite(Date.parse(value.voidedAt)))return null;
  if(value.replacementId!==marker.commandId)return 'different-replacement';
  return value.replacementTotalCents===marker.expectedTotalCents?'replaced':null;
}
