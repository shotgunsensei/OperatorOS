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
