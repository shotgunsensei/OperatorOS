type Row={id:string;tenantId:string;kind:string;status:string;version:number;data:Record<string,unknown>};
type Finding='damaged'|'tag_mismatch'|'not_located'|'condition_review';
type Seen={id:string;sku:string;result:string;version:number};
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
function evidence(raw:unknown):Array<Record<string,unknown>>|null{
 if(typeof raw!=='string'||raw.length>8000)return null;
 try{
   const lines=JSON.parse(raw);
   if(!Array.isArray(lines)||!lines.length||lines.length>8||lines.some(line=>!line||typeof line.id!=='string'||
     typeof line.sku!=='string'||!line.sku.trim()||line.sku.length>48||/[\x00-\x1f\x7f]/.test(line.sku))||
     new Set(lines.map(line=>line.id)).size!==lines.length||
     new Set(lines.map(line=>line.sku.trim().toUpperCase())).size!==lines.length)return null;
   return lines;
 }catch{return null;}
}
function finding(actual:unknown,condition:unknown):Finding|null{
 return actual==='damaged'||actual==='tag_mismatch'||actual==='not_located'?actual:
   actual==='present'&&condition==='needs_review'?'condition_review':null;
}
export function buildIntakeIssueAgenda<T extends Row>(tenantId:string,records:readonly T[]){
 const scoped=records.filter(row=>row.tenantId===tenantId);
 const batches=scoped.filter(row=>row.kind==='batch_intake'),handoffs=scoped.filter(row=>row.kind==='intake_review');
 const stock=scoped.filter(row=>row.kind==='stock_item'),decisions=scoped.filter(row=>row.kind==='intake_floor_resolution');
 const issues:Array<{key:string;batch:T;review:T;stock:T;line:Seen;finding:Finding;retained:boolean}>=[];
 let withheld=0;
 const scannedBatches=new Set<unknown>();
 for(const review of handoffs){
   const batchId=review.data.batchId;
   if(scannedBatches.has(batchId))continue;
   scannedBatches.add(batchId);
   const exact=batches.filter(batch=>batch.id===batchId),duplicates=handoffs.filter(other=>other.data.batchId===batchId);
   const [batch]=exact;
   if(exact.length!==1||duplicates.length!==1||batch.status!=='recorded'||review.status!=='recorded'||
     !positive(batch.version)||!positive(review.version)||batch.version!==review.data.batchVersion){withheld++;continue;}
   const original=evidence(batch.data.receiptRows),seen=evidence(review.data.recordedRows);
   if(!original||!seen||original.length!==batch.data.itemCount||seen.length!==original.length||
     seen.some(line=>!positive(line.version)||!['present','damaged','tag_mismatch','not_located'].some(value=>value===line.result)||
       !original.some(orig=>orig.id===line.id&&orig.sku===line.sku))){withheld++;continue;}
   for(const observation of seen){
     const line:Seen={id:String(observation.id),sku:String(observation.sku),result:String(observation.result),version:Number(observation.version)};
     const orig=original.find(entry=>entry.id===line.id)!;
     const reason=finding(line.result,orig.condition);
     if(!reason)continue;
     const outcomes=decisions.filter(outcome=>outcome.data.stockId===line.id);
     const key=line.sku.trim().toUpperCase();
     const stockMatches=stock.filter(item=>item.id===line.id||(typeof item.data.sku==='string'&&item.data.sku.trim().toUpperCase()===key));
     const [item]=stockMatches;
     if(stockMatches.length!==1||item.id!==line.id||!positive(item.version)||item.version<line.version||
       item.data.batchIntakeId!==batch.id||item.data.sku!==line.sku||item.data.batchCondition!==orig.condition||
       item.data.batchCategory!==orig.category||!positive(orig.askingCents)||orig.askingCents!==item.data.askingPriceCents){
       withheld++;continue;
     }
     const retainedVersions=new Set<number>();
     let released=false,invalid=false;
     for(const outcome of outcomes){
       const d=outcome.data;
       if(outcome.status!=='recorded'||d.verified!==true||d.batchId!==batch.id||d.handoffId!==review.id||
         d.handoffVersion!==review.version||d.expectedFinding!==reason||d.sku!==line.sku||
         d.originalObservedVersion!==line.version||!positive(d.stockVersion)||d.stockVersion<line.version||d.stockVersion>item.version){
         invalid=true;break;
       }
       if(d.decision==='retain_received'&&d.originalBatchVersion===batch.version&&
         ['condition_unresolved','tag_unverified','item_not_found','insufficient_evidence'].some(reason=>reason===d.retainedReason)&&
         !Object.hasOwn(d,'resultingVersion')&&!retainedVersions.has(d.stockVersion)){
         retainedVersions.add(d.stockVersion);
       }else if(!Object.hasOwn(d,'decision')&&!released&&d.resultingVersion===d.stockVersion+1&&
         item.version>=d.resultingVersion&&item.status!=='received'&&
         (reason!=='condition_review'||(d.conditionReview===true&&d.originalBatchVersion===batch.version))){
         released=true;
       }else{invalid=true;break;}
     }
     if(invalid){withheld++;continue;}
     if(released)continue;
     if(item.status!=='received'){withheld++;continue;}
     const retained=retainedVersions.has(item.version);
     issues.push({key:JSON.stringify([batch.id,batch.version,review.id,review.version,item.id,item.version]),batch,review,stock:item,line,finding:reason,retained});
   }
 }
 issues.sort((a,b)=>String(a.batch.data.receivedOn??'').localeCompare(String(b.batch.data.receivedOn??''))||
   a.line.sku.localeCompare(b.line.sku)||a.key.localeCompare(b.key));
 return {issues,withheld};
}
