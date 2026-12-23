type ReturnRow={id:string;tenantId:string;kind:string;status:string;version:number;data:Record<string,unknown>};
export type ReturnLine={id:string;title:string;sku:string;proceedsCents:number};
function receiptLines(value:unknown):ReturnLine[]{
  if(typeof value!=='string'||value.length>6000)return [];
  try{
    const list:unknown=JSON.parse(value);
    if(!Array.isArray(list)||list.length<1||list.length>8)return [];
    const seen=new Set<string>();
    for(const item of list){
      if(!item||typeof item!=='object'||typeof item.id!=='string'||!item.id.trim()||seen.has(item.id)||
        typeof item.sku!=='string'||!item.sku.trim()||typeof item.title!=='string'||!item.title.trim()||
        !Number.isSafeInteger(item.proceedsCents)||item.proceedsCents<1||item.proceedsCents>99_999_999)return [];
      seen.add(item.id);
    }
    return list;
  }catch{return [];}
}
export function eligibleReturnLines(receipt:ReturnRow,records:ReturnRow[]):ReturnLine[]{
  if(receipt.kind!=='recorded_cart'||receipt.status!=='recorded')return [];
  return receiptLines(receipt.data.receiptLines).filter(line=>{
    const matches=records.filter(stock=>stock.id===line.id&&stock.tenantId===receipt.tenantId&&stock.kind==='stock_item'&&
      stock.status==='sold'&&stock.data.checkoutReceiptId===receipt.id&&Number.isSafeInteger(stock.version)&&stock.version>0);
    return matches.length===1;
  });
}
export function returnEvidenceScope(receipt:ReturnRow,line?:ReturnLine,stock?:ReturnRow):string {
  return JSON.stringify([receipt.tenantId,receipt.id,receipt.version,receipt.data.tenderReference,line?.id,stock?.version,line?.proceedsCents]);
}
export function exactSavedLineReturn(tenantId:string,attempt:Record<string,unknown>,row:ReturnRow|null|undefined):boolean {
  return !!row&&typeof row.id==='string'&&!!row.id&&row.tenantId===tenantId&&row.kind==='checkout_line_return'&&
    row.status==='recorded'&&row.version===1&&row.data.recordedByMe===true&&
    Object.entries(attempt).every(([key,value])=>row.data[key]===value);
}
