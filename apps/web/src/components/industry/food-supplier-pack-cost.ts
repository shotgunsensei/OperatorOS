export function supplierPackSubtotalCents(packs:number,quotedPrice:string):number|null{
  if(!Number.isSafeInteger(packs)||packs<1||quotedPrice.trim()!==quotedPrice||!/^[0-9]{1,6}(?:\.[0-9]{1,2})?$/.test(quotedPrice))return null;
  const [dollars,cents='']=quotedPrice.split('.');
  const amount=Number(dollars)*100+Number(cents.padEnd(2,'0'));
  // Refuse impractical subtotals rather than displaying a scaled or rounded number.
  const maxSubtotal=99_999_999_999;
  if(amount!==0&&packs>Math.floor(maxSubtotal/amount))return null;
  return packs*amount;
}
