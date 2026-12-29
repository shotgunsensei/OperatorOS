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
export type Issue={requestId:string;dispatchId:string;title:string;trade:string;workRole:string;scope:string;due:string;templateId?:string;templateSha256?:string};
export type ClarificationReply={requestId:string;expectedVersion:number;expectedReceiptId:string;expectedEditionSha256:string;answer:string};
type Replace={id:string;expectedVersion:number;reason:string;clarification?:Omit<ClarificationReply,'requestId'|'expectedVersion'>};
export type Decision={requestId:string;expectedVersion:number;decision:'acknowledged'|'clarification_requested'|'unable_to_accept';note:string};
export class WorkOrderError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new WorkOrderError(404,'Work order or current job assignment not found.');
const blocked=(msg:string)=>new WorkOrderError(409,msg);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
const editionKeys=['projectId','dispatchId','assigneeId','assigneeName','trade','workRole','scope','due','crew','workArea','edition','previousId','chainId'];
const templateType='construction_work_order_template_v1';
const templateKeys=['templateId','templateSha256'];
const replyKeys=['clarificationReceiptId','clarificationPriorEditionSha256','clarificationAnswer','clarificationAnsweredBy'];
const editionBinding=(title:string,data:Row['data'])=>digest({title,...Object.fromEntries(
  [...editionKeys,...(data.clarificationReceiptId?replyKeys:[]),...(data.templateId?templateKeys:[])].map(key=>[key,data[key]]))});
const active=(status:string)=>['issued','acknowledged','clarification_requested','unable_to_accept'].includes(status);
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
    canReplace:s.manager&&active(r.status)&&(r.status!=='unable_to_accept'||r.data.assigneeId!==s.actorId),
    canWithdraw:s.manager&&r.data.assigneeId!==s.actorId&&active(r.status)&&!r.data.successorId,
    canResolveClarification:s.manager&&r.status==='clarification_requested'&&r.data.assigneeId!==s.actorId&&eligibleIds.has(String(r.data.dispatchId))};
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
    const ids=new Set(bindings.map(row=>row.id));
    const records=await tx.select().from(items).where(and(orders(s),s.manager?undefined:and(sql`${items.data}->>'assigneeId'=${s.actorId}`,sql`${items.status}<>'withdrawn'`)))
      .orderBy(sql`${items.createdAt} DESC`,items.id).limit(101);
    if(records.length>100)throw blocked('This job exceeds the work-order review limit.');
    return {orders:records.filter(r=>s.manager||ids.has(String(r.data.dispatchId))).map(r=>view(r,s,ids)),
      eligible:s.manager?bindings:[]};
  });
}
export async function answerSubcontractorClarification(s:Scope,id:string,c:ClarificationReply){
  if(!s.manager)throw new WorkOrderError(403,'A manager answers a private work-order clarification.');
  const prior=await db.transaction(async tx=>{await job(tx,s);return rowFor(tx,s,id);});
  const d=prior.data;
  return issueSubcontractorOrder(s,{requestId:c.requestId,dispatchId:String(d.dispatchId),title:prior.title,
    trade:String(d.trade),workRole:String(d.workRole),scope:String(d.scope),due:String(d.due)},{
    id,expectedVersion:c.expectedVersion,reason:'Manager answered the exact worker clarification; acknowledgment is required again.',
    clarification:{expectedReceiptId:c.expectedReceiptId,expectedEditionSha256:c.expectedEditionSha256,answer:c.answer},
  });
}
async function checkClarification(tx:Tx,s:Scope,prior:Row,assigned:Binding,answer:NonNullable<Replace['clarification']>){
  if(prior.status!=='clarification_requested'||prior.data.receiptId!==answer.expectedReceiptId||
    prior.data.editionSha256!==answer.expectedEditionSha256||prior.data.dispatchId!==assigned.id||
    prior.data.assigneeId!==assigned.assigneeId||prior.data.assigneeId===s.actorId)
    throw blocked('Only the exact unresolved question from the current assigned worker can be answered; another manager must respond.');
  const [receipt]=await tx.select().from(items).where(and(receipts(s),eq(items.id,answer.expectedReceiptId),eq(items.status,'recorded'),
    sql`${items.data}->>'workOrderId'=${prior.id}`)).limit(1);
  if(!receipt||receipt.data.decision!=='clarification_requested'||receipt.data.dispatchId!==assigned.id||
    receipt.createdByUserId!==assigned.assigneeId||receipt.data.respondedBy!==assigned.assigneeId||
    receipt.data.editionSha256!==prior.data.editionSha256||receipt.data.edition!==prior.data.edition||receipt.data.orderVersion!==prior.version-1||
    receipt.data.note!==prior.data.responseNote)
    throw blocked('The prior worker clarification could not be verified.');
  return {clarificationReceiptId:receipt.id,clarificationPriorEditionSha256:answer.expectedEditionSha256,
    clarificationAnswer:answer.answer,clarificationAnsweredBy:s.actorId};
}

type TemplateCommand={requestId:string;title:string;trade:string;workRole:string;scope:string;confirmedReusable:true};
function templateFacts(r:Row){const data={title:r.title,trade:r.data.trade,workRole:r.data.workRole,scope:r.data.scope};if(r.version!==1||r.status!=='active'||r.data.sha256!==digest(data)||r.data.actorId!==r.createdByUserId)throw blocked('The exact reusable direction template could not be verified.');return {id:r.id,...data,sha256:r.data.sha256,ownRequestId:r.data.requestId,actorId:r.createdByUserId};}
export function listWorkOrderTemplates(s:Scope){return db.transaction(async tx=>{await lock(tx,s);await templateManager(tx,s);await job(tx,s);const rows=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,templateType),eq(items.status,'active'))).orderBy(items.title,items.id).limit(101);if(rows.length>100)throw blocked('The reusable template library limit was reached.');return {templates:rows.map(r=>{const {ownRequestId,actorId,...result}=templateFacts(r);return {...result,ownRequestId:actorId===s.actorId?ownRequestId:null};})};});}
async function templateManager(tx:Tx,s:Scope){
 if(!s.manager)throw missing();const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(q.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw missing();
}
export function saveWorkOrderTemplate(s:Scope,c:TemplateCommand){return db.transaction(async tx=>{await lock(tx,s);await templateManager(tx,s);await job(tx,s);const rows=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,templateType),eq(items.status,'active'))).limit(101);if(rows.length>100)throw blocked('The reusable template library limit was reached.');
 const prior=rows.find(r=>r.data.requestId===c.requestId);const {requestId,confirmedReusable:_,...data}=c,sha256=digest(data);if(prior){if(prior.createdByUserId!==s.actorId||prior.data.sha256!==sha256)throw blocked('The original reusable direction request differs.');return {template:templateFacts(prior),replayed:true};}
 if(rows.length>=100||rows.some(r=>r.title.trim().toLowerCase()===c.title.trim().toLowerCase()))throw blocked('Choose a distinct reusable template name, with at most 100 active templates.');
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:templateType,status:'active',title:c.title,createdByUserId:s.actorId,data:{trade:c.trade,workRole:c.workRole,scope:c.scope,actorId:s.actorId,requestId,sha256}}).returning();await audit(tx,s,saved,'template_saved');return {template:templateFacts(saved),replayed:false};
});}
async function checkIssueTemplate(tx:Tx,s:Scope,c:Issue,replacing?:Replace){
 if(!c.templateId&&!c.templateSha256)return;
 if(!c.templateId||!c.templateSha256||replacing)throw blocked('Template directions can issue a new independent order only.');
 await templateManager(tx,s);const [r]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,templateType),eq(items.id,c.templateId),eq(items.status,'active'))).limit(1);if(!r)throw missing();const exact=templateFacts(r);
 if(exact.sha256!==c.templateSha256||exact.title!==c.title||exact.trade!==c.trade||exact.workRole!==c.workRole||exact.scope!==c.scope)throw blocked('The exact reusable template changed. Review the current directions before issuing.');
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
    await checkIssueTemplate(tx,s,c,replacing);
    const [assigned]=await eligible(tx,s,c.dispatchId,found.assigneeId);
    if(!assigned)throw missing();
    const previous=replacing?await rowFor(tx,s,replacing.id):undefined;
    if(previous&&replacing&&(previous.version!==replacing.expectedVersion||!active(previous.status)))
      throw blocked('The prior work order changed. Reopen its current edition before replacing it.');
    const count=await tx.execute<{n:number}>(sql`SELECT COUNT(*)::integer AS n FROM module_workflow_items WHERE ${orders(s)}`);
    if((count.rows[0]?.n??0)>=100)throw blocked('This job has reached one hundred issued work-order editions.');
    const edition=previous?Number(previous.data.edition)+1:1;
    if(!Number.isSafeInteger(edition)||edition<1||edition>25)throw blocked('This work-order chain has reached its edition limit.');
    const {title,requestId,templateId,templateSha256,...directions}=c;
    if(previous&&previous.data.editionSha256!==editionBinding(previous.title,previous.data))throw blocked('The previous work-order edition could not be verified.');
    if(previous?.status==='unable_to_accept'){
      // Only a different manager may hand returned directions to a distinct
      // verified active worker. The original receipt and appointment stay intact.
      if(previous.data.assigneeId===s.actorId)throw new WorkOrderError(403,'A different manager must review returned work directions.');
      if(assigned.assigneeId===previous.data.assigneeId)
        throw blocked('Choose a different current assigned worker to reissue returned directions.');
      if(replacing?.clarification||typeof previous.data.receiptId!=='string')
        throw blocked('The exact returned response could not be verified.');
      const [returned]=await tx.select().from(items).where(and(receipts(s),eq(items.id,previous.data.receiptId),eq(items.status,'recorded'),
        sql`${items.data}->>'workOrderId'=${previous.id}`)).limit(1);
      if(!returned||returned.createdByUserId!==previous.data.assigneeId||returned.data.respondedBy!==previous.data.assigneeId||
        returned.data.orderVersion!==previous.version-1||returned.data.edition!==previous.data.edition||
        returned.data.editionSha256!==previous.data.editionSha256||returned.data.dispatchId!==previous.data.dispatchId||
        returned.data.decision!=='unable_to_accept'||previous.data.response!=='unable_to_accept'||
        typeof previous.data.responseNote!=='string'||!previous.data.responseNote.trim()||
        returned.data.note!==previous.data.responseNote||returned.data.receivedAt!==previous.data.respondedAt)
        throw blocked('The exact returned response could not be verified.');
    }
    const clarified=previous&&replacing?.clarification?await checkClarification(tx,s,previous,assigned,replacing.clarification):null;
    const editionData={projectId:s.projectId,...directions,...(templateId&&templateSha256?{templateId,templateSha256}:{}),...(clarified??{}),assigneeId:assigned.assigneeId,assigneeName:assigned.name,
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
    await audit(tx,s,saved,clarified?'clarification_answered':'issued');
    return {workOrder:view(saved,s,new Set([assigned.id])),replayed:false};
  });
}
export async function acknowledgeSubcontractorOrder(s:Scope,id:string,c:Decision){
 return db.transaction(async tx=>{await lock(tx,s);return acknowledgeOrderLocked(tx,s,id,c);});
}
async function acknowledgeOrderLocked(tx:Tx,s:Scope,id:string,c:Decision){
  if(c.decision==='clarification_requested'&&!c.note)throw blocked('Explain what needs clarification.');
  if(c.decision==='unable_to_accept'&&!c.note)throw blocked('Explain why you are unable to accept these directions.');
    const row=await rowFor(tx,s,id);
    if(row.status==='withdrawn')throw missing();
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
}

export async function listMySubcontractorWork(tenantId:string,actorId:string){
 const root={tenantId,actorId,projectId:'',manager:false};
 return db.transaction(async tx=>{
  await lock(tx,root);
  const rows=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
   SELECT o.id,p.id AS "projectId",p.title AS "projectTitle" FROM module_workflow_items o
   JOIN module_workflow_items p ON p.id::text=o.data->>'projectId' AND p.tenant_id=o.tenant_id AND p.module_slug=o.module_slug
     AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   WHERE o.tenant_id=${tenantId} AND o.module_slug=${slug} AND o.item_type=${workOrder} AND o.deleted_at IS NULL
     AND o.status IN ('issued','acknowledged','clarification_requested','unable_to_accept') AND o.data->>'assigneeId'=${actorId}
   ORDER BY (o.status='issued') DESC,o.data->>'due',o.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const r of rows.rows.slice(0,100)){
   const s={...root,projectId:r.projectId};
   try{
    const row=await rowFor(tx,s,r.id);
    const [assignment]=await eligible(tx,s,String(row.data.dispatchId),actorId);
    if(!assignment||row.data.assigneeId!==actorId||!active(row.status)){unverified++;continue;}
    const exact=view(row,s,new Set([assignment.id]));
    work.push({id:row.id,projectId:s.projectId,projectTitle:r.projectTitle,title:row.title,status:row.status,version:row.version,canRespond:exact.canRespond,
     edition:row.data.edition,editionSha256:row.data.editionSha256,trade:row.data.trade,workRole:row.data.workRole,workArea:row.data.workArea,
     scope:row.data.scope,due:row.data.due,clarificationAnswer:row.data.clarificationAnswer??null,responseNote:row.data.responseNote??null});
   }catch(e){if(!(e instanceof WorkOrderError))throw e;unverified++;}
  }
  return {work,truncated:rows.rows.length>100,unverified};
 });
}
const workerResponseBatch='construction_work_order_worker_response_batch_v1';
type WorkResponseBatch={requestId:string;items:{projectId:string;id:string;editionSha256:string;command:Decision}[]};
export async function respondToWorkOrderBatch(tenantId:string,actorId:string,input:WorkResponseBatch){
 const root={tenantId,actorId,projectId:'',manager:false};
 if(input.items.length<1||input.items.length>10||new Set(input.items.map(x=>x.id)).size!==input.items.length||
  new Set(input.items.map(x=>x.command.requestId)).size!==input.items.length)throw blocked('Choose one to ten distinct current issued directions.');
 const access=await resolveTenantModuleAccess(actorId,tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await lock(tx,root);const inputSha256=digest(input);
  const prior=await tx.select().from(items).where(and(scoped(root),eq(items.itemType,workerResponseBatch),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  // Recover only while all original directions remain in the actual worker's current authorized scope.
  for(const r of input.items){
   const s={...root,projectId:r.projectId},row=await rowFor(tx,s,r.id);
   const [assignment]=await eligible(tx,s,String(row.data.dispatchId),actorId);
   if(!assignment||row.data.assigneeId!==actorId||!active(row.status)||row.data.editionSha256!==r.editionSha256||row.data.editionSha256!==editionBinding(row.title,row.data))throw missing();
  }
  if(prior.length){
   const r=prior[0],payload=r.data.payload;
   if(prior.length!==1||r.createdByUserId!==actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256)throw blocked('The exact original response batch could not be verified.');
   const receipt=JSON.parse(payload);
   if(receipt.requestId!==input.requestId||receipt.inputSha256!==inputSha256||!Array.isArray(receipt.items)||receipt.items.length!==input.items.length)throw blocked('The exact original response batch could not be verified.');
   return {receipt:{...receipt,id:r.id},replayed:true};
  }
  const saved=[];
  for(const r of input.items){
   const s={...root,projectId:r.projectId};
   const result=await acknowledgeOrderLocked(tx,s,r.id,r.command),w=result.workOrder;
   if(result.replayed||w.status!==r.command.decision||w.version!==r.command.expectedVersion+1||w.data.editionSha256!==r.editionSha256||
    w.data.respondedBy!==actorId||w.data.responseNote!==r.command.note||typeof w.data.receiptId!=='string')throw blocked('One original direction changed or already has a recorded response.');
   saved.push({projectId:r.projectId,id:r.id,editionSha256:r.editionSha256,requestId:r.command.requestId,version:w.version,status:w.status,note:r.command.note,responseReceiptId:w.data.receiptId});
  }
  const receipt={requestId:input.requestId,inputSha256,items:saved},payload=JSON.stringify(receipt);
  const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:workerResponseBatch,title:'Internal worker response batch',status:'recorded',createdByUserId:actorId,
   data:{requestId:input.requestId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  if(!row)throw blocked('The exact worker response batch receipt was not recorded.');
  return {receipt:{...receipt,id:row.id},replayed:false};
 });
}

const withdrawalType='construction_work_order_withdrawal_v1';
export const workOrderWithdrawalReasons=['scope_incorrect','superseded_direction','work_not_required','unsafe_instruction'] as const;
type Withdrawal={requestId:string;expectedVersion:number;expectedEditionSha256:string;expectedReceiptId:string|null;
  reasonCode:typeof workOrderWithdrawalReasons[number]};
const withdrawals=(s:Scope)=>and(scoped(s),eq(items.itemType,withdrawalType),sql`${items.data}->>'projectId'=${s.projectId}`);
function withdrawalView(s:Scope,saved:Row,order:Row){
  const {payload,sha256}=saved.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload,'utf8').digest('hex')!==sha256)
    throw blocked('The recorded withdrawal could not be verified.');
  let fact;
  try{fact=JSON.parse(payload);}catch{throw blocked('The recorded withdrawal could not be verified.');}
  if(!fact||saved.status!=='recorded'||fact.projectId!==s.projectId||fact.orderId!==order.id||fact.actorId!==saved.createdByUserId||
    fact.actorId===order.data.assigneeId||fact.dispatchId!==order.data.dispatchId||fact.editionSha256!==order.data.editionSha256||
    fact.priorReceiptId!==(order.data.receiptId??null)||!active(String(fact.priorStatus))||order.status!=='withdrawn'||
    order.data.withdrawalReceiptId!==saved.id||order.version!==fact.expectedVersion+1||
    !workOrderWithdrawalReasons.includes(fact.reasonCode))throw blocked('The recorded withdrawal could not be verified.');
  return {id:saved.id,orderId:order.id,fromVersion:fact.expectedVersion,reasonCode:fact.reasonCode,recordedAt:saved.createdAt.toISOString()};
}
export async function withdrawSubcontractorOrder(s:Scope,id:string,c:Withdrawal){
  if(!s.manager)throw new WorkOrderError(403,'A manager withdraws internal work directions.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const [parent]=await tx.select({status:items.status}).from(items)
      .where(and(scoped(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
    const now=await rowFor(tx,s,id);
    if(!parent)throw missing();
    if(now.data.assigneeId===s.actorId)throw new WorkOrderError(403,'A different manager must withdraw this direction.');
    if(now.data.editionSha256!==editionBinding(now.title,now.data))throw blocked('The current work-order edition could not be verified.');
    const inputSha256=digest(c);
    const [retry]=await tx.select().from(items).where(and(withdrawals(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(retry){
      if(retry.createdByUserId!==s.actorId||retry.data.inputSha256!==inputSha256||retry.data.orderId!==id)
        throw blocked('This withdrawal request was already recorded with different details.');
      return {receipt:withdrawalView(s,retry,now),replayed:true};
    }
    if(parent.status!=='active'||!active(now.status)||now.data.successorId||now.data.withdrawalReceiptId||
      now.version!==c.expectedVersion||now.data.editionSha256!==c.expectedEditionSha256||
      (now.data.receiptId??null)!==c.expectedReceiptId)
      throw blocked('The exact current work direction or response changed. Review it again before withdrawing.');
    if(c.expectedReceiptId){
      const [responded]=await tx.select().from(items).where(and(receipts(s),eq(items.id,c.expectedReceiptId),eq(items.status,'recorded'),
        sql`${items.data}->>'workOrderId'=${id}`)).limit(1);
      if(!responded||responded.createdByUserId!==now.data.assigneeId||responded.data.respondedBy!==now.data.assigneeId||
        responded.data.orderVersion!==now.version-1||responded.data.edition!==now.data.edition||
        responded.data.editionSha256!==now.data.editionSha256||responded.data.dispatchId!==now.data.dispatchId||
        responded.data.decision!==now.status||responded.data.decision!==now.data.response||
        responded.data.note!==now.data.responseNote||responded.data.receivedAt!==now.data.respondedAt)
        throw blocked('The exact worker response could not be verified.');
    }else if(now.status!=='issued'||now.data.response!=null)throw blocked('The current response could not be verified.');
    const count=await tx.execute<{n:number}>(sql`SELECT COUNT(*)::integer AS n FROM module_workflow_items WHERE ${withdrawals(s)}`);
    if((count.rows[0]?.n??0)>=100)throw blocked('This job reached its withdrawal history limit.');
    const fact={projectId:s.projectId,orderId:id,dispatchId:now.data.dispatchId,expectedVersion:now.version,
      editionSha256:now.data.editionSha256,priorReceiptId:c.expectedReceiptId,priorStatus:now.status,actorId:s.actorId,reasonCode:c.reasonCode};
    const payload=JSON.stringify(fact);
    const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:withdrawalType,title:'Private internal work-order withdrawal',
      status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,orderId:id,requestId:c.requestId,inputSha256,payload,sha256:digest(fact)}}).returning();
    if(!receipt)throw blocked('The withdrawal receipt could not be verified.');
    const [next]=await tx.update(items).set({status:'withdrawn',version:now.version+1,updatedAt:new Date(),
      data:{...now.data,withdrawalReceiptId:receipt.id,withdrawnBy:s.actorId,withdrawnAt:receipt.createdAt.toISOString(),withdrawalReason:c.reasonCode}})
      .where(and(orders(s),eq(items.id,id),eq(items.version,now.version),eq(items.status,now.status))).returning();
    if(!next)throw blocked('The direction changed while withdrawing it.');
    await audit(tx,s,next,'withdrawn');
    return {receipt:withdrawalView(s,receipt,next),replayed:false};
  });
}

const workCompletion='construction_work_order_scope_completion_v1';
type CompletionBasis={orderId:string;orderVersion:number;editionSha256:string;ackReceiptId:string;dispatchId:string;dispatchVersion:number;milestoneId:string;milestoneVersion:number;assigneeId:string;startsAt:string;endsAt:string};
type CompletionCommand={requestId:string;expectedBasisSha256:string;previousReceiptId:string|null}&({action:'report';workOn:string;reference:string;summary:string}|{action:'verify'|'return';note:string});
type CompletionFact={projectId:string;actorId:string;requestId:string;commandSha256:string;basis:CompletionBasis;basisSha256:string;previousReceiptId:string|null;action:'report'|'verify'|'return';workOn?:string;reference?:string;summary?:string;note?:string};
const completionScope=(s:Scope,id:string)=>and(scoped(s),eq(items.itemType,workCompletion),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'orderId'=${id}`);
function completionView(row:Row){
 const {payload,sha256}=row.data;if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload).digest('hex')!==sha256)throw blocked('The retained scope completion receipt could not be verified.');
 const f=JSON.parse(payload) as CompletionFact;
 if(f.projectId!==row.data.projectId||f.basis?.orderId!==row.data.orderId||f.actorId!==row.createdByUserId||f.action!==row.status||digest(f.basis)!==f.basisSha256||
  !['report','verify','return'].includes(f.action)||(f.action==='report'?f.actorId!==f.basis.assigneeId: f.actorId===f.basis.assigneeId))throw blocked('The retained scope completion receipt could not be verified.');
 return {id:row.id,recordedAt:row.createdAt.toISOString(),...f};
}
async function completionHistory(tx:Tx,s:Scope,id:string){
 const rows=await tx.select().from(items).where(completionScope(s,id)).orderBy(items.createdAt,items.id).limit(31);
 if(rows.length>30)throw blocked('The scope completion history limit was reached.');
 const all=rows.map(completionView),ordered:typeof all=[];
 while(ordered.length<all.length){
  const next=all.filter(r=>r.previousReceiptId===(ordered.at(-1)?.id??null));
  if(next.length!==1||ordered.some(r=>r.id===next[0].id))throw blocked('The retained completion sequence could not be verified.');ordered.push(next[0]);
 }
 return ordered;
}
async function completionBasis(tx:Tx,s:Scope,row:Row):Promise<CompletionBasis|null>{
 if(row.status!=='acknowledged'||row.data.response!=='acknowledged'||row.data.editionSha256!==editionBinding(row.title,row.data)||typeof row.data.receiptId!=='string'||typeof row.data.assigneeId!=='string')return null;
 const [ack]=await tx.select().from(items).where(and(receipts(s),eq(items.id,row.data.receiptId),eq(items.status,'recorded'),sql`${items.data}->>'workOrderId'=${row.id}`)).limit(1);
 if(!ack||ack.createdByUserId!==row.data.assigneeId||ack.data.respondedBy!==row.data.assigneeId||ack.data.orderVersion!==row.version-1||ack.data.editionSha256!==row.data.editionSha256||ack.data.dispatchId!==row.data.dispatchId||ack.data.decision!=='acknowledged')return null;
 const [dispatch]=await tx.select().from(items).where(and(scoped(s),eq(items.itemType,'construction_crew_dispatch_v1'),eq(items.status,'acknowledged'),sql`${items.id}::text=${String(row.data.dispatchId)}`,sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
 if(!dispatch||dispatch.data.assigneeId!==row.data.assigneeId||typeof dispatch.data.milestoneId!=='string'||typeof dispatch.data.startsAt!=='string'||typeof dispatch.data.endsAt!=='string'||!Number.isFinite(Date.parse(dispatch.data.startsAt))||!Number.isFinite(Date.parse(dispatch.data.endsAt)))return null;
 const [milestone]=await tx.select().from(items).where(and(scoped(s),eq(items.id,dispatch.data.milestoneId),eq(items.itemType,'industry_v1:crew_milestone'),eq(items.status,'in_progress'),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
 if(!milestone)return null;
 const access=await resolveTenantModuleAccess(row.data.assigneeId,s.tenantId,slug);
 const membership=(await tx.execute<{present:number}>(sql`SELECT 1 AS present FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${s.tenantId} AND m.user_id=${row.data.assigneeId} AND m.role<>'viewer' AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u`)).rows;
 if(membership.length!==1||!access.hasAccess||!['user','manager'].includes(access.accessLevel))return null;
 return {orderId:row.id,orderVersion:row.version,editionSha256:String(row.data.editionSha256),ackReceiptId:ack.id,dispatchId:dispatch.id,dispatchVersion:dispatch.version,milestoneId:milestone.id,milestoneVersion:milestone.version,assigneeId:row.data.assigneeId,startsAt:dispatch.data.startsAt,endsAt:dispatch.data.endsAt};
}
async function workCompletionState(tx:Tx,s:Scope,id:string){
 const order=await rowFor(tx,s,id);
 if(!s.manager&& (order.data.assigneeId!==s.actorId||order.status!=='acknowledged'||!(await eligible(tx,s,String(order.data.dispatchId),s.actorId)).length))throw missing();
 const basis=await completionBasis(tx,s,order),history=await completionHistory(tx,s,id),head=history.at(-1),sha=basis?digest(basis):null;
 const obstruction=await scopeBlockerHistory(tx,s,id);const latestObstruction=obstruction.at(-1),hasBlocker=latestObstruction?.action==='block';
 const needsFreshScope=latestObstruction?.action==='clear'&&head?.action==='report'&&head.recordedAt<=latestObstruction.at;
 const canReport=!hasBlocker&&!!basis&&basis.assigneeId===s.actorId&&Date.parse(basis.endsAt)>=Date.now()&&(!head||head.action==='return'||head.action==='report'&&(head.basisSha256!==sha||needsFreshScope));
 const canReview=!hasBlocker&&!needsFreshScope&&!!basis&&s.manager&&basis.assigneeId!==s.actorId&&head?.action==='report'&&head.basisSha256===sha;
 return {orderId:id,basis,basisSha256:sha,history,canReport,canReview,hasBlocker,needsFreshScope:!!needsFreshScope,current:!!basis&&(!head||head.basisSha256===sha)};
}
export function readWorkOrderCompletion(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return workCompletionState(tx,s,id);});}
export function writeWorkOrderCompletion(s:Scope,id:string,c:CompletionCommand){return db.transaction(async tx=>{await lock(tx,s);return writeWorkOrderCompletionLocked(tx,s,id,c);});}
async function writeWorkOrderCompletionLocked(tx:Tx,s:Scope,id:string,c:CompletionCommand,groupBinding?:string){
 const state=await workCompletionState(tx,s,id),basis=state.basis;
 if(!basis||state.basisSha256!==c.expectedBasisSha256)throw blocked('The current acknowledged work order, dispatch or in-progress milestone changed. Reload before reviewing.');
 const input=groupBinding?digest({command:c,groupBinding}):digest(c),prior=state.history.find(r=>r.requestId===c.requestId);
 if(prior){if(prior.actorId!==s.actorId||prior.commandSha256!==input)throw blocked('That scope completion request already recorded different evidence.');return {receipt:prior,replayed:true};}
 const head=state.history.at(-1);if((head?.id??null)!==c.previousReceiptId||state.history.length>=30)throw blocked('The current completion receipt changed.');
 if(c.action==='report'){
  if(!state.canReport)throw new WorkOrderError(403,'Only the current assigned worker can report actual completed scope.');
  const day=new Date().toISOString().slice(0,10);
  if(c.workOn<basis.startsAt.slice(0,10)||c.workOn>basis.endsAt.slice(0,10)||c.workOn>day||Date.now()<Date.parse(basis.startsAt))throw blocked('Record an actual work date inside the current assigned window, not a future report.');
  const lastReport=state.history.filter(r=>r.action==='report').at(-1);
  if(lastReport&&lastReport.reference===c.reference&&lastReport.summary===c.summary&&lastReport.workOn===c.workOn)throw blocked('Provide corrected scope or proof evidence after a return.');
 }else if(!state.canReview){throw new WorkOrderError(s.manager?409:403,'A different current manager reviews the exact submitted scope and evidence.');}
 const fact:CompletionFact={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,commandSha256:input,basis,basisSha256:c.expectedBasisSha256,previousReceiptId:c.previousReceiptId,action:c.action,
  ...(c.action==='report'?{workOn:c.workOn,reference:c.reference,summary:c.summary}:{note:c.note})};
 const payload=JSON.stringify(fact),[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:workCompletion,title:'Private assigned work scope completion',status:c.action,createdByUserId:s.actorId,
  data:{projectId:s.projectId,orderId:id,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:workCompletion,entityId:saved.id,action:'permit_work_order_scope_'+c.action,metadata:{projectId:s.projectId,orderId:id}});
 return {receipt:completionView(saved),replayed:false};
}

// Actual obstruction in an acknowledged work direction; internal record only.
const blockerType='construction_work_order_actual_blocker_v1';
export type ScopeBlockerCommand={requestId:string;expectedBasisSha256:string;previousId:string|null}&({action:'block';category:'materials'|'access'|'scope'|'equipment'|'prior_work';note:string;confirmedActual:true}|{action:'clear';note:string;confirmedActual:true});
type BlockerFact={projectId:string;orderId:string;actorId:string;assigneeId:string;basisSha256:string;command:ScopeBlockerCommand};
function blockerRows(s:Scope,id:string){return and(scoped(s),eq(items.itemType,blockerType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'orderId'=${id}`);}
async function scopeBlockerHistory(tx:Tx,s:Scope,id:string){
 const rows=await tx.select().from(items).where(blockerRows(s,id)).limit(41);if(rows.length>40)throw blocked('The work obstruction history limit was reached.');
 const raw=rows.map(r=>{const payload=r.data.payload;if(typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256||r.version!==1)throw blocked('The retained obstruction could not be verified.');
  let f:BlockerFact;try{f=JSON.parse(payload);}catch{throw blocked('The retained obstruction could not be verified.');}
  if(f?.orderId!==id||f.projectId!==s.projectId||f.actorId!==r.createdByUserId||f.command?.requestId!==r.data.requestId||f.command?.action!==r.status||f.command.expectedBasisSha256!==f.basisSha256||!(/^[a-f0-9]{64}$/.test(f.basisSha256))||f.command.confirmedActual!==true||typeof f.command.note!=='string'||f.command.note.trim().length<6||f.command.note.length>550||!(f.command.action==='block'?f.actorId===f.assigneeId&&['materials','access','scope','equipment','prior_work'].includes(f.command.category):f.command.action==='clear'&&f.actorId!==f.assigneeId))throw blocked('The retained obstruction could not be verified.');
  return {id:r.id,at:r.createdAt.toISOString(),action:f.command.action,...f};});
 const chain:typeof raw=[];while(chain.length<raw.length){const next=raw.filter(r=>r.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0])||next[0].action===(chain.at(-1)?.action??'clear'))throw blocked('The retained obstruction sequence could not be verified.');chain.push(next[0]);}
 if(new Set(chain.map(r=>r.command.requestId)).size!==chain.length||new Set(chain.map(r=>r.assigneeId)).size>1)throw blocked('The retained obstruction sequence could not be verified.');return chain;
}
async function currentBlockerActor(tx:Tx,s:Scope){
 const m=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.platform_role='user' AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF roster,u`);if(m.rows.length!==1)throw missing();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)||s.manager&&!(access.accessLevel==='manager'||['owner','admin'].includes(m.rows[0].role)))throw missing();
}
async function blockerState(tx:Tx,s:Scope,id:string){
 await currentBlockerActor(tx,s);const base=await workCompletionState(tx,s,id),history=await scopeBlockerHistory(tx,s,id),tail=history.at(-1);
 const b=base.basis,open=tail?.action==='block',finished=base.history.at(-1)?.action==='verify';
 if(!s.manager&&(!b||b.assigneeId!==s.actorId))throw missing();
 return {orderId:id,basisSha256:base.basisSha256,blocked:open,canBlock:!!b&&b.assigneeId===s.actorId&&!open&&!finished&&Date.parse(b.startsAt)<=Date.now()&&Date.parse(b.endsAt)>=Date.now(),canClear:!!b&&s.manager&&b.assigneeId!==s.actorId&&open,history:history.map(e=>({id:e.id,at:e.at,action:e.action,own:e.actorId===s.actorId,command:{...e.command,requestId:e.actorId===s.actorId?e.command.requestId:null}})),raw:history,assigneeId:b?.assigneeId};
}
function publicBlocker(s:Awaited<ReturnType<typeof blockerState>>){const {raw:_,assigneeId:__,...v}=s;return v;}
export function readWorkOrderBlocker(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return publicBlocker(await blockerState(tx,s,id));});}
export function writeWorkOrderBlocker(s:Scope,id:string,c:ScopeBlockerCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await blockerState(tx,s,id),prior=b.raw.find(e=>e.command.requestId===c.requestId);
 if(prior){if(prior.actorId!==s.actorId||digest(prior.command)!==digest(c))throw blocked('Original obstruction request differs.');return publicBlocker(b);}
 if(!b.assigneeId||!b.basisSha256||c.expectedBasisSha256!==b.basisSha256||c.previousId!==(b.raw.at(-1)?.id??null)||b.raw.length>=40||!(c.action==='block'?b.canBlock:b.canClear))throw blocked('Current acknowledged scope or obstruction changed. Reload first.');
 const fact:BlockerFact={projectId:s.projectId,orderId:id,actorId:s.actorId,assigneeId:b.assigneeId,basisSha256:b.basisSha256,command:c},payload=JSON.stringify(fact);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:blockerType,title:'Actual internal scope obstruction',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,orderId:id,requestId:c.requestId,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:blockerType,entityId:saved.id,action:'permit_scope_obstruction_'+c.action,metadata:{projectId:s.projectId,orderId:id}});
 return publicBlocker(await blockerState(tx,s,id));
});}

// Existing manager scope, exact currently reviewable submitted work only.
export async function listSubcontractorCompletionReviews(tenantId:string,actorId:string){
 const root={tenantId,actorId,projectId:'',manager:true};
 return db.transaction(async tx=>{
  await lock(tx,root);
  const candidates=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
   SELECT o.id,p.id AS "projectId",p.title AS "projectTitle"
   FROM module_workflow_items o
   JOIN module_workflow_items p ON p.id::text=o.data->>'projectId' AND p.tenant_id=o.tenant_id AND p.module_slug=o.module_slug
     AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   WHERE o.tenant_id=${tenantId} AND o.module_slug=${slug} AND o.item_type=${workOrder} AND o.deleted_at IS NULL
     AND o.status='acknowledged' AND o.data->>'assigneeId'<>${actorId}
     AND EXISTS (SELECT 1 FROM module_workflow_items c WHERE c.tenant_id=o.tenant_id AND c.module_slug=o.module_slug
       AND c.item_type=${workCompletion} AND c.deleted_at IS NULL AND c.data->>'orderId'=o.id::text
       AND c.data->>'projectId'=p.id::text AND c.status='report'
       AND NOT EXISTS (SELECT 1 FROM module_workflow_items n WHERE n.tenant_id=c.tenant_id AND n.module_slug=c.module_slug
          AND n.item_type=${workCompletion} AND n.deleted_at IS NULL AND n.data->>'orderId'=o.id::text
          AND n.data->>'projectId'=p.id::text AND n.created_at>c.created_at))
   ORDER BY o.data->>'due',o.id LIMIT 101`);
  const work=[];let withheld=0;
  for(const candidate of candidates.rows.slice(0,100)){
   const s={...root,projectId:candidate.projectId};
   try{
    const state=await workCompletionState(tx,s,candidate.id),head=state.history.at(-1);
    if(!state.canReview||!state.basis||head?.action!=='report'){withheld++;continue;}
    const row=await rowFor(tx,s,candidate.id);
    work.push({projectId:s.projectId,projectTitle:candidate.projectTitle,id:row.id,title:row.title,version:row.version,
     editionSha256:state.basis.editionSha256,due:row.data.due,assigneeName:row.data.assigneeName,trade:row.data.trade,workArea:row.data.workArea,
     workOn:head.workOn,reportedAt:head.recordedAt,receiptId:head.id});
   }catch(e){if(!(e instanceof WorkOrderError))throw e;withheld++;}
  }
  return {work,truncated:candidates.rows.length>100,withheld};
 });
}

// Exact cross-job manager review: each completed scope and individual finding remains a native receipt.
type ReviewSelection={projectId:string;id:string;version:number;editionSha256:string;receiptId:string};
type ScopeReviewBatch={requestId:string;selected:ReviewSelection[];decisions:{id:string;requestId:string;action:'verify'|'return';note:string}[]};
const scopeReviewType='construction_work_order_completion_batch_v1';
const scopeReviewRows=(s:Scope,requestId:string)=>and(scoped(s),eq(items.itemType,scopeReviewType),sql`${items.data}->>'requestId'=${requestId}`);
async function scopeBatchFacts(tx:Tx,root:Scope,selected:ReviewSelection[]){
 if(!root.manager||selected.length<2||selected.length>10||new Set(selected.map(x=>x.id)).size!==selected.length)throw blocked('Choose two to ten distinct current submitted scopes.');
 const facts=[];
 for(const q of selected){const s={...root,projectId:q.projectId};await job(tx,s);const row=await rowFor(tx,s,q.id),state=await workCompletionState(tx,s,q.id),head=state.history.at(-1);
  if(!state.canReview||!state.basis||!state.basisSha256||head?.action!=='report'||head.id!==q.receiptId||row.version!==q.version||state.basis.editionSha256!==q.editionSha256)throw blocked('One exact acknowledged work order or submitted scope changed. Review all selected work again.');
  facts.push({...q,title:row.title,trade:String(row.data.trade),workArea:String(row.data.workArea),assigneeName:String(row.data.assigneeName),direction:String(row.data.scope),basisSha256:state.basisSha256,workOn:head.workOn,reference:head.reference,summary:head.summary,reportedAt:head.recordedAt});
 }
 return {facts,sha256:digest(facts)};
}
export async function reviewWorkOrderCompletionBatch(root:Scope,selected:ReviewSelection[]){return db.transaction(async tx=>{await lock(tx,root);return scopeBatchFacts(tx,root,selected);});}
function scopeBatchReceipt(row:Row,s:Scope,requestId:string,binding?:string){
 const payload=row.data.payload;if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==row.data.sha256)throw missing();
 let packet;try{packet=JSON.parse(payload);}catch{throw missing();}if(packet.requestId!==requestId||packet.binding!==row.data.binding||!Array.isArray(packet.results))throw missing();return {...packet,id:row.id};
}
export async function readWorkOrderCompletionBatch(root:Scope,requestId:string){if(!root.manager)throw missing();return db.transaction(async tx=>{await lock(tx,root);const rows=await tx.select().from(items).where(scopeReviewRows(root,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:scopeBatchReceipt(rows[0],root,requestId)};});}
export async function applyWorkOrderCompletionBatch(root:Scope,input:ScopeReviewBatch,expectedSha256:string){if(!root.manager)throw missing();return db.transaction(async tx=>{
 await lock(tx,root);const binding=digest({input,expectedSha256}),prior=await tx.select().from(items).where(scopeReviewRows(root,input.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw missing();return {receipt:scopeBatchReceipt(prior[0],root,input.requestId,binding),replayed:true};}
 if(input.decisions.length!==input.selected.length||new Set(input.decisions.map(x=>x.requestId)).size!==input.decisions.length||input.decisions.some((d,i)=>d.id!==input.selected[i].id))throw blocked('Each independently reviewed scope requires its own decision.');
 const review=await scopeBatchFacts(tx,root,input.selected);if(review.sha256!==expectedSha256)throw blocked('Exact scope or proof changed. No decisions recorded.');
 const results=[];for(const [i,f] of review.facts.entries()){
  const d=input.decisions[i],command:CompletionCommand={requestId:d.requestId,expectedBasisSha256:f.basisSha256,previousReceiptId:f.receiptId,action:d.action,note:d.note};
  const saved=await writeWorkOrderCompletionLocked(tx,{...root,projectId:f.projectId},f.id,command,binding);
  if(saved.replayed)throw blocked('Existing partial review receipt cannot be reused.');
  results.push({projectId:f.projectId,orderId:f.id,receiptId:saved.receipt.id,previousReceiptId:f.receiptId,requestId:d.requestId,basisSha256:f.basisSha256,action:d.action,note:d.note});
 }
 const receipt={requestId:input.requestId,binding,expectedSha256,results},payload=JSON.stringify(receipt);
 const [saved]=await tx.insert(items).values({tenantId:root.tenantId,moduleSlug:slug,itemType:scopeReviewType,title:'Independent native scope completion review batch',status:'recorded',createdByUserId:root.actorId,data:{requestId:input.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();return {receipt:{...receipt,id:saved.id},replayed:false};
});}

// The current worker may collect actual completed scopes across their own
// acknowledged directions; the existing per-order proof and independent review
// predicates remain the only authority for writes.
const scopeReportGroupKind='construction_work_order_scope_report_group_v1';
type ScopeReportGroup={requestId:string;items:{projectId:string;id:string;version:number;editionSha256:string;command:Extract<CompletionCommand,{action:'report'}>}[]};
async function currentScopeReporter(tenantId:string,actorId:string){const a=await resolveTenantModuleAccess(actorId,tenantId,slug,{requireTenantGrants:true});if(!a.hasAccess||a.viaPlatformRole||!['user','manager'].includes(a.accessLevel))throw missing();}
export async function listMyScopeCompletionWork(tenantId:string,actorId:string){
 await currentScopeReporter(tenantId,actorId);const root={tenantId,actorId,projectId:'',manager:false};return db.transaction(async tx=>{
 await lock(tx,root);
 const candidates=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
  SELECT o.id,p.id AS "projectId",p.title AS "projectTitle" FROM module_workflow_items o JOIN module_workflow_items p ON p.id::text=o.data->>'projectId' AND p.tenant_id=o.tenant_id AND p.module_slug=o.module_slug
  AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL WHERE o.tenant_id=${tenantId} AND o.module_slug=${slug} AND o.item_type=${workOrder} AND o.deleted_at IS NULL
  AND o.status='acknowledged' AND o.data->>'assigneeId'=${actorId} ORDER BY o.data->>'due',o.id LIMIT 61`);
 const work=[];let withheld=0;for(const r of candidates.rows.slice(0,60)){const s={...root,projectId:r.projectId};try{const row=await rowFor(tx,s,r.id),state=await workCompletionState(tx,s,r.id);
  if(!state.canReport||!state.basis||!state.basisSha256)continue;
  work.push({projectId:r.projectId,projectTitle:r.projectTitle,id:r.id,title:row.title,version:row.version,editionSha256:state.basis.editionSha256,basisSha256:state.basisSha256,previousReceiptId:state.history.at(-1)?.id??null,startsAt:state.basis.startsAt,endsAt:state.basis.endsAt,scope:String(row.data.scope),workArea:String(row.data.workArea)});
 }catch(e){if(!(e instanceof WorkOrderError))throw e;withheld++;}}
 return {work,withheld,truncated:candidates.rows.length>60};
 });}
export async function applyMyScopeCompletionGroup(tenantId:string,actorId:string,input:ScopeReportGroup){
 await currentScopeReporter(tenantId,actorId);const root={tenantId,actorId,projectId:'',manager:false};
 if(input.items.length<2||input.items.length>10||new Set(input.items.map(x=>x.id)).size!==input.items.length||new Set(input.items.map(x=>x.command.requestId)).size!==input.items.length||input.items.some(x=>x.command.requestId===input.requestId)||new Set(input.items.map(x=>x.command.reference.toLowerCase())).size!==input.items.length)throw blocked('Choose distinct actual work orders, proof references and original requests.');
 return db.transaction(async tx=>{await lock(tx,root);const binding=digest(input),prior=await tx.select().from(items).where(and(scoped(root),eq(items.itemType,scopeReportGroupKind),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  // Even exact replay requires the same current owned direction and basis.
  for(const q of input.items){const s={...root,projectId:q.projectId};await job(tx,s);const row=await rowFor(tx,s,q.id),state=await workCompletionState(tx,s,q.id);if(row.version!==q.version||!state.basis||state.basis.assigneeId!==actorId||state.basis.editionSha256!==q.editionSha256||state.basisSha256!==q.command.expectedBasisSha256)throw missing();}
  if(prior.length){const r=prior[0],raw=r.data.payload;if(prior.length!==1||r.createdByUserId!==actorId||r.version!==1||r.status!=='recorded'||r.data.binding!==binding||typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.data.sha256)throw blocked('Original scope report group receipt unavailable.');
   let packet;try{packet=JSON.parse(raw);}catch{throw blocked('Original scope report group receipt unavailable.');}
   if(packet.requestId!==input.requestId||packet.binding!==binding||!Array.isArray(packet.results)||packet.results.length!==input.items.length||input.items.some((q,i)=>{const x=packet.results[i];return !x||x.projectId!==q.projectId||x.orderId!==q.id||x.requestId!==q.command.requestId||x.basisSha256!==q.command.expectedBasisSha256||x.previousReceiptId!==q.command.previousReceiptId||x.workOn!==q.command.workOn||x.reference!==q.command.reference||x.summary!==q.command.summary||!x.receiptId;}))throw blocked('Original scope report group receipt unavailable.');
   for(const [i,q] of input.items.entries()){const state=await workCompletionState(tx,{...root,projectId:q.projectId},q.id),x=packet.results[i],actual=state.history.find(h=>h.id===x.receiptId&&h.actorId===actorId&&h.requestId===q.command.requestId&&h.action==='report');if(!actual||actual.commandSha256!==digest({command:q.command,groupBinding:binding})||actual.basisSha256!==q.command.expectedBasisSha256||actual.previousReceiptId!==q.command.previousReceiptId||actual.workOn!==q.command.workOn||actual.reference!==q.command.reference||actual.summary!==q.command.summary)throw blocked('Original scope report group receipt unavailable.');}
   return {receipt:{...packet,id:r.id},replayed:true};
  }
  const results=[];for(const q of input.items){const s={...root,projectId:q.projectId},state=await workCompletionState(tx,s,q.id);if(!state.canReport)throw blocked('One selected scope is no longer reportable. No group work recorded.');
   const saved=await writeWorkOrderCompletionLocked(tx,s,q.id,q.command,binding);if(saved.replayed)throw blocked('Existing independent report cannot be reused as a group.');const r=saved.receipt;
   results.push({projectId:q.projectId,orderId:q.id,receiptId:r.id,requestId:q.command.requestId,basisSha256:r.basisSha256,previousReceiptId:r.previousReceiptId,workOn:r.workOn,reference:r.reference,summary:r.summary});
  }
  const receipt={requestId:input.requestId,binding,results},payload=JSON.stringify(receipt),[saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:scopeReportGroupKind,title:'Actual assigned subcontractor scope report group',status:'recorded',createdByUserId:actorId,data:{requestId:input.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}
