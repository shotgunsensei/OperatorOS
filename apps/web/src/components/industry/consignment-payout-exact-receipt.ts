type RecordView={id:string;tenantId:string;kind:string;status:string;version:number;data:Record<string,unknown>};
type Line={id:string;title:string;sku:string;version:number;consignorCents:number};
export type PayoutEvidence={worksheetId:string;externalPaidOn:string;externalPayoutRef:string;externalMethod:string;recordedPayoutCents:number};
const text=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0;
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const day=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
function closedStatement(record:RecordView,tenantId:string,party:string){
 const d=record.data;
 return record.tenantId===tenantId&&record.kind==='period_statement'&&record.status==='closed'&&record.version===1&&
   text(record.id)&&d.consignorId===party&&typeof d.month==='string'&&day(d.periodThrough)&&d.month===d.periodThrough.slice(0,7)&&
   typeof d.closingCents==='number'&&Number.isSafeInteger(d.closingCents);
}
export function latestPayoutStatement<T extends RecordView>(records:readonly T[],tenantId:string,party:string):T|null{
 const current=records.filter(r=>r.kind==='period_statement'&&r.data.consignorId===party);
 if(!current.length||current.some(r=>!closedStatement(r,tenantId,party)))return null;
 const ordered=[...current].sort((a,b)=>String(b.data.periodThrough).localeCompare(String(a.data.periodThrough)));
 if(ordered[1]?.data.periodThrough===ordered[0].data.periodThrough)return null;
 return ordered[0];
}
export function exactPayoutWorksheet(draft:RecordView,statement:RecordView|undefined,tenantId:string):Line[]|null{
 const d=draft.data;
 if(!statement||!text(d.consignorId)||!closedStatement(statement,tenantId,d.consignorId)||
   draft.tenantId!==tenantId||draft.kind!=='payout_worksheet'||draft.status!=='draft'||draft.version!==1||
   !text(draft.id)||draft.id===statement.id||d.statementId!==statement.id||d.month!==statement.data.month||
   d.periodThrough!==statement.data.periodThrough||!positive(d.totalCents)||d.totalCents!==statement.data.closingCents||
   !positive(d.itemCount)||d.itemCount>24||typeof d.worksheetLines!=='string'||d.worksheetLines.length>8000)return null;
 try{
   const lines:unknown=JSON.parse(d.worksheetLines);
   if(!Array.isArray(lines)||lines.length!==d.itemCount||!lines.every((line):line is Line=>line&&
     text(line.id)&&text(line.sku)&&text(line.title)&&positive(line.version)&&positive(line.consignorCents))||
     new Set(lines.map(l=>l.id)).size!==lines.length||lines.reduce((sum,l)=>sum+l.consignorCents,0)!==d.totalCents)return null;
   return lines;
 }catch{return null;}
}
export function exactPayoutReceipt(receipt:RecordView,draft:RecordView,statement:RecordView|undefined,tenantId:string,expected?:PayoutEvidence):boolean{
 const lines=exactPayoutWorksheet(draft,statement,tenantId);
 const d=receipt.data,w=draft.data;
 if(!lines||receipt.tenantId!==tenantId||receipt.kind!=='recorded_batch_payout'||receipt.status!=='recorded'||receipt.version!==1||
  !text(receipt.id)||receipt.id===draft.id||receipt.id===statement?.id||d.worksheetId!==draft.id||d.statementId!==w.statementId||
  d.consignorId!==w.consignorId||d.itemCount!==w.itemCount||d.worksheetLines!==w.worksheetLines||
  d.recordedPayoutCents!==w.totalCents||!text(d.externalPayoutRef)||d.externalPayoutRef.length>90||
  !day(d.externalPaidOn)||!day(w.periodThrough)||d.externalPaidOn<=w.periodThrough||
  !['external_check','external_transfer','external_cash'].includes(String(d.externalMethod)))return false;
 return !expected||Object.entries(expected).every(([key,value])=>d[key]===value);
}
