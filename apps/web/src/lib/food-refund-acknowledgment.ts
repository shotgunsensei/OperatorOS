export type RefundAcknowledgment={stationId:string;drawerId:string;receiptId:string;refundId:string;amountCents:number;
  originalTotalCents:number;currency:'USD';recordedAt:string;issuedAt:string};
type Expected=Pick<RefundAcknowledgment,'stationId'|'drawerId'|'receiptId'|'refundId'|'amountCents'|'recordedAt'>;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const iso=(s:string)=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s)&&
  Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const dollars=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);

export function formatFoodRefundAcknowledgment(record:RefundAcknowledgment,expected:Expected){
  if(!record||!['stationId','drawerId','receiptId','refundId'].every(key=>{
    const k=key as 'stationId'|'drawerId'|'receiptId'|'refundId';return uuid.test(record[k])&&record[k]===expected[k];
  })||record.currency!=='USD'||!Number.isSafeInteger(record.amountCents)||record.amountCents<=0||
    !Number.isSafeInteger(record.originalTotalCents)||record.originalTotalCents<record.amountCents||
    record.amountCents!==expected.amountCents||record.recordedAt!==expected.recordedAt||
    !iso(record.recordedAt)||!iso(record.issuedAt)||record.recordedAt<record.issuedAt)throw new Error('Refund no longer matches the selected original receipt.');
  return [
    'Cash refund acknowledgment',
    'Recorded cash returned: '+dollars(record.amountCents)+' USD',
    'Refund reference: '+record.refundId,
    'Original paid receipt reference: '+record.receiptId,
    'Original total: '+dollars(record.originalTotalCents)+' USD (unchanged)',
    'Original sale UTC: '+record.issuedAt,
    'Cash refund recorded UTC: '+record.recordedAt,
    'Acknowledges cash already recorded as returned. This did not send money or credit.',
    'No item, tax, or tip allocation was recorded here.',
    '',
  ].join('\n');
}
