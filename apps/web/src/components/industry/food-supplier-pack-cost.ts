export function supplierPackSubtotalCents(packs:number,quotedPrice:string):number|null{
  if(!Number.isSafeInteger(packs)||packs<1||quotedPrice.trim()!==quotedPrice||!/^[0-9]{1,6}(?:\.[0-9]{1,2})?$/.test(quotedPrice))return null;
  const [dollars,cents='']=quotedPrice.split('.');
  const amount=Number(dollars)*100+Number(cents.padEnd(2,'0'));
  // Refuse impractical subtotals rather than displaying a scaled or rounded number.
  const maxSubtotal=99_999_999_999;
  if(amount!==0&&packs>Math.floor(maxSubtotal/amount))return null;
  return packs*amount;
}

type PackEstimate={needed:number;packs:number;units:number;surplus:number;subtotalCents:number|null};

export function supplierPackEstimate(needed:number|null,packSize:string,quotedPrice:string):PackEstimate|null{
 if(needed===null||!Number.isSafeInteger(needed)||needed<1||!/^\d{1,9}$/.test(packSize))return null;
 const size=Number(packSize);
 if(size<1)return null;
 const packs=Math.ceil(needed/size),units=packs*size;
 if(!Number.isSafeInteger(units))return null;
 return {needed,packs,units,surplus:units-needed,subtotalCents:supplierPackSubtotalCents(packs,quotedPrice)};
}

export function compareSupplierPackEstimates(first:PackEstimate|null,second:PackEstimate|null){
 if(!first||!second||first.needed!==second.needed||first.subtotalCents===null||second.subtotalCents===null)return null;
 const delta=second.subtotalCents-first.subtotalCents;
 return {lower:delta===0?'same':delta>0?'first':'second',differenceCents:Math.abs(delta)} as const;
}
