export type BinHistoryDirection='either'|'in'|'out';
export const consignmentBinCode=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const exactKey=(value:unknown)=>typeof value==='string'?value.trim().toUpperCase():'';
export function matchesConsignmentMovementHistory(data:Record<string,unknown>,tagOrReference:string,binInput:string,direction:BinHistoryDirection){
  const query=exactKey(tagOrReference),bin=exactKey(binInput);
  if(query&&![data.sku,data.reference].some(value=>exactKey(value)===query))return false;
  if(!bin)return true;
  if(!consignmentBinCode.test(bin))return false;
  return (direction!=='out'&&exactKey(data.destination)===bin)||(direction!=='in'&&exactKey(data.expectedFrom)===bin);
}
