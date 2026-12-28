import {parseBoundedPetCsv,petImportReference,petImportUuid} from './pet-native-migration.js';
export const creditHeader='reference,household_ref,pet_ref,package_id,service,valid_from,valid_through,opening_credits';
export const exactDate=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function parsePetCreditReview(csv:string){
 if(!csv.trim())return {rows:[],repeated:0,total:0};
 const [head,...raw]=parseBoundedPetCsv(csv);
 if(head?.fields.join(',')!==creditHeader||!raw.length)throw Error('Use the exact eight-column opening-credit header.');
 const byRef=new Map<string,CreditSource>(),packages=new Set<string>();let repeated=0;
 for(const row of raw){
  const [ref,householdRef,petRef,packageId,service,validFrom,validThrough,units]=row.fields.map(x=>x.trim());
  if(row.fields.length!==8||![ref,householdRef,petRef].every(s=>petImportReference.test(s))||!petImportUuid.test(packageId)||
   !['training','walking','in_home'].includes(service)||!exactDate(validFrom)||!exactDate(validThrough)||validFrom>validThrough||
   !/^(0|[1-9][0-9]{0,2}|1000)$/.test(units))throw Error('Invalid exact opening-credit row on line '+row.line+'.');
  const item={ref,householdRef,petRef,packageId,service,validFrom,validThrough,units:Number(units)};
  const prior=byRef.get(ref);
  if(prior){if(JSON.stringify(prior)!==JSON.stringify(item))throw Error('Conflicting source credit reference on line '+row.line+'.');repeated++;continue;}
  if(packages.has(packageId))throw Error('Multiple source references claim the same native package.');
  packages.add(packageId);byRef.set(ref,item);
 }
 const rows=[...byRef.values()].sort((a,b)=>a.ref<b.ref?-1:a.ref>b.ref?1:0);
 return {rows,repeated,total:rows.reduce((n,r)=>n+r.units,0)};
}
export type CreditSource={ref:string;householdRef:string;petRef:string;packageId:string;service:string;validFrom:string;validThrough:string;units:number};
export type CreditRow=CreditSource&{householdId:string|null;petId:string|null;packageVersion:number|null;nativeUnits:number|null;delta:number|null;state:'matched'|'discrepancy'|'unverified';reason:string};
export type ReversalRow={ref:string;nativeId:string;kind:string;created:boolean;originalVersion:number;currentVersion:number|null;state:'retain_existing'|'review_dependencies'|'manual_review'|'missing';dependencies:{id:string;kind:string;status:string;version:number}[]};
export type CreditReview={tenantId:string;namespace:string;importRequestId:string;asOf:string;sourceDigest:string;previewDigest:string;sourceTotal:number;nativeTotal:number|null;verifiedRows:number;repeated:number;rows:CreditRow[];reversal:ReversalRow[]};
export type CreditReviewReceipt=CreditReview&{requestId:string;receiptId:string;recordedAt:string};
