import {createHash} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {constructionContract} from './construction.js';

const slug='permit-warranty';
const kind='construction_field_punch_v1';
const decisionType='construction_punch_review_v1';
const handoffType='construction_punch_handoff_v1';
const blockerType='construction_punch_blocker_v1';
const scheduleType='construction_punch_work_schedule_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Row=typeof items.$inferSelect;
type Proof={id:string;reference:string;observed:string;creator:string;recordedAt:number};
type Create={requestId:string;title:string;location:string;trade:string;assigneeId:string;beforeEvidenceId:string;instructions:string};
type Action={action:'report_blocker';expectedVersion:number;reason:string}|{action:'resolve_blocker';expectedVersion:number;expectedBlockerId:string;reason:string}|{action:'submit';expectedVersion:number;afterEvidenceId:string}|{action:'accept';expectedVersion:number;acceptance:string}|{action:'return';expectedVersion:number;reason:string}|
  {action:'reopen';expectedVersion:number;expectedAcceptanceId:string;reason:string}|{action:'reassign';expectedVersion:number;expectedAssigneeId:string;assigneeId:string;reason:string};
export class PunchError extends Error{
  constructor(readonly status:404|403|409,message:string){super(message);}
}
const missing=()=>new PunchError(404,'Punch item or proof reference not found.');
const blocked=(message:string)=>new PunchError(409,message);
const privateRows=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const privatePunch=(s:Scope)=>and(privateRows(s),eq(items.itemType,kind),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const display=(p:Row,s:Scope)=>{
  const {requestId:_,intakeDigest:__,lastHandoffId,...data}=p.data;
  return {id:p.id,title:p.title,version:p.version,status:p.status,data:s.manager?{...data,lastHandoffId}:data,
    canSubmit:['open','rework'].includes(p.status)&&p.data.assigneeId===s.actorId&&!p.data.openBlockerId,
    canReportBlocker:['open','rework'].includes(p.status)&&p.data.assigneeId===s.actorId&&!p.data.openBlockerId,
    canResolveBlocker:['open','rework'].includes(p.status)&&s.manager&&!!p.data.openBlockerId&&p.data.blockerReportedBy!==s.actorId&&p.data.assigneeId!==s.actorId,
    canAccept:p.status==='ready'&&s.manager&&p.data.assigneeId!==s.actorId,
    canReassign:s.manager&&['open','rework'].includes(p.status),
    needsFreshProof:!!lastHandoffId&&['open','rework'].includes(p.status)};
};
async function project(tx:Tx,s:Scope){
  const [row]=await tx.select({id:items.id}).from(items).where(and(privateRows(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!row)throw missing();
}
async function resolveProof(tx:Tx,s:Scope,id:string):Promise<Proof>{
  const result=await tx.execute<Proof>(sql`
    SELECT proof.id,proof.created_by_user_id AS creator,proof.data->>'reference' AS reference,
      proof.data->>'observed' AS observed,(extract(epoch FROM proof.created_at)*1000000)::double precision AS "recordedAt"
    FROM module_workflow_items proof
    JOIN module_workflow_items inspection ON inspection.id::text=proof.data->>'inspectionId'
    JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
    WHERE proof.id=${id} AND proof.tenant_id=${s.tenantId} AND proof.module_slug=${slug}
      AND proof.item_type='industry_v1:inspection_evidence' AND proof.status='recorded' AND proof.deleted_at IS NULL
      AND proof.data->>'category' IN ('photo_reference','report_reference','correction') AND nullif(btrim(proof.data->>'reference'),'') IS NOT NULL
      AND inspection.tenant_id=proof.tenant_id AND inspection.module_slug=proof.module_slug
      AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
      AND permit.tenant_id=proof.tenant_id AND permit.module_slug=proof.module_slug AND permit.item_type='industry_v1:permit'
      AND permit.deleted_at IS NULL AND permit.data->>'projectId'=${s.projectId}`);
  if(!result.rows.length)throw missing();
  return result.rows[0];
}
export async function listPunch(s:Scope){
  return db.transaction(async tx=>{
    if(s.manager)await project(tx,s);
    const rows=await tx.select().from(items).where(and(privatePunch(s),
      s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`)).orderBy(items.createdAt,items.id).limit(201);
    if(rows.length>200)throw blocked('This job exceeds the punch review limit.');
    const ids=rows.map(r=>r.id);
    const reviews=ids.length?await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,decisionType),
      sql`${items.data}->>'projectId'=${s.projectId}`,inArray(sql`${items.data}->>'punchId'`,ids)))
      .orderBy(items.createdAt,items.id).limit(1001):[];
    if(reviews.length>1000)throw blocked('This job exceeds the punch decision history limit.');
    const handoffs=s.manager&&ids.length?await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,handoffType),
      sql`${items.data}->>'projectId'=${s.projectId}`,inArray(sql`${items.data}->>'punchId'`,ids))).orderBy(items.createdAt,items.id).limit(1001):[];
    if(handoffs.length>1000)throw blocked('This job exceeds the punch handoff history limit.');
    return rows.map(p=>({...display(p,s),
      ...(s.manager&&p.status==='accepted'&&p.data.assigneeId!==s.actorId?{reopenAcceptanceId:reviews.find(r=>
        r.status==='accepted'&&r.data.punchId===p.id&&r.data.reviewedVersion===p.version-1&&r.data.afterEvidenceId===p.data.afterEvidenceId)?.id??null}:{}),
      ...(s.manager?{handoffs:handoffs.filter(h=>h.data.punchId===p.id).map(h=>({id:h.id,recordedAt:h.createdAt.toISOString(),
        oldAssigneeId:h.data.oldAssigneeId,newAssigneeId:h.data.newAssigneeId,reason:h.data.reason}))}:{}),
      reviewHistory:reviews.filter(review=>review.data.punchId===p.id&&(s.manager||review.data.assigneeId===s.actorId)).map(review=>({
      id:review.id,status:review.status,reviewedAt:review.createdAt.toISOString(),...review.data,
    }))}));
  });
}
export async function createPunch(s:Scope,input:Create){
  if(!s.manager)throw new PunchError(403,'A manager assigns punch items.');
  await db.transaction(tx=>project(tx,s));
  const access=await resolveTenantModuleAccess(input.assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  const {title,requestId,...fields}=input;
  const intakeDigest=createHash('sha256').update(JSON.stringify({title,...fields})).digest('hex');
  return db.transaction(async tx=>{
    await lock(tx,s);
    await project(tx,s);
    const [prior]=await tx.select().from(items).where(and(privatePunch(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==s.actorId||prior.data.intakeDigest!==intakeDigest)throw blocked('That request was already used for a different punch item.');
      return {record:display(prior,s),replayed:true};
    }
    const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,input.assigneeId))).limit(1);
    if(!member||member.role==='viewer')throw blocked('Choose a team member with Permit & Warranty write access.');
    const proof=await resolveProof(tx,s,input.beforeEvidenceId);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,
      title,status:'open',createdByUserId:s.actorId,data:{...fields,projectId:s.projectId,requestId,intakeDigest,
        beforeReference:proof.reference,beforeObserved:proof.observed,assignedBy:s.actorId}}).returning();
    await audit(tx,s,saved,'assigned');
    return {record:display(saved,s),replayed:false};
  });
}
async function audit(tx:Tx,s:Scope,row:Row,stage:string) {
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:row.id,
    action:'permit_punch_'+stage,metadata:{projectId:s.projectId,version:row.version}});
}
export async function changePunch(s:Scope,id:string,c:Action){
  if(c.action!=='submit'&&c.action!=='report_blocker'&&!s.manager)throw new PunchError(403,'A manager reviews or reassigns punch work.');
  if(c.action==='reassign'){
    // Confirm the scoped object before the worker review. Do not hold the workflow
    // lock while the entitlement resolver uses its own connection.
    await db.transaction(async tx=>{
      await project(tx,s);
      const [existing]=await tx.select({id:items.id}).from(items).where(and(privatePunch(s),eq(items.id,id))).limit(1);
      if(!existing)throw missing();
    });
    const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug,{requireTenantGrants:true});
    if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  }
  return db.transaction(async tx=>{await lock(tx,s);return changePunchLocked(tx,s,id,c);});
}
async function changePunchLocked(tx:Tx,s:Scope,id:string,c:Action){
    const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,id))).limit(1);
    if(!row||(!s.manager&&row.data.assigneeId!==s.actorId))throw missing();
    if(row.version!==c.expectedVersion)throw blocked('The punch item changed. Reload before retrying.');
    const data={...row.data};
    if(c.action==='report_blocker'||c.action==='resolve_blocker'){
      if(!['open','rework'].includes(row.status))throw blocked('Only open or returned work can have an operational blocker.');
      if(c.action==='report_blocker'){
        if(data.assigneeId!==s.actorId)throw new PunchError(403,'Only the assigned worker can report a blocker.');
        if(data.openBlockerId)throw blocked('Resolve the current blocker first.');
        const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:blockerType,createdByUserId:s.actorId,
          title:'Assigned punch work blocked',status:'reported',data:{projectId:s.projectId,punchId:row.id,expectedVersion:row.version,
            assigneeId:s.actorId,reason:c.reason,priorResolutionId:data.lastBlockerResolutionId??null}}).returning();
        Object.assign(data,{openBlockerId:event.id,blockerReason:c.reason,blockerReportedBy:s.actorId,blockerReportedAt:event.createdAt.toISOString()});
      }else{
        if(data.assigneeId===s.actorId||data.blockerReportedBy===s.actorId||data.openBlockerId!==c.expectedBlockerId)
          throw blocked('An independent manager must resolve the exact current blocker.');
        const [source]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,blockerType),eq(items.status,'reported'),
          eq(items.id,c.expectedBlockerId),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'punchId'=${row.id}`)).limit(1);
        if(!source||source.createdByUserId!==data.blockerReportedBy||source.data.reason!==data.blockerReason)
          throw blocked('The original blocker is unavailable. Reload this job.');
        const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:blockerType,createdByUserId:s.actorId,
          title:'Punch blocker resolved',status:'resolved',data:{projectId:s.projectId,punchId:row.id,expectedVersion:row.version,
            blockerId:source.id,reason:c.reason,assigneeId:data.assigneeId}}).returning();
        delete data.openBlockerId;
        Object.assign(data,{lastBlockerResolutionId:event.id,blockerResolution:c.reason,blockerResolvedBy:s.actorId,blockerResolvedAt:event.createdAt.toISOString()});
      }
    }else if(c.action==='reassign'){
      await project(tx,s);
      if(!['open','rework'].includes(row.status)||data.assigneeId!==c.expectedAssigneeId)
        throw blocked('Only the exact open or returned assignment can be reassigned.');
      if(c.expectedAssigneeId===c.assigneeId)throw blocked('Choose a different named worker.');
      const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
        eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
      if(!member||member.role==='viewer')throw blocked('Choose a team member with Permit & Warranty write access.');
      const count=await tx.execute<{total:number}>(sql`SELECT count(*)::int AS total FROM ${items}
        WHERE ${privateRows(s)} AND ${items.itemType}=${handoffType} AND ${items.data}->>'projectId'=${s.projectId}`);
      if((count.rows[0]?.total??0)>=1000)throw blocked('This job reached the punch handoff history limit.');
      const [handoff]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:handoffType,createdByUserId:s.actorId,
        title:'Punch assignment handoff',status:'recorded',data:{projectId:s.projectId,punchId:id,priorVersion:row.version,
          nextVersion:row.version+1,oldAssigneeId:c.expectedAssigneeId,newAssigneeId:c.assigneeId,reason:c.reason,
          beforeEvidenceId:data.beforeEvidenceId,lastReturnedEvidenceId:data.lastReturnedEvidenceId??null,
          previousHandoffId:data.lastHandoffId??null}}).returning();
      Object.assign(data,{assigneeId:c.assigneeId,assignedBy:s.actorId,lastHandoffId:handoff.id});
    }else if(c.action==='reopen'){
      if(row.status!=='accepted'||data.assigneeId===s.actorId||typeof data.afterEvidenceId!=='string')
        throw blocked('A manager other than the worker must review the exact accepted punch item.');
      const [acceptance]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,decisionType),
        eq(items.status,'accepted'),eq(items.id,c.expectedAcceptanceId),sql`${items.data}->>'projectId'=${s.projectId}`,
        sql`${items.data}->>'punchId'=${id}`)).limit(1);
      if(!acceptance||acceptance.data.reviewedVersion!==row.version-1||acceptance.data.afterEvidenceId!==data.afterEvidenceId||
        acceptance.data.beforeEvidenceId!==data.beforeEvidenceId||acceptance.data.afterReference!==data.afterReference||
        acceptance.data.assigneeId!==data.assigneeId||acceptance.data.submittedBy!==data.submittedBy||
        acceptance.data.reviewedBy!==data.acceptedBy||acceptance.createdByUserId!==data.acceptedBy)
        throw blocked('The exact independent acceptance evidence changed. Reload before reopening.');
      const previous=await resolveProof(tx,s,data.afterEvidenceId);
      if(previous.reference!==data.afterReference||previous.creator!==data.assigneeId)throw blocked('The accepted proof is unavailable.');
      const [reopened]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:decisionType,createdByUserId:s.actorId,
        title:'Reopened recurring punch defect',status:'reopened',data:{projectId:s.projectId,punchId:id,reviewedVersion:row.version,
          afterEvidenceId:previous.id,afterReference:previous.reference,acceptanceId:acceptance.id,assigneeId:data.assigneeId,
          attempt:Number(data.attempt)||1,reviewedBy:s.actorId,reviewNote:c.reason}}).returning();
      delete data.afterEvidenceId;delete data.afterReference;delete data.afterObserved;delete data.submittedBy;delete data.submittedAt;
      delete data.acceptance;delete data.acceptedBy;delete data.acceptedAt;
      Object.assign(data,{lastReopenId:reopened.id,lastReturnedEvidenceId:previous.id,reviewNote:c.reason});
    }else if(c.action==='submit'){
      if(row.data.assigneeId!==s.actorId)throw new PunchError(403,'Only the assigned worker can submit after-work proof.');
      if(!['open','rework'].includes(row.status))throw blocked('This punch item already has after-work proof.');
      if(data.openBlockerId)throw blocked('Resolve the current punch blocker before submitting completed work.');
      const before=await resolveProof(tx,s,String(data.beforeEvidenceId)),after=await resolveProof(tx,s,c.afterEvidenceId);
      if(after.creator!==s.actorId||after.id===before.id||after.recordedAt<=before.recordedAt||after.observed<before.observed)
        throw blocked('Record your own separate, later after-work reference for this exact job.');
      if(row.status==='rework'){
        const previous=await resolveProof(tx,s,String(data.lastReturnedEvidenceId));
        if(after.id===previous.id||after.recordedAt<=previous.recordedAt)
          throw blocked('Rework needs a new evidence reference recorded after the returned proof.');
      }
      if(data.lastReopenId){
        const result=await tx.execute<{recordedAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "recordedAt"
          FROM ${items} WHERE ${privateRows(s)} AND ${items.itemType}=${decisionType} AND ${items.status}='reopened'
          AND ${items.id}=${String(data.lastReopenId)} AND ${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'punchId'=${id}`);
        const reopenAt=result.rows[0]?.recordedAt;
        if(typeof reopenAt!=='number'||!Number.isFinite(reopenAt)||after.recordedAt<=reopenAt)
          throw blocked('Record a fresh after-work reference after the recurring defect was reopened.');
      }
      if(data.lastHandoffId){
        const result=await tx.execute<{recordedAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "recordedAt"
          FROM ${items} WHERE ${privateRows(s)} AND ${items.itemType}=${handoffType} AND ${items.id}=${String(data.lastHandoffId)}
          AND ${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'punchId'=${id}
          AND ${items.data}->>'newAssigneeId'=${s.actorId}`);
        const handoffAt=result.rows[0]?.recordedAt;
        if(typeof handoffAt!=='number'||!Number.isFinite(handoffAt)||after.recordedAt<=handoffAt)
          throw blocked('Record a fresh after-work reference following this assignment handoff.');
      }
      if(data.lastBlockerResolutionId){
        const result=await tx.execute<{recordedAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "recordedAt"
          FROM ${items} WHERE ${privateRows(s)} AND ${items.itemType}=${blockerType} AND ${items.status}='resolved'
          AND ${items.id}=${String(data.lastBlockerResolutionId)} AND ${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'punchId'=${id}`);
        if(!Number.isFinite(result.rows[0]?.recordedAt)||after.recordedAt<=result.rows[0].recordedAt)
          throw blocked('Record fresh after-work proof following the blocker resolution.');
      }
      Object.assign(data,{attempt:(Number(data.attempt)||(row.status==='rework'?1:0))+1,afterEvidenceId:after.id,afterReference:after.reference,afterObserved:after.observed,
        submittedBy:s.actorId,submittedAt:new Date().toISOString()});
    }else{
      if(row.data.assigneeId===s.actorId||row.data.submittedBy===s.actorId)throw blocked('A manager other than the worker must review the work.');
      if(row.status!=='ready')throw blocked('The worker must submit after-work proof first.');
      // Both source rows are append-only; reconfirm exact job and captured reference at review.
      const first=await resolveProof(tx,s,String(data.beforeEvidenceId)),last=await resolveProof(tx,s,String(data.afterEvidenceId));
      if(first.reference!==data.beforeReference||last.reference!==data.afterReference||last.creator!==data.submittedBy)
        throw blocked('The evidence changed. Reopen the punch review.');
      const decision=c.action==='return'?'returned':'accepted';
      const reviewNote=c.action==='return'?c.reason:c.acceptance;
      const reviewedAt=new Date().toISOString();
      await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:decisionType,createdByUserId:s.actorId,
        title:'Independent punch review',status:decision,data:{projectId:s.projectId,punchId:id,
          attempt:Number(data.attempt)||1,reviewedVersion:row.version,reviewedBy:s.actorId,reviewedAt,reviewNote,
          beforeEvidenceId:first.id,beforeReference:first.reference,afterEvidenceId:last.id,afterReference:last.reference,
          submittedBy:String(data.submittedBy),submittedAt:String(data.submittedAt),assigneeId:String(data.assigneeId)}});
      if(c.action==='return'){
        delete data.afterEvidenceId;delete data.afterReference;delete data.afterObserved;delete data.submittedBy;delete data.submittedAt;
        Object.assign(data,{reviewNote,lastReturnedEvidenceId:last.id,lastReviewedBy:s.actorId,lastReviewedAt:reviewedAt});
      }else{
        Object.assign(data,{acceptance:reviewNote,acceptedBy:s.actorId,acceptedAt:reviewedAt});
      }
    }
    if(c.action==='reassign'||c.action==='reopen'||c.action==='return'){
      for(const key of ['workPlanId','workDueOn','workPriority','workPlanNote','workPlanResponse','workPlanResponseNote','workPlanResponseId'])delete data[key];
    }
    const status=c.action==='reassign'||c.action==='report_blocker'||c.action==='resolve_blocker'?row.status:c.action==='submit'?'ready':c.action==='return'||c.action==='reopen'?'rework':'accepted';
    const [updated]=await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()}).where(and(privatePunch(s),
      eq(items.id,row.id),eq(items.version,row.version))).returning();
    if(!updated)throw blocked('The punch item changed. Reload before retrying.');
    await audit(tx,s,updated,c.action==='report_blocker'||c.action==='resolve_blocker'?c.action:c.action==='reassign'?'reassigned':c.action==='reopen'?'reopened':status);
    return display(updated,s);
}

const captureType='construction_punch_worker_capture_v1';
export type PunchCapture={requestId:string;expectedVersion:number;observed:string;category:'photo_reference'|'report_reference'|'correction';title:string;reference:string;observation:string};
function capturedReceipt(r:Row,s:Scope,id:string,requestId:string,inputSha256?:string){
 let facts;try{facts=JSON.parse(String(r.data.facts));}catch{throw blocked('The original captured punch proof could not be verified.');}
 if(r.createdByUserId!==s.actorId||r.data.punchId!==id||r.data.projectId!==s.projectId||r.data.requestId!==requestId||(inputSha256!==undefined&&r.data.inputSha256!==inputSha256)||
  !facts||facts.projectId!==s.projectId||facts.punchId!==id||facts.status!=='ready'||hash(facts)!==r.data.sha256)throw blocked('The original captured punch proof could not be verified.');
 return {id:r.id,requestId,...facts as {projectId:string;punchId:string;afterEvidenceId:string;reference:string;observed:string;version:number;status:'ready'}};
}
/** Assigned worker records an actual opaque after-work reference in the same native inspection as the pinned before proof. */
export async function capturePunchAfterWork(s:Scope,id:string,c:PunchCapture){
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await lock(tx,s);await assertCaptureWorker(tx,s);
  return capturePunchAfterWorkLocked(tx,s,id,c,hash(c));
 });
}
async function assertCaptureWorker(tx:Tx,s:Scope){
  const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
   .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
  if(!member||member.role==='viewer')throw missing();
}
async function capturePunchAfterWorkLocked(tx:Tx,s:Scope,id:string,c:PunchCapture,binding:string){
  await project(tx,s);
  const prior=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,captureType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
  if(prior.length){if(prior.length!==1)throw blocked('The original captured punch proof could not be verified.');return {receipt:capturedReceipt(prior[0],s,id,c.requestId,binding),replayed:true};}
  const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,id))).limit(1);
  if(!row||row.data.assigneeId!==s.actorId)throw missing();
  if(row.version!==c.expectedVersion||!['open','rework'].includes(row.status))throw blocked('The assigned punch item changed. Refresh before recording new proof.');
  const before=await resolveProof(tx,s,String(row.data.beforeEvidenceId));
  const actualDate=new Date(c.observed+'T00:00:00Z');
  if(!Number.isFinite(+actualDate)||actualDate.toISOString().slice(0,10)!==c.observed||c.observed>new Date().toISOString().slice(0,10)||c.observed<before.observed||
   c.reference.trim().toLowerCase()===before.reference.trim().toLowerCase())throw blocked('Enter the actual later observation and a distinct after-work reference.');
  if(row.data.lastReturnedEvidenceId){
   const previous=await resolveProof(tx,s,String(row.data.lastReturnedEvidenceId));
   if(previous.reference.trim().toLowerCase()===c.reference.trim().toLowerCase())throw blocked('Enter a distinct fresh reference after the prior return.');
  }
  const [original]=await tx.select({data:items.data}).from(items).where(and(privateRows(s),eq(items.itemType,'industry_v1:inspection_evidence'),eq(items.id,before.id))).limit(1);
  if(typeof original?.data.inspectionId!=='string')throw missing();
  const contract=constructionContract.inspection_evidence;
  let data:ReturnType<typeof contract.parse>;
  try{data=contract.parse({inspectionId:original.data.inspectionId,observed:c.observed,category:c.category,reference:c.reference,observation:c.observation});contract.validateState({status:contract.initial,data},undefined);}
  catch{throw blocked('Check the actual after-work observation and reference.');}
  const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:inspection_evidence',status:contract.initial,title:c.title,createdByUserId:s.actorId,data}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:made.status}});
  const changed=await changePunchLocked(tx,s,id,{action:'submit',expectedVersion:c.expectedVersion,afterEvidenceId:made.id});
  if(changed.status!=='ready'||changed.version!==c.expectedVersion+1||changed.data.afterEvidenceId!==made.id)throw blocked('The exact native punch submission was not confirmed.');
  const facts={projectId:s.projectId,punchId:id,afterEvidenceId:made.id,reference:c.reference,observed:c.observed,version:changed.version,status:'ready' as const};
  const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:captureType,status:'recorded',title:'Actual after-work punch capture',createdByUserId:s.actorId,
   data:{projectId:s.projectId,punchId:id,requestId:c.requestId,inputSha256:binding,facts:JSON.stringify(facts),sha256:hash(facts)}}).returning();
  return {receipt:capturedReceipt(saved,s,id,c.requestId,binding),replayed:false};
}

const captureGroupType='construction_punch_capture_group_v1';
export type PunchCaptureGroup={requestId:string;items:{projectId:string;id:string;capture:PunchCapture}[]};
function groupCaptureReceipt(row:Row,s:Scope,requestId:string,binding?:string){
 const payload=row.data.payload;if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==row.data.sha256||(binding!==undefined&&row.data.inputSha256!==binding))throw blocked('The original punch capture group could not be verified.');
 let receipt;try{receipt=JSON.parse(payload);}catch{throw blocked('The original punch capture group could not be verified.');}
 if(receipt.requestId!==requestId||receipt.inputSha256!==row.data.inputSha256||!Array.isArray(receipt.items)||receipt.items.length<2||receipt.items.length>12)throw blocked('The original punch capture group could not be verified.');
 return {...receipt,id:row.id};
}
export async function capturePunchGroup(s:AgendaScope,input:PunchCaptureGroup){
 const root={...s,projectId:'',manager:false},groupBinding=hash(input),references=input.items.map(r=>r.capture.reference.normalize('NFKC').trim().toLowerCase());
 if(input.items.length<2||input.items.length>12||new Set(input.items.map(r=>r.id)).size!==input.items.length||new Set(input.items.map(r=>r.capture.requestId)).size!==input.items.length||input.items.some(r=>r.capture.requestId===input.requestId)||new Set(references).size!==references.length||references.some(v=>!v))throw blocked('Choose two to twelve distinct assigned items and a separate actual after-work reference for each.');
 const access=await resolveTenantModuleAccess(root.actorId,root.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await lock(tx,root);await assertCaptureWorker(tx,root);
  const prior=await tx.select().from(items).where(and(privateRows(root),eq(items.itemType,captureGroupType),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  if(prior.length){if(prior.length!==1)throw blocked('The original punch capture group could not be verified.');return {receipt:groupCaptureReceipt(prior[0],root,input.requestId,groupBinding),replayed:true};}
  const receipts=[];
  for(const item of input.items){const scope={...root,projectId:item.projectId};const result=await capturePunchAfterWorkLocked(tx,scope,item.id,item.capture,hash({groupBinding,projectId:item.projectId,id:item.id,capture:item.capture}));if(result.replayed)throw blocked('An individual capture request already exists. No new group was saved.');receipts.push(result.receipt);}
  const payload=JSON.stringify({requestId:input.requestId,inputSha256:groupBinding,items:receipts});
  const [saved]=await tx.insert(items).values({tenantId:root.tenantId,moduleSlug:slug,itemType:captureGroupType,title:'Assigned worker after-work reference capture group',status:'recorded',createdByUserId:root.actorId,data:{requestId:input.requestId,inputSha256:groupBinding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  return {receipt:groupCaptureReceipt(saved,root,input.requestId,groupBinding),replayed:false};
 });
}
export async function readPunchCaptureGroup(s:AgendaScope,requestId:string){
 const root={...s,projectId:'',manager:false};const access=await resolveTenantModuleAccess(root.actorId,root.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{await lock(tx,root);await assertCaptureWorker(tx,root);const [row]=await tx.select().from(items).where(and(privateRows(root),eq(items.itemType,captureGroupType),eq(items.createdByUserId,root.actorId),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:groupCaptureReceipt(row,root,requestId)};});
}

export async function readPunchCapture(s:Scope,id:string,requestId:string){
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await project(tx,s);
  const [row]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,captureType),eq(items.createdByUserId,s.actorId),
    sql`${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'punchId'=${id} AND ${items.data}->>'requestId'=${requestId}`)).limit(1);
  if(!row)throw missing();return {receipt:capturedReceipt(row,s,id,requestId)};
 });
}
const workerBatchType='construction_punch_worker_batch_v1';
type WorkerBatch={requestId:string;items:{projectId:string;id:string;expectedVersion:number;afterEvidenceId:string}[]};
export async function submitPunchWorkerBatch(s:AgendaScope,input:WorkerBatch){
 const root={...s,projectId:'',manager:false};
 if(input.items.length<2||input.items.length>20||new Set(input.items.map(r=>r.id)).size!==input.items.length||
  new Set(input.items.map(r=>r.afterEvidenceId)).size!==input.items.length)throw blocked('Choose two to twenty distinct assigned items with distinct actual after-work references.');
 const access=await resolveTenantModuleAccess(root.actorId,root.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return db.transaction(async tx=>{
  await lock(tx,root);
  const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
   .where(and(eq(tenantUsers.tenantId,root.tenantId),eq(tenantUsers.userId,root.actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
  if(!member||member.role==='viewer')throw missing();
  const inputSha256=hash(input);
  const prior=await tx.select().from(items).where(and(privateRows(root),eq(items.itemType,workerBatchType),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  if(prior.length){
   const r=prior[0],payload=r.data.payload;
   if(prior.length!==1||r.createdByUserId!==root.actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256)
    throw blocked('The exact original punch submission batch could not be verified.');
   const receipt=JSON.parse(payload);
   if(receipt.requestId!==input.requestId||receipt.inputSha256!==inputSha256||!Array.isArray(receipt.items)||receipt.items.length!==input.items.length)
    throw blocked('The exact original punch submission batch could not be verified.');
   // Original worker's receipt is proof of their submission, not authority to inspect a later assignee.
   return {receipt:{...receipt,id:r.id},replayed:true};
  }
  const receipts=[];
  for(const r of input.items){
   const scope={...root,projectId:r.projectId};
   await project(tx,scope);
   const changed=await changePunchLocked(tx,scope,r.id,{action:'submit',expectedVersion:r.expectedVersion,afterEvidenceId:r.afterEvidenceId});
   if(changed.status!=='ready'||changed.version!==r.expectedVersion+1||changed.data.afterEvidenceId!==r.afterEvidenceId||
    changed.data.assigneeId!==root.actorId)throw blocked('The exact native punch submission could not be verified.');
   receipts.push({projectId:r.projectId,id:r.id,previousVersion:r.expectedVersion,version:changed.version,status:'ready',
    beforeEvidenceId:changed.data.beforeEvidenceId,beforeReference:changed.data.beforeReference,afterEvidenceId:r.afterEvidenceId,afterReference:changed.data.afterReference,
    location:changed.data.location,trade:changed.data.trade});
  }
  const receipt={requestId:input.requestId,inputSha256,items:receipts},payload=JSON.stringify(receipt);
  const [saved]=await tx.insert(items).values({tenantId:root.tenantId,moduleSlug:slug,itemType:workerBatchType,title:'Assigned worker punch submission batch',status:'recorded',createdByUserId:root.actorId,
    data:{requestId:input.requestId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  if(!saved)throw blocked('The native punch submission receipt was not confirmed.');
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}

const batchType='construction_punch_batch_v1';
type BulkSelection={id:string;expectedVersion:number;expectedAssigneeId:string};
export type PunchBatch={action:'reassign';items:BulkSelection[];assigneeId:string;note:string}|{action:'accept';items:BulkSelection[];note:string};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
const batchScope=(s:Scope)=>and(privateRows(s),eq(items.itemType,batchType),sql`${items.data}->>'projectId'=${s.projectId}`);
const normalizeBatch=(input:PunchBatch):PunchBatch=>({...input,items:[...input.items].sort((a,b)=>a.id.localeCompare(b.id))});
async function verifyBatchTarget(s:Scope,c:PunchBatch){
  if(!s.manager)throw new PunchError(403,'An independent manager reviews bulk punch work.');
  if(c.action==='reassign'){
    const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug,{requireTenantGrants:true});
    if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  }
}
async function batchFacts(tx:Tx,s:Scope,c:PunchBatch){
  await project(tx,s);
  if(new Set(c.items.map(i=>i.id)).size!==c.items.length||c.items.length<2||c.items.length>20)throw blocked('Select two to twenty distinct punch items.');
  if(c.action==='reassign'){
    const [worker]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!worker||worker.role==='viewer')throw blocked('Choose an active tenant worker with Permit & Warranty write access.');
  }
  const selected=[];
  for(const input of c.items){
    const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,input.id))).limit(1);
    if(!row)throw missing();
    if(row.version!==input.expectedVersion||row.data.assigneeId!==input.expectedAssigneeId)throw blocked('A selected punch item or owner changed. Review the whole batch again.');
    const before=await resolveProof(tx,s,String(row.data.beforeEvidenceId));
    if(before.reference!==row.data.beforeReference||before.observed!==row.data.beforeObserved)throw blocked('The before-work evidence changed. Review the job.');
    let after:Proof|null=null;
    if(c.action==='reassign'){
      if(!['open','rework'].includes(row.status)||row.data.assigneeId===c.assigneeId)throw blocked('Reassign only current open or returned items owned by a different worker.');
      if(row.status==='rework')after=await resolveProof(tx,s,String(row.data.lastReturnedEvidenceId));
    }else{
      if(row.status!=='ready'||row.data.assigneeId===s.actorId||row.data.submittedBy===s.actorId)throw blocked('Select only ready items submitted by a different worker.');
      after=await resolveProof(tx,s,String(row.data.afterEvidenceId));
      if(after.reference!==row.data.afterReference||after.observed!==row.data.afterObserved||after.creator!==row.data.submittedBy||after.creator!==row.data.assigneeId||after.id===before.id||after.recordedAt<=before.recordedAt)throw blocked('The exact before and after proof could not be verified.');
    }
    selected.push({id:row.id,version:row.version,status:row.status,title:row.title,location:String(row.data.location),trade:String(row.data.trade),assigneeId:String(row.data.assigneeId),before,after});
  }
  const facts={projectId:s.projectId,action:c.action,assigneeId:c.action==='reassign'?c.assigneeId:null,note:c.note,selected};
  return {...facts,sha256:hash(facts)};
}
export async function reviewPunchBatch(s:Scope,input:PunchBatch){
  const c=normalizeBatch(input);await verifyBatchTarget(s,c);
  return db.transaction(async tx=>{await lock(tx,s);return {review:await batchFacts(tx,s,c)};});
}
function batchReceipt(row:Row){
  let review,changes;try{review=JSON.parse(String(row.data.review));changes=JSON.parse(String(row.data.changes));}catch{throw blocked('The stored batch receipt could not be verified.');}
  if(!review||review.projectId!==row.data.projectId||!Array.isArray(changes)||changes.length!==review.selected?.length||hash({review,changes})!==row.data.receiptSha256)throw blocked('The stored batch receipt could not be verified.');
  return {id:row.id,requestId:String(row.data.requestId),recordedAt:row.createdAt.toISOString(),review,changes,receiptSha256:String(row.data.receiptSha256)};
}
export async function listPunchBatchReceipts(s:Scope){
  if(!s.manager)throw new PunchError(403,'A manager reads batch punch receipts.');
  return db.transaction(async tx=>{await project(tx,s);const rows=await tx.select().from(items).where(batchScope(s)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(20);return {receipts:rows.map(batchReceipt)};});
}
export async function readPunchBatchReceipt(s:Scope,requestId:string){
  if(!s.manager)throw new PunchError(403,'A manager reads batch punch receipts.');
  return db.transaction(async tx=>{await project(tx,s);const [record]=await tx.select().from(items).where(and(batchScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!record)throw missing();return {receipt:batchReceipt(record)};});
}
export async function applyPunchBatch(s:Scope,input:PunchBatch,requestId:string,expectedSha256:string){
  const c=normalizeBatch(input);if(!s.manager)throw new PunchError(403,'A manager applies a reviewed punch batch.');
  const commandHash=hash({c,expectedSha256});
  // A prior committed request remains recoverable even if a worker's access was later revoked.
  const [prior]=await db.select().from(items).where(and(batchScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
  if(prior){if(prior.createdByUserId!==s.actorId||prior.data.commandHash!==commandHash)throw blocked('That batch request was already used.');return {receipt:batchReceipt(prior),replayed:true};}
  await verifyBatchTarget(s,c);
  return db.transaction(async tx=>{
    await lock(tx,s);await project(tx,s);
    const [again]=await tx.select().from(items).where(and(batchScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
    if(again){if(again.createdByUserId!==s.actorId||again.data.commandHash!==commandHash)throw blocked('That batch request was already used.');return {receipt:batchReceipt(again),replayed:true};}
    const review=await batchFacts(tx,s,c);
    if(review.sha256!==expectedSha256)throw blocked('The exact reviewed punch batch changed. Review the selection again.');
    const count=await tx.select({id:items.id}).from(items).where(batchScope(s)).limit(100);
    if(count.length>=100)throw blocked('This job reached the batch history limit.');
    const changes=[];
    for(const row of review.selected){
      const next=await changePunchLocked(tx,s,row.id,c.action==='reassign'?{action:'reassign',expectedVersion:row.version,expectedAssigneeId:row.assigneeId,assigneeId:c.assigneeId,reason:c.note}:
        {action:'accept',expectedVersion:row.version,acceptance:c.note});
      const [witness]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,c.action==='reassign'?handoffType:decisionType),
        sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'punchId'=${row.id}`,
        c.action==='reassign'?eq(items.id,String(next.data.lastHandoffId)):and(eq(items.status,'accepted'),sql`(${items.data}->>'reviewedVersion')::integer=${row.version}`))).limit(1);
      if(!witness)throw blocked('The native punch receipt could not be verified.');
      changes.push({id:next.id,version:next.version,status:next.status,assigneeId:next.data.assigneeId,witnessId:witness.id});
    }
    const receiptSha256=hash({review,changes});
    const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:batchType,title:'Reviewed native punch batch',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,requestId,commandHash,review:JSON.stringify(review),changes:JSON.stringify(changes),receiptSha256}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:batchType,entityId:record.id,action:'permit_punch_batch_'+c.action,metadata:{projectId:s.projectId,count:changes.length,receiptSha256}});
    return {receipt:batchReceipt(record),replayed:false};
  });
}

const managerDailyBatchType='construction_punch_daily_review_batch_v1';
type DailyReviewInput={requestId:string;items:{projectId:string;id:string;expectedVersion:number;expectedAssigneeId:string;decision:'accept'|'return';note:string}[]};
async function requireDailyReviewManager(s:Scope){
 if(!s.manager)throw new PunchError(403,'An independent manager reviews submitted punch work.');
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 return access.accessLevel;
}
async function checkDailyReviewMember(tx:Tx,s:Scope,level:string){
 const [m]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id))
  .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
 if(!m||m.role==='viewer'||!(level==='manager'||['owner','admin'].includes(m.role)))throw missing();
}
async function dailyReviewFacts(tx:Tx,root:Scope,input:DailyReviewInput){
 if(input.items.length<2||input.items.length>20||new Set(input.items.map(r=>r.id)).size!==input.items.length)throw blocked('Choose two to twenty distinct independently reviewable punch items.');
 const selected=[];
 for(const c of input.items){
  const s={...root,projectId:c.projectId};await project(tx,s);
  const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,c.id))).limit(1);
  if(!row)throw missing();
  if(row.status!=='ready'||row.version!==c.expectedVersion||row.data.assigneeId!==c.expectedAssigneeId||row.data.assigneeId===s.actorId||row.data.submittedBy===s.actorId)
   throw blocked('One selected punch item, worker, or submitted version changed.');
  const before=await resolveProof(tx,s,String(row.data.beforeEvidenceId)),after=await resolveProof(tx,s,String(row.data.afterEvidenceId));
  if(before.reference!==row.data.beforeReference||before.observed!==row.data.beforeObserved||after.reference!==row.data.afterReference||after.observed!==row.data.afterObserved||
   after.creator!==row.data.submittedBy||after.creator!==row.data.assigneeId||after.id===before.id||after.recordedAt<=before.recordedAt||after.observed<before.observed)
   throw blocked('The exact referenced before and after evidence could not be verified.');
  selected.push({projectId:s.projectId,id:row.id,title:row.title,location:row.data.location,trade:row.data.trade,version:row.version,assigneeId:row.data.assigneeId,
   before:{id:before.id,reference:before.reference,observed:before.observed},after:{id:after.id,reference:after.reference,observed:after.observed},decision:c.decision,note:c.note});
 }
 return {selected,sha256:hash({input,selected})};
}
export async function reviewPunchDailyBatch(s:AgendaScope,input:DailyReviewInput){
 const root={...s,projectId:''},level=await requireDailyReviewManager(root);
 return db.transaction(async tx=>{await lock(tx,root);await checkDailyReviewMember(tx,root,level);return dailyReviewFacts(tx,root,input);});
}
export async function applyPunchDailyBatch(s:AgendaScope,input:DailyReviewInput,expectedSha256:string){
 const root={...s,projectId:''},level=await requireDailyReviewManager(root);
 return db.transaction(async tx=>{
  await lock(tx,root);await checkDailyReviewMember(tx,root,level);
  const inputSha256=hash({input,expectedSha256});
  const prior=await tx.select().from(items).where(and(privateRows(root),eq(items.itemType,managerDailyBatchType),sql`${items.data}->>'requestId'=${input.requestId}`)).limit(2);
  if(prior.length){
   const r=prior[0],payload=r.data.payload;
   if(prior.length!==1||r.createdByUserId!==root.actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256)
    throw blocked('The exact original independent review batch could not be verified.');
   const receipt=JSON.parse(payload);
   if(receipt.requestId!==input.requestId||receipt.inputSha256!==inputSha256||receipt.expectedSha256!==expectedSha256||!Array.isArray(receipt.items)||receipt.items.length!==input.items.length)throw blocked('The exact original independent review batch could not be verified.');
   return {receipt:{...receipt,id:r.id},replayed:true};
  }
  const review=await dailyReviewFacts(tx,root,input);
  if(review.sha256!==expectedSha256)throw blocked('The exact reviewed punch inputs changed. Review the full selection again.');
  const receipts=[];
  for(const row of review.selected){
   const scope={...root,projectId:row.projectId};
   const next=await changePunchLocked(tx,scope,row.id,row.decision==='accept'?{action:'accept',expectedVersion:row.version,acceptance:row.note}:{action:'return',expectedVersion:row.version,reason:row.note});
   const witnesses=await tx.select().from(items).where(and(privateRows(scope),eq(items.itemType,decisionType),eq(items.status,row.decision==='accept'?'accepted':'returned'),
    sql`${items.data}->>'projectId'=${row.projectId}`,sql`${items.data}->>'punchId'=${row.id}`,sql`(${items.data}->>'reviewedVersion')::integer=${row.version}`)).limit(2);
   const witness=witnesses[0];
   if(witnesses.length!==1||witness.createdByUserId!==root.actorId||witness.data.beforeEvidenceId!==row.before.id||witness.data.afterEvidenceId!==row.after.id||witness.data.reviewNote!==row.note||
    next.version!==row.version+1||next.status!==(row.decision==='accept'?'accepted':'rework'))throw blocked('The exact native independent review witness could not be verified.');
   receipts.push({...row,nextVersion:next.version,status:next.status,witnessId:witness.id});
  }
  const receipt={requestId:input.requestId,inputSha256,expectedSha256,items:receipts},payload=JSON.stringify(receipt);
  const [saved]=await tx.insert(items).values({tenantId:root.tenantId,moduleSlug:slug,itemType:managerDailyBatchType,title:'Independent daily punch review batch',status:'recorded',createdByUserId:root.actorId,
   data:{requestId:input.requestId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  if(!saved)throw blocked('The independent punch batch receipt could not be verified.');
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}

// A crew reassignment spans projects under the same native tenant workflow lock.
const dailyHandoffType='construction_punch_daily_handoff_v1';
export type DailyHandoff={requestId:string;assigneeId:string;reason:string;items:{projectId:string;id:string;expectedVersion:number;expectedAssigneeId:string}[]};
async function dailyHandoffFacts(tx:Tx,root:Scope,input:DailyHandoff){
 if(input.items.length<2||input.items.length>20||new Set(input.items.map(x=>x.id)).size!==input.items.length)throw blocked('Select two to twenty distinct current assignments.');
 const selected=[];
 for(const c of input.items){
  const s={...root,projectId:c.projectId};await project(tx,s);
  const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,c.id))).limit(1);
  if(!row)throw missing();
  if(row.version!==c.expectedVersion||row.data.assigneeId!==c.expectedAssigneeId||row.data.assigneeId===input.assigneeId||!['open','rework'].includes(row.status))throw blocked('One current assignment or owner changed. Review all assignments again.');
  const before=await resolveProof(tx,s,String(row.data.beforeEvidenceId));
  if(before.reference!==row.data.beforeReference||before.observed!==row.data.beforeObserved)throw blocked('Original work reference changed.');
  const returned=row.status==='rework'?await resolveProof(tx,s,String(row.data.lastReturnedEvidenceId)):null;
  selected.push({projectId:s.projectId,id:row.id,title:row.title,location:String(row.data.location),trade:String(row.data.trade),version:row.version,status:row.status,assigneeId:c.expectedAssigneeId,before:{id:before.id,reference:before.reference,observed:before.observed},returned:returned?{id:returned.id,reference:returned.reference,observed:returned.observed}:null,blockerId:row.data.openBlockerId??null,blockerReason:row.data.blockerReason??null});
 }
 return {selected,sha256:hash({input,selected})};
}
async function dailyHandoffTarget(root:Scope,input:DailyHandoff){
 const access=await resolveTenantModuleAccess(input.assigneeId,root.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw blocked('Select an active named tenant worker with Permit & Warranty write access.');
}
async function checkDailyHandoffTarget(tx:Tx,root:Scope,input:DailyHandoff){
 const [worker]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,root.tenantId),eq(tenantUsers.userId,input.assigneeId),eq(users.status,'active'),isNull(users.deletedAt),eq(users.platformRole,'user'))).limit(1).for('share');
 if(!worker||worker.role==='viewer')throw blocked('Replacement worker is no longer eligible.');
}
export async function reviewPunchDailyHandoff(s:AgendaScope,input:DailyHandoff){
 const root={...s,projectId:''},level=await requireDailyReviewManager(root);await dailyHandoffTarget(root,input);
 return db.transaction(async tx=>{await lock(tx,root);await checkDailyReviewMember(tx,root,level);await checkDailyHandoffTarget(tx,root,input);return dailyHandoffFacts(tx,root,input);});
}
function dailyHandoffReceipt(row:Row,root:Scope,requestId:string,binding?:string){
 const payload=row.data.payload;
 if(row.createdByUserId!==root.actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==row.data.sha256)throw missing();
 const receipt=JSON.parse(payload);if(receipt.requestId!==requestId||receipt.binding!==row.data.binding||!Array.isArray(receipt.changes))throw missing();return {...receipt,id:row.id};
}
const handoffRows=(s:Scope,requestId:string)=>and(privateRows(s),eq(items.itemType,dailyHandoffType),sql`${items.data}->>'requestId'=${requestId}`);
export async function readPunchDailyHandoff(s:AgendaScope,requestId:string){
 const root={...s,projectId:''},level=await requireDailyReviewManager(root);return db.transaction(async tx=>{await lock(tx,root);await checkDailyReviewMember(tx,root,level);const rows=await tx.select().from(items).where(handoffRows(root,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:dailyHandoffReceipt(rows[0],root,requestId)};});
}
export async function applyPunchDailyHandoff(s:AgendaScope,input:DailyHandoff,expectedSha256:string){
 const root={...s,projectId:''},level=await requireDailyReviewManager(root),binding=hash({input,expectedSha256});
 const prior=await db.select().from(items).where(handoffRows(root,input.requestId)).limit(2);
 if(prior.length)return db.transaction(async tx=>{await lock(tx,root);await checkDailyReviewMember(tx,root,level);if(prior.length!==1)throw missing();return {receipt:dailyHandoffReceipt(prior[0],root,input.requestId,binding),replayed:true};});
 await dailyHandoffTarget(root,input);
 return db.transaction(async tx=>{
  await lock(tx,root);await checkDailyReviewMember(tx,root,level);
  const again=await tx.select().from(items).where(handoffRows(root,input.requestId)).limit(2);
  if(again.length){if(again.length!==1)throw missing();return {receipt:dailyHandoffReceipt(again[0],root,input.requestId,binding),replayed:true};}
  await checkDailyHandoffTarget(tx,root,input);
  const review=await dailyHandoffFacts(tx,root,input);if(review.sha256!==expectedSha256)throw blocked('Reviewed assignments changed. No handoffs recorded.');
  const changes=[];
  for(const row of review.selected){
   const scope={...root,projectId:row.projectId};const next=await changePunchLocked(tx,scope,row.id,{action:'reassign',expectedVersion:row.version,expectedAssigneeId:row.assigneeId,assigneeId:input.assigneeId,reason:input.reason});
   const [witness]=await tx.select().from(items).where(and(privateRows(scope),eq(items.itemType,handoffType),eq(items.id,String(next.data.lastHandoffId)))).limit(1);
   if(!witness||witness.createdByUserId!==root.actorId||witness.data.projectId!==row.projectId||witness.data.punchId!==row.id||witness.data.oldAssigneeId!==row.assigneeId||witness.data.newAssigneeId!==input.assigneeId||witness.data.reason!==input.reason||next.version!==row.version+1||next.status!==row.status||next.data.assigneeId!==input.assigneeId||(next.data.openBlockerId??null)!==row.blockerId)throw blocked('Exact native handoff witness unavailable.');
   changes.push({...row,witnessId:witness.id,nextVersion:next.version,newAssigneeId:input.assigneeId});
  }
  const receipt={requestId:input.requestId,binding,expectedSha256,assigneeId:input.assigneeId,reason:input.reason,changes},payload=JSON.stringify(receipt);
  const [saved]=await tx.insert(items).values({tenantId:root.tenantId,moduleSlug:slug,itemType:dailyHandoffType,title:'Daily native punch crew handoffs',status:'recorded',createdByUserId:root.actorId,data:{requestId:input.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}

// Walkthrough intake makes an entire room/trade pass one atomic native assignment.
const intakeType='construction_punch_walkthrough_v1';
type WalkItem=Omit<Create,'requestId'|'location'>;
type WalkInput={location:string;items:WalkItem[]};
const walkScope=(s:Scope)=>and(privateRows(s),eq(items.itemType,intakeType),sql`${items.data}->>'projectId'=${s.projectId}`);
async function walkAccess(s:Scope,input:WalkInput){
  if(!s.manager)throw new PunchError(403,'A manager assigns walkthrough work.');
  for(const id of new Set(input.items.map(i=>i.assigneeId))){
    const access=await resolveTenantModuleAccess(id,s.tenantId,slug,{requireTenantGrants:true});
    if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw blocked('Choose active tenant workers with Permit & Warranty write access.');
  }
}
async function walkFacts(tx:Tx,s:Scope,input:WalkInput){
  await project(tx,s);
  if(input.items.length<2||input.items.length>20||new Set(input.items.map(i=>i.beforeEvidenceId)).size!==input.items.length)
    throw blocked('Record two to twenty distinct issues, each with its own before-work evidence.');
  const existing=await tx.select().from(items).where(privatePunch(s)).limit(201);
  if(existing.length+input.items.length>200)throw blocked('This job exceeds the punch review limit.');
  const rows=[];
  for(const i of input.items){
    const [worker]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,i.assigneeId),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!worker||worker.role==='viewer')throw blocked('Choose an active tenant worker with Permit & Warranty write access.');
    if(existing.some(r=>r.data.beforeEvidenceId===i.beforeEvidenceId))throw blocked('A before-work reference is already assigned in this job. Review the existing punch item.');
    rows.push({...i,proof:await resolveProof(tx,s,i.beforeEvidenceId)});
  }
  const facts={projectId:s.projectId,location:input.location,rows};
  return {...facts,sha256:hash(facts)};
}
export async function reviewPunchWalkthrough(s:Scope,input:WalkInput){
  await walkAccess(s,input);return db.transaction(async tx=>{await lock(tx,s);return {review:await walkFacts(tx,s,input)};});
}
function walkReceipt(row:Row){
  const assigned=JSON.parse(String(row.data.assigned));
  if(!Array.isArray(assigned)||hash(assigned)!==row.data.receiptSha256)throw blocked('The stored walkthrough receipt could not be verified.');
  return {id:row.id,requestId:String(row.data.requestId),location:String(row.data.location),assigned};
}
export async function readPunchWalkthrough(s:Scope,requestId:string){
  if(!s.manager)throw new PunchError(403,'A manager reads walkthrough receipts.');
  return db.transaction(async tx=>{await project(tx,s);const [row]=await tx.select().from(items).where(and(walkScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!row)throw missing();return {receipt:walkReceipt(row)};});
}
export async function applyPunchWalkthrough(s:Scope,input:WalkInput,requestId:string,expectedSha256:string){
  if(!s.manager)throw new PunchError(403,'A manager assigns walkthrough work.');
  const commandHash=hash({input,expectedSha256});
  const replay=(r:Row)=>{if(r.createdByUserId!==s.actorId||r.data.commandHash!==commandHash)throw blocked('That walkthrough request was already used.');return {receipt:walkReceipt(r),replayed:true};};
  const [prior]=await db.select().from(items).where(and(walkScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
  if(prior)return replay(prior);
  await walkAccess(s,input);
  return db.transaction(async tx=>{
    await lock(tx,s);await project(tx,s);
    const [again]=await tx.select().from(items).where(and(walkScope(s),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);
    if(again)return replay(again);
    const review=await walkFacts(tx,s,input);
    if(review.sha256!==expectedSha256)throw blocked('The walkthrough evidence changed. Review the entire room again.');
    const assigned=[];
    for(const source of review.rows){
      const {proof,title,...fields}=source;
      const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title,status:'open',createdByUserId:s.actorId,
        data:{...fields,location:input.location,projectId:s.projectId,walkthroughRequestId:requestId,beforeReference:proof.reference,beforeObserved:proof.observed,assignedBy:s.actorId}}).returning();
      await audit(tx,s,saved,'assigned');
      assigned.push({id:saved.id,title,version:saved.version,location:input.location,trade:fields.trade,assigneeId:fields.assigneeId,beforeEvidenceId:fields.beforeEvidenceId});
    }
    const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:intakeType,title:'Native room walkthrough assignment',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,location:input.location,requestId,commandHash,assigned:JSON.stringify(assigned),receiptSha256:hash(assigned)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:intakeType,entityId:record.id,action:'permit_punch_walkthrough_assigned',metadata:{projectId:s.projectId,count:assigned.length}});
    return {receipt:walkReceipt(record),replayed:false};
  });
}

const discoveryType='construction_punch_discovery_v1';
type Discovery=Omit<Create,'beforeEvidenceId'>&{inspectionId:string;inspectionVersion:number;permitVersion:number;observed:string;category:'photo_reference'|'report_reference'|'correction';reference:string;observation:string;confirmedActualReference:true};
function discoveryReceipt(row:Row,s:Scope,requestId:string,binding?:string){
 const raw=row.data.payload;if(row.createdByUserId!==s.actorId||row.data.requestId!==requestId||row.data.projectId!==s.projectId||typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==row.data.sha256||(binding!==undefined&&binding!==row.data.inputSha256))throw blocked('Original discovery could not be verified.');
 const facts=JSON.parse(raw);if(facts.projectId!==s.projectId||facts.requestId!==requestId||facts.actorId!==s.actorId||facts.status!=='open'||facts.version!==1)throw blocked('Original discovery could not be verified.');return {id:row.id,...facts};
}
function discoveryScope(s:Scope,requestId:string){return and(privateRows(s),eq(items.itemType,discoveryType),sql`${items.data}->>'requestId'=${requestId}`);}
async function discoveryManager(tx:Tx,s:Scope){
 if(!s.manager)throw missing();await assertCaptureWorker(tx,s);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
}
export function readPunchDiscovery(s:Scope,requestId:string){return db.transaction(async tx=>{await lock(tx,s);await discoveryManager(tx,s);await project(tx,s);const rows=await tx.select().from(items).where(discoveryScope(s,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:discoveryReceipt(rows[0],s,requestId)};});}
export function discoverPunch(s:Scope,c:Discovery){return db.transaction(async tx=>{await lock(tx,s);await discoveryManager(tx,s);await project(tx,s);return discoverPunchLocked(tx,s,c);});}
async function discoverPunchLocked(tx:Tx,s:Scope,c:Discovery){
 const binding=hash(c),prior=await tx.select().from(items).where(discoveryScope(s,c.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original discovery could not be verified.');return {receipt:discoveryReceipt(prior[0],s,c.requestId,binding),replayed:true};}
 await assertCaptureWorker(tx,{...s,actorId:c.assigneeId});
 const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a current native worker.');
 const [inspection]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,'industry_v1:inspection'),eq(items.id,c.inspectionId))).limit(1);
 if(!inspection||inspection.version!==c.inspectionVersion||typeof inspection.data.permitId!=='string')throw missing();
 const [permit]=await tx.select().from(items).where(and(privateRows(s),eq(items.itemType,'industry_v1:permit'),eq(items.id,inspection.data.permitId),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
 if(!permit||permit.version!==c.permitVersion)throw blocked('The exact current inspection and permit changed.');
 const actual=new Date(c.observed+'T00:00:00Z');if(!Number.isFinite(+actual)||actual.toISOString().slice(0,10)!==c.observed||c.observed>new Date().toISOString().slice(0,10))throw blocked('Enter an actual observation date, not a future visit.');
 const existing=await tx.select({id:items.id}).from(items).where(privatePunch(s)).limit(201);if(existing.length>=200)throw blocked('This job exceeds the punch review limit.');
 const duplicates=await tx.select({id:items.id}).from(items).where(and(privateRows(s),eq(items.itemType,'industry_v1:inspection_evidence'),sql`${items.data}->>'inspectionId'=${inspection.id}`,sql`lower(btrim(${items.data}->>'reference'))=${c.reference.trim().toLowerCase()}`)).limit(1);
 if(duplicates.length)throw blocked('That actual reference is already recorded for this inspection; select its existing proof in the normal punch workflow.');
 const contract=constructionContract.inspection_evidence;let data:ReturnType<typeof contract.parse>;
 try{data=contract.parse({inspectionId:inspection.id,observed:c.observed,category:c.category,reference:c.reference,observation:c.observation});contract.validateState({status:contract.initial,data},undefined);}catch{throw blocked('Check the actual discovery observation and reference.');}
 const [proof]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:inspection_evidence',status:contract.initial,title:c.title,createdByUserId:s.actorId,data}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:proof.itemType,entityId:proof.id,action:slug+'_industry_created',metadata:{moduleSlug:slug,status:proof.status}});
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:c.title,status:'open',createdByUserId:s.actorId,data:{projectId:s.projectId,location:c.location,trade:c.trade,assigneeId:c.assigneeId,instructions:c.instructions,beforeEvidenceId:proof.id,beforeReference:c.reference,beforeObserved:c.observed,assignedBy:s.actorId}}).returning();await audit(tx,s,saved,'assigned');
 const facts={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,punchId:saved.id,evidenceId:proof.id,inspectionId:inspection.id,inspectionVersion:inspection.version,permitVersion:permit.version,title:c.title,location:c.location,trade:c.trade,assigneeId:c.assigneeId,reference:c.reference,observed:c.observed,category:c.category,observation:c.observation,instructions:c.instructions,status:'open',version:saved.version},payload=JSON.stringify(facts);
 const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:discoveryType,status:'recorded',title:'Actual field discovery and assignment',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,inputSha256:binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 return {receipt:discoveryReceipt(receipt,s,c.requestId,binding),replayed:false};
}
const discoveryGroupType='construction_punch_discovery_group_v1';
type DiscoveryGroup={requestId:string;inspectionId:string;inspectionVersion:number;permitVersion:number;location:string;observed:string;assigneeId:string;items:Omit<Discovery,'inspectionId'|'inspectionVersion'|'permitVersion'|'location'|'observed'|'assigneeId'|'confirmedActualReference'>[];confirmedActualReferences:true};
function discoveryGroupScope(s:Scope,requestId:string){return and(privateRows(s),eq(items.itemType,discoveryGroupType),sql`${items.data}->>'requestId'=${requestId}`);}
function discoveryGroupReceipt(r:Row,s:Scope,requestId:string,binding?:string){const raw=r.data.payload;if(r.createdByUserId!==s.actorId||r.data.projectId!==s.projectId||r.data.requestId!==requestId||typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.data.sha256||(binding!==undefined&&r.data.inputSha256!==binding))throw blocked('Original discovery group could not be verified.');const f=JSON.parse(raw);if(f.projectId!==s.projectId||f.actorId!==s.actorId||f.requestId!==requestId||!Array.isArray(f.items)||f.items.length<2||f.items.length>8)throw blocked('Original discovery group could not be verified.');return {id:r.id,...f};}
export function readPunchDiscoveryGroup(s:Scope,requestId:string){return db.transaction(async tx=>{await lock(tx,s);await discoveryManager(tx,s);await project(tx,s);const rows=await tx.select().from(items).where(discoveryGroupScope(s,requestId)).limit(2);if(rows.length!==1)throw missing();return {receipt:discoveryGroupReceipt(rows[0],s,requestId)};});}
export function discoverPunchGroup(s:Scope,c:DiscoveryGroup){return db.transaction(async tx=>{
 await lock(tx,s);await discoveryManager(tx,s);await project(tx,s);const binding=hash(c),prior=await tx.select().from(items).where(discoveryGroupScope(s,c.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw blocked('Original discovery group could not be verified.');return {receipt:discoveryGroupReceipt(prior[0],s,c.requestId,binding),replayed:true};}
 if(c.items.length<2||c.items.length>8||new Set(c.items.map(i=>i.requestId)).size!==c.items.length||c.items.some(i=>i.requestId===c.requestId)||new Set(c.items.map(i=>i.reference.trim().toLowerCase())).size!==c.items.length)throw blocked('Use distinct actual references and identities for two to eight field discoveries.');
 const itemsResult=[];for(const item of c.items){const command:Discovery={...item,inspectionId:c.inspectionId,inspectionVersion:c.inspectionVersion,permitVersion:c.permitVersion,location:c.location,observed:c.observed,assigneeId:c.assigneeId,confirmedActualReference:true};const r=await discoverPunchLocked(tx,s,command);if(r.replayed)throw blocked('An individual discovery already exists. Recover it separately before creating a new group.');itemsResult.push(r.receipt);}
 const f={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,inspectionId:c.inspectionId,inspectionVersion:c.inspectionVersion,permitVersion:c.permitVersion,location:c.location,observed:c.observed,assigneeId:c.assigneeId,items:itemsResult},payload=JSON.stringify(f);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:discoveryGroupType,status:'recorded',title:'Actual onsite discovery group',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,inputSha256:binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 return {receipt:discoveryGroupReceipt(saved,s,c.requestId,binding),replayed:false};
});}

// Cross-job daily desk: same native punch rows, with no unassigned worker visibility.
type AgendaScope=Omit<Scope,'projectId'>;
type AgendaRow={id:string;projectId:string;jobTitle:string;title:string;version:number;status:string;location:string;trade:string;assigneeId:string;instructions:string;beforeReference:string;afterReference:string|null;reviewNote:string|null;submittedBy:string|null;openBlockerId:string|null;blockerReason:string|null;blockerReportedBy:string|null;workDueOn:string|null;workPriority:string|null;workPlanResponse:string|null};
export async function listPunchAgenda(s:AgendaScope){
  const result=await db.execute<AgendaRow>(sql`
    SELECT punch.id,job.id AS "projectId",job.title AS "jobTitle",punch.title,punch.version,punch.status,
      punch.data->>'location' AS location,punch.data->>'trade' AS trade,punch.data->>'assigneeId' AS "assigneeId",
      punch.data->>'instructions' AS instructions,punch.data->>'beforeReference' AS "beforeReference",
      punch.data->>'afterReference' AS "afterReference",punch.data->>'reviewNote' AS "reviewNote",punch.data->>'submittedBy' AS "submittedBy",punch.data->>'openBlockerId' AS "openBlockerId",punch.data->>'blockerReason' AS "blockerReason",punch.data->>'blockerReportedBy' AS "blockerReportedBy",punch.data->>'workDueOn' AS "workDueOn",punch.data->>'workPriority' AS "workPriority",punch.data->>'workPlanResponse' AS "workPlanResponse"
    FROM module_workflow_items punch JOIN module_workflow_items job ON job.id::text=punch.data->>'projectId'
    WHERE punch.tenant_id=${s.tenantId} AND punch.module_slug=${slug} AND punch.item_type=${kind} AND punch.deleted_at IS NULL
      AND job.tenant_id=punch.tenant_id AND job.module_slug=punch.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
      AND punch.status IN ('open','rework','ready') AND (${s.manager} OR punch.data->>'assigneeId'=${s.actorId})
    ORDER BY CASE WHEN punch.data->>'openBlockerId' IS NOT NULL THEN 0 WHEN punch.status='rework' THEN 1 WHEN punch.status='ready' THEN 2 ELSE 3 END,CASE WHEN punch.data->>'workPriority'='urgent' THEN 0 ELSE 1 END,nullif(punch.data->>'workDueOn','') NULLS LAST,punch.created_at,punch.id LIMIT 201`);
  const rows=result.rows.slice(0,200).map(({submittedBy,blockerReportedBy,...r})=>({...r,ownAssignment:r.assigneeId===s.actorId,canSubmit:r.assigneeId===s.actorId&&['open','rework'].includes(r.status)&&!r.openBlockerId,
    canResolveBlocker:s.manager&&!!r.openBlockerId&&r.assigneeId!==s.actorId&&blockerReportedBy!==s.actorId,
    canReview:s.manager&&r.status==='ready'&&r.assigneeId!==s.actorId&&submittedBy!==s.actorId}));
  return {rows,truncated:result.rows.length>200};
}
export async function listPunchAgendaProof(s:Scope,id:string,version:number){
  return db.transaction(async tx=>{
    await lock(tx,s);
    const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,id))).limit(1);
    if(!row||row.data.assigneeId!==s.actorId)throw missing();
    if(row.version!==version||row.data.openBlockerId||!['open','rework'].includes(row.status))throw blocked('The assignment changed. Refresh the daily desk.');
    const before=await resolveProof(tx,s,String(row.data.beforeEvidenceId));
    let minimum=before.recordedAt;
    if(row.status==='rework')minimum=Math.max(minimum,(await resolveProof(tx,s,String(row.data.lastReturnedEvidenceId))).recordedAt);
    for(const marker of [{id:row.data.lastReopenId,kind:decisionType,state:'reopened'},{id:row.data.lastHandoffId,kind:handoffType,state:'recorded'},{id:row.data.lastBlockerResolutionId,kind:blockerType,state:'resolved'}]){
      if(!marker.id)continue;
      const result=await tx.execute<{recordedAt:number}>(sql`SELECT (extract(epoch FROM ${items.createdAt})*1000000)::double precision AS "recordedAt"
        FROM ${items} WHERE ${privateRows(s)} AND ${items.itemType}=${marker.kind} AND ${items.status}=${marker.state}
        AND ${items.id}=${String(marker.id)} AND ${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'punchId'=${id}`);
      if(!Number.isFinite(result.rows[0]?.recordedAt))throw blocked('The current assignment marker is unavailable.');
      minimum=Math.max(minimum,result.rows[0].recordedAt);
    }
    const result=await tx.execute<{id:string;title:string;reference:string;observed:string}>(sql`
      SELECT proof.id,proof.title,proof.data->>'reference' AS reference,proof.data->>'observed' AS observed
      FROM module_workflow_items proof JOIN module_workflow_items inspection ON inspection.id::text=proof.data->>'inspectionId'
      JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
      WHERE proof.tenant_id=${s.tenantId} AND proof.module_slug=${slug} AND proof.created_by_user_id=${s.actorId}
      AND proof.item_type='industry_v1:inspection_evidence' AND proof.status='recorded' AND proof.deleted_at IS NULL
      AND proof.data->>'category' IN ('photo_reference','report_reference','correction') AND nullif(btrim(proof.data->>'reference'),'') IS NOT NULL
      AND inspection.tenant_id=proof.tenant_id AND inspection.module_slug=proof.module_slug AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
      AND permit.tenant_id=proof.tenant_id AND permit.module_slug=proof.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL AND permit.data->>'projectId'=${s.projectId}
      AND (extract(epoch FROM proof.created_at)*1000000)::double precision>${minimum} AND proof.data->>'observed'>=${before.observed}
      ORDER BY proof.created_at DESC,proof.id LIMIT 101`);
    return {id,version,proofs:result.rows.slice(0,100),truncated:result.rows.length>100};
  });
}

// Internal punch due-date coordination: no official inspection date, external
// reminder, acceptance or change to recorded before/after evidence.
type PunchScheduleCommand={requestId:string;expectedVersion:number;expectedPlanId:string|null}&(
 {action:'plan';dueOn:string;priority:'routine'|'urgent';note:string;confirmedInternal:true}|
 {action:'respond';decision:'can_meet'|'needs_coordination';note:string;confirmedInternal:true});
type ScheduleFact={projectId:string;punchId:string;actorId:string;assigneeId:string;command:PunchScheduleCommand;nativeVersion:number};
const scheduleRows=(s:Scope,id:string)=>and(privateRows(s),eq(items.itemType,scheduleType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'punchId'=${id}`);
const validScheduleDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
async function scheduleContext(tx:Tx,s:Scope,id:string){
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw missing();
 const [m]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).limit(1).for('share');if(!m||m.role==='viewer'||s.manager&&!(access.accessLevel==='manager'||['owner','admin'].includes(m.role)))throw missing();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const [job]=await tx.select().from(items).where(and(privateRows(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
 const [row]=await tx.select().from(items).where(and(privatePunch(s),eq(items.id,id))).limit(1);if(!row||!job||!s.manager&&row.data.assigneeId!==s.actorId)throw missing();
 const events=await tx.select().from(items).where(scheduleRows(s,id)).orderBy(items.createdAt,items.id).limit(81);if(events.length>80)throw blocked('Punch schedule history limit reached.');
 const history=events.map(r=>{const p=r.data.payload;if(typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==r.data.sha256||r.version!==1)throw blocked('Stored due-date history invalid.');let f:ScheduleFact;try{f=JSON.parse(p);}catch{throw blocked('Stored due-date history invalid.');}
  if(f?.projectId!==s.projectId||f.punchId!==id||r.createdByUserId!==f.actorId||f.command?.requestId!==r.data.requestId||r.status!==f.command.action||f.nativeVersion!==f.command.expectedVersion+1||f.command.confirmedInternal!==true||f.command.action==='respond'&&f.assigneeId!==f.actorId||f.command.action==='plan'&&!validScheduleDay(f.command.dueOn))throw blocked('Stored due-date history invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 if(new Set(history.map(e=>e.f.command.requestId)).size!==history.length)throw blocked('Stored due-date requests invalid.');
 const currentId=row.data.workPlanId??null,plan=currentId===null?undefined:history.find(e=>e.id===currentId),responseId=row.data.workPlanResponseId??null,response=responseId===null?undefined:history.find(e=>e.id===responseId);
 if(currentId!==null&&(!plan||plan.f.command.action!=='plan'||plan.f.assigneeId!==row.data.assigneeId||plan.f.command.dueOn!==row.data.workDueOn||plan.f.command.priority!==row.data.workPriority||plan.f.command.note!==row.data.workPlanNote)||
 responseId!==null&&(!response||response.f.command.action!=='respond'||response.f.command.expectedPlanId!==currentId||response.f.assigneeId!==row.data.assigneeId||response.f.command.decision!==row.data.workPlanResponse||response.f.command.note!==row.data.workPlanResponseNote))throw blocked('Current native due-date plan could not be verified.');
 const open=job.status==='active'&&['open','rework'].includes(row.status);
 let workerAvailable=false;if(s.manager&&open&&typeof row.data.assigneeId==='string'){
  const [worker]=await tx.select({role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,row.data.assigneeId),eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).limit(1).for('share');
  if(worker&&worker.role!=='viewer'){await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${row.data.assigneeId} AND m.slug=${slug} FOR SHARE OF a`);const a=await resolveTenantModuleAccess(row.data.assigneeId,s.tenantId,slug,{requireTenantGrants:true});workerAvailable=a.hasAccess&&!a.viaPlatformRole&&['user','manager'].includes(a.accessLevel);}
 }
 const canPlan=s.manager&&open&&workerAvailable,canRespond=!!plan&&open&&row.data.assigneeId===s.actorId&&!response;
 return {job,row,history,currentId,canPlan,canRespond};
}
function scheduleView(s:Scope,id:string,b:Awaited<ReturnType<typeof scheduleContext>>){return {projectId:s.projectId,punchId:id,title:b.row.title,version:b.row.version,status:b.row.status,targetDate:b.job.data.targetDate,planId:b.currentId,dueOn:b.row.data.workDueOn??null,priority:b.row.data.workPriority??null,planNote:b.row.data.workPlanNote??null,response:b.row.data.workPlanResponse??null,responseNote:b.row.data.workPlanResponseNote??null,canPlan:b.canPlan,canRespond:b.canRespond,history:b.history.filter(e=>s.manager||e.f.assigneeId===s.actorId).map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,nativeVersion:e.f.nativeVersion,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
export function readPunchSchedule(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return scheduleView(s,id,await scheduleContext(tx,s,id));});}
export function writePunchSchedule(s:Scope,id:string,c:PunchScheduleCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await scheduleContext(tx,s,id),prior=b.history.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw blocked('Original schedule request differs.');return scheduleView(s,id,b);}
 if(b.row.version!==c.expectedVersion||c.expectedPlanId!==b.currentId||b.history.length>=80||!(c.action==='plan'?b.canPlan:b.canRespond))throw blocked('Current punch assignment or date plan changed. Reload first.');
 if(c.action==='plan'){
  const target=String(b.job.data.targetDate??'');if(!validScheduleDay(c.dueOn)||c.dueOn<new Date().toISOString().slice(0,10)||validScheduleDay(target)&&c.dueOn>target)throw blocked('Choose an actual internal date from today through the recorded project target (if present).');
  if(b.row.data.workDueOn===c.dueOn&&b.row.data.workPriority===c.priority&&b.row.data.workPlanNote===c.note)throw blocked('No actual scheduling change was entered.');
 }
 const fact:ScheduleFact={projectId:s.projectId,punchId:id,actorId:s.actorId,assigneeId:String(b.row.data.assigneeId),command:c,nativeVersion:b.row.version+1},payload=JSON.stringify(fact);
 const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:scheduleType,title:'Internal punch work date coordination',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,punchId:id,requestId:c.requestId,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 const data={...b.row.data};if(c.action==='plan'){Object.assign(data,{workPlanId:event.id,workDueOn:c.dueOn,workPriority:c.priority,workPlanNote:c.note});delete data.workPlanResponse;delete data.workPlanResponseNote;delete data.workPlanResponseId;}
 else Object.assign(data,{workPlanResponseId:event.id,workPlanResponse:c.decision,workPlanResponseNote:c.note});
 const [saved]=await tx.update(items).set({data,version:b.row.version+1,updatedAt:new Date()}).where(and(privatePunch(s),eq(items.id,id),eq(items.version,b.row.version),eq(items.status,b.row.status))).returning();if(!saved)throw blocked('Native punch work changed.');
 await audit(tx,s,saved,'schedule_'+c.action);return scheduleView(s,id,await scheduleContext(tx,s,id));
});}
