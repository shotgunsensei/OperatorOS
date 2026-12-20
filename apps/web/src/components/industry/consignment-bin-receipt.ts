import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {matchConsignmentTag} from './consignment-label';

export type ReviewedMove={stockId:string;expectedVersion:number;expectedFrom:string|null;destination:string;sku:string;
  reference:string;reason:string;reviewed:true;correctsId?:string};
export function matchesMovement(row:IndustryRecord,tenantId:string,move:ReviewedMove,stage:string){
  return row?.tenantId===tenantId&&typeof row.id==='string'&&row.id.length>0&&
    row.kind==='bin_transfer'&&row.status==='recorded'&&!!row.data&&(row.data.correctsId??null)===(move.correctsId??null)&&
    row.data.stageAtMove===stage&&row.data.newVersion===move.expectedVersion+1&&
    Object.entries(move).every(([key,value])=>row.data[key]===value);
}
export async function confirmRetainedMove(tenantId:string,move:ReviewedMove,stage:string){
  const records=new Map<string,IndustryRecord>();
  const cursors=new Set<string>();
  const signal=AbortSignal.timeout(8500);
  let after:string|undefined;
  for(let count=0;count<12;count++){
    if(getActiveTenantId()!==tenantId)return false;
    const page=await industryOperationsApi.list('consignment',tenantId,after,signal);
    if(getActiveTenantId()!==tenantId||page.capabilities?.manager!==true)return false;
    for(const row of page.records){
      if(row.tenantId!==tenantId||records.has(row.id))return false;
      records.set(row.id,row);
    }
    if(page.nextCursor===null){
      const rows=[...records.values()];
      const moves=rows.filter(row=>row.kind==='bin_transfer'&&row.data.reference===move.reference);
      if(move.correctsId){
        const original=records.get(move.correctsId);
        const corrections=rows.filter(row=>row.kind==='bin_transfer'&&row.data.correctsId===move.correctsId);
        if(!original||original.kind!=='bin_transfer'||original.status!=='recorded'||original.data.stockId!==move.stockId||
          original.data.sku!==move.sku||original.data.stageAtMove!==stage||original.data.newVersion!==move.expectedVersion||
          original.data.expectedFrom!==move.destination||original.data.destination!==move.expectedFrom||
          original.data.correctsId!=null||corrections.length!==1||corrections[0].id!==moves[0]?.id)return false;
      }
      const stock=matchConsignmentTag(rows.filter(row=>row.kind==='stock_item'),move.sku);
      return moves.length===1&&stock.length===1&&matchesMovement(moves[0],tenantId,move,stage)&&
        stock[0].id===move.stockId&&stock[0].data.sku===move.sku&&stock[0].status===stage&&
        stock[0].version===move.expectedVersion+1&&stock[0].data.binCode===move.destination&&
        stock[0].data.binTransferId===moves[0].id;
    }
    if(!page.nextCursor||cursors.has(page.nextCursor))return false;
    after=page.nextCursor;cursors.add(after);
  }
  return false;
}
