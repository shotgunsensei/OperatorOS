import type {IndustryRecord} from './useIndustryRecords';
export type ReviewedMove={stockId:string;expectedVersion:number;expectedFrom:string|null;destination:string;sku:string;
  reference:string;reason:string;reviewed:true;correctsId?:string};
export function matchesMovement(row:IndustryRecord,tenantId:string,move:ReviewedMove,stage:string){
  return row?.tenantId===tenantId&&typeof row.id==='string'&&row.id.length>0&&
    row.kind==='bin_transfer'&&row.status==='recorded'&&!!row.data&&(row.data.correctsId??null)===(move.correctsId??null)&&
    row.data.stageAtMove===stage&&row.data.newVersion===move.expectedVersion+1&&
    // reviewed is an input-only attestation validated by the server parser, not stored in the canonical movement receipt.
    (!Object.hasOwn(row.data,'reviewed')||row.data.reviewed===true)&&Object.entries(move).every(([key,value])=>key==='reviewed'||row.data[key]===value);
}
