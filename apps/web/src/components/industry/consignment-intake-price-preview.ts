/** Read-only preview of how the asking price would split, never a payable. */
export function intakePricePreview(price:string,shareBps:unknown){
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(price.trim())||
    typeof shareBps!=='number'||!Number.isSafeInteger(shareBps)||shareBps<0||shareBps>10_000)return null;
  const [whole,decimal='']=price.trim().split('.');
  const askingCents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
  if(!Number.isSafeInteger(askingCents)||askingCents<1||askingCents>99_999_999)return null;
  const sellerCents=Math.floor((askingCents*shareBps+5000)/10_000);
  return {askingCents,sellerCents,storeCents:askingCents-sellerCents};
}

/** Sum the independently rounded estimate for each tag, not one rounded batch payable. */
export function intakeBatchPreview(prices:string[],shareBps:unknown){
  if(!prices.length||prices.length>8)return null;
  const total={askingCents:0,sellerCents:0,storeCents:0};
  for(const price of prices){
    const item=intakePricePreview(price,shareBps);
    if(!item)return null;
    total.askingCents+=item.askingCents;total.sellerCents+=item.sellerCents;total.storeCents+=item.storeCents;
  }
  return total;
}
/** A similar physical item still needs a newly scanned tag, title and price. */
export function similarBatchDraft(previous:{category:string;condition:string}){
  return {title:'',sku:'',price:'',category:previous.category.length<=32?previous.category:'',
    condition:['new','excellent','good','fair','needs_review'].includes(previous.condition)?previous.condition:'good'};
}
