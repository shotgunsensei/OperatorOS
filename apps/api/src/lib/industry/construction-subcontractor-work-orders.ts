import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';

const slug='permit-warranty';
const workOrder='construction_subcontractor_work_order_v1';
const acknowledgement='construction_work_order_acknowledgement_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Binding={id:string;name:string;title:string;assigneeId:string;crew:string;workArea:string;endsAt:string};
export type Issue={requestId:string;dispatchId:string;title:string;trade:string;workRole:string;scope:string;due:string};
type Replace={id:string;expectedVersion:number;reason:string};
export type Decision={requestId:string;expectedVersion:number;decision:'acknowledged'|'clarification_requested';note:string};
export class WorkOrderError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new WorkOrderError(404,'Work order or current job assignment not found.');
const blocked=(msg:string)=>new WorkOrderError(409,msg);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const editionBinding=(title:string,data:Row['data'])=>digest({title,...Object.fromEntries(['projectId','dispatchId','assigneeId','assigneeName','trade','workRole','scope','due','crew','workArea','edition','previousId','chainId'].map(key=>[key,data[key]]))});
const active=(status:string)=>['issued','acknowledged','clarification_requested'].includes(status);
const scoped=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const orders=(s:Scope)=>and(scoped(s),eq(items.itemType,workOrder),sql`${items.data}->>'projectId'=${s.projectId}`);
const receipts=(s:Scope)=>and(scoped(s),eq(items.itemType,acknowledgement),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);

async function job(tx:Tx,s:Scope){
  const [row]=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!row)throw missing();
}
async function eligible(tx:Tx,s:Scope,id?:string,assignee?:string) {
  const now=new Date().toISOString();
  const result=await tx.execute<Binding>(sql`
    SELECT DISTINCT dispatch.id, worker.name, dispatch.title,worker.id AS "assigneeId",
      dispatch.data->>'crew' AS crew,dispatch.data->>'workArea' AS "workArea",dispatch.data->>'endsAt' AS "endsAt"
    FROM module_workflow_items dispatch
    JOIN module_workflow_items milestone ON milestone.id::text=dispatch.data->>'milestoneId'
      AND milestone.tenant_id=dispatch.tenant_id AND milestone.module_slug=dispatch.module_slug AND milestone.deleted_at IS NULL
      AND milestone.item_type='industry_v1:crew_milestone' AND milestone.data->>'projectId'=${s.projectId}
      AND milestone.status IN ('scheduled','in_progress','blocked')
    JOIN users worker ON worker.id::text=dispatch.data->>'assigneeId' AND worker.status='active' AND worker.deleted_at IS NULL
    JOIN tenant_users roster ON roster.tenant_id=dispatch.tenant_id AND roster.user_id=worker.id AND roster.role<>'viewer'
    WHERE dispatch.tenant_id=${s.tenantId} AND dispatch.module_slug=${slug} AND dispatch.item_type='construction_crew_dispatch_v1'
      AND dispatch.deleted_at IS NULL AND dispatch.status IN ('scheduled','acknowledged')
      AND dispatch.data->>'projectId'=${s.projectId} AND dispatch.data->>'endsAt'>=${now}
      ${id?sql`AND dispatch.id=${id}`:sql``}
      ${assignee?sql`AND worker.id=${assignee}`:sql``}
    ORDER BY worker.name,dispatch.title,dispatch.id LIMIT 101`);
  if(result.rows.length>100)throw blocked('This job exceeds the eligible dispatch list limit.');
  return result.rows;
}
function view(r:Row,s:Scope,eligibleIds:Set<string>){
  if(r.data.editionSha256!==editionBinding(r.title,r.data))throw blocked('This work-order edition could not be verified.');
  const {requestId:_,inputDigest:__,...data}=r.data;
  return {id:r.id,title:r.title,status:r.status,version:r.version,data,
    canRespond:r.status==='issued'&&r.data.assigneeId===s.actorId&&eligibleIds.has(String(r.data.dispatchId)),
    canReplace:s.manager&&active(r.status)};
}
async function rowFor(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(orders(s),eq(items.id,id))).limit(1);
  if(!row)throw missing();
  return row;
}
async function audit(tx:Tx,s:Scope,r:Row,stage:string) {
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:workOrder,entityId:r.id,
    action:'permit_subcontractor_work_order_'+stage,metadata:{projectId:s.projectId,version:r.version}});
}
export async function listSubcontractorOrders(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    if(s.manager)await job(tx,s);
    const bindings=await eligible(tx,s,undefined,s.manager?undefined:s.actorId);
    const ids=new Set(bindings.filter(row=>row.assigneeId===s.actorId).map(row=>row.id));
    const records=await tx.select().from(items).where(and(orders(s),s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`))
      .orderBy(sql`${items.createdAt} DESC`,items.id).limit(101);
    if(records.length>100)throw blocked('This job exceeds the work-order review limit.');
    return {orders:records.filter(r=>s.manager||ids.has(String(r.data.dispatchId))).map(r=>view(r,s,ids)),
      eligible:s.manager?bindings:[]};
  });
}
export async function issueSubcontractorOrder(s:Scope,c:Issue,replacing?:Replace){
  if(!s.manager)throw new WorkOrderError(403,'A manager issues private internal work orders.');
  const inputDigest=digest({input:c,replacing:replacing??null});
  // Confirm the exact same-job active appointment before the separate access check; check the binding again under the module lock.
  const found=await db.transaction(async tx=>{await job(tx,s);return (await eligible(tx,s,c.dispatchId))[0];});
  if(!found)throw missing();
  const module=await resolveTenantModuleAccess(found.assigneeId,s.tenantId,slug);
  if(!module.hasAccess||!['user','manager'].includes(module.accessLevel))throw missing();
  return db.transaction(async tx=>{
    await lock(tx,s);
    await job(tx,s);
    const [retry]=await tx.select().from(items).where(and(orders(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputDigest!==inputDigest)throw blocked('That work-order request was already used.');
      return {workOrder:view(retry,s,new Set([found.id])),replayed:true};
    }
    const [assigned]=await eligible(tx,s,c.dispatchId,found.assigneeId);
    if(!assigned)throw missing();
    const previous=replacing?await rowFor(tx,s,replacing.id):undefined;
    if(previous&&replacing&&(previous.version!==replacing.expectedVersion||!active(previous.status)))
      throw blocked('The prior work order changed. Reopen its current edition before replacing it.');
    const count=await tx.execute<{n:number}>(sql`SELECT COUNT(*)::integer AS n FROM module_workflow_items WHERE ${orders(s)}`);
    if((count.rows[0]?.n??0)>=100)throw blocked('This job has reached one hundred issued work-order editions.');
    const edition=previous?Number(previous.data.edition)+1:1;
    if(!Number.isSafeInteger(edition)||edition<1||edition>25)throw blocked('This work-order chain has reached its edition limit.');
    const {title,requestId,...directions}=c;
    if(previous&&previous.data.editionSha256!==editionBinding(previous.title,previous.data))throw blocked('The previous work-order edition could not be verified.');
    const editionData={projectId:s.projectId,...directions,assigneeId:assigned.assigneeId,assigneeName:assigned.name,
      crew:assigned.crew,workArea:assigned.workArea,edition,previousId:previous?.id??null,chainId:previous?.data.chainId??c.requestId,
      issuedBy:s.actorId,issuedAt:new Date().toISOString(),requestId,inputDigest};
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:workOrder,title,status:'issued',
      createdByUserId:s.actorId,data:{...editionData,editionSha256:editionBinding(title,editionData)}}).returning();
    if(replacing&&previous){
      const [older]=await tx.update(items).set({status:'superseded',version:previous.version+1,updatedAt:new Date(),data:{...previous.data,
        successorId:saved.id,supersededBy:s.actorId,supersededAt:new Date().toISOString(),supersededReason:replacing.reason}})
        .where(and(orders(s),eq(items.id,previous.id),eq(items.version,previous.version))).returning();
      if(!older)throw blocked('The prior work order changed. Reopen its current edition.');
      await audit(tx,s,older,'superseded');
    }
    await audit(tx,s,saved,'issued');
    return {workOrder:view(saved,s,new Set([assigned.id])),replayed:false};
  });
}
export async function acknowledgeSubcontractorOrder(s:Scope,id:string,c:Decision){
  if(c.decision==='clarification_requested'&&!c.note)throw blocked('Explain what needs clarification.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const row=await rowFor(tx,s,id);
    const [assignment]=await eligible(tx,s,String(row.data.dispatchId),s.actorId);
    if(!assignment||row.data.assigneeId!==s.actorId)throw missing();
    if(row.data.editionSha256!==editionBinding(row.title,row.data))throw blocked('The exact work-order edition could not be verified.');
    const inputDigest=digest(c);
    const [prior]=await tx.select().from(items).where(and(receipts(s),sql`${items.data}->>'workOrderId'=${id}`,
      sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.inputDigest!==inputDigest)throw blocked('That acknowledgment request was already used.');
      return {workOrder:view(row,s,new Set([assignment.id])),replayed:true};
    }
    if(row.version!==c.expectedVersion||row.status!=='issued')throw blocked('This exact edition changed or already has a recorded response.');
    const receivedAt=new Date().toISOString();
    const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:acknowledgement,
      title:'Immutable work-order response',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,workOrderId:id,
        edition:row.data.edition,editionSha256:row.data.editionSha256,orderVersion:row.version,dispatchId:assignment.id,decision:c.decision,note:c.note,
        respondedBy:s.actorId,receivedAt,requestId:c.requestId,inputDigest}}).returning();
    const [saved]=await tx.update(items).set({status:c.decision,version:row.version+1,updatedAt:new Date(),data:{...row.data,
      receiptId:receipt.id,respondedBy:s.actorId,responseNote:c.note,respondedAt:receivedAt,response:c.decision}})
      .where(and(orders(s),eq(items.id,id),eq(items.version,row.version))).returning();
    if(!saved)throw blocked('This edition changed. Reload before responding.');
    await audit(tx,s,saved,c.decision);
    return {workOrder:view(saved,s,new Set([assignment.id])),replayed:false};
  });
}
