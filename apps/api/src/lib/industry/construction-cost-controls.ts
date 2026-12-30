import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {applyWrittenCrewShiftLocked,DispatchError,reviewWrittenCrewShiftLocked,inspectScheduleMove,applyCrewScheduleMoveLocked,plannedDependencyRootsLocked} from './construction-crew-dispatch.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {compareTradeBids,type TradeBid} from './construction-trade-bids.js';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {checkConstructionChangeOrderBaseline} from './construction-change-order.js';
import {constructionContract} from './construction.js';

const slug='permit-warranty';
const approvalType='construction_cost_change_approval_v1';
const commitmentType='construction_trade_commitment_v1';
const releaseType='construction_trade_commitment_release_v1';
const costType='construction_actual_cost_v1';
const maxCents=999_999_999;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;estimateId:string;actorId:string};
type Approval={action:'approve_change';planId:string;expectedPlanVersion:number;approvedBy:string;approvalReference:string;occurredOn:string;expectedComparisonSha256:string};
type Commit={action:'commit_cost';trade:string;description:string;amountCents:number;sourceReference:string;occurredOn:string};
type BidCommit={action:'commit_reviewed_bid';reviewId:string;quoteReference:string;sourceSha256:string;sourceReference:string;occurredOn:string;reason:string;confirmWritten:true};
type Incurred={action:'record_actual';commitmentId:string;amountCents:number;sourceReference:string;occurredOn:string};
type Release={action:'release_commitment';commitmentId:string;expectedCommitmentVersion:number;sourceSha256:string;
  sourceReference:string;occurredOn:string;reason:string};
type Input=(Approval|Commit|BidCommit|Incurred|Release)&{requestId:string};
export class ConstructionCostError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
}
const missing=()=>new ConstructionCostError(404,'Project, estimate, or cost record not found.');
const blocked=(message:string)=>new ConstructionCostError(409,message);
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const scopes=(s:Scope)=>({projectId:s.projectId,estimateId:s.estimateId});
const privateRows=(s:Scope)=>and(base(s),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,
  sql`${items.itemType} in (${approvalType},${commitmentType},${costType},${releaseType})`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const safe=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value);
const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const digest=(input:unknown)=>createHash('sha256').update(JSON.stringify(input),'utf8').digest('hex');
const field=(r:Row,k:string)=>String(r.data[k]??'');
function render(r:Row){
  const {requestId:_,inputDigest:__,normalizedReference:___,...data}=r.data;
  return {id:r.id,version:r.version,title:r.title,kind:r.itemType===approvalType?'change_approval':r.itemType===commitmentType?'trade_commitment':r.itemType===releaseType?'commitment_release':'actual_cost',
    data,recordedBy:r.createdByUserId,recordedAt:r.createdAt.toISOString()};
}
async function accepted(tx:Tx,s:Scope){
  const [p]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  const [estimate]=await tx.select().from(items).where(and(base(s),eq(items.id,s.estimateId),eq(items.itemType,'industry_v1:job_estimate'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!p||!estimate)throw missing();
  if(estimate.status!=='accepted')throw blocked('Choose an accepted estimate as the cost baseline.');
  const parts=['laborCents','materialCents','allowanceCents'].map(key=>estimate.data[key]);
  if(parts.some(v=>typeof v!=='string'||!/^(0|[1-9]\d{0,8})$/.test(v)))throw blocked('The accepted estimate does not have a usable saved amount.');
  const baselineCents=parts.reduce<number>((sum,v)=>sum+Number(v),0);
  if(baselineCents<1||baselineCents>maxCents)throw blocked('The accepted estimate does not have a usable saved amount.');
  return {estimate,baselineCents};
}
async function ledgers(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(privateRows(s)).orderBy(items.createdAt,items.id).limit(301);
  if(rows.length>300)throw blocked('This cost ledger exceeds the supported review limit.');
  return rows;
}
function releaseBasis(commitment:Row,rows:Row[]){
  const receipts=rows.filter(row=>row.itemType===costType&&row.data.commitmentId===commitment.id)
    .map(row=>({id:row.id,version:row.version,amountCents:row.data.amountCents,date:row.data.occurredOn,reference:row.data.sourceReference}));
  const cents=Number(commitment.data.amountCents);
  if(!safe(commitment.data.amountCents)||cents<1||cents>maxCents||receipts.some(row=>!safe(row.amountCents)||Number(row.amountCents)<1||Number(row.amountCents)>maxCents))
    throw blocked('The commitment and recorded actual costs could not be verified.');
  const actual=receipts.reduce((total,row)=>total+Number(row.amountCents),0);
  return {actual,sourceSha256:digest({id:commitment.id,version:commitment.version,cents,reference:commitment.data.sourceReference,
    date:commitment.data.occurredOn,receipts})};
}
function releases(rows:Row[]){
  const result=new Map<string,ReturnType<typeof render>>();
  for(const row of rows.filter(r=>r.itemType===releaseType)){
    const {commitmentId,commitmentVersion,originalCents,actualCentsAtReview,releasedCents,sourceSha256,occurredOn,reason,sourceReference}=row.data;
    const facts={commitmentId,commitmentVersion,originalCents,actualCentsAtReview,releasedCents,sourceSha256,occurredOn,reason,sourceReference};
    const source=rows.find(c=>c.itemType===commitmentType&&c.id===commitmentId);
    if(!source||result.has(source.id)||row.status!=='recorded'||source.version!==commitmentVersion||source.data.amountCents!==originalCents||
      !safe(originalCents)||!safe(actualCentsAtReview)||!safe(releasedCents)||Number(actualCentsAtReview)<0||
      Number(releasedCents)<1||Number(originalCents)-Number(actualCentsAtReview)!==releasedCents||digest(facts)!==row.data.releaseSha256)
      throw blocked('The recorded internal release could not be verified.');
    result.set(source.id,render(row));
  }
  return result;
}
function totals(baselineCents:number,rows:Row[]){
  const approved=rows.filter(r=>r.itemType===approvalType);
  const committed=rows.filter(r=>r.itemType===commitmentType);
  const actual=rows.filter(r=>r.itemType===costType);
  const actualFor=new Map<string,number>();
  for(const r of actual){
    const key=field(r,'commitmentId');
    if(!safe(r.data.amountCents)||!committed.some(c=>c.id===key))throw blocked('A cost record could not be reconciled to its trade commitment.');
    actualFor.set(key,(actualFor.get(key)??0)+Number(r.data.amountCents));
  }
  if(approved.some(r=>!safe(r.data.costDeltaCents)||!safe(r.data.scheduleDeltaDays))||committed.some(r=>!safe(r.data.amountCents)))
    throw blocked('A cost record could not be reconciled.');
  const changeCents=approved.reduce((sum,r)=>sum+Number(r.data.costDeltaCents),0);
  const budgetCents=baselineCents+changeCents;
  const released=releases(rows);
  const committedCents=committed.reduce((sum,r)=>sum+(released.has(r.id)?0:Number(r.data.amountCents)),0);
  const actualCents=actual.reduce((sum,r)=>sum+Number(r.data.amountCents),0);
  const exposureCents=committed.reduce((sum,r)=>sum+Math.max(released.has(r.id)?0:Number(r.data.amountCents),actualFor.get(r.id)??0),0);
  return {baselineCents,changeCents,budgetCents,committedCents,actualCents,exposureCents,budgetLeftCents:budgetCents-exposureCents,
    approvals:approved.map(render),actual:actual.map(render),commitments:committed.map(r=>({...render(r),actualCents:actualFor.get(r.id)??0,
      release:released.get(r.id)??null,releaseSourceSha256:released.has(r.id)?null:releaseBasis(r,rows).sourceSha256}))};
}
export async function listConstructionCosts(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const result=totals(baselineCents,await ledgers(tx,s));
    const approvedIds=new Set(result.approvals.map(r=>r.data.planId));
    const plans=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:change_order_plan'),
      eq(items.status,'ready_for_review'),sql`${items.data}->>'estimateId'=${s.estimateId}`)).orderBy(items.id).limit(101);
    if(plans.length>100)throw blocked('Too many ready change proposals for a single estimate.');
    return {estimateTitle:estimate.title,estimateVersion:estimate.version,...result,
      unapprovedPlans:plans.filter(p=>!approvedIds.has(p.id)).map(p=>({id:p.id,title:p.title,version:p.version,scope:field(p,'scope'),
        costDeltaCents:Number(p.data.costDeltaCents),scheduleDeltaDays:Number(p.data.scheduleDeltaDays)}))};
  });
}
type CrewImpactSelection={approvalVersion:number;appointmentId:string;appointmentVersion:number};
const crewImpactType='construction_approved_crew_shift_receipt_v1';
const crewImpactScope=(s:Scope,id:string)=>and(base(s),eq(items.itemType,crewImpactType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'approvalId'=${id}`);
async function inspectApprovedCrewImpactLocked(tx:Tx,s:Scope,id:string,command:CrewImpactSelection){
    const {estimate}=await accepted(tx,s);
    const [group]=await tx.select({id:items.id}).from(items).where(approvedMilestoneRows(s,id)).limit(1);if(group)throw blocked('This written approval already moved the native planned milestone group and internal target.');
    const [approval]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,approvalType),eq(items.id,id))).limit(1);
    if(!approval)throw missing();
    const {reviewedComparison,comparisonSha256,scheduleDeltaDays,planId,planVersion}=approval.data;
    if(approval.version!==command.approvalVersion||approval.status!=='recorded'||typeof reviewedComparison!=='string'||
      Buffer.byteLength(reviewedComparison)>98_304||createHash('sha256').update(reviewedComparison).digest('hex')!==comparisonSha256||
      typeof scheduleDeltaDays!=='number'||!Number.isSafeInteger(scheduleDeltaDays)||Math.abs(scheduleDeltaDays)>730||typeof planId!=='string')
      throw blocked('The exact written approval is no longer verifiable.');
    let facts:{projectId?:unknown;estimate?:{id?:unknown;version?:unknown};proposal?:{id?:unknown;version?:unknown;scheduleDeltaDays?:unknown}};
    try{facts=JSON.parse(reviewedComparison);}catch{throw blocked('The exact written approval is no longer verifiable.');}
    if(facts?.projectId!==s.projectId||facts.estimate?.id!==estimate.id||facts.estimate.version!==estimate.version||
      facts.proposal?.id!==planId||facts.proposal.version!==planVersion||facts.proposal.scheduleDeltaDays!==scheduleDeltaDays)
      throw blocked('The retained proposal, estimate or day delta no longer matches this approval.');
    const plan=await findChangePlan(tx,s,planId);
    if(plan.version!==planVersion||plan.status!=='ready_for_review'||plan.data.scheduleDeltaDays!==String(scheduleDeltaDays))
      throw blocked('The exact approved change proposal is no longer current.');
    try{
      const report=await reviewWrittenCrewShiftLocked(tx,{...s,manager:true},command.appointmentId,command.appointmentVersion,scheduleDeltaDays);
      const existing=await tx.select().from(items).where(crewImpactScope(s,id)).limit(2);
      if(existing.length>1)throw blocked('The approved crew shift receipt history is inconsistent.');
      const facts={approval:{id:approval.id,version:approval.version,deltaDays:scheduleDeltaDays},...report,canApply:report.canApply&&!existing.length};
      return {...facts,reviewSha256:digest(facts),appliedReceipt:existing[0]?crewImpactReceipt(existing[0]):null};
    }catch(e){
      if(e instanceof DispatchError){if(e.status===404)throw missing();throw blocked(e.message);}
      throw e;
    }
}
export async function inspectApprovedCrewImpact(s:Scope,id:string,command:CrewImpactSelection){return db.transaction(async tx=>{await lock(tx,s);return inspectApprovedCrewImpactLocked(tx,s,id,command);});}
function crewImpactReceipt(row:Row){
 if(typeof row.data.payload!=='string'||typeof row.data.sha256!=='string'||createHash('sha256').update(row.data.payload).digest('hex')!==row.data.sha256)throw blocked('The exact crew shift receipt could not be verified.');
 const p=JSON.parse(row.data.payload);if(p.projectId!==row.data.projectId||p.estimateId!==row.data.estimateId||p.approvalId!==row.data.approvalId||p.actorId!==row.createdByUserId)throw blocked('The exact crew shift receipt could not be verified.');
 return {id:row.id,recordedAt:row.createdAt.toISOString(),...p};
}
export function readApprovedCrewShiftReceipt(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);await accepted(tx,s);const rows=await tx.select().from(items).where(crewImpactScope(s,id)).limit(2);if(rows.length>1)throw blocked('The approved crew shift receipt history is inconsistent.');return {receipt:rows[0]?crewImpactReceipt(rows[0]):null};});}
type CrewApplyCommand=CrewImpactSelection&{requestId:string;expectedReviewSha256:string;reason:string;confirmed:true};
export function applyApprovedCrewShift(s:Scope,id:string,c:CrewApplyCommand){return db.transaction(async tx=>{await lock(tx,s);return applyApprovedCrewShiftLocked(tx,s,id,c);});}
async function applyApprovedCrewShiftLocked(tx:Tx,s:Scope,id:string,c:CrewApplyCommand,binding?:string){
 await accepted(tx,s);
 const existing=await tx.select().from(items).where(crewImpactScope(s,id)).limit(2),inputDigest=binding?digest({command:c,binding}):digest(c);
 if(existing.length){if(existing.length!==1||existing[0].createdByUserId!==s.actorId||existing[0].data.inputDigest!==inputDigest||existing[0].data.requestId!==c.requestId)throw blocked('This written approval already has an exact crew shift receipt.');return {receipt:crewImpactReceipt(existing[0]),replayed:true};}
 const review=await inspectApprovedCrewImpactLocked(tx,s,id,c);
 if(!review.canApply||review.reviewSha256!==c.expectedReviewSha256||!c.confirmed)throw blocked('The reviewed crew slot or written source changed, or the proposed window is not eligible. Recheck the exact comparison.');
 let successor;try{successor=await applyWrittenCrewShiftLocked(tx,{...s,manager:true},review,c.requestId,c.reason);}catch(e){if(e instanceof DispatchError)throw blocked(e.message);throw e;}
 const payload=JSON.stringify({projectId:s.projectId,estimateId:s.estimateId,approvalId:id,actorId:s.actorId,requestId:c.requestId,reason:c.reason,
  reviewSha256:review.reviewSha256,original:review.appointment,originalWindow:review.original,proposedWindow:review.proposed,successorId:successor.id,successorVersion:successor.version,costChanged:false,authorityBooking:false});
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:crewImpactType,title:'Reviewed approved crew appointment shift',status:'recorded',createdByUserId:s.actorId,
  data:{...scopes(s),approvalId:id,requestId:c.requestId,inputDigest,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:crewImpactType,entityId:saved.id,action:'permit_approved_crew_shift',metadata:{projectId:s.projectId,approvalId:id,successorId:successor.id}});
 return {receipt:crewImpactReceipt(saved),replayed:false};
}
async function findChangePlan(tx:Tx,s:Scope,planId:string){
  const [plan]=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:change_order_plan'),eq(items.id,planId),
    sql`${items.data}->>'estimateId'=${s.estimateId}`)).limit(1);
  if(!plan)throw missing();
  return plan;
}
function changeComparison(s:Scope,estimate:Row,plan:Row,baselineCents:number,rows:Row[]){
  if(plan.status!=='ready_for_review')throw blocked('Choose a ready immutable proposal for this comparison.');
  if(estimate.data.projectId!==s.projectId||plan.data.estimateId!==estimate.id)throw missing();
  const acceptanceRef=field(estimate,'approvalRef'),acceptanceDate=field(estimate,'decidedOn');
  if(!acceptanceRef.trim()||!validDay(acceptanceDate))throw blocked('Review the exact acceptance record of this estimate first.');
  try{checkConstructionChangeOrderBaseline(estimate,plan);}catch(e){throw blocked(e instanceof Error?e.message:'The proposal could not be verified.');}
  const rawDays=field(plan,'scheduleDeltaDays'),delta=Number(plan.data.costDeltaCents);
  if(!/^(0|-?[1-9][0-9]{0,3})$/.test(rawDays)||Math.abs(Number(rawDays))>730)
    throw blocked('This proposal has no verified recorded planned day impact. Review the exact proposal first.');
  const proposedDays=Number(rawDays);
  const approvals=rows.filter(row=>row.itemType===approvalType);
  if(approvals.some(row=>row.data.planId===plan.id))throw blocked('This proposal already has a written approval record.');
  if(approvals.length>120)throw blocked('The comparison exceeds the supported exact approval history limit.');
  let beforeAuthorizedCents=baselineCents,beforeRecordedDays:number|null=null;
  const approved=approvals.map(row=>{
    const reference=field(row,'approvalReference'),occurredOn=field(row,'occurredOn');
    if(!reference.trim()||!validDay(occurredOn)||occurredOn<acceptanceDate||!safe(row.data.costDeltaCents)||
      !safe(row.data.scheduleDeltaDays)||Math.abs(Number(row.data.scheduleDeltaDays))>730||!safe(row.data.planVersion)||
      Number(row.data.planVersion)<1||!field(row,'planId')||row.status!=='recorded')
      throw blocked('A prior authorized change is missing verified date, amount or planned day evidence.');
    beforeAuthorizedCents=addCents(beforeAuthorizedCents,Number(row.data.costDeltaCents));
    beforeRecordedDays=(beforeRecordedDays??0)+Number(row.data.scheduleDeltaDays);
    return {id:row.id,version:row.version,planId:field(row,'planId'),planVersion:Number(row.data.planVersion),reference,occurredOn,
      costDeltaCents:Number(row.data.costDeltaCents),scheduleDeltaDays:Number(row.data.scheduleDeltaDays)};
  });
  const projectedAuthorizedCents=addCents(beforeAuthorizedCents,delta);
  if(beforeAuthorizedCents<1||projectedAuthorizedCents<1)throw blocked('The comparison requires positive before and projected authorized totals.');
  const facts={projectId:s.projectId,estimate:{id:estimate.id,version:estimate.version,title:estimate.title,baselineCents,recordedAcceptanceDate:acceptanceDate,
      recordedAcceptanceReference:acceptanceRef},
    proposal:{id:plan.id,version:plan.version,title:plan.title,scope:field(plan,'scope'),costDeltaCents:delta,scheduleDeltaDays:proposedDays},
    approvals:approved,beforeAuthorizedCents,projectedAuthorizedCents,beforeRecordedDays,projectedRecordedDays:(beforeRecordedDays??0)+proposedDays};
  const canonical=JSON.stringify(facts);
  if(Buffer.byteLength(canonical,'utf8')>98_304)throw blocked('The exact comparison is too large to seal safely.');
  return {facts,canonical,sha256:digest(facts)};
}
export async function inspectConstructionChangeComparison(s:Scope,planId:string){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const plan=await findChangePlan(tx,s,planId);
    const compared=changeComparison(s,estimate,plan,baselineCents,await ledgers(tx,s));
    return {comparison:{...compared.facts,sha256:compared.sha256}};
  });
}
export async function recordConstructionCost(s:Scope,c:Input){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const rows=await ledgers(tx,s);
    const inputDigest=digest(c);
    const prior=rows.find(row=>row.data.requestId===c.requestId);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.inputDigest!==inputDigest)throw blocked('That request was already used for a different cost record.');
      return {record:render(prior),replayed:true};
    }
    if(rows.length>=300)throw blocked('This cost ledger has reached the supported review limit.');
    const current=totals(baselineCents,rows);
    const normalizedReference=normalize(c.action==='approve_change'?c.approvalReference:c.sourceReference);
    let data:Row['data'],type:string,title:string;
    if(c.action==='approve_change'){
      const plan=await findChangePlan(tx,s,c.planId);
      if(plan.status!=='ready_for_review'||plan.version!==c.expectedPlanVersion)
        throw blocked('The change proposal changed or is not ready for review. Reopen the exact proposal.');
      if(c.occurredOn<field(estimate,'decidedOn'))throw blocked('The written change approval cannot precede the accepted estimate.');
      const compared=changeComparison(s,estimate,plan,baselineCents,rows);
      if(compared.sha256!==c.expectedComparisonSha256)
        throw blocked('The authorized figures or reviewed proposal changed. Reload the exact comparison before recording a written approval.');
      if(current.budgetCents!==compared.facts.beforeAuthorizedCents)
        throw blocked('The authorized ledger could not be reconciled to this comparison.');
      type=approvalType;title=plan.title;
      const {proposal,beforeAuthorizedCents,projectedAuthorizedCents,beforeRecordedDays,projectedRecordedDays}=compared.facts;
      data={planId:plan.id,planVersion:plan.version,scope:proposal.scope,costDeltaCents:proposal.costDeltaCents,scheduleDeltaDays:proposal.scheduleDeltaDays,
        approvedBy:c.approvedBy,approvalReference:c.approvalReference,occurredOn:c.occurredOn,beforeAuthorizedCents,
        afterAuthorizedCents:projectedAuthorizedCents,beforeRecordedDays,afterRecordedDays:projectedRecordedDays,comparisonSha256:compared.sha256,
        reviewedComparison:compared.canonical};
    }else if(c.action==='commit_cost'){
      type=commitmentType;title=c.trade;
      data={trade:c.trade,description:c.description,amountCents:c.amountCents,sourceReference:c.sourceReference,occurredOn:c.occurredOn};
    }else if(c.action==='commit_reviewed_bid'){
      const history=await tx.select().from(items).where(bidReviewRows(s)).orderBy(desc(items.createdAt),desc(items.id)).limit(20);
      const selected=history.find(r=>r.id===c.reviewId);if(!selected)throw missing();
      const review=bidReviewDto(selected),source=bidCommitmentSource(s,estimate,baselineCents,rows);
      if(source.sha256!==c.sourceSha256||review.estimateVersion!==estimate.version||
        history.find(r=>normalize(field(r,'trade'))===normalize(String(review.trade)))?.id!==selected.id)
        throw blocked('The accepted estimate, current quote comparison or cost ledger changed. Reload the review before recording the written commitment.');
      if(rows.some(r=>r.itemType===commitmentType&&r.data.bidReviewId===selected.id))throw blocked('This sealed quote comparison already has an internal commitment.');
      const bid=review.bids.find(b=>b.reference===c.quoteReference);
      if(!bid||!validDay(c.occurredOn)||c.occurredOn<field(estimate,'decidedOn')||!field(estimate,'approvalRef').trim())
        throw blocked('Select the exact received quote and a documented written commitment date on or after estimate acceptance.');
      const afterExposure=addCents(current.exposureCents,bid.amountCents),afterBudgetLeft=addCents(current.budgetCents,-afterExposure);
      const facts={reviewId:selected.id,reviewVersion:selected.version,reviewDigest:selected.data.inputDigest,quoteReference:bid.reference,
        scope:bid.scope,exclusions:bid.exclusions,amountCents:bid.amountCents,spreadCents:bid.spreadCents,sourceSha256:c.sourceSha256,
        budgetCents:current.budgetCents,exposureBeforeCents:current.exposureCents,exposureAfterCents:afterExposure,budgetLeftAfterCents:afterBudgetLeft};
      type=commitmentType;title=String(review.trade);
      data={trade:title,description:bid.scope,amountCents:bid.amountCents,sourceReference:c.sourceReference,occurredOn:c.occurredOn,
        bidReviewId:selected.id,bidQuoteReference:bid.reference,bidReason:c.reason,bidComparison:JSON.stringify(facts),bidComparisonSha256:digest(facts)};
    }else if(c.action==='release_commitment'){
      const link=rows.find(row=>row.itemType===commitmentType&&row.id===c.commitmentId);
      if(!link)throw missing();
      const basis=releaseBasis(link,rows),originalCents=Number(link.data.amountCents);
      if(link.version!==c.expectedCommitmentVersion||basis.sourceSha256!==c.sourceSha256||releases(rows).has(link.id))
        throw blocked('The commitment or actual-cost evidence changed. Reload before recording a release.');
      if(originalCents<=basis.actual||c.occurredOn<field(link,'occurredOn')||
        rows.some(r=>r.itemType===costType&&r.data.commitmentId===link.id&&field(r,'occurredOn')>c.occurredOn))
        throw blocked('Release only positive unused exposure after the current recorded costs.');
      type=releaseType;title=link.title;
      const facts={commitmentId:link.id,commitmentVersion:link.version,originalCents,actualCentsAtReview:basis.actual,
        releasedCents:originalCents-basis.actual,sourceSha256:c.sourceSha256,occurredOn:c.occurredOn,reason:c.reason,sourceReference:c.sourceReference};
      data={...facts,releaseSha256:digest(facts)};
    }else{
      const link=rows.find(row=>row.itemType===commitmentType&&row.id===c.commitmentId);
      if(!link)throw missing();
      type=costType;title=link.title;
      data={commitmentId:link.id,amountCents:c.amountCents,sourceReference:c.sourceReference,occurredOn:c.occurredOn};
    }
    if(rows.some(row=>row.itemType===type&&row.data.normalizedReference===normalizedReference))
      throw blocked('This source reference is already recorded for this estimate. Use its specific line reference.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,title,status:'recorded',createdByUserId:s.actorId,
      data:{...scopes(s),...data,requestId:c.requestId,inputDigest,normalizedReference}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:saved.id,
      action:'permit_cost_'+c.action,metadata:{projectId:s.projectId,estimateId:s.estimateId,version:saved.version}});
    return {record:render(saved),replayed:false};
  });
}

const worksheetType='construction_cost_to_complete_v1';
type WorksheetInput={requestId:string;sourceSha256:string;previousReviewId:string|null;confirmCompleteness:true;
  note:string;uncommittedCents:number;lines:{commitmentId:string;expectedVersion:number;remainingCents:number;receiptsReviewed:true}[]};
type VerifiedFact={id:string;version:number;reference:string;date:string;amountCents:number;recordedBy:string;recordedAt:string};
const validDay=(v:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T00:00:00Z');
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;};
const fact=(r:Row,reference:string,amountCents:number):VerifiedFact=>({id:r.id,version:r.version,reference,
  date:field(r,'occurredOn'),amountCents,recordedBy:r.createdByUserId,recordedAt:r.createdAt.toISOString()});
const boundedCents=(n:unknown,allowNegative=false)=>safe(n)&&Math.abs(Number(n))<=maxCents&&(allowNegative||Number(n)>0);
const addCents=(a:number,b:number)=>{const result=a+b;if(!Number.isSafeInteger(result)||Math.abs(result)>maxCents)
  throw blocked('The worksheet amount is outside the supported whole-cent range.');return result;};
function worksheetSource(s:Scope,estimate:Row,baselineCents:number,rows:Row[]){
  const asOf=new Date().toISOString().slice(0,10),decidedOn=field(estimate,'decidedOn');
  const findings:string[]=[];
  const committed=rows.filter(r=>r.itemType===commitmentType),actual=rows.filter(r=>r.itemType===costType);
  const approved=rows.filter(r=>r.itemType===approvalType);
  const issues=new Set<string>();
  if(!validDay(decidedOn)||decidedOn>asOf||!field(estimate,'approvalRef').trim())issues.add('The accepted estimate is missing its recorded date or approval reference.');
  if(!committed.length)issues.add('Record at least one dated trade commitment before reviewing a forecast.');
  if(committed.length>60)issues.add('More than 60 trade commitments require a separate reviewed worksheet.');
  const eligible=(r:Row,ref:string,minimumDate:string)=>r.status==='recorded'&&Number.isSafeInteger(r.version)&&r.version>0&&
    !!r.createdByUserId&&ref.trim().length>=2&&validDay(field(r,'occurredOn'))&&field(r,'occurredOn')<=asOf&&field(r,'occurredOn')>=minimumDate;
  if(actual.some(r=>!committed.some(c=>c.id===r.data.commitmentId)))
    issues.add('An internally recorded actual cost has no exact same-estimate trade commitment.');
  let budgetCents=baselineCents;
  const approvals:(VerifiedFact&{planId:string;planVersion:number})[]=[];
  const references=new Set<string>();
  const distinct=(tag:string,ref:string)=>{const key=tag+':'+normalize(ref);if(references.has(key))return false;references.add(key);return true;};
  for(const row of approved){
    const ref=field(row,'approvalReference');
    if(!eligible(row,ref,decidedOn)||!boundedCents(row.data.costDeltaCents,true)||!Number.isSafeInteger(row.data.planVersion)||
      Number(row.data.planVersion)<1||!field(row,'planId')||!distinct('approval',ref)){
      issues.add('A written change approval has an incomplete reference, date or amount.');continue;
    }
    budgetCents=addCents(budgetCents,Number(row.data.costDeltaCents));
    approvals.push({...fact(row,ref,Number(row.data.costDeltaCents)),planId:field(row,'planId'),planVersion:Number(row.data.planVersion)});
  }
  if(budgetCents<1)issues.add('The accepted budget plus written changes is not a positive amount.');
  const released=releases(rows);
  const commitments=committed.map(row=>{
    const ref=field(row,'sourceReference'),date=field(row,'occurredOn');
    const valid=eligible(row,ref,decidedOn)&&boundedCents(row.data.amountCents)&&distinct('commitment',ref);
    if(!valid)issues.add('A trade commitment has an incomplete reference, out-of-order date or invalid whole-cent amount.');
    const receipts:VerifiedFact[]=[];
    for(const r of actual.filter(r=>r.data.commitmentId===row.id)){
      const reference=field(r,'sourceReference');
      if(!valid||!eligible(r,reference,date)||!boundedCents(r.data.amountCents)||!distinct('actual',reference)){
        issues.add('A recorded actual cost has an incomplete reference, out-of-order date or invalid whole-cent amount.');continue;
      }
      receipts.push(fact(r,reference,Number(r.data.amountCents)));
    }
    const actualCents=receipts.reduce((a,r)=>addCents(a,r.amountCents),0),committedCents=valid?Number(row.data.amountCents):0;
    return {id:row.id,title:row.title,version:row.version,reference:ref,date,recordedBy:row.createdByUserId,recordedAt:row.createdAt.toISOString(),
      committedCents,actualCents,minimumRemainingCents:released.has(row.id)?0:Math.max(0,committedCents-actualCents),receipts,
      ...(released.has(row.id)?{release:released.get(row.id)!}:{} )};
  });
  findings.push(...issues);
  const inventory={projectId:s.projectId,estimateId:s.estimateId,estimateTitle:estimate.title,estimateVersion:estimate.version,decidedOn,
    estimateDecisionReference:field(estimate,'approvalRef'),baselineCents,budgetCents,approvals,commitments,findings};
  const state={projectId:s.projectId,estimateId:s.estimateId,estimateTitle:estimate.title,estimateVersion:estimate.version,decidedOn,
    estimateDecisionReference:field(estimate,'approvalRef'),asOf,baselineCents,budgetCents,approvals,commitments,findings};
  return {...state,inventorySha256:digest(inventory),sha256:digest(state)};
}
function worksheetSnapshot(row:Row){
  const {payload,sha256}=row.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload).digest('hex')!==sha256)
    throw blocked('A saved worksheet could not be verified.');
  const f=JSON.parse(payload);
  if(!f||f.projectId!==row.data.projectId||f.estimateId!==row.data.estimateId||f.reviewerId!==row.createdByUserId)
    throw blocked('A saved worksheet could not be verified.');
  return {id:row.id,reviewedAt:row.createdAt.toISOString(),...f};
}
async function worksheetRows(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(and(base(s),eq(items.itemType,worksheetType),
    sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(51);
  if(rows.length>50)throw blocked('This estimate exceeds the immutable worksheet history limit.');
  return rows;
}
export async function listConstructionCostToComplete(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const source=worksheetSource(s,estimate,baselineCents,await ledgers(tx,s));
    const history=(await worksheetRows(tx,s)).map(worksheetSnapshot);
    const current=!source.findings.length&&history[0]?.sourceSha256===source.sha256?history[0]:null;
    const closeHistory=(await costCloseRows(tx,s)).map(costCloseReceipt);
    const currentClose=!source.findings.length&&closeHistory[0]?.inventorySha256===source.inventorySha256&&
      closeHistory[0]?.worksheetId===history[0]?.id?closeHistory[0]:null;
    return {source,current,history,closeHistory,currentClose,status:source.findings.length?'source_incomplete':current?'reviewed':'review_required'};
  });
}
export async function reviewConstructionCostToComplete(s:Scope,input:WorksheetInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const records=await worksheetRows(tx,s),inputDigest=digest(input);
    const retry=records.find(r=>r.data.requestId===input.requestId);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputDigest!==inputDigest)throw blocked('That worksheet request already recorded different details.');
      return {review:worksheetSnapshot(retry),replayed:true};
    }
    if(records.length>=50)throw blocked('This estimate reached the immutable worksheet history limit.');
    const source=worksheetSource(s,estimate,baselineCents,await ledgers(tx,s));
    if(source.findings.length)throw blocked('Resolve missing or inconsistent cost facts before reviewing this worksheet.');
    if(source.sha256!==input.sourceSha256||(records[0]?.id??null)!==input.previousReviewId)
      throw blocked('Reload the worksheet. The exact due facts or the prior review changed.');
    const reviewMap=new Map(input.lines.map(line=>[line.commitmentId,line]));
    if(reviewMap.size!==source.commitments.length||input.lines.length!==source.commitments.length)
      throw blocked('Review each exact trade commitment and its incurred references once.');
    const lines=source.commitments.map(c=>{
      const line=reviewMap.get(c.id);
      if(!line||line.expectedVersion!==c.version||line.remainingCents<c.minimumRemainingCents||c.release&&line.remainingCents!==0)
        throw blocked('Review the exact commitment version. Remaining cost cannot be below its unconsumed commitment.');
      return {...c,remainingCents:line.remainingCents,receiptsReviewed:line.receiptsReviewed};
    });
    const actualCents=lines.reduce((total,row)=>addCents(total,row.actualCents),0);
    const remainingTradeCents=lines.reduce((total,row)=>addCents(total,row.remainingCents),0);
    const costToCompleteCents=addCents(remainingTradeCents,input.uncommittedCents);
    const projectedFinalCents=addCents(actualCents,costToCompleteCents);
    const forecast={actualCents,remainingTradeCents,uncommittedCents:input.uncommittedCents,costToCompleteCents,projectedFinalCents,
      budgetCents:source.budgetCents,varianceCents:addCents(source.budgetCents,-projectedFinalCents)};
    const prior=records[0]?worksheetSnapshot(records[0]):undefined;
    if(prior?.sourceSha256===source.sha256&&prior?.note===input.note&&JSON.stringify(prior.forecast)===JSON.stringify(forecast)&&
      prior.lines.every((previous:{id:string;remainingCents:number},i:number)=>previous.id===lines[i]?.id&&previous.remainingCents===lines[i]?.remainingCents))
      throw blocked('An identical worksheet is already sealed.');
    const item={...scopes(s),estimateVersion:source.estimateVersion,asOf:source.asOf,reviewerId:s.actorId,sourceSha256:source.sha256,
      previousReviewId:input.previousReviewId,previousSha256:records[0]?.data.sha256??null,note:input.note,forecast,lines,
      writtenApprovals:source.approvals,estimateDecisionReference:source.estimateDecisionReference,confirmedCompleteness:input.confirmCompleteness};
    const payload=JSON.stringify(item);
    if(Buffer.byteLength(payload,'utf8')>196608)throw blocked('The worksheet is too large to store a safe exact snapshot.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:worksheetType,title:'Reviewed cost-to-complete worksheet',
      status:'recorded',createdByUserId:s.actorId,data:{...scopes(s),requestId:input.requestId,inputDigest,payload,sha256:digest(item)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:worksheetType,entityId:saved.id,
      action:'permit_cost_to_complete_reviewed',metadata:{projectId:s.projectId,estimateId:s.estimateId,estimateVersion:source.estimateVersion}});
    return {review:worksheetSnapshot(saved),replayed:false};
  });
}

const costCloseType='construction_cost_close_review_v1';
type CloseInput={requestId:string;worksheetId:string;sourceSha256:string;previousCloseId:string|null;reason:string;confirmClosed:true};
async function costCloseRows(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(and(base(s),eq(items.itemType,costCloseType),
    sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(51);
  if(rows.length>50)throw blocked('This estimate exceeds the supported internal cost close history.');
  return rows;
}
function costCloseReceipt(row:Row){
  const {payload,sha256}=row.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload).digest('hex')!==sha256)
    throw blocked('The saved cost close review could not be verified.');
  const saved=JSON.parse(payload);
  if(!saved||saved.projectId!==row.data.projectId||saved.estimateId!==row.data.estimateId||saved.actorId!==row.createdByUserId)
    throw blocked('The saved cost close review could not be verified.');
  return {id:row.id,closedAt:row.createdAt.toISOString(),sha256,...saved} as {id:string;closedAt:string;sha256:string;worksheetId:string;
    inventorySha256:string;budgetCents:number;actualCents:number;varianceCents:number;estimateVersion:number;reason:string};
}
export async function closeConstructionCostReview(s:Scope,c:CloseInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const history=await costCloseRows(tx,s),inputDigest=digest(c);
    const retry=history.find(r=>r.data.requestId===c.requestId);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputDigest!==inputDigest)throw blocked('This cost close request already records different evidence.');
      return {close:costCloseReceipt(retry),replayed:true};
    }
    if(history.length>=50)throw blocked('This estimate reached its cost close history limit.');
    const source=worksheetSource(s,estimate,baselineCents,await ledgers(tx,s));
    const worksheet=(await worksheetRows(tx,s))[0],prior=history[0];
    if(!worksheet||worksheet.id!==c.worksheetId||(prior?.id??null)!==c.previousCloseId||source.sha256!==c.sourceSha256||source.findings.length)
      throw blocked('A current exact worksheet and prior cost close must match. Review current facts again.');
    const reviewed=worksheetSnapshot(worksheet);
    if(reviewed.sourceSha256!==source.sha256||reviewed.forecast?.costToCompleteCents!==0||
      reviewed.forecast?.remainingTradeCents!==0||reviewed.forecast?.uncommittedCents!==0||
      source.commitments.some(x=>x.minimumRemainingCents!==0||!x.receipts.length&&!x.release))
      throw blocked('Every trade commitment must be reconciled and remaining work must be zero before closing this cost review.');
    const actualCents=source.commitments.reduce((a,x)=>addCents(a,x.actualCents),0),budgetCents=source.budgetCents;
    const varianceCents=addCents(budgetCents,-actualCents);
    if(reviewed.forecast.actualCents!==actualCents||reviewed.forecast.budgetCents!==budgetCents||reviewed.forecast.varianceCents!==varianceCents||
      reviewed.forecast.projectedFinalCents!==actualCents)throw blocked('The reviewed worksheet totals do not match the exact source facts.');
    if(prior&&costCloseReceipt(prior).worksheetId===worksheet.id)throw blocked('This exact worksheet already has a sealed cost close review.');
    const evidence={
      ...scopes(s),actorId:s.actorId,estimateVersion:estimate.version,worksheetId:worksheet.id,worksheetVersion:worksheet.version,
      worksheetSha256:worksheet.data.sha256,sourceSha256:source.sha256,inventorySha256:source.inventorySha256,
      previousCloseId:prior?.id??null,previousCloseSha256:prior?.data.sha256??null,
      budgetCents,actualCents,varianceCents,reason:c.reason,
      commitments:source.commitments.map(x=>({id:x.id,version:x.version,receipts:x.receipts.map(r=>({id:r.id,version:r.version}))})),
      approvals:source.approvals.map(a=>({id:a.id,version:a.version})),paymentRecorded:false,invoiceVerified:false,
    };
    const payload=JSON.stringify(evidence);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:costCloseType,title:'Internal final job cost review',
      status:'recorded',createdByUserId:s.actorId,data:{...scopes(s),requestId:c.requestId,inputDigest,payload,sha256:digest(evidence)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:costCloseType,entityId:saved.id,
      action:'permit_internal_final_cost_review_recorded',metadata:{projectId:s.projectId,estimateId:s.estimateId,estimateVersion:estimate.version}});
    return {close:costCloseReceipt(saved),replayed:false};
  });
}

const bidReviewType='construction_trade_bid_review_v1';
type BidReviewInput={requestId:string;estimateVersion:number;trade:string;note:string;bids:TradeBid[]};
function bidReviewRows(s:Scope){
  return and(base(s),eq(items.itemType,bidReviewType),eq(items.status,'recorded'),
    sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`);
}
function bidReviewDto(row:Row){
  const {projectId,estimateId,estimateVersion,trade,note,bidsJson,inputDigest}=row.data;
  const facts={projectId,estimateId,estimateVersion,trade,note,bidsJson};
  if(typeof bidsJson!=='string'||digest(facts)!==inputDigest)throw blocked('The stored quote evidence cannot be verified.');
  try{
    const rows=JSON.parse(bidsJson) as ReturnType<typeof compareTradeBids>;
    if(JSON.stringify(compareTradeBids(rows))!==bidsJson)throw new Error('Quote comparison changed.');
    return {id:row.id,recordedAt:row.createdAt.toISOString(),projectId,estimateId,estimateVersion,trade,note,bids:rows};
  }catch{throw blocked('The stored quote comparison is inconsistent.');}
}
function bidCommitmentSource(s:Scope,estimate:Row,baselineCents:number,rows:Row[]){
  const current=totals(baselineCents,rows);
  const facts={projectId:s.projectId,estimateId:estimate.id,estimateVersion:estimate.version,acceptanceDate:field(estimate,'decidedOn'),
    acceptanceReference:field(estimate,'approvalRef'),baselineCents,rows:rows.map(r=>({id:r.id,version:r.version,status:r.status,data:r.data}))};
  return {sha256:digest(facts),budgetCents:current.budgetCents,exposureCents:current.exposureCents,budgetLeftCents:current.budgetLeftCents};
}
export function listConstructionBidReviews(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate,baselineCents}=await accepted(tx,s);
    const history=await tx.select().from(items).where(bidReviewRows(s)).orderBy(desc(items.createdAt),desc(items.id)).limit(21);
    const rows=await ledgers(tx,s),source=bidCommitmentSource(s,estimate,baselineCents,rows);
    return {estimateVersion:estimate.version,commitmentSource:source,reviews:history.slice(0,20).map(row=>{
      const review=bidReviewDto(row),commitment=rows.find(r=>r.itemType===commitmentType&&r.data.bidReviewId===row.id);
      return {...review,commitmentId:commitment?.id??null,canCommit:!commitment&&review.estimateVersion===estimate.version&&
        history.find(r=>normalize(field(r,'trade'))===normalize(String(review.trade)))?.id===row.id};
    }),hasEarlier:history.length>20};
  });
}
export function recordConstructionBidReview(s:Scope,input:BidReviewInput){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const {estimate}=await accepted(tx,s);
    let bids:ReturnType<typeof compareTradeBids>;
    try{bids=compareTradeBids(input.bids);}catch(e){throw blocked(e instanceof Error?e.message:'The quote evidence could not be verified.');}
    const facts={...scopes(s),estimateVersion:input.estimateVersion,trade:input.trade,note:input.note,bidsJson:JSON.stringify(bids)};
    const inputDigest=digest(facts);
    const [previous]=await tx.select().from(items).where(and(bidReviewRows(s),
      sql`${items.data}->>'requestId'=${input.requestId}`)).limit(1);
    if(previous){
      if(previous.createdByUserId!==s.actorId||previous.data.inputDigest!==inputDigest)throw blocked('This review request no longer matches the sealed evidence.');
      return {review:bidReviewDto(previous),replayed:true};
    }
    if(estimate.version!==input.estimateVersion)throw blocked('The accepted estimate changed. Reload the comparison.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:bidReviewType,title:'Internal trade bid comparison',
      status:'recorded',createdByUserId:s.actorId,data:{...facts,requestId:input.requestId,inputDigest}}).returning();
    return {review:bidReviewDto(saved),replayed:false};
  });
}

// An approved cost delta is already in the cost ledger. Applying its explicitly reviewed day offset
// moves only the native internal turnover date, never a crew appointment or authority booking.
const turnoverType='construction_change_turnover_application_v1';
const turnoverScope=(s:Scope,approvalId:string)=>and(base(s),eq(items.itemType,turnoverType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'approvalId'=${approvalId}`);
async function turnoverSource(tx:Tx,s:Scope,approvalId:string){
  const {estimate}=await accepted(tx,s);
  const [project]=await tx.select().from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  const [approval]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,approvalType),eq(items.id,approvalId))).limit(1);
  if(!project||!approval)throw missing();
  const rows=await tx.select().from(items).where(turnoverScope(s,approvalId)).limit(2);
  if(rows.length>1)throw blocked('The exact turnover application history could not be verified.');
  const receipt=rows[0];
  const target=field(project,'targetDate');if(!validDay(target))throw blocked('The native project turnover date is missing or invalid.');
  const current={projectId:project.id,title:project.title,version:project.version,targetDate:target,status:project.status};
  if(receipt){
    const result=turnoverReceipt(receipt);if(result.facts.approval.id!==approval.id||result.facts.estimate.id!==estimate.id||result.facts.project.projectId!==project.id)throw blocked('The retained turnover application could not be verified.');
    return {project,approval,current,receipt:result,review:null};
  }
  const {reviewedComparison,comparisonSha256,planId,planVersion,scheduleDeltaDays,costDeltaCents,beforeAuthorizedCents,afterAuthorizedCents}=approval.data;
  if(approval.status!=='recorded'||typeof reviewedComparison!=='string'||Buffer.byteLength(reviewedComparison)>98304||
    createHash('sha256').update(reviewedComparison).digest('hex')!==comparisonSha256||typeof planId!=='string'||!safe(planVersion)||!safe(scheduleDeltaDays)||
    Math.abs(Number(scheduleDeltaDays))>730||!safe(costDeltaCents)||!safe(beforeAuthorizedCents)||!safe(afterAuthorizedCents))throw blocked('The exact written approval could not be verified.');
  let facts:ReturnType<typeof changeComparison>['facts'];try{facts=JSON.parse(reviewedComparison);}catch{throw blocked('The exact written approval could not be verified.');}
  if(facts?.projectId!==project.id||facts.estimate?.id!==estimate.id||facts.estimate.version!==estimate.version||facts.proposal?.id!==planId||facts.proposal.version!==planVersion||
    facts.proposal.scheduleDeltaDays!==scheduleDeltaDays||facts.proposal.costDeltaCents!==costDeltaCents||facts.beforeAuthorizedCents!==beforeAuthorizedCents||facts.projectedAuthorizedCents!==afterAuthorizedCents||
    Number(beforeAuthorizedCents)+Number(costDeltaCents)!==afterAuthorizedCents)throw blocked('The approval no longer matches its retained estimate and comparison.');
  const plan=await findChangePlan(tx,s,planId);
  if(plan.status!=='ready_for_review'||plan.version!==planVersion||plan.data.scheduleDeltaDays!==String(scheduleDeltaDays)||plan.data.costDeltaCents!==String(costDeltaCents))throw blocked('The exact approved change plan is no longer current.');
  const afterDate=new Date(Date.parse(target+'T00:00:00Z')+Number(scheduleDeltaDays)*86400000).toISOString().slice(0,10);
  if(!validDay(afterDate))throw blocked('The proposed turnover date is outside the supported calendar range.');
  const review={project:current,estimate:{id:estimate.id,version:estimate.version,title:estimate.title},
    approval:{id:approval.id,version:approval.version,planId,planVersion:Number(planVersion),reference:field(approval,'approvalReference'),comparisonSha256:String(comparisonSha256),
      approvedOn:field(approval,'occurredOn'),scheduleDeltaDays:Number(scheduleDeltaDays),costDeltaCents:Number(costDeltaCents),beforeAuthorizedCents:Number(beforeAuthorizedCents),afterAuthorizedCents:Number(afterAuthorizedCents)},
    newTargetDate:afterDate,canApply:Number(scheduleDeltaDays)!==0&&['active','on_hold'].includes(project.status)};
  return {project,approval,current,receipt:null,review:{...review,sha256:digest(review)}};
}
type TurnoverFacts={project:{projectId:string;title:string;version:number;targetDate:string;status:string};estimate:{id:string;version:number;title:string};approval:{id:string;version:number;planId:string;planVersion:number;reference:string;comparisonSha256:string;approvedOn:string;scheduleDeltaDays:number;costDeltaCents:number;beforeAuthorizedCents:number;afterAuthorizedCents:number};newTargetDate:string;canApply:boolean;sha256:string};
function turnoverReceipt(row:Row){
  let facts:TurnoverFacts;try{facts=JSON.parse(String(row.data.facts));}catch{throw blocked('The exact turnover receipt could not be verified.');}
  if(!facts?.project||!facts.estimate||!facts.approval)throw blocked('The exact turnover receipt could not be verified.');
  const {sha256,...review}=facts;
  if(sha256!==digest(review)||facts.project.projectId!==row.data.projectId||facts.estimate.id!==row.data.estimateId||facts.approval.id!==row.data.approvalId||
    row.data.projectVersionAfter!==facts.project.version+1||digest({facts,reason:row.data.reason,projectVersionAfter:row.data.projectVersionAfter})!==row.data.receiptSha256)throw blocked('The exact turnover receipt could not be verified.');
  return {id:row.id,requestId:String(row.data.requestId),recordedAt:row.createdAt.toISOString(),reason:String(row.data.reason),projectVersionAfter:Number(row.data.projectVersionAfter),facts,receiptSha256:String(row.data.receiptSha256)};
}
export async function inspectApprovedTurnover(s:Scope,approvalId:string){return db.transaction(async tx=>{await lock(tx,s);const source=await turnoverSource(tx,s,approvalId);return {current:source.current,review:source.review,receipt:source.receipt};});}
type TurnoverApplyCommand={requestId:string;expectedSha256:string;reason:string;confirmApply:true};
export async function applyApprovedTurnover(s:Scope,approvalId:string,c:TurnoverApplyCommand){return db.transaction(async tx=>{await lock(tx,s);return applyApprovedTurnoverLocked(tx,s,approvalId,c);});}
async function applyApprovedTurnoverLocked(tx:Tx,s:Scope,approvalId:string,c:TurnoverApplyCommand,binding?:string){
    const source=await turnoverSource(tx,s,approvalId),key=binding?digest({command:c,binding}):digest(c);
    if(source.receipt){const [row]=await tx.select().from(items).where(turnoverScope(s,approvalId)).limit(1);
      if(row?.createdByUserId===s.actorId&&row.data.commandHash===key)return {receipt:source.receipt,replayed:true};
      throw blocked('This written change has already been applied to the internal turnover target.');}
    const facts=source.review;if(!facts?.canApply||facts.sha256!==c.expectedSha256)throw blocked('The exact project target or approval changed. Review the current date before applying.');
    const data=constructionContract.project.parse({...source.project.data,targetDate:facts.newTargetDate});
    const [updated]=await tx.update(items).set({data,version:source.project.version+1,updatedAt:new Date()}).where(and(base(s),eq(items.id,source.project.id),eq(items.itemType,'industry_v1:project'),eq(items.version,source.project.version))).returning();
    if(!updated)throw blocked('The native project changed. Review again.');
    const receiptSha256=digest({facts,reason:c.reason,projectVersionAfter:updated.version});
    const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:turnoverType,title:'Applied approved internal turnover date change',status:'recorded',createdByUserId:s.actorId,
      data:{...scopes(s),approvalId,requestId:c.requestId,commandHash:key,facts:JSON.stringify(facts),reason:c.reason,projectVersionAfter:updated.version,receiptSha256}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:turnoverType,entityId:record.id,action:'permit_approved_turnover_date_applied',metadata:{projectId:s.projectId,estimateId:s.estimateId,approvalId,beforeDate:facts.project.targetDate,afterDate:facts.newTargetDate,projectVersion:updated.version}});
    return {receipt:turnoverReceipt(record),replayed:false};
}

type ActualLine={requestId:string;commitmentId:string;amountCents:number;sourceReference:string;occurredOn:string};
type ActualGroup={sourceSha256:string;lines:ActualLine[]};
function actualGroupReview(s:Scope,estimate:Row,baselineCents:number,rows:Row[],lines:ActualLine[]){
 if(lines.length<1||lines.length>12||rows.length+lines.length>300||new Set(lines.map(l=>l.requestId)).size!==lines.length||new Set(lines.map(l=>normalize(l.sourceReference))).size!==lines.length)
  throw blocked('Choose one to twelve distinct documented cost lines within the current ledger capacity.');
 if(lines.some(l=>rows.some(r=>r.itemType===costType&&r.data.normalizedReference===normalize(l.sourceReference))))throw blocked('A source line already exists in this estimate. Do not duplicate actual costs.');
 const current=totals(baselineCents,rows),source=bidCommitmentSource(s,estimate,baselineCents,rows);
 let added=0,exposureDelta=0;const byCommitment=new Map<string,number>();
 for(const l of lines){
  if(!safe(l.amountCents)||l.amountCents<1||l.amountCents>maxCents||!validDay(l.occurredOn)||l.occurredOn>new Date().toISOString().slice(0,10)||!l.sourceReference.trim())throw blocked('Record an actual dated whole-cent cost line.');
  if(!current.commitments.some(r=>r.id===l.commitmentId))throw missing();
  added=addCents(added,l.amountCents);byCommitment.set(l.commitmentId,addCents(byCommitment.get(l.commitmentId)??0,l.amountCents));
 }
 const impacts=[];for(const [id,amount] of byCommitment){
  const c=current.commitments.find(r=>r.id===id)!;
  const prior=c.actualCents,next=addCents(prior,amount),original=Number(c.data.amountCents),active=c.release?0:original;
  exposureDelta=addCents(exposureDelta,Math.max(active,next)-Math.max(active,prior));
  impacts.push({commitmentId:id,title:c.title,originalCents:original,priorActualCents:prior,projectedActualCents:next,released:!!c.release,overCommitmentCents:Math.max(0,next-original)});
 }
 const facts={sourceSha256:source.sha256,projectId:s.projectId,estimateId:s.estimateId,estimateVersion:estimate.version,lines,
   budgetCents:current.budgetCents,priorActualCents:current.actualCents,projectedActualCents:addCents(current.actualCents,added),priorExposureCents:current.exposureCents,
   projectedExposureCents:addCents(current.exposureCents,exposureDelta),projectedBudgetLeftCents:addCents(current.budgetLeftCents,-exposureDelta),impacts};
 return {...facts,sha256:digest(facts)};
}
export async function readActualCostGroup(s:Scope){return db.transaction(async tx=>{
 await lock(tx,s);const {estimate,baselineCents}=await accepted(tx,s),rows=await ledgers(tx,s),current=totals(baselineCents,rows),source=bidCommitmentSource(s,estimate,baselineCents,rows);
 return {projectId:s.projectId,estimateId:s.estimateId,estimateVersion:estimate.version,sourceSha256:source.sha256,budgetCents:current.budgetCents,actualCents:current.actualCents,exposureCents:current.exposureCents,
  commitments:current.commitments.map(r=>({id:r.id,title:r.title,amountCents:r.data.amountCents,actualCents:r.actualCents,released:!!r.release}))};
});}
export async function reviewActualCostGroup(s:Scope,c:ActualGroup){return db.transaction(async tx=>{
 await lock(tx,s);const {estimate,baselineCents}=await accepted(tx,s),rows=await ledgers(tx,s),review=actualGroupReview(s,estimate,baselineCents,rows,c.lines);
 if(review.sourceSha256!==c.sourceSha256)throw blocked('Current accepted estimate or actual-cost ledger changed. Reload first.');
 return {review};
});}
export async function applyActualCostGroup(s:Scope,c:ActualGroup&{expectedSha256:string}){return db.transaction(async tx=>{
 await lock(tx,s);const {estimate,baselineCents}=await accepted(tx,s),rows=await ledgers(tx,s),binding=digest({reviewedActualCostGroup:c});
 const previous=c.lines.map(l=>rows.find(r=>r.data.requestId===l.requestId));
 if(previous.some(Boolean)){
  if(!previous.every(r=>r?.itemType===costType&&r.createdByUserId===s.actorId&&r.data.inputDigest===binding))throw blocked('Only the exact original reviewed actual-cost group may be recovered.');
  return {records:previous.map(r=>render(r!)),replayed:true};
 }
 const reviewed=actualGroupReview(s,estimate,baselineCents,rows,c.lines);
 if(reviewed.sourceSha256!==c.sourceSha256||reviewed.sha256!==c.expectedSha256)throw blocked('Current accepted estimate or actual-cost ledger changed. Review exact figures first.');
 const records=[];
 for(const l of c.lines){
  const link=rows.find(r=>r.id===l.commitmentId&&r.itemType===commitmentType)!;
  const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:costType,title:link.title,status:'recorded',createdByUserId:s.actorId,
   data:{...scopes(s),commitmentId:link.id,amountCents:l.amountCents,sourceReference:l.sourceReference,occurredOn:l.occurredOn,requestId:l.requestId,inputDigest:binding,normalizedReference:normalize(l.sourceReference)}}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:costType,entityId:saved.id,action:'permit_cost_record_actual',metadata:{projectId:s.projectId,estimateId:s.estimateId,version:saved.version}});
  records.push(render(saved));
 }
 return {records,replayed:false};
});}

// Explicitly approved internal combined target/crew date revision. Existing written cost delta is never re-applied.
const combinedScheduleType='construction_approved_combined_schedule_v1';
const combinedRows=(s:Scope,id:string)=>and(base(s),eq(items.itemType,combinedScheduleType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'approvalId'=${id}`);
async function combinedScheduleReview(tx:Tx,s:Scope,id:string,c:CrewImpactSelection){
 const turnover=await turnoverSource(tx,s,id),crew=await inspectApprovedCrewImpactLocked(tx,s,id,c);
 if(!turnover.review||turnover.receipt||crew.appliedReceipt)throw blocked('This approval already has an applied target or crew change. Use the existing individual history.');
 if(turnover.review.approval.version!==c.approvalVersion||turnover.review.approval.scheduleDeltaDays!==crew.approval.deltaDays)throw blocked('Written day offsets no longer match.');
 const [held]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.itemType,'construction_resource_slot_v1'),eq(items.status,'held'),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${c.appointmentId}`)).limit(1);
 const withinTarget=crew.proposed.endsAt.slice(0,10)<=turnover.review.newTargetDate;
 const facts={turnover:turnover.review,crew,resourceHold:!!held,withinTarget,canApply:turnover.review.canApply&&crew.canApply&&!held&&withinTarget};
 return {...facts,sha256:digest(facts)};
}
export async function reviewCombinedApprovedSchedule(s:Scope,id:string,c:CrewImpactSelection){return db.transaction(async tx=>{await lock(tx,s);return combinedScheduleReview(tx,s,id,c);});}
function combinedScheduleReceipt(row:Row,s:Scope,id:string,binding?:string){const payload=row.data.payload;
 if(row.createdByUserId!==s.actorId||row.data.approvalId!==id||(binding&&row.data.binding!==binding)||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==row.data.sha256)throw missing();let r;try{r=JSON.parse(payload);}catch{throw missing();}if(r.projectId!==s.projectId||r.estimateId!==s.estimateId||r.approvalId!==id||r.binding!==row.data.binding||r.costChanged!==false||r.authorityBooking!==false)throw missing();return {...r,id:row.id};}
export async function readCombinedApprovedSchedule(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);await accepted(tx,s);const rows=await tx.select().from(items).where(combinedRows(s,id)).limit(2);if(rows.length!==1)throw missing();return {receipt:combinedScheduleReceipt(rows[0],s,id)};});}
type CombinedScheduleCommand=CrewImpactSelection&{requestId:string;crewRequestId:string;targetRequestId:string;expectedSha256:string;reason:string;confirmedBoth:true};
export async function applyCombinedApprovedSchedule(s:Scope,id:string,c:CombinedScheduleCommand){return db.transaction(async tx=>{
 await lock(tx,s);await accepted(tx,s);const binding=digest(c),prior=await tx.select().from(items).where(combinedRows(s,id)).limit(2);
 if(prior.length){if(prior.length!==1)throw missing();return {receipt:combinedScheduleReceipt(prior[0],s,id,binding),replayed:true};}
 if(new Set([c.requestId,c.crewRequestId,c.targetRequestId]).size!==3||!c.confirmedBoth)throw blocked('Confirm both exact native changes with distinct request identities.');
 const review=await combinedScheduleReview(tx,s,id,{approvalVersion:c.approvalVersion,appointmentId:c.appointmentId,appointmentVersion:c.appointmentVersion});if(!review.canApply||review.sha256!==c.expectedSha256)throw blocked('Written approval, project target, appointment or availability changed. No changes applied.');
 const crew=await applyApprovedCrewShiftLocked(tx,s,id,{approvalVersion:c.approvalVersion,appointmentId:c.appointmentId,appointmentVersion:c.appointmentVersion,requestId:c.crewRequestId,expectedReviewSha256:review.crew.reviewSha256,reason:c.reason,confirmed:true},binding);
 const target=await applyApprovedTurnoverLocked(tx,s,id,{requestId:c.targetRequestId,expectedSha256:review.turnover.sha256,reason:c.reason,confirmApply:true},binding);
 if(crew.replayed||target.replayed)throw blocked('A prior native receipt cannot be reused by another combined change.');
 const receipt={...scopes(s),approvalId:id,requestId:c.requestId,binding,expectedSha256:c.expectedSha256,reason:c.reason,crew:crew.receipt,target:target.receipt,costChanged:false,authorityBooking:false},payload=JSON.stringify(receipt);
 const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:combinedScheduleType,title:'Reviewed combined internal project target and crew window',status:'recorded',createdByUserId:s.actorId,data:{...scopes(s),approvalId:id,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();return {receipt:{...receipt,id:row.id},replayed:false};
});}

// Private physical receiving tracker for an existing documented trade commitment.
// No prices, order issuance, inventory posting, invoices, or vendor communications.
const receivingType='construction_trade_receiving_v1';
type ReceivingLine={label:string;unit:string;expected:number};
type ReceivingCommand={requestId:string;previousId:string|null;sourceSha256:string}&(
 {action:'plan';expectedOn:string;location:string;lines:ReceivingLine[];confirmedInternalPlan:true}|
 {action:'revise_date';expectedOn:string;reason:string}|
 {action:'receive';receivedOn:string;reference:string;lines:{index:number;accepted:number;rejected:number;note:string}[];confirmedPhysicalReceipt:true}|
 {action:'correct_receipt';receiptId:string;countedOn:string;reference:string;reason:string;lines:{index:number;accepted:number;rejected:number;note:string}[];confirmedPhysicalRecount:true}|
 {action:'withdraw';reason:string});
type ReceivingFact={projectId:string;estimateId:string;commitmentId:string;actorId:string;command:ReceivingCommand};
const receiveRows=(s:Scope,id:string)=>and(base(s),eq(items.itemType,receivingType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'commitmentId'=${id}`);
async function receivingManager(tx:Tx,s:Scope){
 const m=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);if(m.rows.length!==1)throw missing();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(m.rows[0].role)))throw missing();
}
const receivingDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function boundedText(v:unknown,min:number,max:number):v is string{return typeof v==='string'&&v.trim().length>=min&&v.length<=max;}
function receivingState(chain:{id:string;at:string;fact:ReceivingFact}[]){
 let plan:Extract<ReceivingCommand,{action:'plan'}>|undefined,expectedOn='',withdrawn=false,lines:(ReceivingLine&{accepted:number;rejected:number})[]=[];const refs=new Set<string>();
 for(const [position,e] of chain.entries()){const c=e.fact.command;if(withdrawn||!c||!(/^[a-f0-9]{64}$/.test(c.sourceSha256)))throw blocked('The receiving history is inconsistent.');
  if(c.action==='plan'){
   if(plan||c.confirmedInternalPlan!==true||!receivingDate(c.expectedOn)||!boundedText(c.location,2,200)||!Array.isArray(c.lines)||!c.lines.length||c.lines.length>12||c.lines.some(l=>!boundedText(l.label,2,140)||!boundedText(l.unit,1,40)||!Number.isSafeInteger(l.expected)||l.expected<1||l.expected>100000)||new Set(c.lines.map(l=>normalize(l.label)+'|'+normalize(l.unit))).size!==c.lines.length)throw blocked('Invalid receiving plan.');
   plan=c;expectedOn=c.expectedOn;lines=c.lines.map(l=>({...l,accepted:0,rejected:0}));
  }else if(c.action==='correct_receipt'){
   const original=chain[position-1],prior=original?.fact.command,key=normalize(c.reference);
   if(!plan||!original||prior?.action!=='receive'||original.id!==c.receiptId||original.fact.actorId===e.fact.actorId||c.confirmedPhysicalRecount!==true||!receivingDate(c.countedOn)||c.countedOn<prior.receivedOn||c.countedOn>e.at.slice(0,10)||!boundedText(c.reference,3,160)||refs.has(key)||!boundedText(c.reason,6,300)||!Array.isArray(c.lines)||c.lines.length!==prior.lines.length||new Set(c.lines.map(l=>l.index)).size!==c.lines.length)throw blocked('A distinct manager must record the actual recount of the exact latest shipment.');
   let changed=false;
   for(const l of c.lines){const old=prior.lines.find(x=>x.index===l.index),target=lines[l.index];if(!Number.isInteger(l.index)||!old||!target||!Number.isSafeInteger(l.accepted)||!Number.isSafeInteger(l.rejected)||l.accepted<0||l.rejected<0||l.accepted+l.rejected>target.expected-(target.accepted-old.accepted)||!boundedText(l.note,l.rejected?6:0,300))throw blocked('Recount each exact shipment line within its remaining planned quantity.');
    target.accepted+=l.accepted-old.accepted;target.rejected+=l.rejected-old.rejected;changed ||= l.accepted!==old.accepted||l.rejected!==old.rejected;
   }
   if(!changed)throw blocked('No physical quantity difference was recorded.');refs.add(key);
  }else if(!plan||lines.every(l=>l.accepted===l.expected))throw blocked('Receiving work is already complete.');
  else if(c.action==='revise_date'){if(!receivingDate(c.expectedOn)||c.expectedOn===expectedOn||!boundedText(c.reason,6,300))throw blocked('Invalid expected date revision.');expectedOn=c.expectedOn;}
  else if(c.action==='receive'){
   const key=normalize(c.reference);if(c.confirmedPhysicalReceipt!==true||!receivingDate(c.receivedOn)||c.receivedOn>e.at.slice(0,10)||!boundedText(c.reference,3,160)||refs.has(key)||!Array.isArray(c.lines)||!c.lines.length||c.lines.length>12||new Set(c.lines.map(l=>l.index)).size!==c.lines.length)throw blocked('Invalid physical receiving evidence.');refs.add(key);
   for(const l of c.lines){const target=lines[l.index];if(!Number.isInteger(l.index)||!target||!Number.isSafeInteger(l.accepted)||!Number.isSafeInteger(l.rejected)||l.accepted<0||l.rejected<0||l.accepted+l.rejected<=0||l.accepted+l.rejected>target.expected-target.accepted||!boundedText(l.note,l.rejected?6:0,300))throw blocked('Each shipment line must fit the actual remaining planned quantity; record an actual rejection reason.');target.accepted+=l.accepted;target.rejected+=l.rejected;}
  }else if(c.action==='withdraw'){if(!boundedText(c.reason,6,300))throw blocked('Invalid internal preparation withdrawal.');withdrawn=true;}
  else throw blocked('The receiving history is inconsistent.');
 }
 return {plan,expectedOn,withdrawn,lines,complete:!!plan&&lines.every(l=>l.accepted===l.expected)};
}
async function receivingContext(tx:Tx,s:Scope,id:string){
 await receivingManager(tx,s);const {estimate}=await accepted(tx,s),rows=await ledgers(tx,s),commitment=rows.find(r=>r.itemType===commitmentType&&r.id===id);if(!commitment||commitment.status!=='recorded')throw missing();
 const releases=rows.filter(r=>r.itemType===releaseType&&r.data.commitmentId===id);if(releases.length>1)throw blocked('The current commitment release is inconsistent.');
 const released=!!releases.length,sourceSha256=digest({projectId:s.projectId,estimateId:s.estimateId,estimateVersion:estimate.version,commitmentId:id,commitmentVersion:commitment.version,description:commitment.data.description,reference:commitment.data.sourceReference,recordedOn:commitment.data.occurredOn,releaseId:releases[0]?.id??null});
 const records=await tx.select().from(items).where(receiveRows(s,id)).limit(81);if(records.length>80)throw blocked('The receiving history limit has been reached.');
 const all=records.map(r=>{const p=r.data.payload;if(typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==r.data.sha256||r.version!==1)throw blocked('The saved receiving history is invalid.');let fact:ReceivingFact;try{fact=JSON.parse(p);}catch{throw blocked('The saved receiving history is invalid.');}
  if(fact?.projectId!==s.projectId||fact.estimateId!==s.estimateId||fact.commitmentId!==id||fact.actorId!==r.createdByUserId||fact.command?.action!==r.status||fact.command.requestId!==r.data.requestId||!fact.command.requestId)throw blocked('The saved receiving history is invalid.');return {id:r.id,at:r.createdAt.toISOString(),fact};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(r=>r.fact.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('The saved receiving sequence is invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.fact.command.requestId)).size!==chain.length)throw blocked('Receiving request duplicated.');
 const state=receivingState(chain),active=!!state.plan&&!state.withdrawn&&!state.complete;
 return {chain,state,sourceSha256,released,commitmentTitle:commitment.title,recordedOn:field(commitment,'occurredOn'),canPlan:!state.plan&&!released,canReceive:active,canRevise:active&&!released,canWithdraw:active,canCorrect:!!state.plan&&!state.withdrawn&&chain.at(-1)?.fact.command.action==='receive'&&chain.at(-1)?.fact.actorId!==s.actorId};
}
function receivingView(s:Scope,id:string,b:Awaited<ReturnType<typeof receivingContext>>){const {state}=b;return {projectId:s.projectId,estimateId:s.estimateId,commitmentId:id,sourceSha256:b.sourceSha256,commitmentTitle:b.commitmentTitle,recordedOn:b.recordedOn,released:b.released,canPlan:b.canPlan,canReceive:b.canReceive,canRevise:b.canRevise,canWithdraw:b.canWithdraw,canCorrect:b.canCorrect,expectedOn:state.expectedOn,location:state.plan?.location??'',complete:state.complete,withdrawn:state.withdrawn,lines:state.lines,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.fact.actorId===s.actorId,command:{...e.fact.command,requestId:e.fact.actorId===s.actorId?e.fact.command.requestId:null}}))};}
export function readTradeReceiving(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return receivingView(s,id,await receivingContext(tx,s,id));});}
export function writeTradeReceiving(s:Scope,id:string,c:ReceivingCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await receivingContext(tx,s,id),prior=b.chain.find(e=>e.fact.command.requestId===c.requestId);
 if(prior){if(prior.fact.actorId!==s.actorId||digest(prior.fact.command)!==digest(c))throw blocked('Original receiving request differs.');return receivingView(s,id,b);}
 if(c.previousId!==(b.chain.at(-1)?.id??null)||c.sourceSha256!==b.sourceSha256||b.chain.length>=80||!(c.action==='plan'?b.canPlan:c.action==='receive'?b.canReceive:c.action==='revise_date'?b.canRevise:c.action==='correct_receipt'?b.canCorrect:b.canWithdraw))throw blocked('The exact current receiving work changed. Reload before continuing.');
 if(c.action==='plan'&&c.expectedOn<new Date().toISOString().slice(0,10)||c.action==='revise_date'&&c.expectedOn<new Date().toISOString().slice(0,10))throw blocked('Expected internal receiving date must be today or later.');
 if(c.action==='receive'&&c.receivedOn<b.recordedOn)throw blocked('The actual receiving date precedes this documented commitment.');
 const fact:ReceivingFact={...scopes(s),commitmentId:id,actorId:s.actorId,command:c};receivingState([...b.chain,{id:'preview',at:new Date().toISOString(),fact}]);
 const payload=JSON.stringify(fact),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:receivingType,title:'Internal physical receiving work',status:c.action,createdByUserId:s.actorId,data:{...scopes(s),commitmentId:id,requestId:c.requestId,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:receivingType,entityId:saved.id,action:'permit_trade_receiving_'+c.action,metadata:{projectId:s.projectId,commitmentId:id}});
 return receivingView(s,id,await receivingContext(tx,s,id));
});}

// One explicit written approval may move the internal project target and a
// wholly untouched downstream native dependency chain, all-or-none. Its
// monetary delta was already recorded and is never applied a second time.
const approvedMilestoneType='construction_approved_milestone_group_v1';
const approvedMilestoneRows=(s:Scope,id:string)=>and(base(s),eq(items.itemType,approvedMilestoneType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'approvalId'=${id}`);
type ApprovedMilestoneChoice={approvalVersion:number;milestoneId:string;milestoneVersion:number};
type ApprovedMilestoneCommand=ApprovedMilestoneChoice&{requestId:string;targetRequestId:string;moveRequestId:string;expectedSha256:string;reason:string;confirmedBoth:true};
async function approvedMilestoneSource(tx:Tx,s:Scope,id:string,version:number){
 await receivingManager(tx,s);const turnover=await turnoverSource(tx,s,id),[crew]=await tx.select({id:items.id}).from(items).where(crewImpactScope(s,id)).limit(1),[group]=await tx.select({id:items.id}).from(items).where(approvedMilestoneRows(s,id)).limit(1);
 if(!turnover.review||turnover.receipt||crew||group||turnover.review.approval.version!==version||!turnover.review.canApply)throw blocked('The written approval or either native schedule effect is no longer unused and current.');
 const deltaDays=turnover.review.approval.scheduleDeltaDays;if(!Number.isInteger(deltaDays)||!deltaDays||Math.abs(deltaDays)>90)throw blocked('This dependency movement supports a nonzero written offset up to 90 days.');return {turnover:turnover.review,deltaDays};
}
export function listApprovedMilestoneCandidates(s:Scope,id:string,version:number){return db.transaction(async tx=>{await lock(tx,s);const b=await approvedMilestoneSource(tx,s,id,version);
 try{return {projectId:s.projectId,estimateId:s.estimateId,approvalId:id,approvalVersion:version,deltaDays:b.deltaDays,candidates:await plannedDependencyRootsLocked(tx,{...s,manager:true})};}catch(e){if(e instanceof DispatchError)throw blocked(e.message);throw e;}
});}
async function approvedMilestoneReview(tx:Tx,s:Scope,id:string,c:ApprovedMilestoneChoice){const b=await approvedMilestoneSource(tx,s,id,c.approvalVersion);let move;
 try{move=await inspectScheduleMove(tx,{...s,manager:true},{milestoneId:c.milestoneId,deltaDays:b.deltaDays});}catch(e){if(e instanceof DispatchError)throw blocked(e.message);throw e;}
 if(move.moves[0]?.id!==c.milestoneId||move.moves[0]?.version!==c.milestoneVersion)throw blocked('The exact chosen root milestone changed.');
 const withinTarget=move.moves.every(r=>r.nextDue&&r.nextDue<=b.turnover.newTargetDate);
 const facts={projectId:s.projectId,estimateId:s.estimateId,approvalId:id,turnover:b.turnover,move,withinTarget,canApply:withinTarget&&!move.blockers.length};
 return {...facts,sha256:digest(facts)};
}
export function previewApprovedMilestoneGroup(s:Scope,id:string,c:ApprovedMilestoneChoice){return db.transaction(async tx=>{await lock(tx,s);return approvedMilestoneReview(tx,s,id,c);});}
function approvedMilestoneReceipt(row:Row,s:Scope,id:string,binding?:string){const p=row.data.payload;if(typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==row.data.sha256||row.createdByUserId!==s.actorId||binding&&row.data.binding!==binding)throw missing();let r;try{r=JSON.parse(p);}catch{throw missing();}
 if(r?.projectId!==s.projectId||r.estimateId!==s.estimateId||r.approvalId!==id||r.binding!==row.data.binding||r.costChanged!==false||r.authorityBooking!==false||!r.move?.id||!r.target?.id)throw missing();return {id:row.id,...r};}
export function readApprovedMilestoneGroup(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);await receivingManager(tx,s);await accepted(tx,s);const rows=await tx.select().from(items).where(approvedMilestoneRows(s,id)).limit(2);if(rows.length!==1)throw missing();return {receipt:approvedMilestoneReceipt(rows[0],s,id)};});}
export function applyApprovedMilestoneGroup(s:Scope,id:string,c:ApprovedMilestoneCommand){return db.transaction(async tx=>{await lock(tx,s);await receivingManager(tx,s);await accepted(tx,s);const binding=digest(c),prior=await tx.select().from(items).where(approvedMilestoneRows(s,id)).limit(2);
 if(prior.length){if(prior.length!==1)throw missing();return {receipt:approvedMilestoneReceipt(prior[0],s,id,binding),replayed:true};}
 if(!c.confirmedBoth||new Set([c.requestId,c.targetRequestId,c.moveRequestId]).size!==3)throw blocked('Confirm both actual native changes with distinct request identity.');
 const review=await approvedMilestoneReview(tx,s,id,c);if(!review.canApply||review.sha256!==c.expectedSha256)throw blocked('The exact written approval or dependency group changed; no dates were moved.');
 let move;try{move=await applyCrewScheduleMoveLocked(tx,{...s,manager:true},{requestId:c.moveRequestId,milestoneId:c.milestoneId,deltaDays:review.move.deltaDays,expectedSha256:review.move.sha256,reason:c.reason,confirmMove:true},binding);}catch(e){if(e instanceof DispatchError)throw blocked(e.message);throw e;}
 const target=await applyApprovedTurnoverLocked(tx,s,id,{requestId:c.targetRequestId,expectedSha256:review.turnover.sha256,reason:c.reason,confirmApply:true},binding);
 if(move.replayed||target.replayed)throw blocked('A prior native schedule receipt cannot be reused.');
 const r={...scopes(s),approvalId:id,requestId:c.requestId,moveRequestId:c.moveRequestId,targetRequestId:c.targetRequestId,binding,expectedSha256:c.expectedSha256,reason:c.reason,move:move.receipt,target:target.receipt,costChanged:false,authorityBooking:false},payload=JSON.stringify(r);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:approvedMilestoneType,title:'Reviewed written target and planned dependency group movement',status:'recorded',createdByUserId:s.actorId,data:{...scopes(s),approvalId:id,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:approvedMilestoneType,entityId:saved.id,action:'permit_approved_milestone_group_applied',metadata:{projectId:s.projectId,approvalId:id,moved:review.move.moves.length}});return {receipt:{...r,id:saved.id},replayed:false};
});}

const receivingFollowupType='construction_receiving_discrepancy_task_v1';
const receivingFollowupId=z.string().uuid(),receivingFollowupSha=z.string().regex(/^[a-f0-9]{64}$/),receivingFollowupDay=z.string().refine(receivingDate);
export const receivingDiscrepancyCommand=z.object({requestId:receivingFollowupId,receiptId:receivingFollowupId,expectedSha256:receivingFollowupSha,title:z.string().trim().min(2).max(150),crew:z.string().trim().min(2).max(120),workArea:z.string().trim().min(2).max(180),start:receivingFollowupDay,due:receivingFollowupDay,instructions:z.string().trim().min(6).max(400),confirmedInternalWork:z.literal(true)}).strict();
type ReceivingDiscrepancy=z.infer<typeof receivingDiscrepancyCommand>;
const discrepancyScope=(s:Scope,id:string)=>and(base(s),eq(items.itemType,receivingFollowupType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,sql`${items.data}->>'commitmentId'=${id}`);
const followupFact=z.object({projectId:receivingFollowupId,estimateId:receivingFollowupId,commitmentId:receivingFollowupId,actorId:receivingFollowupId,shipmentId:receivingFollowupId,receiptId:receivingFollowupId,milestoneId:receivingFollowupId,command:receivingDiscrepancyCommand,sourceSha256:receivingFollowupSha}).strict();
async function discrepancyHistory(tx:Tx,s:Scope,id:string){
 const cap=80,rows=await tx.select().from(items).where(discrepancyScope(s,id)).limit(cap+1);if(rows.length>cap)throw blocked('Physical receiving follow-up history exceeds capacity.');
 const found=[];for(const r of rows){let f;try{f=followupFact.parse(JSON.parse(String(r.data.payload)));}catch{throw blocked('Stored receiving discrepancy task invalid.');}if(r.version!==1||r.status!=='recorded'||digest(f)!==r.data.sha256||f.actorId!==r.createdByUserId||f.projectId!==s.projectId||f.estimateId!==s.estimateId||f.commitmentId!==id||f.command.requestId!==r.data.requestId||f.shipmentId!==r.data.shipmentId||f.receiptId!==f.command.receiptId||f.sourceSha256!==f.command.expectedSha256)throw blocked('Stored receiving discrepancy task invalid.');
 const [m]=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:crew_milestone'),eq(items.id,f.milestoneId),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);if(!m)throw blocked('Linked internal receiving task unavailable.');found.push({id:r.id,f,milestone:{id:m.id,title:m.title,status:m.status,version:m.version,start:String(m.data.start),due:String(m.data.due)}});}
 if(new Set(found.map(r=>r.f.shipmentId)).size!==found.length||new Set(found.map(r=>r.f.command.requestId)).size!==found.length)throw blocked('Duplicate receiving follow-up history.');return found;
}
async function discrepancyContext(tx:Tx,s:Scope,id:string){
 const b=await receivingContext(tx,s,id),history=await discrepancyHistory(tx,s,id),tail=b.chain.at(-1),c=tail?.fact.command;
 const [project]=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!project)throw missing();
 const shipmentId=c?.action==='receive'?tail?.id:c?.action==='correct_receipt'?c.receiptId:null;
 const lines=c?.action==='receive'||c?.action==='correct_receipt'?c.lines.filter(l=>l.rejected>0&&b.state.lines[l.index]&&b.state.lines[l.index].accepted<b.state.lines[l.index].expected).map(l=>({index:l.index,label:b.state.lines[l.index].label,unit:b.state.lines[l.index].unit,rejected:l.rejected,outstanding:b.state.lines[l.index].expected-b.state.lines[l.index].accepted,note:l.note})):[];
 const current=tail&&shipmentId&&lines.length?{shipmentId,receiptId:tail.id,reference:(c?.action==='receive'||c?.action==='correct_receipt')?c.reference:'',lines,projectVersion:project.version,targetDate:String(project.data.targetDate)}:null;
 const basis=current?{...current,sourceSha256:b.sourceSha256,chainTail:tail?.id,projectStatus:project.status}:null;
 return {b,history,current,expectedSha256:basis?digest(basis):null,canCreate:!!current&&project.status==='active'&&!b.released&&!b.state.withdrawn&&!b.state.complete&&!history.some(e=>e.f.shipmentId===shipmentId)};
}
function discrepancyView(s:Scope,id:string,b:Awaited<ReturnType<typeof discrepancyContext>>){return {...scopes(s),commitmentId:id,current:b.current,expectedSha256:b.expectedSha256,canCreate:b.canCreate,history:b.history.map(e=>({id:e.id,shipmentId:e.f.shipmentId,receiptId:e.f.receiptId,own:e.f.actorId===s.actorId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null},milestone:e.milestone}))};}
export function readReceivingDiscrepancy(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return discrepancyView(s,id,await discrepancyContext(tx,s,id));});}
export function createReceivingDiscrepancy(s:Scope,id:string,c:ReceivingDiscrepancy){return db.transaction(async tx=>{
 await lock(tx,s);const b=await discrepancyContext(tx,s,id),prior=b.history.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(prior.f.actorId!==s.actorId||digest(prior.f.command)!==digest(c))throw blocked('Original receiving follow-up request changed.');return {receipt:discrepancyView(s,id,b).history.find(e=>e.id===prior.id),replayed:true};}
 if(!b.canCreate||!b.current||b.current.receiptId!==c.receiptId||b.expectedSha256!==c.expectedSha256||c.start<new Date().toISOString().slice(0,10)||c.due<c.start||c.due>b.current.targetDate)throw blocked('Review the exact current actual receiving discrepancy and active project target.');
 const contract=constructionContract.crew_milestone;let data:ReturnType<typeof contract.parse>;try{data=contract.parse({projectId:s.projectId,crew:c.crew,workArea:c.workArea,start:c.start,due:c.due,blocker:'',completed:'',completionNote:'',proofRef:''});contract.validateState({status:'scheduled',data},undefined);}catch{throw blocked('Check the actual internal receiving work.');}
 const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:crew_milestone',status:'scheduled',title:c.title,createdByUserId:s.actorId,data}).returning();
 const f={...scopes(s),commitmentId:id,actorId:s.actorId,shipmentId:b.current.shipmentId,receiptId:b.current.receiptId,milestoneId:made.id,command:c,sourceSha256:c.expectedSha256},[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:receivingFollowupType,title:'Internal corrective work for actual receiving discrepancy',status:'recorded',createdByUserId:s.actorId,data:{...scopes(s),commitmentId:id,shipmentId:b.current.shipmentId,requestId:c.requestId,payload:JSON.stringify(f),sha256:digest(f)}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'scheduled'}});
 return {receipt:discrepancyView(s,id,await discrepancyContext(tx,s,id)).history.find(e=>e.id===saved.id),replayed:false};
});}
