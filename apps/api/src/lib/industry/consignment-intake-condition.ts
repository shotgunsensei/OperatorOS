const frozenKeys=['consignorId','consignorShareBps','agreementId','agreementEffectiveOn','custodyTermsId','custodyTermsSnapshot'] as const;
/** A presence check is not a condition approval. This proof is only for a flagged intake line. */
export function matchesIntakeConditionSnapshot(batch:{id:string;status:string;version:number;data:Record<string,unknown>},
  handoff:{batchId:unknown;batchVersion:unknown},stock:{id:string;data:Record<string,unknown>}){
  if(batch.status!=='recorded'||batch.id!==handoff.batchId||batch.version!==handoff.batchVersion||
    stock.data.batchIntakeId!==batch.id||stock.data.batchCondition!=='needs_review'||
    typeof batch.data.receiptRows!=='string'||batch.data.receiptRows.length>8000||
    typeof batch.data.consignorId!=='string'||!Number.isInteger(batch.data.consignorShareBps)||
    frozenKeys.some(key=>batch.data[key]!==stock.data[key]))return false;
  try{
    const rows=JSON.parse(batch.data.receiptRows) as Array<Record<string,unknown>>;
    if(!Array.isArray(rows)||!rows.length||rows.length>8||rows.length!==batch.data.itemCount||
      rows.some(x=>!x||typeof x.id!=='string'||typeof x.sku!=='string')||
      new Set(rows.map(x=>x.id)).size!==rows.length||
      new Set(rows.map(x=>String(x.sku).toUpperCase())).size!==rows.length)return false;
    const line=rows.find(row=>row.id===stock.id);
    return !!line&&line.sku===stock.data.sku&&line.condition==='needs_review'&&line.category===stock.data.batchCategory&&
      typeof line.askingCents==='number'&&Number.isSafeInteger(line.askingCents)&&line.askingCents>0&&line.askingCents<=99_999_999&&
      line.askingCents===stock.data.askingPriceCents;
  }catch{return false;}
}
