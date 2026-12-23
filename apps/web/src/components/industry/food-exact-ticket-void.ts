export type FoodVoidBasis={tenant:string;station:string;drawer:string;orderId:string;version:number;reasonDigest:string};
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const text=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200;
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const stamp=(x:unknown):x is string=>typeof x==='string'&&Number.isFinite(Date.parse(x));
export const foodVoidMarkerKey=(tenant:string,station:string,drawer:string)=>'operatoros:register-void:'+JSON.stringify([tenant,station,drawer]);
export function readFoodVoidMarker(raw:string|null,tenant:string,station:string,drawer:string):FoodVoidBasis|null {
 if(raw===null)return null;
 const x:unknown=JSON.parse(raw);
 if(!object(x)||x.tenant!==tenant||x.station!==station||x.drawer!==drawer||!text(x.orderId)||
  !integer(x.version)||x.version<1||x.version>2_147_483_646||
  typeof x.reasonDigest!=='string'||!/^[a-f0-9]{64}$/.test(x.reasonDigest))throw Error('Original void cannot be verified.');
 return {tenant,station,drawer,orderId:x.orderId,version:x.version,reasonDigest:x.reasonDigest};
}
export function exactFoodVoidReceipt(value:unknown,basis:FoodVoidBasis,reason:string):{voidedAt:string}|null {
 if(!object(value)||value.orderId!==basis.orderId||value.version!==basis.version+1||
    value.reason!==reason||!text(value.actorId)||!stamp(value.voidedAt))return null;
 return {voidedAt:value.voidedAt};
}
export function currentFoodVoidOutcome(value:unknown,basis:FoodVoidBasis):'unknown'|'unchanged'|'changed'|'voided' {
 if(!object(value)||value.id!==basis.orderId||value.stationId!==basis.station||value.drawerId!==basis.drawer||
    !integer(value.version)||value.version<basis.version||!integer(value.remainingCents)||
    !object(value.quote)||!integer(value.quote.totalCents)||value.quote.totalCents<=0||
    value.remainingCents>value.quote.totalCents||!Array.isArray(value.quote.lines)||!value.quote.lines.length)return 'unknown';
 if(value.voidedAt!==null){
  return stamp(value.voidedAt)&&value.version>basis.version&&value.remainingCents===value.quote.totalCents?'voided':'unknown';
 }
 if(value.version>basis.version)return 'changed';
 return value.remainingCents===value.quote.totalCents?'unchanged':'unknown';
}
