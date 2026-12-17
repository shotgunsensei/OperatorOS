export const unitPriceCategories=['labor','material','allowance'] as const;
export type UnitPriceCategory=(typeof unitPriceCategories)[number];
export type UnitPriceLine={label:string;unit:string;category:UnitPriceCategory;unitPriceCents:number};
const ceiling=999_999_999;
export function computeTemplatePrice(lines:readonly UnitPriceLine[],quantitiesMilli:readonly number[]){
  if(!Array.isArray(lines)||!Array.isArray(quantitiesMilli)||!lines.length||lines.length>18||lines.length!==quantitiesMilli.length)
    throw new Error('Enter a quantity for each line in this exact template version.');
  const totals={labor:0,material:0,allowance:0};
  const applied=lines.map((line:UnitPriceLine,index:number)=>{
    const qty=quantitiesMilli[index];
    if(!unitPriceCategories.includes(line.category)||!Number.isSafeInteger(line.unitPriceCents)||line.unitPriceCents<0||line.unitPriceCents>ceiling||
      !Number.isSafeInteger(qty)||qty<0||qty>1_000_000_000)throw new Error('Check the unit price and quantity.');
    // Quantities are represented in thousandths of a unit; round each line half-up to the nearest cent.
    const rounded=(BigInt(line.unitPriceCents)*BigInt(qty)+500n)/1000n;
    if(rounded>BigInt(ceiling))throw new Error('A priced line is outside the supported estimate range.');
    const extendedCents=Number(rounded);
    totals[line.category]+=extendedCents;
    return {...line,quantityMilli:qty,extendedCents};
  });
  const amount=totals.labor+totals.material+totals.allowance;
  if(amount<1||amount>ceiling)throw new Error('Use a template application total from one cent to $9,999,999.99.');
  return {lines:applied,totals,amount};
}
export function parseTemplateQuantityMilli(raw:string){
  const parts=/^(0|[1-9]\d{0,6})(?:\.(\d{1,3}))?$/.exec(raw.trim());
  if(!parts)throw new Error('Enter a nonnegative quantity with up to three decimal places.');
  const value=Number(parts[1])*1000+Number((parts[2]??'').padEnd(3,'0'));
  if(value>1_000_000_000)throw new Error('A template quantity is outside the supported range.');
  return value;
}
