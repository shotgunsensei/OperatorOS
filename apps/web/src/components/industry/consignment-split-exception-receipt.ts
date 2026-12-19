type Basis={consignorId:string;agreementId:string;agreementVersion:number;baseShareBps:number;exceptionShareBps:number;
 askingCents:number;sku:string;itemTitle:string;reference:string;reason:string};
export function matchesSplitExceptionReceipt(receipt:{kind:string;id:string;status:string;data:Record<string,unknown>},
 intent:Basis,agreementEffectiveOn:unknown):boolean {
 const d=receipt?.data;
 return receipt?.kind==='intake_split_exception'&&receipt.status==='recorded'&&!!receipt.id&&!!d&&
   typeof d.stockId==='string'&&!!d.stockId&&d.stockId!==receipt.id&&
   typeof d.receivedOn==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.receivedOn)&&
   Number.isFinite(Date.parse(d.receivedOn+'T00:00:00Z'))&&
   new Date(d.receivedOn+'T00:00:00Z').toISOString().slice(0,10)===d.receivedOn&&
   typeof agreementEffectiveOn==='string'&&d.agreementEffectiveOn===agreementEffectiveOn&&
   d.receivedOn>=agreementEffectiveOn&&
   Object.entries({...intent,sku:intent.sku.toUpperCase(),reference:intent.reference.toUpperCase()}).every(([k,v])=>d[k]===v);
}
