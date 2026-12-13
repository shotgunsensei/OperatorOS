import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {checkConstructionChangeOrderBaseline} from './construction-change-order.js';

const slug='permit-warranty';
const approvalType='construction_cost_change_approval_v1';
const commitmentType='construction_trade_commitment_v1';
const costType='construction_actual_cost_v1';
const maxCents=999_999_999;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;estimateId:string;actorId:string};
type Approval={action:'approve_change';planId:string;expectedPlanVersion:number;approvedBy:string;approvalReference:string;occurredOn:string};
type Commit={action:'commit_cost';trade:string;description:string;amountCents:number;sourceReference:string;occurredOn:string};
type Incurred={action:'record_actual';commitmentId:string;amountCents:number;sourceReference:string;occurredOn:string};
type Input=(Approval|Commit|Incurred)&{requestId:string};
export class ConstructionCostError extends Error{
  constructor(readonly status:404|409,message:string){super(message);}
}
const missing=()=>new ConstructionCostError(404,'Project, estimate, or cost record not found.');
const blocked=(message:string)=>new ConstructionCostError(409,message);
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const scopes=(s:Scope)=>({projectId:s.projectId,estimateId:s.estimateId});
const privateRows=(s:Scope)=>and(base(s),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'estimateId'=${s.estimateId}`,
  sql`${items.itemType} in (${approvalType},${commitmentType},${costType})`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const safe=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value);
const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const digest=(input:unknown)=>createHash('sha256').update(JSON.stringify(input),'utf8').digest('hex');
const field=(r:Row,k:string)=>String(r.data[k]??'');
function render(r:Row){
  const {requestId:_,inputDigest:__,normalizedReference:___,...data}=r.data;
  return {id:r.id,title:r.title,kind:r.itemType===approvalType?'change_approval':r.itemType===commitmentType?'trade_commitment':'actual_cost',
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
  const committedCents=committed.reduce((sum,r)=>sum+Number(r.data.amountCents),0);
  const actualCents=actual.reduce((sum,r)=>sum+Number(r.data.amountCents),0);
  const exposureCents=committed.reduce((sum,r)=>sum+Math.max(Number(r.data.amountCents),actualFor.get(r.id)??0),0);
  return {baselineCents,changeCents,budgetCents,committedCents,actualCents,exposureCents,budgetLeftCents:budgetCents-exposureCents,
    approvals:approved.map(render),actual:actual.map(render),commitments:committed.map(r=>({...render(r),actualCents:actualFor.get(r.id)??0}))};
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
      const [plan]=await tx.select().from(items).where(and(base(s),eq(items.itemType,'industry_v1:change_order_plan'),eq(items.id,c.planId),
        sql`${items.data}->>'estimateId'=${s.estimateId}`)).limit(1);
      if(!plan)throw missing();
      if(plan.status!=='ready_for_review'||plan.version!==c.expectedPlanVersion)
        throw blocked('The change proposal changed or is not ready for review. Reopen the exact proposal.');
      if(c.occurredOn<field(estimate,'decidedOn'))throw blocked('The written change approval cannot precede the accepted estimate.');
      if(rows.some(row=>row.itemType===approvalType&&row.data.planId===plan.id))throw blocked('This change proposal already has an approval record.');
      try{checkConstructionChangeOrderBaseline(estimate,plan);}catch(e){throw blocked(e instanceof Error?e.message:'The proposal could not be verified.');}
      const delta=Number(plan.data.costDeltaCents),days=Number(plan.data.scheduleDeltaDays);
      if(!Number.isSafeInteger(days)||Math.abs(days)>730||current.budgetCents+delta<1||current.budgetCents+delta>maxCents)
        throw blocked('The cumulative approved budget or schedule impact is outside the supported range.');
      type=approvalType;title=plan.title;
      data={planId:plan.id,planVersion:plan.version,scope:field(plan,'scope'),costDeltaCents:delta,scheduleDeltaDays:days,
        approvedBy:c.approvedBy,approvalReference:c.approvalReference,occurredOn:c.occurredOn};
    }else if(c.action==='commit_cost'){
      type=commitmentType;title=c.trade;
      data={trade:c.trade,description:c.description,amountCents:c.amountCents,sourceReference:c.sourceReference,occurredOn:c.occurredOn};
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
