export const referenceReasonLabels={
 'ambiguous-input-reference':'Ambiguous: reference repeated in input',
 'unmatched-in-selected-review':'Unmatched in this selected assessment',
 'stale-or-unreviewed-internal-proof':'Stale or unreviewed internal source',
 'known-reference-different-date-or-cents':'Known reference; date or cents differ',
 'known-internal-reference-only':'Known internal reference only',
} as const;
type Reason=keyof typeof referenceReasonLabels;
export type PropertyReferenceRow={ordinal:number;occurredOn:string;cents:number;direction:'debit'|'credit';reason:Reason};
type Preview={rows:PropertyReferenceRow[]};
export const propertyReferenceNeedsReview=(row:Pick<PropertyReferenceRow,'reason'>)=>row.reason!=='known-internal-reference-only';

export function validPropertyReferencePreview(input:unknown):input is Preview{
 if(!input||typeof input!=='object')return false;
 const data=input as Record<string,unknown>;
 if(data.comparisonScope!=='one-internal-assessment-unit'||data.referenceOnly!==true||
   data.noVerifiedBankTransaction!==true||data.noPostingApplied!==true||
   !Array.isArray(data.rows)||data.rows.length<1||data.rows.length>60)return false;
 return data.rows.every((row,index)=>{
  if(!row||row.ordinal!==index+1||typeof row.occurredOn!=='string'||!/^20\d\d-\d{2}-\d{2}$/.test(row.occurredOn)||
    !Number.isSafeInteger(row.cents)||row.cents<1||row.cents>999_999_999||
    (row.direction!=='debit'&&row.direction!=='credit')||typeof row.reason!=='string'||!Object.hasOwn(referenceReasonLabels,row.reason))return false;
  const date=new Date(row.occurredOn+'T00:00:00Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===row.occurredOn;
 });
}

/** Never include the input text, scope, dates, amounts, directions, or tokens. */
export function propertyReferenceChecklist(preview:Preview){
 const rows=preview.rows.filter(propertyReferenceNeedsReview);
 return rows.length===0?null:['input_row,review_reason',
   ...rows.map(row=>row.ordinal+',"'+referenceReasonLabels[row.reason]+'"')].join('\r\n')+'\r\n';
}
