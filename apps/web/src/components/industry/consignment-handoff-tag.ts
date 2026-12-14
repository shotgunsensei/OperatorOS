type IntakeTag={id:string;sku:string};
export function findHandoffTag(lines:readonly IntakeTag[],raw:string):{status:'unique';id:string}|{status:'missing'|'ambiguous'}{
 const token=raw.trim().toUpperCase();
 if(!token||token.length>48||/[\x00-\x1f\x7f]/.test(token))return {status:'missing'};
 const matches=lines.filter(line=>line.sku.toUpperCase()===token);
 return matches.length===1?{status:'unique',id:matches[0].id}:matches.length?{status:'ambiguous'}:{status:'missing'};
}

type IntakeEvidenceRecord={id:string;version:number;tenantId:string;kind:string;status:string;data:Record<string,unknown>};

function recordsAtIntake(raw:unknown):Array<Record<string,unknown>>|null{
 if(typeof raw!=='string'||raw.length>6000)return null;
 try{
   const rows=JSON.parse(raw);
   return Array.isArray(rows)&&rows.length>0&&rows.length<=8&&
     rows.every(row=>row&&typeof row==='object'&&!Array.isArray(row)&&typeof row.id==='string'&&row.id.length>0&&
       typeof row.sku==='string'&&row.sku.trim().length>0&&row.sku.length<=48&&!/[\x00-\x1f\x7f]/.test(row.sku))&&
     new Set(rows.map(row=>row.id)).size===rows.length&&
     new Set(rows.map(row=>row.sku.trim().toUpperCase())).size===rows.length?rows:null;
 }catch{return null;}
}

export function nextMatchedIntakeStock<R extends IntakeEvidenceRecord>(tenantId:string,batchId:string,batchVersion:number,
  reviewId:string,reviewVersion:number,records:readonly R[]):R|null{
  const scoped=records.filter(row=>row.tenantId===tenantId);
  const batches=scoped.filter(row=>row.kind==='batch_intake'&&row.id===batchId);
  const reviews=scoped.filter(row=>row.kind==='intake_review'&&row.data.batchId===batchId);
  if(batches.length!==1||reviews.length!==1)return null;
  const [batch]=batches,[review]=reviews;
  if(batch.status!=='recorded'||batch.version!==batchVersion||review.id!==reviewId||review.status!=='recorded'||
    review.version!==reviewVersion||review.data.batchVersion!==batchVersion)return null;
  const original=recordsAtIntake(batch.data.receiptRows),observed=recordsAtIntake(review.data.recordedRows);
  if(!original||!observed||original.length!==batch.data.itemCount||observed.length!==original.length||
    original.some(line=>!observed.some(witness=>line.id===witness.id&&line.sku===witness.sku))||
    observed.some(witness=>!Number.isSafeInteger(witness.version)||Number(witness.version)<1||
      !['present','damaged','tag_mismatch','not_located'].includes(String(witness.result))))return null;
  const stock=scoped.filter(row=>row.kind==='stock_item');
  for(const line of original){
    const seen=observed.find(witness=>witness.id===line.id);
    if(seen?.result!=='present'||!['new','excellent','good','fair'].includes(String(line.condition))||
      !Number.isSafeInteger(line.askingCents)||Number(line.askingCents)<1||Number(line.askingCents)>99_999_999)continue;
    const sku=String(line.sku),key=sku.trim().toUpperCase();
    const rowMatches=stock.filter(row=>row.id===line.id||
      (typeof row.data.sku==='string'&&row.data.sku.trim().toUpperCase()===key));
    if(rowMatches.length!==1)continue;
    const [row]=rowMatches;
    if(row.id===line.id&&row.status==='received'&&row.version===seen.version&&row.data.sku===sku&&
      row.data.batchIntakeId===batchId&&row.data.batchCondition===line.condition&&row.data.askingPriceCents===line.askingCents&&
      (row.data.binCode===null||row.data.binCode===undefined||row.data.binCode==='')&&!row.data.binTransferId)return row;
  }
  return null;
}
