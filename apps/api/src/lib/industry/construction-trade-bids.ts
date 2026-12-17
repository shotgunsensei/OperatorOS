export type TradeBid={reference:string;amountCents:number;scope:string;exclusions:string};
export function compareTradeBids(bids:TradeBid[]){
  if(!Array.isArray(bids))throw new Error('Quote evidence must be a list.');
  const clean=bids.map(bid=>{
    if(!bid||typeof bid.reference!=='string'||typeof bid.scope!=='string'||typeof bid.exclusions!=='string')
      throw new Error('A received quote is missing reference, scope or exclusions.');
    return {reference:bid.reference.normalize('NFKC').trim(),amountCents:bid.amountCents,scope:bid.scope.trim(),exclusions:bid.exclusions.trim()};
  });
  if(clean.length<2||clean.length>4||new Set(clean.map(bid=>bid.reference.toLowerCase())).size!==clean.length||
    clean.some(bid=>!bid.reference||!bid.scope.trim()||!bid.exclusions.trim()||
      !Number.isSafeInteger(bid.amountCents)||bid.amountCents<1||bid.amountCents>999_999_999))
    throw new Error('Compare two to four distinct received quotes with exact cents, scope and exclusions.');
  const lowest=Math.min(...clean.map(bid=>bid.amountCents));
  return clean.map(bid=>({...bid,spreadCents:bid.amountCents-lowest}));
}
