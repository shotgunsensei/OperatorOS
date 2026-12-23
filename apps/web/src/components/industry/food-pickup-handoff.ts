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
