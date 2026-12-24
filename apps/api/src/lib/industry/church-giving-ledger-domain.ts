// CH-17 private aggregate giving pilot. No donor records, payment processing or bank posting.
export const MAX_GIVING_CENTS=999_999_999;
export type FinanceRole='prepare'|'review'|'both'|'none';
export type Allocation={fundCode:string;cashCents:number;checkCents:number};
export type BatchSource='manual'|'aggregate-csv';
export type Draft={date:string;source:BatchSource;allocations:Allocation[]};
export type GivingCommand=
 |{kind:'fund';fundCode:string}
 |{kind:'grant';targetUserId:string;role:FinanceRole}
 |{kind:'create';batchId:string;draft:Draft}
 |{kind:'correct';batchId:string;expectedVersion:number;draft:Draft;reason:'count-error'|'allocation-error'|'date-error'|'source-revision'}
 |{kind:'review';batchId:string;expectedVersion:number;counted:Allocation[]}
 |{kind:'reconcile';batchId:string;expectedVersion:number;reviewEventId:string;depositDate:string;depositCents:number};
export type Event={id:string;actorId:string;at:string;command:GivingCommand};
export type Review={eventId:string;reviewedBy:string;at:string;counted:Allocation[];matches:boolean};
export type Reconciliation={eventId:string;reconciledBy:string;at:string;depositDate:string;depositCents:number;varianceCents:number};
export type Revision={eventId:string;version:number;preparedBy:string;at:string;draft:Draft;correctionReason?:string;review?:Review;reconciliation?:Reconciliation};
export type Batch={batchId:string;revisions:Revision[]};
export type Authority={admin:boolean;role:FinanceRole};
export class GivingRefusal extends Error{
 constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
const bad=()=>new GivingRefusal(400,'CHURCH_GIVING_INVALID','Check the aggregate giving fields. No donor or account information is accepted.');
const conflict=(message='The giving batch changed. Open the saved batch and review again.')=>new GivingRefusal(409,'CHURCH_GIVING_CONFLICT',message);
export const forbidden=()=>new GivingRefusal(403,'CHURCH_GIVING_FINANCE_REQUIRED','An explicit current finance grant is required.');
export const absent=()=>new GivingRefusal(404,'CHURCH_GIVING_NOT_FOUND','Giving batch not found.');
export const fundCodeValid=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z][A-Z0-9_-]{1,31}$/.test(v);
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=MAX_GIVING_CENTS;
export const dateValid=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d\d-\d\d$/.test(v)&&
 Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export const canPrepare=(a:Authority)=>a.role==='prepare'||a.role==='both';
export const canReview=(a:Authority)=>a.role==='review'||a.role==='both';
export const canRead=(a:Authority)=>canPrepare(a)||canReview(a);
export function normalizeAllocations(input:Allocation[],allowed?:ReadonlySet<string>):Allocation[]{
 if(!Array.isArray(input)||input.length<1||input.length>100)throw bad();
 const seen=new Set<string>();let total=0;
 const lines=input.map(line=>{
  if(!line||Object.keys(line).some(k=>!['fundCode','cashCents','checkCents'].includes(k))||!fundCodeValid(line.fundCode)||
    !cents(line.cashCents)||!cents(line.checkCents)||seen.has(line.fundCode)||(allowed&&!allowed.has(line.fundCode)))throw bad();
  seen.add(line.fundCode);total+=line.cashCents+line.checkCents;if(total>MAX_GIVING_CENTS)throw bad();
  return {fundCode:line.fundCode,cashCents:line.cashCents,checkCents:line.checkCents};
 });
 return lines.sort((a,b)=>a.fundCode<b.fundCode?-1:a.fundCode>b.fundCode?1:0);
}
export function givingTotals(lines:readonly Allocation[]){
 return lines.reduce((t,line)=>({cashCents:t.cashCents+line.cashCents,checkCents:t.checkCents+line.checkCents,
  totalCents:t.totalCents+line.cashCents+line.checkCents}),{cashCents:0,checkCents:0,totalCents:0});
}
function normalizedDraft(d:Draft,allowed?:ReadonlySet<string>):Draft{
 if(!d||!dateValid(d.date)||!['manual','aggregate-csv'].includes(d.source))throw bad();
 const allocations=normalizeAllocations(d.allocations,allowed);
 if(givingTotals(allocations).totalCents===0)throw bad();
 return {date:d.date,source:d.source,allocations};
}
export function canonicalGivingCommand(c:GivingCommand):GivingCommand{
 switch(c.kind){
  case 'fund':if(!fundCodeValid(c.fundCode))throw bad();return {kind:'fund',fundCode:c.fundCode};
  case 'grant':if(!['prepare','review','both','none'].includes(c.role))throw bad();return {kind:'grant',targetUserId:c.targetUserId,role:c.role};
  case 'create':return {kind:'create',batchId:c.batchId,draft:normalizedDraft(c.draft)};
  case 'correct':if(!['count-error','allocation-error','date-error','source-revision'].includes(c.reason))throw bad();
   return {kind:'correct',batchId:c.batchId,expectedVersion:c.expectedVersion,draft:normalizedDraft(c.draft),reason:c.reason};
  case 'review':return {kind:'review',batchId:c.batchId,expectedVersion:c.expectedVersion,counted:normalizeAllocations(c.counted)};
  case 'reconcile':if(!dateValid(c.depositDate)||!cents(c.depositCents))throw bad();
   return {kind:'reconcile',batchId:c.batchId,expectedVersion:c.expectedVersion,reviewEventId:c.reviewEventId,depositDate:c.depositDate,depositCents:c.depositCents};
  default:throw bad();
 }
}
const matches=(a:Allocation[],b:Allocation[])=>a.length===b.length&&a.every((line,i)=>line.fundCode===b[i].fundCode&&line.cashCents===b[i].cashCents&&line.checkCents===b[i].checkCents);
const active=(batch:Batch)=>batch.revisions[batch.revisions.length-1];
/** Project an immutable event stream. Never modify the input batch or event. */
export function applyGivingEvent(batch:Batch|null,event:Event):Batch{
 const c=event.command;
 if(c.kind==='fund'||c.kind==='grant')throw conflict('Invalid giving history.');
 if(c.kind==='create'){
  if(batch)throw conflict();
  return {batchId:c.batchId,revisions:[{eventId:event.id,version:1,preparedBy:event.actorId,at:event.at,draft:normalizedDraft(c.draft)}]};
 }
 if(!batch||c.batchId!==batch.batchId)throw absent();
 const previous=active(batch);
 if(c.expectedVersion!==previous.version)throw conflict();
 if(c.kind==='correct'){
  if(batch.revisions.length>=100)throw conflict('The immutable correction limit has been reached. Contact the finance administrator.');
  // Reconciliation on the prior revision remains part of history; a corrected
  // revision has no carried-forward count or deposit confirmation.
  return {...batch,revisions:[...batch.revisions,{eventId:event.id,version:previous.version+1,preparedBy:event.actorId,at:event.at,
   draft:normalizedDraft(c.draft),correctionReason:c.reason}]};
 }
 if(event.actorId===previous.preparedBy)throw conflict('A different authorized finance account must perform the independent review or reconciliation.');
 let next:Revision;
 if(c.kind==='review'){
  if(previous.review)throw conflict('This version already has a recorded count. Create a correction instead of replacing it.');
  const counted=normalizeAllocations(c.counted);
  const codes=previous.draft.allocations.map(line=>line.fundCode);
  if(counted.length!==codes.length||counted.some((line,i)=>line.fundCode!==codes[i]))throw conflict('Count every exact fund in this version, including zero amounts.');
  next={...previous,review:{eventId:event.id,reviewedBy:event.actorId,at:event.at,counted,matches:matches(previous.draft.allocations,counted)}};
 }else{
  if(!previous.review?.matches||previous.review.eventId!==c.reviewEventId||previous.reconciliation)throw conflict('Open the exact independently matched count before recording deposit reconciliation.');
  if(!dateValid(c.depositDate)||c.depositDate<previous.draft.date||!cents(c.depositCents))throw bad();
  next={...previous,reconciliation:{eventId:event.id,reconciledBy:event.actorId,at:event.at,depositDate:c.depositDate,
   depositCents:c.depositCents,varianceCents:c.depositCents-givingTotals(previous.draft.allocations).totalCents}};
 }
 return {...batch,revisions:[...batch.revisions.slice(0,-1),next]};
}
export function authorizeGivingCommand(authority:Authority,command:GivingCommand){
 if(command.kind==='grant'||command.kind==='fund'){if(!authority.admin)throw forbidden();return;}
 if(command.kind==='create'||command.kind==='correct'){if(!canPrepare(authority))throw forbidden();return;}
 if(!canReview(authority))throw forbidden();
}
export function planGivingEvent(authority:Authority,batch:Batch|null,event:Event,funds:ReadonlySet<string>){
 const command=canonicalGivingCommand(event.command);
 authorizeGivingCommand(authority,command);
 if(command.kind==='create'||command.kind==='correct')normalizedDraft(command.draft,funds);
 return applyGivingEvent(batch,{...event,command});
}
export function projectGivingEvents(events:Event[]):Batch|null{
 return events.reduce<Batch|null>((batch,event)=>applyGivingEvent(batch,event),null);
}

/** An exact immutable comparison readback, never a payment, close, posting,
 * tax statement or new review. No actor IDs or donor information leave here.
 * The caller's latest revision and every evidence event must still match. */
export type GivingEvidenceSelection={version:number;latestVersion:number;sourceEventId:string;reviewEventId:string;reconciliationEventId:string};
export function givingComparisonEvidence(batch:Batch,expected:GivingEvidenceSelection){
 const latest=active(batch),revision=batch.revisions.find(r=>r.version===expected.version);
 if(!revision||latest.version!==expected.latestVersion||revision.eventId!==expected.sourceEventId||
    !revision.review?.matches||revision.review.eventId!==expected.reviewEventId||
    !revision.reconciliation||revision.reconciliation.eventId!==expected.reconciliationEventId||
    revision.review.reviewedBy===revision.preparedBy||revision.reconciliation.reconciledBy===revision.preparedBy)
  throw conflict('Open the latest saved batch and select the exact independently matched count and recorded deposit comparison.');
 const totals=givingTotals(revision.draft.allocations),before=batch.revisions.find(r=>r.version===revision.version-1);
 const correction=before?{
  reason:revision.correctionReason,priorVersion:before.version,priorSourceEventId:before.eventId,
  priorTotalCents:givingTotals(before.draft.allocations).totalCents,
  totalDeltaCents:totals.totalCents-givingTotals(before.draft.allocations).totalCents,
  fundDeltas:[...new Set([...before.draft.allocations,...revision.draft.allocations].map(a=>a.fundCode))].sort().map(fundCode=>{
   const old=before.draft.allocations.find(a=>a.fundCode===fundCode),next=revision.draft.allocations.find(a=>a.fundCode===fundCode);
   return {fundCode,cashDeltaCents:(next?.cashCents??0)-(old?.cashCents??0),checkDeltaCents:(next?.checkCents??0)-(old?.checkCents??0)};
  })
 }:null;
 return {
  schema:'church-giving-comparison-evidence-v1' as const,batchId:batch.batchId,revisionVersion:revision.version,
  latestVersion:latest.version,standing:latest.version===revision.version?'current-recorded' as const:'superseded' as const,
  source:{eventId:revision.eventId,recordedAt:revision.at,date:revision.draft.date,format:revision.draft.source,
   allocations:revision.draft.allocations,totals},
  independentCount:{eventId:revision.review.eventId,recordedAt:revision.review.at,
   matches:true as const,independentOfPreparer:true as const,allocations:revision.review.counted,totals:givingTotals(revision.review.counted)},
  depositComparison:{eventId:revision.reconciliation.eventId,recordedAt:revision.reconciliation.at,
   independentOfPreparer:true as const,date:revision.reconciliation.depositDate,depositCents:revision.reconciliation.depositCents,
   varianceCents:revision.reconciliation.varianceCents},
  correction,limitations:'Recorded aggregate comparison only. Not bank confirmation, a formal close, a tax statement, a posting or a payment.'
 };
}
