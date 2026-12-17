import {createHash} from 'node:crypto';
import type {PropertyActor} from './property-cases.js';
import type {Pool} from 'pg';
import {propertyReceivableReviewService} from './property-receivable-review.js';
type Row={ordinal:number;reference:string;occurredOn:string;direction:'debit'|'credit';cents:number;repeat:boolean};
type Source={reference:string;effectiveOn:string;cents:number;reviewed:boolean;current:boolean};
const marker='HOA-REVIEW-REFERENCES-V1';
const header='reference_token,occurred_on,debit_cents,credit_cents';
export function parsePropertyBankReferences(input:string):Row[]|null{
 if(input.length>12000||/[^\x09\x0a\x0d\x20-\x7e]/.test(input))return null;
 const lines=input.replaceAll('\r\n','\n').trimEnd().split('\n');
 if(lines.shift()!==marker||lines.shift()!==header||lines.length<1||lines.length>60)return null;
 const counts=new Map<string,number>();
 const rows:Row[]=[];
 for(let i=0;i<lines.length;i++){
  const cells=lines[i].split(',');
  if(lines[i].includes('\r')||cells.length!==4)return null;
  const [reference,occurredOn,debit,credit]=cells.map(x=>x.trim());
  if(!/^REF-[A-Z][A-Z0-9_.-]{3,27}$/.test(reference)||!/^20\d\d-\d{2}-\d{2}$/.test(occurredOn))return null;
  const date=new Date(occurredOn+'T00:00:00Z');
  if(!Number.isFinite(date.valueOf())||date.toISOString().slice(0,10)!==occurredOn||(debit==='')===(credit===''))return null;
  const magnitude=debit||credit;
  if(!/^[1-9]\d{0,8}$/.test(magnitude))return null;
  counts.set(reference,(counts.get(reference)??0)+1);
  rows.push({ordinal:i+1,reference,occurredOn,direction:debit?'debit':'credit',cents:Number(magnitude),repeat:false});
 }
 return rows.map(row=>({...row,repeat:(counts.get(row.reference)??0)>1}));
}
export function propertyBankReferenceResults(rows:Row[],source:Source|null){
 return rows.map(row=>{
  const reason=row.repeat?'ambiguous-input-reference':!source||row.reference!==source.reference?'unmatched-in-selected-review':
    !source.current||!source.reviewed?'stale-or-unreviewed-internal-proof':
    row.cents!==source.cents||row.occurredOn!==source.effectiveOn?'known-reference-different-date-or-cents':'known-internal-reference-only';
  return {ordinal:row.ordinal,occurredOn:row.occurredOn,cents:row.cents,direction:row.direction,reason};
 });
}

export function propertyBankReferencePreviewService(pool:Pick<Pool,'connect'>){
 const existing=propertyReceivableReviewService(pool);
 return {async preview(actor:PropertyActor,reviewId:string,unitId:string,fixture:string){
  const snapshot=await existing.read(actor,reviewId,unitId);
  const rows=parsePropertyBankReferences(fixture);
  if(!rows)return null;
  const entry=snapshot.attestation;
  const source=entry?{reference:entry.referenceToken,effectiveOn:entry.effectiveOn,cents:entry.cents,
    current:snapshot.sourceCurrent,reviewed:Boolean(entry.reviewHash)}:null;
  const fingerprint=createHash('sha256').update(JSON.stringify(['hoa-internal-reference-preview-v1',
    rows.map(row=>[row.ordinal,row.occurredOn,row.direction,row.cents,row.repeat])])).digest('hex');
  return {redactedPreviewFingerprint:fingerprint,rows:propertyBankReferenceResults(rows,source),comparisonScope:'one-internal-assessment-unit' as const,
    referenceOnly:true as const,noVerifiedBankTransaction:true as const,noPostingApplied:true as const};
 }};
}
