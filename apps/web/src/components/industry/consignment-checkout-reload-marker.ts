import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
export type CheckoutRecoveryAttempt={tenantId:string;data:{
  tenderReference:string;tenderMethod:string;recordedOn:string;itemRefs:string;externalTaxCents:number;recordedTenderCents:number;drawerShiftId?:string;pricingReview?:string;
}};
export type CheckoutRecoveryMarker={tenantId:string;referenceDigest:string;data:Omit<CheckoutRecoveryAttempt['data'],'tenderReference'>};
export const checkoutMarkerKey=(tenantId:string)=>'operatoros:consignment:unconfirmed-checkout:'+JSON.stringify(tenantId);
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const whole=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
async function digest(value:string){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export function readCheckoutMarker(raw:string|null,tenantId:string):CheckoutRecoveryMarker|null{
  if(raw===null)return null;
  const invalid=()=>new Error('The saved checkout basis could not be verified. Review the original external tender before another checkout.');
  const marker=JSON.parse(raw),d=marker?.data;
  if(marker?.tenantId!==tenantId||typeof marker.referenceDigest!=='string'||!/^[0-9a-f]{64}$/.test(marker.referenceDigest)||
    !d||Object.keys(d).some(key=>!['tenderMethod','recordedOn','itemRefs','externalTaxCents','recordedTenderCents','drawerShiftId','pricingReview'].includes(key))||
    !['cash','external_card'].includes(d.tenderMethod)||typeof d.recordedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d.recordedOn)||
    !text(d.itemRefs,2000)||!whole(d.externalTaxCents,0,99_999_999)||!whole(d.recordedTenderCents,1,899_999_991)||
    (d.drawerShiftId!==undefined&&(d.tenderMethod!=='cash'||!text(d.drawerShiftId,200))))throw invalid();
  const lines=JSON.parse(d.itemRefs),seen=new Set<string>();
  if(!Array.isArray(lines)||lines.length<1||lines.length>8)throw invalid();

  for(const line of lines){
    if(!line||Object.keys(line).some(key=>!['id','version','askingCents'].includes(key))||!text(line.id,200)||
      seen.has(line.id)||!whole(line.version,1,1_000_000)||!whole(line.askingCents,1,99_999_999))throw invalid();
    seen.add(line.id);
  }
  const pricing=consignmentCheckoutPricing(lines,d.pricingReview);
  if((pricing.taxCents!==undefined&&pricing.taxCents!==d.externalTaxCents)||pricing.proceedsCents+d.externalTaxCents!==d.recordedTenderCents)throw invalid();
  return {tenantId,referenceDigest:marker.referenceDigest,data:{tenderMethod:d.tenderMethod,recordedOn:d.recordedOn,itemRefs:d.itemRefs,
    externalTaxCents:d.externalTaxCents,recordedTenderCents:d.recordedTenderCents,...(pricing.canonicalReview?{pricingReview:pricing.canonicalReview}:{}),...(d.drawerShiftId?{drawerShiftId:d.drawerShiftId}:{})}};
}
export async function makeCheckoutMarker(attempt:CheckoutRecoveryAttempt):Promise<CheckoutRecoveryMarker>{
  const {tenderReference,...data}=attempt.data;
  if(!text(tenderReference,90)||tenderReference!==tenderReference.trim())throw Error('Enter the exact original external receipt reference.');
  return readCheckoutMarker(JSON.stringify({tenantId:attempt.tenantId,referenceDigest:await digest(tenderReference),data}),attempt.tenantId)!;
}
export async function recoverCheckoutAttempt(marker:CheckoutRecoveryMarker,reference:string):Promise<CheckoutRecoveryAttempt|null>{
  const original=reference.trim();
  if(!text(original,90)||await digest(original)!==marker.referenceDigest)return null;
  return {tenantId:marker.tenantId,data:{...marker.data,tenderReference:original}};
}
