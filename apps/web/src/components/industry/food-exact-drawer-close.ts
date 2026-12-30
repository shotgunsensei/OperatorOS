export type DrawerCloseMarker={tenant:string;station:string;drawerId:string;openingFloatCents:number;countedCents:number;reviewBasis?:string};
export const drawerCloseMarkerKey=(tenant:string,station:string)=>'operatoros:register-close:'+JSON.stringify([tenant,station]);
const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=999_999_999;
export function readDrawerCloseMarker(raw:string|null,tenant:string,station:string):DrawerCloseMarker|null {
  if(raw===null)return null;
  const v=JSON.parse(raw);
  if(!v||v.tenant!==tenant||v.station!==station||typeof v.drawerId!=='string'||!v.drawerId.trim()||v.drawerId.length>200||
    !nonnegative(v.openingFloatCents)||!nonnegative(v.countedCents)||(v.reviewBasis!==undefined&&(typeof v.reviewBasis!=='string'||!/^[a-f0-9]{64}$/.test(v.reviewBasis))))throw Error('The original closing count could not be verified in this browser.');
  return {tenant,station,drawerId:v.drawerId,openingFloatCents:v.openingFloatCents,countedCents:v.countedCents,...(v.reviewBasis?{reviewBasis:v.reviewBasis}:{})};
}
type CloseReceipt={drawerId:string;closedAt:string;openingFloatCents:number;countedCents:number;appliedCashCents:number;
  movementNetCents:number;refundedCashCents:number;expectedCents:number;varianceCents:number};
export function exactDrawerCloseReceipt(record:CloseReceipt|null|undefined,basis:DrawerCloseMarker):boolean {
  if(!record||record.drawerId!==basis.drawerId||typeof record.closedAt!=='string'||!Number.isFinite(Date.parse(record.closedAt))||
    record.countedCents!==basis.countedCents||record.openingFloatCents!==basis.openingFloatCents||
    ![record.openingFloatCents,record.appliedCashCents,record.movementNetCents,record.refundedCashCents,record.expectedCents,record.varianceCents].every(Number.isSafeInteger)||
    record.appliedCashCents<0||record.refundedCashCents<0)return false;
  const expected=BigInt(record.openingFloatCents)+BigInt(record.appliedCashCents)+BigInt(record.movementNetCents)-BigInt(record.refundedCashCents);
  return expected===BigInt(record.expectedCents)&&BigInt(basis.countedCents)-expected===BigInt(record.varianceCents);
}
