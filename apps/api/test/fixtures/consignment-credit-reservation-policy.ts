export function applySyntheticCreditEvent(limit:number,held:number,action:'reserve'|'release',cents:number){
  if(![limit,held,cents].every(Number.isSafeInteger)||limit<1||limit>99_999_999||held<0||held>limit||cents<1)return null;
  if(action==='reserve')return held===0&&cents<=limit?cents:null;
  if(action==='release')return held===cents?0:null;
  return null;
}
