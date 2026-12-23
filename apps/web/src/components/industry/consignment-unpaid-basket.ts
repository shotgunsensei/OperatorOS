type Stock={id:string;tenantId:string;kind:string;status:string;version:number;data:Record<string,unknown>};
type Basis={id:string;version:number;askingCents:number;holdUntil:string};
export type UnpaidBasketMarker={tenantId:string;items:Basis[]};
const key=(value:unknown):value is string=>typeof value==='string'&&/^[\w-]{1,100}$/.test(value);
const cents=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=99_999_999;
const version=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1;
const date=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value));
export const unpaidBasketKey=(tenantId:string)=>'operatoros:consignment:unpaid-basket:v1:'+tenantId;
function holdBasis(row:Stock,tenantId:string,now:number):Basis|null{
 const {data}=row;
 if(row.tenantId!==tenantId||row.kind!=='stock_item'||row.status!=='held'||data.heldByMe!==true||
   !key(row.id)||!version(row.version)||!cents(data.askingPriceCents)||!date(data.holdUntil)||Date.parse(data.holdUntil)<=now)return null;
 return {id:row.id,version:row.version,askingCents:data.askingPriceCents,holdUntil:data.holdUntil};
}
export function makeUnpaidBasket(tenantId:string,rows:Stock[],now=Date.now()):UnpaidBasketMarker|null{
 if(!key(tenantId)||rows.length<1||rows.length>8||new Set(rows.map(row=>row.id)).size!==rows.length)return null;
 const items=rows.map(row=>holdBasis(row,tenantId,now));
 if(items.some(item=>item===null))return null;
 return {tenantId,items:items as Basis[]};
}
export function readUnpaidBasket(raw:string|null,tenantId:string):UnpaidBasketMarker|null{
 if(!raw||raw.length>4000||!key(tenantId))return null;
 try{
  const marker=JSON.parse(raw);
  if(!marker||marker.tenantId!==tenantId||Object.keys(marker).length!==2||!Array.isArray(marker.items)||marker.items.length<1||marker.items.length>8)return null;
  const items=marker.items as Basis[];
  if(items.some(item=>!item||Object.keys(item).length!==4||!key(item.id)||!version(item.version)||!cents(item.askingCents)||!date(item.holdUntil))||
    new Set(items.map(item=>item.id)).size!==items.length)return null;
  return {tenantId,items};
 }catch{return null;}
}
export function matchUnpaidBasket(marker:UnpaidBasketMarker,tenantId:string,rows:Stock[],tenderPending:boolean,now=Date.now()):string[]|null{
 if(tenderPending||marker.tenantId!==tenantId)return null;
 const ids=marker.items.map(item=>item.id);
 const selected=ids.flatMap(id=>rows.filter(row=>row.id===id));
 const current=makeUnpaidBasket(tenantId,selected,now);
 if(!current||current.items.length!==marker.items.length)return null;
 const exact=marker.items.every((item,i)=>item.id===current.items[i].id&&item.version===current.items[i].version
   &&item.askingCents===current.items[i].askingCents&&item.holdUntil===current.items[i].holdUntil);
 return exact?ids:null;
}
