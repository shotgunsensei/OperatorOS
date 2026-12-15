import {matchConsignmentTag} from './consignment-label';

type BinStock={id:string;tenantId:string;status:string;version:number;data:{sku?:unknown;binCode?:unknown}};
export type BinMovePin={tag:string;id:string;version:number;sku:string;status:string;from:string|null};
export function currentBinMoveStock<T extends BinStock>(tenantId:string,scan:string,pin:BinMovePin,rows:readonly T[]):T|null{
 if(scan!==pin.tag)return null;
 const candidates=matchConsignmentTag(rows.filter(row=>row.tenantId===tenantId),scan);
 if(candidates.length!==1)return null;
 const [stock]=candidates;
 const from=stock.data.binCode??'';
 if(typeof from!=='string'||(from||null)!==pin.from||stock.id!==pin.id||stock.version!==pin.version||
   stock.data.sku!==pin.sku||stock.status!==pin.status||!['received','on_floor'].includes(stock.status))return null;
 return stock;
}
