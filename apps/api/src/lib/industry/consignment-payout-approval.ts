import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Item=typeof items.$inferSelect;
export const approvalRequestType='industry_v1:payout_approval_request',approvalDecisionType='industry_v1:payout_approval_decision';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,hash=/^[a-f0-9]{64}$/;
const id=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v),cents=(v:unknown,min:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=2_399_999_976;
const invalid=():never=>{throw Error('CONSIGNMENT_PAYOUT_APPROVAL_INVALID');};
function exact(raw:unknown,keys:string[]){if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();return raw as Record<string,unknown>;}
function label(raw:unknown,min:number,max:number){if(typeof raw!=='string')return invalid();const v=raw.trim();return v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v:invalid();}
function ref(raw:unknown){const v=label(raw,3,80).toUpperCase();return /^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(v)?v:invalid();}
export const consignmentPayoutApprovalEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_PAYOUT_APPROVAL==='1';
export function parsePayoutApprovalRequest(raw:unknown):Data{
 const d=exact(raw,['worksheetId','fingerprint','expectedCents','minimumCents','policyReference','reference','reason','reviewed']);
 if(!id(d.worksheetId)||typeof d.fingerprint!=='string'||!hash.test(d.fingerprint)||!cents(d.expectedCents,1)||!cents(d.minimumCents,0)||d.reviewed!==true)return invalid();
 return {worksheetId:d.worksheetId,fingerprint:d.fingerprint,expectedCents:d.expectedCents,minimumCents:d.minimumCents,policyReference:ref(d.policyReference),reference:ref(d.reference),reason:label(d.reason,8,180)};
}
export function parsePayoutApprovalDecision(raw:unknown):Data{
 const d=exact(raw,['requestId','worksheetId','fingerprint','expectedCents','minimumCents','decision','reference','reason','reviewed']);
 if(!id(d.requestId)||!id(d.worksheetId)||typeof d.fingerprint!=='string'||!hash.test(d.fingerprint)||!cents(d.expectedCents,1)||!cents(d.minimumCents,0)||!['approved','deferred'].includes(String(d.decision))||d.reviewed!==true)return invalid();
 return {requestId:d.requestId,worksheetId:d.worksheetId,fingerprint:d.fingerprint,expectedCents:d.expectedCents,minimumCents:d.minimumCents,decision:String(d.decision),reference:ref(d.reference),reason:label(d.reason,8,180)};
}
export function approvalMatchesWorksheet(request:Item,draft:Item){const d=request.data,w=draft.data;return request.status==='recorded'&&request.version===1&&draft.status==='draft'&&draft.version===1&&d.worksheetId===draft.id&&d.fingerprint===w.fingerprint&&d.expectedCents===w.totalCents&&cents(d.expectedCents,1)&&cents(d.minimumCents,0)&&d.statementId===w.statementId&&d.consignorId===w.consignorId&&d.eligible===(d.expectedCents>=d.minimumCents);}
export function approvalMatchesRequest(decision:Item,request:Item,draft:Item){const d=decision.data,r=request.data;return approvalMatchesWorksheet(request,draft)&&decision.version===1&&decision.status==='recorded'&&decision.createdByUserId!==request.createdByUserId&&d.requestId===request.id&&d.worksheetId===draft.id&&d.fingerprint===r.fingerprint&&d.expectedCents===r.expectedCents&&d.minimumCents===r.minimumCents&&d.requestedBy===request.createdByUserId&&d.reviewedBy===decision.createdByUserId&&d.decision==='approved'&&r.eligible===true&&typeof d.reviewedOn==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.reviewedOn);}
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,'consignment'),isNull(items.deletedAt)];
export async function readWorksheetApproval(tx:Tx,tenant:string,draft:Item){
 const scope=lane(tenant),requests=await tx.select().from(items).where(and(...scope,eq(items.itemType,approvalRequestType),sql`${items.data}->>'worksheetId'=${draft.id}`)).limit(2);
 if(!requests.length)return {state:'none' as const};if(requests.length!==1||!approvalMatchesWorksheet(requests[0],draft))return {state:'conflict' as const};
 const request=requests[0],decisions=await tx.select().from(items).where(and(...scope,eq(items.itemType,approvalDecisionType),sql`${items.data}->>'requestId'=${request.id}`)).limit(2);
 if(!decisions.length)return {state:'pending' as const,request};if(decisions.length!==1||!approvalMatchesRequest(decisions[0],request,draft))return {state:'withheld' as const,request};
 return {state:'approved' as const,request,decision:decisions[0]};
}
/** Old receipts remain readable; approval-backed receipts must retain their exact independent approval even while new writes are disabled. */
export async function historicalPayoutApprovalMatches(tx:Tx,tenant:string,draft:Item,receipt:Data){
 if(receipt.payoutApprovalId===undefined&&receipt.payoutApprovalRequestId===undefined)return true;
 const a=await readWorksheetApproval(tx,tenant,draft);return a.state==='approved'&&a.decision.id===receipt.payoutApprovalId&&a.request.id===receipt.payoutApprovalRequestId&&a.decision.data.reviewedOn===receipt.payoutApprovedOn&&String(receipt.externalPaidOn)>=String(a.decision.data.reviewedOn);
}
