/** Exact integer-cent manager review for an already accepted outside tender.
 * No jurisdiction, default rate, payment authorization or tax remittance. */
export type CheckoutPricingLine={id:string;askingCents:number};
export type CheckoutPricingReview={taxRateBps:number;reason:string;discounts:{id:string;cents:number}[]};
const centsLimit=99_999_999;
const whole=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;
export function consignmentCheckoutPricing<T extends CheckoutPricingLine>(lines:readonly T[],wire?:unknown){
  if(!lines.length||lines.length>8||new Set(lines.map(l=>l.id)).size!==lines.length||
    lines.some(l=>typeof l.id!=='string'||!whole(l.askingCents,1,centsLimit)))throw Error('Invalid held basket.');
  let review:CheckoutPricingReview|undefined;
  if(wire!==undefined){
    if(typeof wire!=='string'||wire.length>2000)throw Error('Invalid manager pricing review.');
    const raw=JSON.parse(wire);
    if(!raw||typeof raw!=='object'||Object.keys(raw).length!==3||!whole(raw.taxRateBps,0,10000)||
      !['approved_promotion','condition_adjustment','customer_service','agreed_discount'].includes(raw.reason)||
      !Array.isArray(raw.discounts)||raw.discounts.length!==lines.length)throw Error('Invalid manager pricing review.');
    const seen=new Set<string>();
    const discounts=raw.discounts.map((d:unknown)=>{
      if(!d||typeof d!=='object'||Object.keys(d).length!==2)throw Error('Invalid line discount.');
      const row=d as {id?:unknown;cents?:unknown};
      const line=lines.find(l=>l.id===row.id);
      if(!line||seen.has(line.id)||!whole(row.cents,0,line.askingCents-1))throw Error('Invalid line discount.');
      seen.add(line.id);
      return {id:line.id,cents:row.cents};
    }).sort((a:{id:string},b:{id:string})=>a.id.localeCompare(b.id));
    review={taxRateBps:raw.taxRateBps,reason:raw.reason,discounts};
  }
  const netLines=lines.map(line=>{
    const discountCents=review?.discounts.find(d=>d.id===line.id)?.cents??0;
    return {...line,discountCents,proceedsCents:line.askingCents-discountCents};
  });
  const listedCents=netLines.reduce((a,l)=>a+l.askingCents,0),proceedsCents=netLines.reduce((a,l)=>a+l.proceedsCents,0);
  // Explicit basket-level half-up rounding on net proceeds in cents.
  const taxCents=review?Math.floor((proceedsCents*review.taxRateBps+5000)/10000):undefined;
  if(taxCents!==undefined&&taxCents>centsLimit)throw Error('Calculated tax exceeds supported limits.');
  return {netLines,listedCents,proceedsCents,discountCents:listedCents-proceedsCents,taxCents,
    canonicalReview:review?JSON.stringify(review):undefined,review};
}
