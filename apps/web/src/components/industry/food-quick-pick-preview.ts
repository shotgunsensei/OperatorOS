type MenuItem={variants:readonly {priceCents:number}[];modifierGroups:readonly unknown[];allergyNotes?:string|null};

export function quickPickPreview(item:MenuItem){
  const prices=item.variants.map(variant=>variant.priceCents);
  const baseCents=prices.length&&prices.every(price=>Number.isSafeInteger(price)&&price>=0)?Math.min(...prices):null;
  return {baseCents,from:prices.length>1,review:prices.length!==1||item.modifierGroups.length>0||Boolean(item.allergyNotes)};
}
