import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {constructionContract} from './construction.js';
import {crewResourceLabels} from './construction-resource-scheduling.js';
import {z} from 'zod';

const slug='permit-warranty';
const type='construction_crew_dispatch_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
export type Appointment={requestId:string;milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;assignmentNote:string};
type Replacement={id:string;expectedVersion:number;reason:string;expectedMilestoneVersion?:number;reviewSha256?:string};
export const crewFieldBlockReasons=['access_unavailable','materials_required','unsafe_to_continue','prior_work_incomplete'] as const;
type Action={action:'report_blocker';expectedVersion:number;expectedMilestoneVersion:number;reasonCode:typeof crewFieldBlockReasons[number];reason:string}|{action:'acknowledge';expectedVersion:number}|{action:'cancel';expectedVersion:number;reason:string};
export class DispatchError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new DispatchError(404,'Crew appointment or milestone not found.');
const blocked=(message:string)=>new DispatchError(409,message);
const active=(status:string)=>status==='scheduled'||status==='acknowledged';
const matchTenant=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const matchDispatch=(s:Scope)=>and(matchTenant(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function view(r:Row,s:Scope,dependencyBlocked=false){
  const {requestId:_,inputDigest:__,...data}=r.data;
  return {id:r.id,title:r.title,status:r.status,version:r.version,data,
    canAcknowledge:r.status==='scheduled'&&r.data.assigneeId===s.actorId&&!dependencyBlocked,dependencyBlocked,canReportBlocker:r.status==='acknowledged'&&r.data.assigneeId===s.actorId,
    canRecover:s.manager&&r.status==='field_blocked'&&r.data.assigneeId!==s.actorId,canChange:s.manager&&active(r.status)};
}
async function checkProject(tx:Tx,s:Scope){
  const [p]=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!p)throw missing();
}
async function milestone(tx:Tx,s:Scope,id:string){
  const [r]=await tx.select().from(items).where(and(matchTenant(s),eq(items.id,id),eq(items.itemType,'industry_v1:crew_milestone'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  if(!r)throw missing();
  if(r.status==='complete'||r.status==='blocked')throw blocked('Only scheduled or in-progress milestones can receive a crew appointment.');
  return r;
}
// A manager explicitly releases the exact named resources before changing the
// native crew slot. Ordinary appointments without resource holds are unchanged.
async function requireReleasedResources(tx:Tx,s:Scope,id:string){
 const [held]=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.itemType,'construction_resource_slot_v1'),eq(items.status,'held'),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`)).limit(1);
 if(held)throw blocked('Release this appointment’s named resource allocations in the resource desk before changing its slot.');
}
async function getAppointment(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(matchDispatch(s),eq(items.id,id))).limit(1);
  if(!row||(!s.manager&&row.data.assigneeId!==s.actorId))throw missing();
  return row;
}
function timeBounds(startsAt:string,endsAt:string){
  const start=Date.parse(startsAt),end=Date.parse(endsAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>16*3600000)
    throw blocked('Choose a positive on-site appointment of no more than 16 hours.');
}
async function audit(tx:Tx,s:Scope,r:Row,stage:string){
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:r.id,
    action:'permit_crew_dispatch_'+stage,metadata:{projectId:s.projectId,version:r.version}});
}
export async function listCrewDispatch(s:Scope){
  return db.transaction(async tx=>{
    await lock(tx,s);
    if(s.manager)await checkProject(tx,s);
    const rows=await tx.select().from(items).where(and(matchDispatch(s),
      s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`))
      .orderBy(sql`case when ${items.status}='field_blocked' then 0 when ${items.status} in ('scheduled','acknowledged') then 1 else 2 end`,sql`${items.data}->>'startsAt'`,items.id).limit(201);
    if(rows.length>200)throw blocked('This job exceeds the crew dispatch review limit.');
    const graph=await dependencyGraph(tx,s);
    const relevant=rows.filter(row=>row.status==='scheduled'&&graph.current.has(String(row.data.milestoneId)));
    const blockedIds=new Set<string>();
    for(const row of relevant)if(!(await configuredReadiness(tx,s,String(row.data.milestoneId),graph)).ready)blockedIds.add(row.id);
    const allocations=await crewResourceLabels(tx,s,rows);
    return rows.map(row=>({...view(row,s,blockedIds.has(row.id)),...allocations.get(row.id)}));
  });
}
export async function scheduleCrew(s:Scope,c:Appointment,replacing?:Replacement){
  if(!s.manager)throw new DispatchError(403,'A manager assigns or reschedules field crew.');
  timeBounds(c.startsAt,c.endsAt);
  await db.transaction(tx=>checkProject(tx,s));
  const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  return db.transaction(async tx=>{await lock(tx,s);return scheduleCrewLocked(tx,s,c,replacing);});
}
async function scheduleCrewLocked(tx:Tx,s:Scope,c:Appointment,replacing?:Replacement){
    const inputDigest=createHash('sha256').update(JSON.stringify({c,replacing:replacing??null}),'utf8').digest('hex');
    const [prior]=await tx.select().from(items).where(and(matchDispatch(s),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){
      if(prior.data.inputDigest!==inputDigest||prior.createdByUserId!==s.actorId)throw blocked('This appointment request was already used.');
      return {appointment:view(prior,s),replayed:true};
    }
    const m=await milestone(tx,s,c.milestoneId);
    const old=replacing?await getAppointment(tx,s,replacing.id):undefined;
    if(replacing&&old&&(old.version!==replacing.expectedVersion||old.data.milestoneId!==c.milestoneId||
      (replacing.expectedMilestoneVersion===undefined?!active(old.status):
        old.status!=='field_blocked'||m.version!==replacing.expectedMilestoneVersion||old.data.fieldBlockedBy===s.actorId)))
      throw blocked('This appointment changed. Reload before replacing it.');
    if(old){await requireReleasedResources(tx,s,old.id);if(old.status==='field_blocked'){const corrective=await blockerTaskState(tx,s,old);if(corrective&&!corrective.ready)throw blocked('Complete the recorded corrective milestone with actual proof before replacing this blocked visit.');}}
    if(replacing?.expectedMilestoneVersion!==undefined&&Date.parse(c.startsAt)<Date.now())
      throw blocked('Choose a future successor visit.');
    if(replacing?.reviewSha256){
      await eligibleParticipant(tx,s,s.actorId,true);await eligibleParticipant(tx,s,c.assigneeId,false);
      const reviewed=await reviewCrewWindowLocked(tx,s,{milestoneId:c.milestoneId,assigneeId:c.assigneeId,startsAt:c.startsAt,endsAt:c.endsAt,
        replacing:{id:replacing.id,expectedVersion:replacing.expectedVersion,expectedMilestoneVersion:replacing.expectedMilestoneVersion}});
      if(reviewed.recoverySha256!==replacing.reviewSha256||!reviewed.recoveryReady)throw blocked('The exact reviewed blocker, worker window or prerequisite changed. Review the successor again.');
    }
    {
      const [warranty]=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.itemType,'construction_warranty_service_v1'),
        sql`${items.status} in ('assigned','arrived','proof_submitted')`,sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
        sql`(${items.data}->>'startsAt') < ${c.endsAt} AND (${items.data}->>'endsAt') > ${c.startsAt}`)).limit(1);
      if(warranty)throw blocked('The worker already has a warranty visit during this time.');
    }
    const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId))).limit(1);
    if(!member||member.role==='viewer')throw blocked('Choose a team member with Permit & Warranty write access.');
    const [existingMilestone]=await tx.select({id:items.id}).from(items).where(and(matchDispatch(s),
      sql`${items.status} in ('scheduled','acknowledged','field_blocked')`,sql`${items.data}->>'milestoneId'=${m.id}`,
      old?sql`${items.id}<>${old.id}`:undefined)).limit(1);
    if(existingMilestone)throw blocked('This milestone already has an active or blocked appointment. Review that appointment instead.');
    const [overlap]=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.itemType,type),
      sql`${items.status} in ('scheduled','acknowledged')`,sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
      sql`(${items.data}->>'startsAt') < ${c.endsAt} AND (${items.data}->>'endsAt') > ${c.startsAt}`,
      old?sql`${items.id}<>${old.id}`:undefined)).limit(1);
    if(overlap)throw blocked('That worker already has an appointment during this time.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,title:m.title,status:'scheduled',
      createdByUserId:s.actorId,data:{...c,projectId:s.projectId,workArea:String(m.data.workArea),crew:String(m.data.crew),
        scheduledBy:s.actorId,scheduledAt:new Date().toISOString(),replacesId:old?.id??null,recoveredFromBlocker:old?.status==='field_blocked',
        reviewedMilestoneVersion:replacing?.expectedMilestoneVersion??null,...(replacing?.reviewSha256?{recoveryReviewSha256:replacing.reviewSha256}:{}),inputDigest}}).returning();
    if(old&&replacing){
      const [replaced]=await tx.update(items).set({status:'replaced',version:old.version+1,updatedAt:new Date(),data:{...old.data,
        replacedBy:s.actorId,replacedAt:new Date().toISOString(),replacementId:saved.id,replacementReason:replacing.reason}})
        .where(and(matchDispatch(s),eq(items.id,old.id),eq(items.version,old.version))).returning();
      if(!replaced)throw blocked('This appointment changed. Reload before replacing it.');
      await audit(tx,s,replaced,'replaced');
    }
    await audit(tx,s,saved,'scheduled');
    return {appointment:view(saved,s),replayed:false};
}
type DispatchBatchItem={projectId:string;expectedMilestoneVersion:number;appointment:Appointment};
type DispatchBatch={batchId:string;items:DispatchBatchItem[]};
const batchDispatchType='construction_crew_batch_dispatch_v1';
async function dispatchBatchReviewLocked(tx:Tx,s:Scope,body:DispatchBatch){
 await eligibleParticipant(tx,s,s.actorId,true);
 const selected=body.items;
 if(selected.length<2||selected.length>10||new Set(selected.map(r=>r.appointment.milestoneId)).size!==selected.length||
  new Set(selected.map(r=>r.appointment.requestId)).size!==selected.length)throw blocked('Choose two to ten distinct native milestones and request identities.');
 const reviewed=[];
 for(const r of selected){
  const c=r.appointment,job={...s,projectId:r.projectId};timeBounds(c.startsAt,c.endsAt);
  if(Date.parse(c.startsAt)<Date.now())throw blocked('Choose a future internal visit window.');
  await eligibleParticipant(tx,job,c.assigneeId,false);
  if(selected.some(other=>other!==r&&other.appointment.assigneeId===c.assigneeId&&other.appointment.startsAt<c.endsAt&&other.appointment.endsAt>c.startsAt))
   throw blocked('Two proposed visits overlap for the same worker.');
  const [project]=await tx.select({id:items.id,title:items.title,status:items.status}).from(items).where(and(matchTenant(job),eq(items.id,r.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!project||project.status!=='active')throw blocked('Choose an active native job.');
  const pre=await reviewCrewWindowLocked(tx,job,c),dependency=await configuredReadiness(tx,job,c.milestoneId,await dependencyGraph(tx,job));
  if(pre.milestone.version!==r.expectedMilestoneVersion||pre.milestone.stage!=='available_for_internal_review'||pre.windowStatus!=='no_recorded_overlap'||!dependency.ready||
   !pre.milestone.planning||c.startsAt.slice(0,10)<pre.milestone.planning.start||c.endsAt.slice(0,10)>pre.milestone.planning.due)
   throw blocked('One visit has changed, is outside its recorded milestone dates, has an incomplete predecessor, or has conflicting or unverified assignments.');
  reviewed.push({projectId:project.id,projectTitle:project.title,milestone:pre.milestone,appointment:c,dependencySha256:proofDigest(dependency.completion)});
 }
 return {items:reviewed,reviewSha256:proofDigest({body,reviewed})};
}
export async function listBatchDispatchCandidates(tenantId:string,actorId:string){
 const s={tenantId,actorId,manager:true,projectId:''};
 return db.transaction(async tx=>{
  await lock(tx,s);await eligibleParticipant(tx,s,actorId,true);
  const rows=await tx.execute<{projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;version:number;plannedStart:string;plannedDue:string}>(sql`
   SELECT p.id AS "projectId",p.title AS "projectTitle",m.id AS "milestoneId",m.title AS "milestoneTitle",m.version,
     m.data->>'start' AS "plannedStart",m.data->>'due' AS "plannedDue"
   FROM module_workflow_items m JOIN module_workflow_items p ON p.id::text=m.data->>'projectId' AND p.tenant_id=m.tenant_id AND p.module_slug=m.module_slug
    AND p.item_type='industry_v1:project' AND p.status='active' AND p.deleted_at IS NULL
   WHERE m.tenant_id=${tenantId} AND m.module_slug=${slug} AND m.item_type='industry_v1:crew_milestone' AND m.status IN ('scheduled','in_progress') AND m.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM module_workflow_items a WHERE a.tenant_id=m.tenant_id AND a.module_slug=m.module_slug AND a.item_type=${type}
      AND a.deleted_at IS NULL AND a.status IN ('scheduled','acknowledged','field_blocked') AND a.data->>'milestoneId'=m.id::text AND a.data->>'projectId'=p.id::text)
   ORDER BY m.data->>'due',m.id LIMIT 201`);
  const roster=await tx.select({id:users.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
   .where(and(eq(tenantUsers.tenantId,tenantId),eq(users.status,'active'),isNull(users.deletedAt),sql`${tenantUsers.role}<>'viewer'`,eq(users.platformRole,'user')))
   .orderBy(users.name,users.id).limit(101);
  const team=[];for(const worker of roster.slice(0,100)){try{await eligibleParticipant(tx,s,worker.id,false);team.push(worker);}catch(e){if(!(e instanceof DispatchError))throw e;}}
  return {milestones:rows.rows.slice(0,200),team,truncated:rows.rows.length>200||roster.length>100};
 });
}
export async function reviewBatchDispatch(tenantId:string,actorId:string,body:DispatchBatch){
 const s={tenantId,actorId,manager:true,projectId:''};
 return db.transaction(async tx=>{await lock(tx,s);return dispatchBatchReviewLocked(tx,s,body);});
}
export async function applyBatchDispatch(tenantId:string,actorId:string,body:DispatchBatch,reviewSha256:string){
 const s={tenantId,actorId,manager:true,projectId:''};
 return db.transaction(async tx=>{
  await lock(tx,s);await eligibleParticipant(tx,s,actorId,true);
  const inputSha256=proofDigest({body,reviewSha256});
  const prior=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,batchDispatchType),sql`${items.data}->>'batchId'=${body.batchId}`)).limit(2);
  if(prior.length){
   const r=prior[0],payload=r.data.payload;
   if(prior.length!==1||r.createdByUserId!==actorId||r.data.inputSha256!==inputSha256||typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256)
    throw blocked('This exact batch receipt could not be verified.');
   const receipt=JSON.parse(payload);
   if(receipt.batchId!==body.batchId||receipt.inputSha256!==inputSha256||!Array.isArray(receipt.appointments)||receipt.appointments.length!==body.items.length)throw blocked('This exact batch receipt could not be verified.');
   return {receipt:{...receipt,id:r.id},replayed:true};
  }
  const current=await dispatchBatchReviewLocked(tx,s,body);
  if(current.reviewSha256!==reviewSha256)throw blocked('One reviewed source changed. Review the whole batch again.');
  const appointments=[];
  for(const x of body.items){
   const result=await scheduleCrewLocked(tx,{...s,projectId:x.projectId},x.appointment);
   if(result.replayed)throw blocked('An appointment identity was already used. Recover its original selection.');
   appointments.push({projectId:x.projectId,id:result.appointment.id,version:result.appointment.version,requestId:x.appointment.requestId,
    milestoneId:x.appointment.milestoneId,assigneeId:x.appointment.assigneeId,startsAt:x.appointment.startsAt,endsAt:x.appointment.endsAt});
  }
  const receipt={batchId:body.batchId,inputSha256,reviewSha256,appointments},payload=JSON.stringify(receipt);
  const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:batchDispatchType,title:'Reviewed internal crew batch dispatch',status:'recorded',createdByUserId:actorId,
   data:{batchId:body.batchId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
  if(!saved)throw blocked('The exact batch receipt was not confirmed.');
  return {receipt:{...receipt,id:saved.id},replayed:false};
 });
}
export async function changeCrew(s:Scope,id:string,c:Action){
  if(c.action==='cancel'&&!s.manager)throw new DispatchError(403,'A manager cancels field appointments.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    const row=await getAppointment(tx,s,id);
    if(c.action==='report_blocker'){
      if(row.data.assigneeId!==s.actorId)throw new DispatchError(403,'Only the assigned worker can report this blocker.');
      const m=await nativeMilestone(tx,s,String(row.data.milestoneId));
      if(!m)throw missing();
      if(row.status==='field_blocked'&&row.data.fieldBlockedBy===s.actorId&&row.data.fieldBlockedFromVersion===c.expectedVersion&&
        row.data.fieldBlockedMilestoneVersion===c.expectedMilestoneVersion&&row.data.fieldBlockCode===c.reasonCode&&row.data.fieldBlockReason===c.reason)
        return view(row,s);
      if(row.version!==c.expectedVersion||m.version!==c.expectedMilestoneVersion||row.status!=='acknowledged'||!['scheduled','in_progress'].includes(m.status))
        throw blocked('The acknowledged appointment or current field milestone changed. Reopen it before reporting a blocker.');
      const at=new Date();
      const [saved]=await tx.update(items).set({status:'field_blocked',version:row.version+1,updatedAt:at,data:{...row.data,
        fieldBlockedBy:s.actorId,fieldBlockedAt:at.toISOString(),fieldBlockedFromVersion:row.version,fieldBlockedMilestoneVersion:m.version,
        fieldBlockCode:c.reasonCode,fieldBlockReason:c.reason,...(row.data.fieldBlockResolutionId?{fieldBlockResolvedAt:null,fieldBlockResolutionReference:null,fieldBlockResolutionReason:null,fieldBlockResolutionId:null}:{})}})
        .where(and(matchDispatch(s),eq(items.id,id),eq(items.version,row.version))).returning();
      if(!saved)throw blocked('The exact appointment changed.');
      await audit(tx,s,saved,'field_blocked');
      return view(saved,s);
    }
    if(row.version!==c.expectedVersion)throw blocked('This appointment changed. Reload before retrying.');
    if(c.action==='acknowledge'&&row.data.assigneeId!==s.actorId)throw new DispatchError(403,'Only the assigned worker can acknowledge this appointment.');
    if(!active(row.status)||(c.action==='acknowledge'&&row.status!=='scheduled'))throw blocked('This appointment is no longer at that stage.');
    if(c.action==='cancel')await requireReleasedResources(tx,s,row.id);
    const dependency=c.action==='acknowledge'?await configuredReadiness(tx,s,String(row.data.milestoneId),await dependencyGraph(tx,s)):null;
    if(dependency&&!dependency.ready)throw blocked('The recorded milestone predecessor is not complete. This dispatch is still unconfirmed.');
    const proof=dependency?.completion[0];
    const completionBinding:Row['data']=proof?{dependencyLinkId:proof.linkId,predecessorId:proof.predecessorId,
      predecessorVersion:proof.predecessorVersion,predecessorCompletionSha256:proof.completionSha256,
      predecessorChainSha256:proofDigest(dependency!.completion)}:{};
    const status=c.action==='acknowledge'?'acknowledged':'cancelled';
    const data=c.action==='acknowledge'?{...row.data,acknowledgedBy:s.actorId,acknowledgedAt:new Date().toISOString(),...completionBinding}:
      {...row.data,cancelledBy:s.actorId,cancelledAt:new Date().toISOString(),cancellationReason:c.reason};
    const [saved]=await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()})
      .where(and(matchDispatch(s),eq(items.id,id),eq(items.version,row.version))).returning();
    if(!saved)throw blocked('This appointment changed. Reload before retrying.');
    await audit(tx,s,saved,status);
    return view(saved,s);
  });
}

type Preflight={milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;replacing?:{id:string;expectedVersion:number;expectedMilestoneVersion?:number}};
type PreflightRow={id:string;version:number;kind:'crew'|'warranty_service';status:string;projectId:string|null;projectTitle:string|null;
  workTitle:string|null;startsAt:string|null;endsAt:string|null};
const actualInstant=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return false;
  const dt=new Date(v);return Number.isFinite(+dt)&&dt.toISOString()===v;
};
const calendar=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const day=new Date(v+'T00:00:00Z');return Number.isFinite(+day)&&day.toISOString().slice(0,10)===v;
};
type AgendaRow={project:string|null;milestone:string|null;worker:string|null;status:'scheduled'|'acknowledged'|'field_blocked';startsAt:string|null;endsAt:string|null};
/** One UTC day of current internal dispatch across this tenant's projects. No scheduling side effects. */
export async function readCrewAgenda(tenantId:string,date:string){
  const startsAt=date+'T00:00:00.000Z',endsAt=new Date(Date.parse(startsAt)+86_400_000).toISOString();
  const result=await db.execute<AgendaRow>(sql`
    SELECT job.title AS project,work.title AS milestone,worker.name AS worker,assignment.status,
      assignment.data->>'startsAt' AS "startsAt",assignment.data->>'endsAt' AS "endsAt"
    FROM module_workflow_items assignment
    LEFT JOIN module_workflow_items job ON job.id::text=assignment.data->>'projectId' AND job.tenant_id=assignment.tenant_id
      AND job.module_slug=assignment.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
    LEFT JOIN module_workflow_items work ON work.id::text=assignment.data->>'milestoneId' AND work.tenant_id=assignment.tenant_id
      AND work.module_slug=assignment.module_slug AND work.item_type='industry_v1:crew_milestone' AND work.deleted_at IS NULL
      AND work.data->>'projectId'=job.id::text
    LEFT JOIN users worker ON worker.id=assignment.data->>'assigneeId' AND worker.status='active'
      AND worker.deleted_at IS NULL AND worker.platform_role='user' AND EXISTS (
        SELECT 1 FROM tenant_users membership WHERE membership.user_id=worker.id AND membership.tenant_id=assignment.tenant_id
          AND membership.role IN ('owner','admin','member'))
    WHERE assignment.tenant_id=${tenantId} AND assignment.module_slug=${slug} AND assignment.deleted_at IS NULL
      AND assignment.item_type=${type} AND assignment.status IN ('scheduled','acknowledged','field_blocked')
      AND assignment.data->>'startsAt'<${endsAt} AND assignment.data->>'endsAt'>${startsAt}
    ORDER BY assignment.data->>'startsAt',assignment.id LIMIT 201`);
  if(result.rows.length>200)throw blocked('This day exceeds the crew agenda review limit. Open an individual project instead.');
  const appointments=[];
  let unverified=0;
  for(const row of result.rows){
    if(!row.project?.trim()||!row.milestone?.trim()||!actualInstant(row.startsAt)||!actualInstant(row.endsAt)||
      row.startsAt>=row.endsAt||Date.parse(row.endsAt)-Date.parse(row.startsAt)>16*3600000){
      unverified++;continue;
    }
    appointments.push({project:row.project,milestone:row.milestone,worker:row.worker?.trim()||null,
      status:row.status,startsAt:row.startsAt,endsAt:row.endsAt});
  }
  return {date,appointments,unverified};
}
type WeekRow=PreflightRow&{milestoneId:string|null;workerId:string|null;workerName:string|null};
/** Bounded internal cross-job planning; never reserves time or infers availability. */
export async function readCrewWeek(tenantId:string,actorId:string,date:string){
  const start=date+'T00:00:00.000Z',end=new Date(Date.parse(start)+7*86_400_000).toISOString();
  return db.transaction(async tx=>{
    await lock(tx,{tenantId,actorId,projectId:'',manager:true});
    const result=await tx.execute<WeekRow>(sql`
      SELECT assignment.id,assignment.version,assignment.status,job.id AS "projectId",job.title AS "projectTitle",
        CASE WHEN work.id IS NULL THEN NULL WHEN assignment.item_type='construction_warranty_service_v1' THEN 'Warranty service visit' ELSE work.title END AS "workTitle",
        CASE WHEN assignment.item_type=${type} THEN 'crew' ELSE 'warranty_service' END AS kind,
        work.id AS "milestoneId",worker.id AS "workerId",worker.name AS "workerName",
        assignment.data->>'startsAt' AS "startsAt",assignment.data->>'endsAt' AS "endsAt"
      FROM module_workflow_items assignment
      LEFT JOIN module_workflow_items job ON job.id::text=assignment.data->>'projectId' AND job.tenant_id=assignment.tenant_id
        AND job.module_slug=assignment.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
      LEFT JOIN module_workflow_items work ON work.tenant_id=assignment.tenant_id AND work.module_slug=assignment.module_slug
        AND work.deleted_at IS NULL AND work.data->>'projectId'=job.id::text AND
        ((assignment.item_type=${type} AND work.id::text=assignment.data->>'milestoneId' AND work.item_type='industry_v1:crew_milestone')
          OR (assignment.item_type='construction_warranty_service_v1' AND work.id::text=assignment.data->>'claimId' AND work.item_type='industry_v1:warranty'))
      LEFT JOIN users worker ON worker.id=assignment.data->>'assigneeId' AND worker.status='active'
        AND worker.deleted_at IS NULL AND worker.platform_role='user' AND EXISTS (
          SELECT 1 FROM tenant_users membership WHERE membership.user_id=worker.id AND membership.tenant_id=assignment.tenant_id
          AND membership.role IN ('owner','admin','member'))
      WHERE assignment.tenant_id=${tenantId} AND assignment.module_slug=${slug} AND assignment.deleted_at IS NULL
        AND ((assignment.item_type=${type} AND assignment.status IN ('scheduled','acknowledged','field_blocked')) OR
          (assignment.item_type='construction_warranty_service_v1' AND assignment.status IN ('assigned','arrived','proof_submitted')))
        AND ((assignment.data->>'startsAt'<${end} AND assignment.data->>'endsAt'>${start})
          OR assignment.data->>'startsAt' IS NULL OR assignment.data->>'endsAt' IS NULL
          OR length(assignment.data->>'startsAt')<>24 OR length(assignment.data->>'endsAt')<>24)
      ORDER BY assignment.data->>'startsAt',assignment.id LIMIT 201`);
    if(result.rows.length>200)throw blocked('This week exceeds the recorded assignment review limit. Use the daily agenda instead.');
    let unverified=0;
    const rows=[];
    const graphs=new Map<string,Awaited<ReturnType<typeof dependencyGraph>>>();
    for(const r of result.rows){
      if(!r.projectId||!r.projectTitle?.trim()||!r.workTitle?.trim()||!r.milestoneId||
        !actualInstant(r.startsAt)||!actualInstant(r.endsAt)||r.startsAt>=r.endsAt||r.startsAt>=end||r.endsAt<=start){
        unverified++;continue;
      }
      let prerequisite='not_applicable',milestone=null;
      if(r.kind==='crew'){
        const scope={tenantId,actorId,projectId:r.projectId,manager:true};
        const source=await nativeMilestone(tx,scope,r.milestoneId);
        if(!source){unverified++;continue;}
        const {crew,workArea,start:plannedStart,due}=source.data;
        milestone={id:source.id,title:source.title,version:source.version,status:source.status,data:{
          crew:typeof crew==='string'?crew:null,workArea:typeof workArea==='string'?workArea:null,
          start:typeof plannedStart==='string'?plannedStart:null,due:typeof due==='string'?due:null}};
        try{
          let graph=graphs.get(r.projectId);
          if(!graph){graph=await dependencyGraph(tx,scope);graphs.set(r.projectId,graph);}
          prerequisite=graph.current.has(source.id)?(await configuredReadiness(tx,scope,source.id,graph)).ready?'recorded_complete':'recorded_incomplete':'none_recorded';
        }catch(e){if(!(e instanceof DispatchError))throw e;prerequisite='unverified';}
      }
      rows.push({id:r.id,version:r.version,projectId:r.projectId,projectTitle:r.projectTitle,workTitle:r.workTitle,kind:r.kind,status:r.status,
        startsAt:r.startsAt,endsAt:r.endsAt,worker:{id:r.workerId,name:r.workerName?.trim()||null},prerequisite,milestone});
    }
    return {start,end,rows,unverified};
  });
}
/** Reads only the same worker's exact internally recorded assignments; never reserves a window or verifies authority visits. */
export async function previewCrewWindow(s:Scope,c:Preflight){
  if(!s.manager)throw missing();
  timeBounds(c.startsAt,c.endsAt);
  await db.transaction(tx=>checkProject(tx,s));
  const allowed=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug);
  if(!allowed.hasAccess||!['user','manager'].includes(allowed.accessLevel))throw blocked('Choose an eligible Permit team member.');
  return db.transaction(async tx=>{
    await lock(tx,s);
    return reviewCrewWindowLocked(tx,s,c);
  });
}
async function reviewCrewWindowLocked(tx:Tx,s:Scope,c:Preflight){
    await checkProject(tx,s);
    const tenant=matchTenant(s);
    const [source]=await tx.select().from(items).where(and(tenant,eq(items.id,c.milestoneId),eq(items.itemType,'industry_v1:crew_milestone'),
      sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
    if(!source)throw missing();
    const present=await tx.execute(sql`SELECT 1 FROM tenant_users roster JOIN users worker ON worker.id=roster.user_id
      WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${c.assigneeId} AND roster.role<>'viewer'
      AND worker.status='active' AND worker.deleted_at IS NULL`);
    if(!present.rows.length)throw blocked('Choose an active and eligible Permit team member.');
    const replacing=c.replacing?await getAppointment(tx,s,c.replacing.id):undefined;
    const recovery=c.replacing?.expectedMilestoneVersion!==undefined;
    if(replacing&&(replacing.version!==c.replacing?.expectedVersion||replacing.data.milestoneId!==source.id||
      (recovery?(replacing.status!=='field_blocked'||source.version!==c.replacing?.expectedMilestoneVersion||
        replacing.data.fieldBlockedBy===s.actorId||replacing.data.assigneeId===s.actorId):!active(replacing.status))))
      throw blocked('The exact appointment being replaced changed. Reload the current dispatch.');
    const [occupied]=await tx.select({id:items.id}).from(items).where(and(matchDispatch(s),
      sql`${items.status} in ('scheduled','acknowledged','field_blocked')`,sql`${items.data}->>'milestoneId'=${source.id}`,
      replacing?sql`${items.id}<>${replacing.id}`:undefined)).limit(1);
    const rows=await tx.execute<PreflightRow>(sql`
      SELECT assignment.id,assignment.version,assignment.status,job.id AS "projectId",job.title AS "projectTitle",
        CASE WHEN work.id IS NULL THEN NULL WHEN assignment.item_type='construction_warranty_service_v1' THEN 'Warranty service visit' ELSE work.title END AS "workTitle",
        CASE WHEN assignment.item_type=${type} THEN 'crew' ELSE 'warranty_service' END AS kind,
        assignment.data->>'startsAt' AS "startsAt",assignment.data->>'endsAt' AS "endsAt"
      FROM module_workflow_items assignment
      LEFT JOIN module_workflow_items job ON job.id::text=assignment.data->>'projectId' AND job.tenant_id=assignment.tenant_id
        AND job.module_slug=assignment.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
      LEFT JOIN module_workflow_items work ON work.tenant_id=assignment.tenant_id AND work.module_slug=assignment.module_slug
        AND work.deleted_at IS NULL AND work.data->>'projectId'=job.id::text AND
        ((assignment.item_type=${type} AND work.id::text=assignment.data->>'milestoneId' AND work.item_type='industry_v1:crew_milestone')
          OR (assignment.item_type='construction_warranty_service_v1' AND work.id::text=assignment.data->>'claimId' AND work.item_type='industry_v1:warranty'))
      WHERE assignment.tenant_id=${s.tenantId} AND assignment.module_slug=${slug} AND assignment.deleted_at IS NULL
        AND assignment.data->>'assigneeId'=${c.assigneeId}
        AND ((assignment.item_type=${type} AND assignment.status IN ('scheduled','acknowledged')) OR
          (assignment.item_type='construction_warranty_service_v1' AND assignment.status IN ('assigned','arrived','proof_submitted')))
        ${replacing?sql`AND assignment.id<>${replacing.id}`:sql``}
      ORDER BY assignment.data->>'startsAt',assignment.id LIMIT 301`);
    const limited=rows.rows.length>300;
    let uncertain=limited?1:0;
    const overlaps=[];
    for(const row of rows.rows.slice(0,300)){
      if(!row.projectId||!row.projectTitle||!row.workTitle||!actualInstant(row.startsAt)||!actualInstant(row.endsAt)||row.startsAt>=row.endsAt){
        uncertain++;continue;
      }
      if(row.startsAt<c.endsAt&&row.endsAt>c.startsAt)overlaps.push({...row,sameJob:row.projectId===s.projectId});
    }
    const predecessor=await configuredReadiness(tx,s,source.id,await dependencyGraph(tx,s));
    const {start,due}=source.data;
    const planning=calendar(start)&&calendar(due)&&start<=due?{start,due}:null;
    const corrective=recovery&&replacing?await blockerTaskState(tx,s,replacing):null;
    const recoveryReady=(!corrective||corrective.ready)&&!!recovery&&!!replacing&&!occupied&&['scheduled','in_progress'].includes(source.status)&&!!planning&&
      Date.parse(c.startsAt)>Date.now()&&uncertain===0&&overlaps.length===0&&predecessor.ready;
    const recoverySha256=recovery&&replacing?proofDigest({tenantId:s.tenantId,projectId:s.projectId,actorId:s.actorId,
      appointmentId:replacing.id,appointmentVersion:replacing.version,blockerCode:replacing.data.fieldBlockCode,blockerReason:replacing.data.fieldBlockReason,
      fieldBlockedAt:replacing.data.fieldBlockedAt,sourceId:source.id,sourceVersion:source.version,sourceState:source.status,planning,
      assigneeId:c.assigneeId,startsAt:c.startsAt,endsAt:c.endsAt,predecessor,overlaps,uncertain,occupied:!!occupied,...(corrective?{corrective}: {})}):null;
    return {checkedAt:new Date().toISOString(),startsAt:c.startsAt,endsAt:c.endsAt,assigneeId:c.assigneeId,...(recovery?{recoveryReady,recoverySha256,...(corrective?{correctiveReady:corrective.ready}:{})}:{}),
      windowStatus:overlaps.length?'recorded_overlap':uncertain?'unknown':'no_recorded_overlap',
      overlaps,unverifiedSources:uncertain,limited,predecessorReady:predecessor.ready,
      milestone:{id:source.id,title:source.title,version:source.version,planning,
        stage:!['scheduled','in_progress'].includes(source.status)?'not_dispatchable':occupied?'occupied':planning?'available_for_internal_review':'unknown_planning_dates'},
      authority:{status:'unverified',appointmentVerified:false,dependencyVerified:false}};
}

/** Private read-only simulation; caller pins the written approval under the same Permit tenant lock. */
export async function reviewWrittenCrewShiftLocked(tx:Tx,s:Scope,appointmentId:string,expectedVersion:number,deltaDays:number){
  if(!s.manager)throw missing();
  const existing=await getAppointment(tx,s,appointmentId);
  const {startsAt,endsAt,assigneeId,milestoneId}=existing.data;
  if(existing.version!==expectedVersion||!active(existing.status)||!actualInstant(startsAt)||!actualInstant(endsAt)||
    startsAt>=endsAt||!Number.isSafeInteger(deltaDays)||Math.abs(deltaDays)>730||
    typeof assigneeId!=='string'||typeof milestoneId!=='string')
    throw blocked('The exact booked appointment or written day delta changed.');
  const access=await resolveTenantModuleAccess(assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('The assigned worker is no longer eligible.');
  const original={startsAt,endsAt};
  const proposed={startsAt:new Date(Date.parse(startsAt)+deltaDays*86400000).toISOString(),endsAt:new Date(Date.parse(endsAt)+deltaDays*86400000).toISOString()};
  if(!actualInstant(proposed.startsAt)||!actualInstant(proposed.endsAt))throw blocked('The proposed UTC window is out of bounds.');
  timeBounds(proposed.startsAt,proposed.endsAt);
  const report=await reviewCrewWindowLocked(tx,s,{milestoneId,assigneeId,...proposed,replacing:{id:existing.id,expectedVersion}});
  const m=await nativeMilestone(tx,s,milestoneId);
  const involved=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.itemType,'construction_subcontractor_work_order_v1'),
    sql`${items.status} in ('issued','acknowledged','clarification_requested','unable_to_accept')`,sql`${items.data}->>'dispatchId'=${existing.id}`)).limit(1);
  const canApply=existing.status==='scheduled'&&!existing.data.acknowledgedAt&&!existing.data.acknowledgedBy&&m?.status==='scheduled'&&
    !involved.length&&deltaDays!==0&&Date.parse(original.startsAt)>Date.now()&&Date.parse(proposed.startsAt)>Date.now()&&report.windowStatus==='no_recorded_overlap'&&
    report.unverifiedSources===0&&report.predecessorReady&&report.milestone.stage==='available_for_internal_review'&&!!report.milestone.planning&&
    proposed.startsAt.slice(0,10)>=report.milestone.planning.start&&proposed.endsAt.slice(0,10)<=report.milestone.planning.due;
  return {appointment:{id:existing.id,version:existing.version,status:existing.status,assigneeId,milestoneId},original,proposed,windowStatus:report.windowStatus,
    overlaps:report.overlaps,unverifiedSources:report.unverifiedSources,predecessorReady:report.predecessorReady,
    milestone:report.milestone,canApply,activeWorkOrder:!!involved.length,authorityAppointmentVerified:false as const,dispatched:false as const};
}

/** Caller owns exact approval review and module tenant lock; preserve the normal native replacement path. */
export async function applyWrittenCrewShiftLocked(tx:Tx,s:Scope,review:Awaited<ReturnType<typeof reviewWrittenCrewShiftLocked>>,requestId:string,reason:string){
  if(!s.manager||!review.canApply)throw blocked('Only a current untouched future slot with verified planning and no recorded overlap can be shifted.');
  const old=await getAppointment(tx,s,review.appointment.id);
  if(old.version!==review.appointment.version||old.status!=='scheduled'||old.data.assigneeId!==review.appointment.assigneeId||old.data.milestoneId!==review.appointment.milestoneId)
    throw blocked('The exact original appointment changed.');
  const access=await resolveTenantModuleAccess(review.appointment.assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('The assigned worker is no longer eligible.');
  const result=await scheduleCrewLocked(tx,s,{requestId,milestoneId:review.appointment.milestoneId,assigneeId:review.appointment.assigneeId,
    ...review.proposed,assignmentNote:String(old.data.assignmentNote??'')},{id:old.id,expectedVersion:old.version,reason});
  if(result.replayed)throw blocked('That native appointment request was already used.');return result.appointment;
}

const dependencyType='construction_crew_predecessor_link_v1';
type DependencyCommand={requestId:string;milestoneId:string;expectedMilestoneVersion:number;previousLinkId:string|null;reason:string}&
  ({action:'link';predecessorId:string;expectedPredecessorVersion:number}|{action:'clear'});
function proofDigest(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
const dependencyFields=['projectId','milestoneId','predecessorId','action','reason','actorId','milestoneVersion','predecessorVersion','edition','previousLinkId'] as const;
const linkDigest=(data:Row['data'])=>proofDigest(Object.fromEntries(dependencyFields.map(k=>[k,data[k]])));
function depView(row:Row){
  const {requestId:_,inputSha256:__,...data}=row.data;
  return {id:row.id,data,recordedAt:row.createdAt.toISOString()};
}
async function dependencyGraph(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,dependencyType),
    sql`${items.data}->>'projectId'=${s.projectId}`)).orderBy(sql`(${items.data}->>'edition')::integer DESC`,items.id).limit(301);
  if(rows.length>300)throw blocked('This job exceeds the supported exact predecessor history.');
  const latest=new Map<string,Row>();
  for(const row of rows){
    if(linkDigest(row.data)!==row.data.sha256||row.data.actorId!==row.createdByUserId)
      throw blocked('A recorded milestone predecessor could not be verified.');
    const k=String(row.data.milestoneId);if(!latest.has(k))latest.set(k,row);
  }
  const current=new Map([...latest].filter(([,v])=>v.data.action==='link'));
  return {rows,latest,current,milestones:new Map<string,Row|undefined>()};
}
async function nativeMilestone(tx:Tx,s:Scope,id:string){
  return (await tx.select().from(items).where(and(matchTenant(s),eq(items.id,id),eq(items.itemType,'industry_v1:crew_milestone'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1))[0];
}
function inspectChain(graph:Map<string,Row>,id:string,proposed?:string){
  const visited=new Set<string>([id]),chain:Row[]=[];
  let next=proposed??(graph.get(id)?String(graph.get(id)!.data.predecessorId):'');
  if(!proposed&&graph.has(id))chain.push(graph.get(id)!);
  while(next){
    if(visited.has(next)||visited.size>60)throw blocked('The milestone dependency would create a cycle or exceed the supported chain length.');
    visited.add(next);
    const link=graph.get(next);if(!link)break;
    chain.push(link);next=String(link.data.predecessorId);
  }
  return chain;
}
async function configuredReadiness(tx:Tx,s:Scope,id:string,graph:Awaited<ReturnType<typeof dependencyGraph>>){
  const chain=inspectChain(graph.current,id),completion:{linkId:string;predecessorId:string;predecessorVersion:number;completionSha256:string}[]=[];
  const today=new Date().toISOString().slice(0,10);
  async function cached(id:string){
    if(!graph.milestones.has(id))graph.milestones.set(id,await nativeMilestone(tx,s,id));
    return graph.milestones.get(id);
  }
  for(const link of chain){
    const parent=await cached(String(link.data.predecessorId)),child=await cached(String(link.data.milestoneId));
    if(!parent||!child)return {ready:false,completion};
    const {start,due,completed,completionNote,proofRef}=parent.data;
    if(parent.status!=='complete'||!calendar(start)||!calendar(due)||!calendar(child.data.start)||due>child.data.start||
      !calendar(completed)||completed<start||completed>today||typeof completionNote!=='string'||!completionNote.trim()||
      typeof proofRef!=='string'||!proofRef.trim())return {ready:false,completion};
    completion.push({linkId:link.id,predecessorId:parent.id,predecessorVersion:parent.version,
      completionSha256:proofDigest({projectId:s.projectId,id:parent.id,version:parent.version,completed,completionNote,proofRef})});
  }
  return {ready:true,completion};
}
export async function listCrewDependencies(s:Scope){
  if(!s.manager)throw missing();
  return db.transaction(async tx=>{
    await lock(tx,s);await checkProject(tx,s);
    const graph=await dependencyGraph(tx,s),links=[];
    for(const current of graph.latest.values())links.push({...depView(current),ready:(await configuredReadiness(tx,s,String(current.data.milestoneId),graph)).ready});
    return {links,history:graph.rows.map(depView)};
  });
}
export async function recordCrewDependency(s:Scope,input:DependencyCommand){
  if(!s.manager)throw new DispatchError(403,'Only a Permit manager reviews milestone predecessors.');
  return db.transaction(async tx=>{
    await lock(tx,s);await checkProject(tx,s);
    const graph=await dependencyGraph(tx,s),inputSha256=proofDigest(input);
    const replay=graph.rows.find(r=>r.data.requestId===input.requestId);
    if(replay){
      if(replay.createdByUserId!==s.actorId||replay.data.inputSha256!==inputSha256)throw blocked('This dependency request already recorded different details.');
      return {link:depView(replay),replayed:true};
    }
    const target=await nativeMilestone(tx,s,input.milestoneId);if(!target)throw missing();
    if(target.version!==input.expectedMilestoneVersion||target.status==='complete')throw blocked('The current target milestone changed or is already complete.');
    const previous=graph.latest.get(target.id);
    if((previous?.id??null)!==input.previousLinkId)throw blocked('The exact predecessor link changed. Reload before recording another.');
    if(graph.rows.length>=300)throw blocked('This job reached its immutable predecessor history limit.');
    let parent:Row|undefined;
    if(input.action==='link'){
      parent=await nativeMilestone(tx,s,input.predecessorId);if(!parent)throw missing();
      if(parent.id===target.id||parent.version!==input.expectedPredecessorVersion)
        throw blocked('Choose a different exact predecessor milestone and its current version.');
      if(!calendar(parent.data.due)||!calendar(target.data.start)||parent.data.due>target.data.start)
        throw blocked('The recorded predecessor due day must be on or before the target milestone start day.');
      inspectChain(graph.current,target.id,parent.id);
      if(previous?.data.action==='link'&&previous.data.predecessorId===parent.id)
        throw blocked('This active predecessor is already recorded.');
    }else if(!previous||previous.data.action!=='link')throw blocked('There is no active predecessor to clear.');
    const data={projectId:s.projectId,milestoneId:target.id,predecessorId:parent?.id??null,action:input.action,reason:input.reason,actorId:s.actorId,
      milestoneVersion:target.version,predecessorVersion:parent?.version??null,edition:Number(previous?.data.edition??0)+1,previousLinkId:input.previousLinkId};
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:dependencyType,
      title:'Internal crew milestone prerequisite',status:'recorded',createdByUserId:s.actorId,
      data:{...data,requestId:input.requestId,inputSha256,sha256:linkDigest(data)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:dependencyType,entityId:saved.id,
      action:'permit_crew_predecessor_'+input.action,metadata:{projectId:s.projectId,milestoneId:target.id}});
    return {link:depView(saved),replayed:false};
  });
}

const scheduleMoveType='construction_crew_dependency_schedule_move_v1';
type ScheduleMove={milestoneId:string;deltaDays:number};
const scheduleMoveScope=(s:Scope)=>and(matchTenant(s),eq(items.itemType,scheduleMoveType),sql`${items.data}->>'projectId'=${s.projectId}`);
export async function inspectScheduleMove(tx:Tx,s:Scope,c:ScheduleMove){
  await checkProject(tx,s);
  const graph=await dependencyGraph(tx,s),root=await nativeMilestone(tx,s,c.milestoneId);
  if(!root)throw missing();
  if(!Number.isInteger(c.deltaDays)||!c.deltaDays||Math.abs(c.deltaDays)>90)throw blocked('Choose a nonzero planned date offset of at most 90 days.');
  const all=new Set<string>([root.id]);
  for(const id of all){
    inspectChain(graph.current,id);
    for(const [child,link] of graph.current)if(link.data.predecessorId===id)all.add(child);
    if(all.size>20)throw blocked('This dependent schedule exceeds the supported 20-milestone review.');
  }
  if(all.size<2)throw blocked('Choose a milestone with at least one current dependent milestone.');
  const appointments=await tx.select().from(items).where(and(matchDispatch(s),sql`${items.status} in ('scheduled','acknowledged','field_blocked')`)).limit(201);
  if(appointments.length>200)throw blocked('Too many current crew appointments to verify a dependent schedule movement.');
  const blockers:string[]=[];
  const today=new Date().toISOString().slice(0,10);
  const shift=(day:unknown)=>calendar(day)?new Date(Date.parse(day+'T00:00:00Z')+c.deltaDays*86400000).toISOString().slice(0,10):null;
  const moves=[];
  for(const id of all){
    const row=id===root.id?root:await nativeMilestone(tx,s,id);if(!row)throw blocked('A current dependent milestone is missing.');
    const {start,due,completed,completionNote,proofRef,blocker}=row.data;
    const nextStart=shift(start),nextDue=shift(due);
    if(row.status!=='scheduled'||completed||completionNote||proofRef||blocker)blockers.push(row.title+': work is not an untouched planned milestone.');
    if(!calendar(start)||!calendar(due)||start>due||!nextStart||!nextDue||!calendar(nextStart)||!calendar(nextDue)||nextStart<today)
      blockers.push(row.title+': the current or proposed planned dates are not valid future schedule dates.');
    if(appointments.some(a=>a.data.milestoneId===id))blockers.push(row.title+': an active or blocked crew appointment requires separate reviewed dispatch action.');
    const link=graph.current.get(id);
    moves.push({id,title:row.title,version:row.version,status:row.status,start:typeof start==='string'?start:null,due:typeof due==='string'?due:null,
      nextStart,nextDue,linkId:link?.id??null,predecessorId:link?String(link.data.predecessorId):null,linkSha256:link?.data.sha256??null});
  }
  const upstreamLink=graph.current.get(root.id);
  let upstream:null|{id:string;version:number;due:unknown;linkId:string}=null;
  if(upstreamLink){
    const parent=await nativeMilestone(tx,s,String(upstreamLink.data.predecessorId));if(!parent)throw blocked('The current upstream prerequisite is missing.');
    upstream={id:parent.id,version:parent.version,due:parent.data.due,linkId:upstreamLink.id};
    if(!calendar(parent.data.due)||!moves[0].nextStart||parent.data.due>moves[0].nextStart)blockers.push('The proposed start overlaps the unchanged upstream prerequisite.');
  }
  for(const move of moves){
    const parent=moves.find(r=>r.id===move.predecessorId);
    if(parent&&(!parent.nextDue||!move.nextStart||parent.nextDue>move.nextStart))blockers.push(move.title+': the dependency ordering would not be preserved.');
  }
  const facts={projectId:s.projectId,milestoneId:root.id,deltaDays:c.deltaDays,moves,upstream,blockers};
  return {...facts,sha256:proofDigest(facts)};
}
export async function previewCrewScheduleMove(s:Scope,c:ScheduleMove){
  if(!s.manager)throw missing();return db.transaction(async tx=>{await lock(tx,s);return inspectScheduleMove(tx,s,c);});
}
function scheduleMoveReceipt(r:Row){
  if(typeof r.data.payload!=='string'||typeof r.data.sha256!=='string'||createHash('sha256').update(r.data.payload).digest('hex')!==r.data.sha256)
    throw blocked('The dependent schedule receipt could not be verified.');
  const facts=JSON.parse(r.data.payload) as {projectId:string;actorId:string;reason:string;review:Awaited<ReturnType<typeof inspectScheduleMove>>};
  if(facts.projectId!==r.data.projectId||facts.actorId!==r.createdByUserId||!Array.isArray(facts.review?.moves))throw blocked('The dependent schedule receipt could not be verified.');
  return {id:r.id,recordedAt:r.createdAt.toISOString(),...facts};
}
export async function listCrewScheduleMoves(s:Scope){
  if(!s.manager)throw missing();return db.transaction(async tx=>{await lock(tx,s);await checkProject(tx,s);
    const rows=await tx.select().from(items).where(scheduleMoveScope(s)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(51);
    if(rows.length>50)throw blocked('This job exceeds the supported schedule receipt history.');return {receipts:rows.map(scheduleMoveReceipt)};
  });
}
type ScheduleMoveCommand=ScheduleMove&{requestId:string;expectedSha256:string;reason:string;confirmMove:true};
export async function applyCrewScheduleMove(s:Scope,c:ScheduleMoveCommand){
  if(!s.manager)throw missing();return db.transaction(async tx=>{await lock(tx,s);return applyCrewScheduleMoveLocked(tx,s,c);});
}
export async function applyCrewScheduleMoveLocked(tx:Tx,s:Scope,c:ScheduleMoveCommand,binding?:string){
    if(!s.manager)throw missing();await checkProject(tx,s);
    const prior=await tx.select().from(items).where(scheduleMoveScope(s)).limit(51),inputSha256=binding?proofDigest({command:c,binding}):proofDigest(c);
    const replay=prior.find(r=>r.data.requestId===c.requestId);
    if(replay){if(replay.createdByUserId!==s.actorId||replay.data.inputSha256!==inputSha256)throw blocked('This schedule request already recorded different details.');return {receipt:scheduleMoveReceipt(replay),replayed:true};}
    if(prior.length>=50)throw blocked('The dependent schedule receipt history is full.');
    const review=await inspectScheduleMove(tx,s,c);
    if(review.sha256!==c.expectedSha256||review.blockers.length||!c.confirmMove)throw blocked('The exact dependency plan changed or has unresolved blockers. Review the current dates before applying.');
    for(const move of review.moves){
      const row=await nativeMilestone(tx,s,move.id);
      if(!row||row.version!==move.version||!move.nextStart||!move.nextDue)throw blocked('The current milestone changed.');
      const data={...row.data,start:move.nextStart,due:move.nextDue};
      const contract=constructionContract.crew_milestone;
      try{contract.validateState({data:contract.parse(data),status:row.status},{status:row.status,data:contract.parse(row.data)});}catch{throw blocked('The native planned milestone no longer meets schedule requirements.');}
      const [updated]=await tx.update(items).set({data,version:row.version+1,updatedAt:new Date()})
        .where(and(matchTenant(s),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'scheduled'))).returning();
      if(!updated)throw blocked('A planned milestone changed. Nothing was moved.');
    }
    const payload=JSON.stringify({projectId:s.projectId,actorId:s.actorId,reason:c.reason,review});
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:scheduleMoveType,title:'Reviewed dependent planned milestone date movement',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,payload,sha256:createHash('sha256').update(payload).digest('hex'),requestId:c.requestId,inputSha256}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:scheduleMoveType,entityId:saved.id,action:'permit_crew_dependency_schedule_moved',metadata:{projectId:s.projectId,milestoneId:c.milestoneId,moved:review.moves.length}});
    return {receipt:scheduleMoveReceipt(saved),replayed:false};
}
export async function plannedDependencyRootsLocked(tx:Tx,s:Scope){
 if(!s.manager)throw missing();await checkProject(tx,s);const graph=await dependencyGraph(tx,s);
 const roots=[...new Set([...graph.current.values()].map(r=>String(r.data.predecessorId)))].sort();
 if(roots.length>200)throw blocked('The current dependency root list exceeds the supported limit.');
 const candidates=[];for(const id of roots){const row=await nativeMilestone(tx,s,id);if(row?.status==='scheduled'&&calendar(row.data.start)&&calendar(row.data.due))candidates.push({id:row.id,version:row.version,title:row.title,start:row.data.start,due:row.data.due});}return candidates;
}

const crewHandoffType='construction_crew_completion_handoff_v1';
type HandoffBasis={requestId:string;expectedVersion:number;expectedMilestoneVersion:number};
type CrewHandoffCommand=HandoffBasis&({action:'offer';previousReceiptId:string|null;workOn:string;reference:string}|
  {action:'review';offerId:string;offerSha256:string;decision:'ready_for_manager_completion'|'return_for_new_reference'});
type HandoffFact={projectId:string;appointmentId:string;milestoneId:string;appointmentVersion:number;milestoneVersion:number;
  actorId:string;requestId:string;inputSha256:string;status:'submitted'|'returned'|'ready';
  workOn:string|null;reference:string|null;offerId:string|null;offerSha256:string|null;previousReceiptId:string|null};
const handoffScope=(s:Scope,id:string)=>and(matchTenant(s),eq(items.itemType,crewHandoffType),sql`${items.data}->>'projectId'=${s.projectId}`,
  sql`${items.data}->>'appointmentId'=${id}`);
async function handoffRows(tx:Tx,s:Scope,row:Row,m:Row){
  const rows=await tx.select().from(items).where(handoffScope(s,row.id))
    .orderBy(sql`${items.createdAt} ASC`,items.id).limit(26);
  if(rows.length>25)throw blocked('The internal completion review has reached its history limit.');
  return rows.map(saved=>{
    const {payload,sha256}=saved.data;
    if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload,'utf8').digest('hex')!==sha256)
      throw blocked('The internal completion receipt could not be verified.');
    let fact:HandoffFact;
    try{fact=JSON.parse(payload) as HandoffFact;}catch{throw blocked('The internal completion receipt could not be verified.');}
    if(!fact||fact.actorId!==saved.createdByUserId||fact.projectId!==s.projectId||fact.appointmentId!==row.id||
      fact.milestoneId!==m.id||fact.status!==saved.status||!['submitted','returned','ready'].includes(fact.status)||
      !Number.isSafeInteger(fact.appointmentVersion)||!Number.isSafeInteger(fact.milestoneVersion)||
      typeof fact.inputSha256!=='string'||!/^[a-f0-9]{64}$/.test(fact.inputSha256)||
      (fact.status==='submitted'?(!calendar(fact.workOn)||typeof fact.reference!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$/.test(fact.reference)):
        (typeof fact.offerId!=='string'||typeof fact.offerSha256!=='string'||!/^[a-f0-9]{64}$/.test(fact.offerSha256))))
      throw blocked('The internal completion receipt could not be verified.');
    return {id:saved.id,sha256,recordedAt:saved.createdAt.toISOString(),fact};
  });
}
type VerifiedHandoff=Awaited<ReturnType<typeof handoffRows>>[number];
const handoffReceipt=(row:VerifiedHandoff)=>({id:row.id,sha256:row.sha256,recordedAt:row.recordedAt,status:row.fact.status,
  appointmentVersion:row.fact.appointmentVersion,milestoneVersion:row.fact.milestoneVersion});
export async function assertNoCurrentCrewCompletionHandoff(tx:Tx,tenantId:string,m:Row,badState:(message:string)=>Error){
 if(m.status!=='in_progress'||typeof m.data.projectId!=='string')return;
 const s={tenantId,projectId:m.data.projectId,actorId:'',manager:true};
 const activeRows=await tx.select().from(items).where(and(matchDispatch(s),eq(items.status,'acknowledged'),
  sql`${items.data}->>'milestoneId'=${m.id}`)).limit(2);
 if(activeRows.length>1)throw badState('More than one active appointment requires manager review before completion.');
 for(const row of activeRows){
  try{
   const history=await handoffRows(tx,s,row,m);
   if(history.some(r=>r.fact.appointmentVersion===row.version&&r.fact.milestoneVersion===m.version))
    throw new DispatchError(409,'Finish the exact field-work handoff review before editing or completing the native milestone.');
  }catch(e){if(e instanceof DispatchError)throw badState(e.message);throw e;}
 }
}
async function currentHandoffParticipant(tx:Tx,s:Scope,userId:string,manager:boolean,recordedAt?:string){
  const [member]=await tx.select({role:tenantUsers.role,joinedAt:tenantUsers.joinedAt}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,userId),
    eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
  if(!member||member.role==='viewer'||(recordedAt&&(!actualInstant(recordedAt)||member.joinedAt.getTime()>Date.parse(recordedAt))))return false;
  const access=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});
  return access.hasAccess&&!access.viaPlatformRole&&['user','manager'].includes(access.accessLevel)&&
    (!manager||access.accessLevel==='manager'||['owner','admin'].includes(member.role));
}
async function handoffContext(tx:Tx,s:Scope,id:string){
  await lock(tx,s);
  const row=await getAppointment(tx,s,id);
  const m=await nativeMilestone(tx,s,String(row.data.milestoneId));
  const [project]=await tx.select({status:items.status}).from(items).where(and(matchTenant(s),eq(items.id,s.projectId),
    eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!m||!project)throw missing();

  const signed=typeof row.data.assigneeId==='string'&&row.data.assigneeId===row.data.acknowledgedBy&&actualInstant(row.data.acknowledgedAt);
  const dependency=await configuredReadiness(tx,s,m.id,await dependencyGraph(tx,s));
  const first=dependency.completion[0];
  const bound=dependency.ready&&(first?first.linkId===row.data.dependencyLinkId&&first.predecessorId===row.data.predecessorId&&
    first.predecessorVersion===row.data.predecessorVersion&&first.completionSha256===row.data.predecessorCompletionSha256&&
    proofDigest(dependency.completion)===row.data.predecessorChainSha256:
    row.data.dependencyLinkId==null&&row.data.predecessorChainSha256==null);
  const eligible=await currentHandoffParticipant(tx,s,String(row.data.assigneeId),false,String(row.data.acknowledgedAt));
  const activeBasis=eligible&&project.status==='active'&&row.status==='acknowledged'&&m.status==='in_progress'&&signed&&bound;
  const rows=await handoffRows(tx,s,row,m);
  const basis=rows.filter(r=>r.fact.appointmentVersion===row.version&&r.fact.milestoneVersion===m.version);
  const offers=basis.filter(r=>r.fact.status==='submitted'),reviews=basis.filter(r=>r.fact.status!=='submitted');
  if(new Set(reviews.map(r=>r.fact.offerId)).size!==reviews.length||reviews.some(r=>
    !offers.some(o=>o.id===r.fact.offerId&&o.sha256===r.fact.offerSha256&&o.fact.actorId!==r.fact.actorId)))
    throw blocked('The internal completion receipt chain could not be verified.');
  const supersededOffers=new Set(reviews.filter(r=>r.fact.status==='returned').map(r=>r.fact.offerId));
  const live=offers.filter(r=>!supersededOffers.has(r.id));
  if(live.length>1)throw blocked('The internal completion receipt chain could not be verified.');
  const offer=live[0]??null;
  const review=offer?reviews.find(r=>r.fact.offerId===offer.id)??null:reviews.filter(r=>r.fact.status==='returned').at(-1)??null;
  const continuousOffer=!offer||await currentHandoffParticipant(tx,s,offer.fact.actorId,false,offer.recordedAt);
  const continuousReview=!review||await currentHandoffParticipant(tx,s,review.fact.actorId,true,review.recordedAt);
  const current=activeBasis&&continuousOffer&&continuousReview;
  return {m,row,current,rows,offer,review,canOffer:current&&row.data.assigneeId===s.actorId&&!offer,
    canReview:current&&s.manager&&row.data.assigneeId!==s.actorId&&!!offer&&!review};
}
const nativeCompletionType='construction_crew_reviewed_milestone_completion_v1';
export type ReviewedCrewCompletion={requestId:string;expectedVersion:number;expectedMilestoneVersion:number;
  offerId:string;offerSha256:string;reviewId:string;reviewSha256:string;workOn:string;reference:string;note:string};
type CompletedFact=ReviewedCrewCompletion&{projectId:string;appointmentId:string;milestoneId:string;milestoneVersion:number;actorId:string;inputSha256:string};
type HandoffContext=Awaited<ReturnType<typeof handoffContext>>;
const completionScope=(s:Scope,id:string)=>and(matchTenant(s),eq(items.itemType,nativeCompletionType),
  sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`);
async function completedMilestone(tx:Tx,s:Scope,b:HandoffContext){
  const rows=await tx.select().from(items).where(completionScope(s,b.row.id)).limit(2);
  if(rows.length>1)throw blocked('The exact native milestone completion could not be verified.');
  const saved=rows[0];if(!saved)return null;
  const {payload,sha256}=saved.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload,'utf8').digest('hex')!==sha256)
    throw blocked('The exact native milestone completion could not be verified.');
  let fact:CompletedFact;
  try{fact=JSON.parse(payload) as CompletedFact;}catch{throw blocked('The exact native milestone completion could not be verified.');}
  if(!fact||saved.status!=='recorded'||saved.createdByUserId!==fact.actorId||fact.actorId===b.row.data.assigneeId||
    fact.projectId!==s.projectId||fact.appointmentId!==b.row.id||fact.milestoneId!==b.m.id||
    fact.milestoneVersion!==fact.expectedMilestoneVersion+1||b.m.status!=='complete'||b.m.version!==fact.milestoneVersion||
    b.m.data.completed!==fact.workOn||b.m.data.proofRef!==fact.reference||b.m.data.completionNote!==fact.note||
    typeof fact.requestId!=='string'||!Number.isSafeInteger(fact.expectedVersion)||!Number.isSafeInteger(fact.expectedMilestoneVersion)||
    !calendar(fact.workOn)||typeof fact.reference!=='string'||!fact.reference.trim()||typeof fact.note!=='string'||!fact.note.trim())
    throw blocked('The exact native milestone completion could not be verified.');
  const {projectId:_,appointmentId:__,milestoneId:___,milestoneVersion:____,actorId:_____,inputSha256,...input}=fact;
  if(proofDigest(input)!==inputSha256)throw blocked('The exact native milestone completion command could not be verified.');
  const offer=b.rows.find(r=>r.id===fact.offerId&&r.sha256===fact.offerSha256);
  const review=b.rows.find(r=>r.id===fact.reviewId&&r.sha256===fact.reviewSha256);
  const sourceVersion=(r:VerifiedHandoff)=>r.fact.appointmentVersion===fact.expectedVersion&&r.fact.milestoneVersion===fact.expectedMilestoneVersion;
  if(!offer||!review||offer.fact.status!=='submitted'||review.fact.status!=='ready'||!sourceVersion(offer)||!sourceVersion(review)||
    offer.fact.actorId!==b.row.data.assigneeId||review.fact.actorId===offer.fact.actorId||
    review.fact.offerId!==offer.id||review.fact.offerSha256!==offer.sha256||
    offer.fact.workOn!==fact.workOn||offer.fact.reference!==fact.reference)
    throw blocked('The original field-work evidence and independent review could not be verified.');
  return {fact,view:{id:saved.id,sha256,requestId:fact.actorId===s.actorId?fact.requestId:null,
    appointmentId:b.row.id,appointmentVersion:fact.expectedVersion,previousMilestoneVersion:fact.expectedMilestoneVersion,
    offerId:fact.offerId,offerSha256:fact.offerSha256,reviewId:fact.reviewId,reviewSha256:fact.reviewSha256,
    milestone:{id:b.m.id,version:b.m.version,status:'complete' as const,completed:fact.workOn,proofRef:fact.reference,completionNote:fact.note}}};
}
export async function completeReviewedCrewMilestone(s:Scope,id:string,c:ReviewedCrewCompletion){
  if(!s.manager)throw new DispatchError(403,'An independent current manager completes reviewed field work.');
  return db.transaction(async tx=>{
    const b=await handoffContext(tx,s,id);
    if(!await currentHandoffParticipant(tx,s,s.actorId,true))throw new DispatchError(403,'An independent current tenant manager completes reviewed field work.');
    if(b.row.data.assigneeId===s.actorId)throw new DispatchError(403,'A different manager must complete the reviewed work.');
    const inputSha256=proofDigest(c);
    const prior=await completedMilestone(tx,s,b);
    if(prior){
      if(prior.fact.actorId!==s.actorId||prior.fact.requestId!==c.requestId||prior.fact.inputSha256!==inputSha256)
        throw blocked('This milestone already has a recorded native completion.');
      return {completion:prior.view,replayed:true};
    }
    if(!b.current||b.row.version!==c.expectedVersion||b.m.version!==c.expectedMilestoneVersion||
      !b.offer||b.offer.id!==c.offerId||b.offer.sha256!==c.offerSha256||b.offer.fact.actorId!==b.row.data.assigneeId||
      !b.review||b.review.fact.status!=='ready'||b.review.id!==c.reviewId||b.review.sha256!==c.reviewSha256||
      b.review.fact.offerId!==b.offer.id||b.review.fact.offerSha256!==b.offer.sha256||b.review.fact.actorId===b.offer.fact.actorId||
      b.offer.fact.workOn!==c.workOn||b.offer.fact.reference!==c.reference)
      throw blocked('The exact current reviewed field work changed. Reload the original date, reference and ready review.');
    const contract=constructionContract.crew_milestone;
    let data:ReturnType<typeof contract.parse>;
    try{
      data=contract.parse({...b.m.data,completed:c.workOn,completionNote:c.note,proofRef:c.reference});
      contract.validateState({status:'complete',data},{status:b.m.status,data:b.m.data});
    }catch{throw blocked('The reviewed completion does not satisfy the native milestone requirements.');}
    const [updated]=await tx.update(items).set({status:'complete',data,version:b.m.version+1,updatedAt:new Date()})
      .where(and(matchTenant(s),eq(items.id,b.m.id),eq(items.itemType,'industry_v1:crew_milestone'),eq(items.status,'in_progress'),
        eq(items.version,b.m.version),sql`${items.data}->>'projectId'=${s.projectId}`)).returning();
    if(!updated)throw blocked('The exact native milestone changed while recording completion.');
    const fact:CompletedFact={...c,projectId:s.projectId,appointmentId:id,milestoneId:updated.id,milestoneVersion:updated.version,
      actorId:s.actorId,inputSha256};
    const payload=JSON.stringify(fact),sha256=proofDigest(fact);
    const [recorded]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:nativeCompletionType,
      title:'Reviewed native crew milestone completion',status:'recorded',createdByUserId:s.actorId,
      data:{projectId:s.projectId,appointmentId:id,payload,sha256}}).returning();
    if(!recorded)throw blocked('The native completion could not be verified.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:updated.itemType,entityId:updated.id,
      action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,from:'in_progress',status:'complete',version:updated.version}});
    const verified=await completedMilestone(tx,s,{...b,m:updated});
    if(!verified)throw blocked('The native milestone completion could not be verified.');
    return {completion:verified.view,replayed:false};
  });
}
export async function readCrewCompletionHandoff(s:Scope,id:string){
  return db.transaction(async tx=>{
    const b=await handoffContext(tx,s,id);
    return {appointmentId:id,appointmentVersion:b.row.version,milestoneVersion:b.m.version,current:b.current,
      canOffer:b.canOffer,canReview:b.canReview,history:b.rows.map(handoffReceipt),
      canComplete:b.current&&s.manager&&b.row.data.assigneeId!==s.actorId&&!!b.offer&&b.review?.fact.status==='ready',
      completion:(await completedMilestone(tx,s,b))?.view??null,
      offer:b.current&&b.offer?{...handoffReceipt(b.offer),reference:b.offer.fact.reference,workOn:b.offer.fact.workOn}:null,
      review:b.current&&b.review?handoffReceipt(b.review):null};
  });
}
export async function writeCrewCompletionHandoff(s:Scope,id:string,c:CrewHandoffCommand){
  return db.transaction(tx=>writeCrewCompletionHandoffLocked(tx,s,id,c));
}
async function writeCrewCompletionHandoffLocked(tx:Tx,s:Scope,id:string,c:CrewHandoffCommand){
    const b=await handoffContext(tx,s,id);
    const worker=b.row.data.assigneeId===s.actorId;
    if((c.action==='offer'&&!worker)||(c.action==='review'&&(!s.manager||worker)))throw new DispatchError(403,
      'Only the assigned worker may offer field work, and a different current manager may review it.');
    const inputSha256=proofDigest(c);
    const retry=b.rows.find(x=>x.fact.requestId===c.requestId);
    if(retry){
      if(retry.fact.actorId!==s.actorId||retry.fact.inputSha256!==inputSha256)throw blocked('This handoff request already exists with different details.');
      return {receipt:handoffReceipt(retry),replayed:true};
    }
    if(!b.current||b.row.version!==c.expectedVersion||b.m.version!==c.expectedMilestoneVersion||b.rows.length>=25)
      throw blocked('The active appointment or milestone changed. Load the exact current handoff again.');
    const {today}=((await tx.execute<{today:string}>(sql`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0]??{});
    if(!calendar(today))throw blocked('The server work date could not be verified.');
    let fact:HandoffFact={projectId:s.projectId,appointmentId:id,milestoneId:b.m.id,appointmentVersion:b.row.version,
      milestoneVersion:b.m.version,actorId:s.actorId,requestId:c.requestId,inputSha256,status:'submitted',
      workOn:null,reference:null,offerId:null,offerSha256:null,previousReceiptId:null};
    if(c.action==='offer'){
      const prior=b.review?.fact.status==='returned'?b.review:null;
      const returned=prior?b.rows.find(r=>r.id===prior.fact.offerId&&r.sha256===prior.fact.offerSha256):null;
      if(!b.canOffer||c.previousReceiptId!==(prior?.id??null)||c.reference===returned?.fact.reference||
        !calendar(c.workOn)||c.workOn>today||c.workOn<String(b.row.data.acknowledgedAt).slice(0,10)||
        c.workOn<String(b.row.data.startsAt).slice(0,10)||c.workOn<String(b.m.data.start))
        throw blocked('Review the current assignment, real work date and a new reference if the previous offer was returned.');
      fact={...fact,workOn:c.workOn,reference:c.reference,previousReceiptId:c.previousReceiptId};
    }else{
      if(!b.canReview||!b.offer||b.offer.id!==c.offerId||b.offer.sha256!==c.offerSha256)
        throw blocked('Review the exact pending field-work reference before recording a disposition.');
      fact={...fact,status:c.decision==='ready_for_manager_completion'?'ready':'returned',offerId:c.offerId,offerSha256:c.offerSha256};
    }
    const payload=JSON.stringify(fact),sha256=proofDigest(fact);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:crewHandoffType,
      title:'Private crew completion handoff',status:fact.status,createdByUserId:s.actorId,
      data:{projectId:s.projectId,appointmentId:id,payload,sha256}}).returning();
    if(!saved)throw blocked('The field-work handoff was not confirmed.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:crewHandoffType,entityId:saved.id,
      action:'permit_crew_completion_handoff_'+fact.status,metadata:{projectId:s.projectId,appointmentVersion:b.row.version,milestoneVersion:b.m.version}});
    return {receipt:handoffReceipt({id:saved.id,recordedAt:saved.createdAt.toISOString(),sha256,fact}),replayed:false};
}

const finalizationType='construction_crew_native_completion_v1';
const uuid=z.string().uuid(),rev=z.number().int().positive().max(2147483646),hex=z.string().regex(/^[a-f0-9]{64}$/);
export const crewFinalizeCommand=z.object({requestId:uuid,expectedVersion:rev,expectedMilestoneVersion:rev,
 offerId:uuid,offerSha256:hex,reviewId:uuid,reviewSha256:hex,completionNote:z.string().trim().min(8).max(550),confirmed:z.literal(true)}).strict();
const finalData=z.object({projectId:uuid,appointmentId:uuid,milestoneId:uuid,appointmentVersion:rev,milestoneVersion:rev,completedMilestoneVersion:rev,
 offerId:uuid,offerSha256:hex,reviewId:uuid,reviewSha256:hex,actorMembershipId:uuid,requestId:uuid,inputSha256:hex,nativeSha256:hex,recordedAt:z.string().datetime()}).strict();
type FinalData=z.infer<typeof finalData>;
const finalScope=(s:Scope,appointmentId:string)=>and(matchTenant(s),eq(items.itemType,finalizationType),
 sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${appointmentId}`,eq(items.status,'recorded'));
async function eligibleParticipant(tx:Tx,s:Scope,userId:string,manager:boolean,recordedAt?:string){
 const [member]=await tx.select({id:tenantUsers.id,role:tenantUsers.role,joinedAt:tenantUsers.joinedAt}).from(tenantUsers)
  .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,userId),
   eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
 if(!member||member.role==='viewer'||(recordedAt&&member.joinedAt.getTime()>Date.parse(recordedAt)))throw missing();
 const access=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)||
  (manager&&access.accessLevel!=='manager'&&!['owner','admin'].includes(member.role)))throw missing();
 return member.id;
}
function nativeDigest(m:Row){return proofDigest({projectId:m.data.projectId,id:m.id,version:m.version,completed:m.data.completed,completionNote:m.data.completionNote,proofRef:m.data.proofRef});}
function receiptProjection(row:Row,stored:FinalData,m:Row){
 if(row.createdByUserId===null||stored.milestoneId!==m.id||stored.projectId!==m.data.projectId||m.status!=='complete'||
  m.version!==stored.completedMilestoneVersion||stored.completedMilestoneVersion!==stored.milestoneVersion+1||nativeDigest(m)!==stored.nativeSha256)
  throw blocked('The native completion receipt could not be verified.');
 const {inputSha256:_input,actorMembershipId:_member,nativeSha256:_native,...result}=stored;
 return {id:row.id,...result,nativeStatus:'complete' as const};
}
async function verifyReady(tx:Tx,s:Scope,b:Awaited<ReturnType<typeof handoffContext>>){
 if(!b.offer||b.review?.fact.status!=='ready'||b.review.fact.offerId!==b.offer.id||b.review.fact.offerSha256!==b.offer.sha256||
  b.offer.fact.actorId!==b.row.data.assigneeId||b.offer.fact.actorId===s.actorId||b.review.fact.actorId===b.offer.fact.actorId)throw blocked('Review the exact current independent ready handoff first.');
 await eligibleParticipant(tx,s,b.offer.fact.actorId,false,b.offer.recordedAt);
 await eligibleParticipant(tx,s,b.review.fact.actorId,true,b.review.recordedAt);
 if(!b.current)throw blocked('Review the exact current independent ready handoff first.');
 if(!actualInstant(b.row.data.startsAt)||Date.now()<Date.parse(b.row.data.startsAt))throw blocked('The recorded appointment has not begun.');
 return {offer:b.offer,review:b.review};
}
/** Manager-only daily inbox. Existing signed native handoff and completion commands remain the write authority. */
export async function listCrewCompletionReviewWork(scope:{tenantId:string;actorId:string}){
 const tenantScope={...scope,projectId:'',manager:true};
 return db.transaction(async tx=>{
  await lock(tx,tenantScope);await eligibleParticipant(tx,tenantScope,scope.actorId,true);
  const candidates=await tx.execute<{id:string;projectId:string;projectTitle:string}>(sql`
   SELECT a.id, p.id AS "projectId", p.title AS "projectTitle"
   FROM module_workflow_items a
   JOIN module_workflow_items p ON p.id::text=a.data->>'projectId' AND p.tenant_id=a.tenant_id AND p.module_slug=a.module_slug
    AND p.item_type='industry_v1:project' AND p.status='active' AND p.deleted_at IS NULL
   JOIN module_workflow_items m ON m.id::text=a.data->>'milestoneId' AND m.tenant_id=a.tenant_id AND m.module_slug=a.module_slug
    AND m.item_type='industry_v1:crew_milestone' AND m.status='in_progress' AND m.deleted_at IS NULL AND m.data->>'projectId'=p.id::text
   WHERE a.tenant_id=${scope.tenantId} AND a.module_slug=${slug} AND a.item_type=${type} AND a.status='acknowledged'
    AND a.deleted_at IS NULL AND a.data->>'assigneeId'<> ${scope.actorId}
    AND EXISTS(SELECT 1 FROM module_workflow_items h WHERE h.tenant_id=a.tenant_id AND h.module_slug=a.module_slug
      AND h.item_type=${crewHandoffType} AND h.deleted_at IS NULL AND h.data->>'appointmentId'=a.id::text AND h.data->>'projectId'=p.id::text)
   ORDER BY a.data->>'startsAt',a.id LIMIT 101`);
  const work=[];let unverified=0;
  for(const r of candidates.rows.slice(0,100)){
   const s={...tenantScope,projectId:r.projectId};
   try{
    const b=await handoffContext(tx,s,r.id);
    if(!b.current){unverified++;continue;}
    if(!b.offer)continue; // returned, or no current offer: worker must act first
    let stage:'review'|'complete';
    if(b.canReview)stage='review';
    else if(b.review?.fact.status==='ready'){await verifyReady(tx,s,b);stage='complete';}
    else continue;
    work.push({id:r.id,projectId:r.projectId,projectTitle:r.projectTitle,milestoneId:b.m.id,milestoneTitle:b.m.title,
     appointmentVersion:b.row.version,milestoneVersion:b.m.version,stage,workOn:b.offer.fact.workOn,reference:b.offer.fact.reference,
     offerId:b.offer.id,offerSha256:b.offer.sha256,submittedAt:b.offer.recordedAt,workArea:b.m.data.workArea,crew:b.m.data.crew});
   }catch(e){if(!(e instanceof DispatchError))throw e;unverified++;}
  }
  return {work,truncated:candidates.rows.length>100,unverified};
 });
}
type BatchCrewReviewItem={projectId:string;appointmentId:string;command:Extract<CrewHandoffCommand,{action:'review'}>};
/** Exact independent review of each selected source in one native transaction; no milestone completion. */
export async function recordBatchCrewReviews(scope:{tenantId:string;actorId:string},batch:BatchCrewReviewItem[]){
 const root={...scope,projectId:'',manager:true};
 if(batch.length<2||batch.length>20||new Set(batch.map(r=>r.appointmentId)).size!==batch.length||
  new Set(batch.map(r=>r.command.requestId)).size!==batch.length)throw blocked('Choose two to twenty distinct current handoffs.');
 return db.transaction(async tx=>{
  await lock(tx,root);await eligibleParticipant(tx,root,scope.actorId,true);
  const receipts=[];
  for(const r of batch){
   const result=await writeCrewCompletionHandoffLocked(tx,{...root,projectId:r.projectId},r.appointmentId,r.command);
   receipts.push({projectId:r.projectId,appointmentId:r.appointmentId,requestId:r.command.requestId,...result});
  }
  if(receipts.some(r=>r.replayed)&&!receipts.every(r=>r.replayed))throw blocked('Do not mix previous decisions with new handoffs. Recover the original selection separately.');
  return {receipts,replayed:receipts.every(r=>r.replayed)};
 });
}
export async function readCrewFinalization(s:Scope,appointmentId:string,requestId?:string){
 if(!s.manager)throw missing();
 return db.transaction(async tx=>{
  await lock(tx,s);const actorMembership=await eligibleParticipant(tx,s,s.actorId,true);
  const a=await getAppointment(tx,s,appointmentId),m=await nativeMilestone(tx,s,String(a.data.milestoneId));
  if(!m)throw missing();
  const rows=await tx.select().from(items).where(and(finalScope(s,appointmentId),requestId?sql`${items.data}->>'requestId'=${requestId}`:undefined)).limit(2);
  if(rows.length>1)throw blocked('The exact native completion receipt could not be verified.');
  if(rows[0]){
   const row=rows[0],d=finalData.parse(row.data);
   if(requestId&&(row.createdByUserId!==s.actorId||d.actorMembershipId!==actorMembership))throw missing();
   if(d.appointmentId!==a.id)throw missing();
   // Both native completed evidence and the original retained handoff still
   // match; later appointment cancellation does not rewrite the receipt.
   const h=await handoffRows(tx,s,a,m),o=h.find(x=>x.id===d.offerId&&x.sha256===d.offerSha256),r=h.find(x=>x.id===d.reviewId&&x.sha256===d.reviewSha256);
   if(!o||!r||r.fact.status!=='ready'||r.fact.offerId!==o.id||r.fact.offerSha256!==o.sha256||
    o.fact.milestoneVersion!==d.milestoneVersion||o.fact.appointmentVersion!==d.appointmentVersion||m.data.proofRef!==o.fact.reference||m.data.completed!==o.fact.workOn)
    throw blocked('The exact retained native completion evidence could not be verified.');
   return {tenantId:s.tenantId,projectId:s.projectId,appointmentId:a.id,milestoneId:m.id,appointmentVersion:a.version,milestoneVersion:m.version,
    receipt:receiptProjection(row,d,m),canFinalize:false,source:null};
  }
  if(requestId)throw missing();
  const b=await handoffContext(tx,s,appointmentId);
  let source:null|{offerId:string;offerSha256:string;reviewId:string;reviewSha256:string;workOn:string;reference:string}=null;
  try{const {offer,review}=await verifyReady(tx,s,b);source={offerId:offer.id,offerSha256:offer.sha256,reviewId:review.id,reviewSha256:review.sha256,
    workOn:String(offer.fact.workOn),reference:String(offer.fact.reference)};}
  catch(e){if(!(e instanceof DispatchError))throw e;}
  return {tenantId:s.tenantId,projectId:s.projectId,appointmentId:a.id,milestoneId:m.id,appointmentVersion:a.version,milestoneVersion:m.version,receipt:null,canFinalize:!!source,source};
 });
}
export async function finalizeCrewHandoff(s:Scope,appointmentId:string,c:z.infer<typeof crewFinalizeCommand>){
 if(!s.manager)throw missing();
 return db.transaction(async tx=>{
  await lock(tx,s);const actorMembershipId=await eligibleParticipant(tx,s,s.actorId,true);
  const a=await getAppointment(tx,s,appointmentId),m=await nativeMilestone(tx,s,String(a.data.milestoneId));if(!m)throw missing();
  const existing=await tx.select().from(items).where(and(finalScope(s,appointmentId))).limit(2);
  if(existing.length){
   if(existing.length!==1)throw blocked('The exact completion receipt is ambiguous.');const row=existing[0],d=finalData.parse(row.data);
   if(row.createdByUserId!==s.actorId||d.actorMembershipId!==actorMembershipId||d.requestId!==c.requestId||d.inputSha256!==proofDigest(c))throw blocked('This native completion was already recorded. Open its original receipt.');
   return {receipt:receiptProjection(row,d,m),replayed:true};
  }
  const b=await handoffContext(tx,s,appointmentId);
  if(b.row.version!==c.expectedVersion||b.m.version!==c.expectedMilestoneVersion)throw blocked('The appointment or milestone changed.');
  const {offer,review}=await verifyReady(tx,s,b);
  if(offer.id!==c.offerId||offer.sha256!==c.offerSha256||review.id!==c.reviewId||review.sha256!==c.reviewSha256)throw blocked('The exact ready review changed.');
  const contract=constructionContract.crew_milestone;
  const data=contract.parse({...b.m.data,completed:String(offer.fact.workOn),proofRef:String(offer.fact.reference),completionNote:c.completionNote});
  try{contract.validateState({status:'complete',data},{status:b.m.status,data:contract.parse(b.m.data)});}catch{throw blocked('The native milestone completion requirements are not met.');}
  const [saved]=await tx.update(items).set({status:'complete',data,version:b.m.version+1,updatedAt:new Date()})
   .where(and(matchTenant(s),eq(items.itemType,'industry_v1:crew_milestone'),eq(items.id,b.m.id),eq(items.version,b.m.version),eq(items.status,'in_progress'))).returning();
  if(!saved)throw blocked('The exact milestone changed.');
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_updated',entityType:saved.itemType,entityId:saved.id,
   metadata:{moduleSlug:slug,from:b.m.status,status:saved.status,version:saved.version}});
  const d=finalData.parse({projectId:s.projectId,appointmentId:a.id,milestoneId:m.id,appointmentVersion:a.version,milestoneVersion:m.version,
   completedMilestoneVersion:saved.version,offerId:offer.id,offerSha256:offer.sha256,reviewId:review.id,reviewSha256:review.sha256,
   actorMembershipId,requestId:c.requestId,inputSha256:proofDigest(c),nativeSha256:nativeDigest(saved),recordedAt:new Date().toISOString()});
  const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:finalizationType,title:'Exact crew handoff native completion receipt',
   status:'recorded',data:d,createdByUserId:s.actorId}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:finalizationType,entityId:receipt.id,
   action:'permit_crew_handoff_native_completed',metadata:{projectId:s.projectId,milestoneId:m.id,nativeVersion:saved.version}});
  // Appointment window/history is deliberately unchanged. Ordinary dependency
  // readiness sees the native completion but creates no appointment or release.
  return {receipt:receiptProjection(receipt,d,saved),replayed:false};
 });
}

// Field-worker daily actions on their own actual assignments across jobs.
// Managers using this view also see only their own assigned work.
export async function listPersonalCrewWork(s:Omit<Scope,'projectId'|'manager'>){
 const root={...s,projectId:'',manager:false};
 return db.transaction(async tx=>{
  await lock(tx,root);
  const rows=await tx.execute<{id:string;projectId:string;projectTitle:string;milestoneId:string;milestoneTitle:string;milestoneVersion:number;milestoneStatus:string}>(sql`
   SELECT dispatch.id,project.id AS "projectId",project.title AS "projectTitle",milestone.id AS "milestoneId",milestone.title AS "milestoneTitle",
    milestone.version AS "milestoneVersion",milestone.status AS "milestoneStatus"
   FROM module_workflow_items dispatch
   JOIN module_workflow_items project ON project.id::text=dispatch.data->>'projectId'
   JOIN module_workflow_items milestone ON milestone.id::text=dispatch.data->>'milestoneId' AND milestone.data->>'projectId'=project.id::text
   WHERE dispatch.tenant_id=${s.tenantId} AND dispatch.module_slug=${slug} AND dispatch.item_type=${type} AND dispatch.deleted_at IS NULL
   AND dispatch.data->>'assigneeId'=${s.actorId} AND dispatch.status IN ('scheduled','acknowledged','field_blocked')
   AND project.tenant_id=dispatch.tenant_id AND project.module_slug=dispatch.module_slug AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL
   AND milestone.tenant_id=dispatch.tenant_id AND milestone.module_slug=dispatch.module_slug AND milestone.item_type='industry_v1:crew_milestone' AND milestone.deleted_at IS NULL
   ORDER BY CASE WHEN dispatch.status='field_blocked' THEN 0 WHEN dispatch.status='acknowledged' THEN 1 ELSE 2 END,dispatch.data->>'startsAt',dispatch.id LIMIT 201`);
  const result=[];
  const graphs=new Map<string,Awaited<ReturnType<typeof dependencyGraph>>>();
  const assignedRows=new Map<string,Row[]>();
  for(const target of rows.rows.slice(0,200)){
   const scope={...root,projectId:target.projectId},row=await getAppointment(tx,scope,target.id);
   const group=assignedRows.get(target.projectId)??[];group.push(row);assignedRows.set(target.projectId,group);
   let dependencyBlocked=false;
   if(row.status==='scheduled'){
    let graph=graphs.get(target.projectId);if(!graph){graph=await dependencyGraph(tx,scope);graphs.set(target.projectId,graph);}
    dependencyBlocked=!(await configuredReadiness(tx,scope,target.milestoneId,graph)).ready;
   }
   // Invalid persisted time bounds are visible but not action-enabled from this aggregate.
   const validWindow=actualInstant(row.data.startsAt)&&actualInstant(row.data.endsAt)&&Date.parse(row.data.endsAt)>Date.parse(row.data.startsAt);
   const appointment=view(row,scope,dependencyBlocked),workOpen=['scheduled','in_progress'].includes(target.milestoneStatus);
   result.push({...target,version:row.version,status:row.status,startsAt:validWindow?row.data.startsAt:null,endsAt:validWindow?row.data.endsAt:null,
    assignmentNote:String(row.data.assignmentNote??''),workArea:String(row.data.workArea??''),crew:String(row.data.crew??''),
    canAcknowledge:validWindow&&workOpen&&appointment.canAcknowledge,dependencyBlocked,
    canReportBlocker:validWindow&&workOpen&&appointment.canReportBlocker,canOpenHandoff:validWindow&&row.status==='acknowledged'&&target.milestoneStatus==='in_progress',
    fieldBlockCode:row.status==='field_blocked'?String(row.data.fieldBlockCode??''):null,fieldBlockReason:row.status==='field_blocked'?String(row.data.fieldBlockReason??''):null,...(row.status==='scheduled'&&row.data.fieldBlockResolvedAt?{resumedSameSlotReason:String(row.data.fieldBlockResolutionReason??'')}: {})});
  }
  const labels:Awaited<ReturnType<typeof crewResourceLabels>>=new Map();
  for(const [projectId,appointments] of assignedRows)for(const [id,allocation] of await crewResourceLabels(tx,{...root,projectId},appointments))labels.set(id,allocation);
  return {assignments:result.map(row=>({...row,...labels.get(row.id)})),truncated:rows.rows.length>200};
 });
}

// Field arrival and departure attestations are not payroll, GPS verification,
// billing, or milestone completion. The original schedule is unchanged.
const visitObservationType='construction_crew_visit_observation_v1';
const observationId=z.string().uuid();
export const crewVisitObservationCommand=z.object({requestId:observationId,expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive(),previousId:observationId.nullable(),action:z.enum(['arrive','depart','review']),note:z.string().trim().min(3).max(550),confirmed:z.literal(true)}).strict();
type ObservationCommand=z.infer<typeof crewVisitObservationCommand>;
const observationPayload=z.object({projectId:observationId,appointmentId:observationId,milestoneId:observationId,workerId:observationId,actorId:observationId,command:crewVisitObservationCommand,recordedAt:z.string().refine(actualInstant)}).strict();
type ObservationPayload=z.infer<typeof observationPayload>;
async function currentObservationParticipant(tx:Tx,s:Scope){
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 await eligibleParticipant(tx,s,s.actorId,s.manager);
}
async function visitObservationContext(tx:Tx,s:Scope,id:string){
 await currentObservationParticipant(tx,s);await checkProject(tx,s);
 const row=await getAppointment(tx,s,id),m=await nativeMilestone(tx,s,String(row.data.milestoneId));
 if(!m)throw missing();
 const own=row.data.assigneeId===s.actorId,workerId=String(row.data.assigneeId),workerActive=['acknowledged','field_blocked'].includes(row.status);
 if(!s.manager&&(!own||!workerActive))throw missing();
 const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,visitObservationType),sql`${items.data}->>'appointmentId'=${id}`)).limit(4);
 if(rows.length>3)throw blocked('The visit observation history could not be verified.');
 const entries=rows.map(r=>{const p=observationPayload.safeParse(JSON.parse(String(r.data.payload)));
  if(!p.success||proofDigest(p.data)!==r.data.sha256||p.data.actorId!==r.createdByUserId||p.data.projectId!==s.projectId||p.data.appointmentId!==id||p.data.milestoneId!==m.id||p.data.workerId!==workerId||r.status!==p.data.command.action||r.version!==1)throw blocked('The visit observation history could not be verified.');
  return {id:r.id,p:p.data};});
 const stages=['arrive','depart','review'] as const;entries.sort((a,b)=>stages.indexOf(a.p.command.action)-stages.indexOf(b.p.command.action));
 if(new Set(entries.map(e=>e.p.command.requestId)).size!==entries.length||entries.some((e,i)=>e.p.command.action!==stages[i]||e.p.command.previousId!==(i?entries[i-1].id:null)||e.p.command.expectedAppointmentVersion>row.version||e.p.command.expectedMilestoneVersion>m.version||e.p.command.expectedAppointmentVersion<(i?entries[i-1].p.command.expectedAppointmentVersion:1)||e.p.command.expectedMilestoneVersion<(i?entries[i-1].p.command.expectedMilestoneVersion:1)||e.p.recordedAt<(i?entries[i-1].p.recordedAt:'')||(i<2?e.p.actorId!==workerId:e.p.actorId===workerId)))throw blocked('The visit observation history could not be verified.');
 const now=Date.now(),starts=actualInstant(row.data.startsAt)?Date.parse(row.data.startsAt):NaN,ends=actualInstant(row.data.endsAt)?Date.parse(row.data.endsAt):NaN;
 const canArrive=own&&row.status==='acknowledged'&&['scheduled','in_progress'].includes(m.status)&&entries.length===0&&Number.isFinite(starts)&&Number.isFinite(ends)&&ends>starts&&now>=starts-60*60_000&&now<=ends;
 const canDepart=own&&workerActive&&entries.length===1&&now>=Date.parse(entries[0].p.recordedAt)&&now<=Date.parse(entries[0].p.recordedAt)+24*60*60_000;
 const canReview=s.manager&&!own&&entries.length===2;
 return {row,m,workerId,entries,canArrive,canDepart,canReview};
}
function observationView(b:Awaited<ReturnType<typeof visitObservationContext>>,s:Scope){return {appointmentId:b.row.id,projectId:s.projectId,milestoneId:b.m.id,appointmentVersion:b.row.version,milestoneVersion:b.m.version,canArrive:b.canArrive,canDepart:b.canDepart,canReview:b.canReview,entries:b.entries.map(({id,p})=>({id,action:p.command.action,requestId:p.actorId===s.actorId?p.command.requestId:null,note:p.command.note,recordedAt:p.recordedAt,previousId:p.command.previousId,appointmentVersion:p.command.expectedAppointmentVersion,milestoneVersion:p.command.expectedMilestoneVersion,recordedByMe:p.actorId===s.actorId}))};}
export async function readCrewVisitObservation(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return observationView(await visitObservationContext(tx,s,id),s);});}
export async function writeCrewVisitObservation(s:Scope,id:string,c:ObservationCommand){return db.transaction(async tx=>{
 await lock(tx,s);const b=await visitObservationContext(tx,s,id),prior=b.entries.find(e=>e.p.command.requestId===c.requestId);
 if(prior){if(prior.p.actorId!==s.actorId||proofDigest(prior.p.command)!==proofDigest(c))throw blocked('This visit observation request changed.');return observationView(b,s);}
 if(b.row.version!==c.expectedAppointmentVersion||b.m.version!==c.expectedMilestoneVersion||c.previousId!==(b.entries.at(-1)?.id??null)||!(c.action==='arrive'?b.canArrive:c.action==='depart'?b.canDepart:b.canReview))throw blocked('The exact assignment or visit observation stage changed. Reload before continuing.');
 const p:ObservationPayload={projectId:s.projectId,appointmentId:id,milestoneId:b.m.id,workerId:b.workerId,actorId:s.actorId,command:c,recordedAt:new Date().toISOString()};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:visitObservationType,title:'Actual field visit observation',status:c.action,createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,payload:JSON.stringify(p),sha256:proofDigest(p)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:visitObservationType,entityId:saved.id,action:'permit_crew_visit_'+c.action,metadata:{projectId:s.projectId,appointmentId:id}});
 return observationView(await visitObservationContext(tx,s,id),s);
});}


const blockerTaskType='construction_field_blocker_corrective_task_v1';
export const fieldBlockerTaskCommand=z.object({requestId:observationId,expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive(),title:z.string().trim().min(2).max(150),crew:z.string().trim().min(2).max(120),workArea:z.string().trim().min(2).max(180),start:z.string().refine(calendar),due:z.string().refine(calendar),instruction:z.string().trim().min(6).max(400),confirmedInternalCorrectiveWork:z.literal(true)}).strict();
type BlockerTaskCommand=z.infer<typeof fieldBlockerTaskCommand>;
function taskReceipt(r:Row,s:Scope){const raw=r.data.payload;if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.data.sha256||r.version!==1)throw blocked('Stored corrective task could not be verified.');const f=JSON.parse(raw);
 if(f.projectId!==s.projectId||f.actorId!==r.createdByUserId||f.appointmentId!==r.data.appointmentId||f.requestId!==r.data.requestId||f.blockedAt!==r.data.blockedAt||typeof f.correctiveMilestoneId!=='string')throw blocked('Stored corrective task could not be verified.');
 return {id:r.id,...f,requestId:f.actorId===s.actorId?f.requestId:null,command:{...f.command,requestId:f.actorId===s.actorId?f.requestId:null}};
}
async function blockerTaskState(tx:Tx,s:Scope,row:Row){
 if(!row.data.fieldBlockedAt)return null;
 const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,blockerTaskType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${row.id}`,sql`${items.data}->>'blockedAt'=${String(row.data.fieldBlockedAt)}`)).limit(2);if(!rows.length)return null;
 if(rows.length!==1)throw blocked('Current corrective task is inconsistent.');const f=taskReceipt(rows[0],s);
 if(f.blockerCode!==row.data.fieldBlockCode||f.originalMilestoneId!==row.data.milestoneId||f.workerId!==row.data.fieldBlockedBy)throw blocked('Current corrective task source changed.');
 const m=await nativeMilestone(tx,s,f.correctiveMilestoneId);if(!m)throw blocked('The linked corrective milestone is unavailable.');
 const ready=m.status==='complete'&&calendar(m.data.completed)&&calendar(m.data.start)&&m.data.completed>=m.data.start&&m.data.completed<=new Date().toISOString().slice(0,10)&&typeof m.data.completionNote==='string'&&!!m.data.completionNote.trim()&&typeof m.data.proofRef==='string'&&!!m.data.proofRef.trim();
 return {id:rows[0].id,correctiveMilestoneId:m.id,title:m.title,version:m.version,status:m.status,instruction:String(f.command.instruction),ready,completionSha256:ready?proofDigest({id:m.id,version:m.version,completed:m.data.completed,completionNote:m.data.completionNote,proofRef:m.data.proofRef}):null};
}
export function readBlockerTask(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);if(!s.manager)throw missing();await currentObservationParticipant(tx,s);await checkProject(tx,s);const row=await getAppointment(tx,s,id),m=await nativeMilestone(tx,s,String(row.data.milestoneId));if(!m)throw missing();const current=await blockerTaskState(tx,s,row);return {projectId:s.projectId,appointmentId:id,appointmentVersion:row.version,milestoneVersion:m.version,canCreate:row.status==='field_blocked'&&row.data.fieldBlockedBy!==s.actorId&&m.status!=='complete'&&!current,current};});}
export function createBlockerTask(s:Scope,id:string,c:BlockerTaskCommand){return db.transaction(async tx=>{
 await lock(tx,s);if(!s.manager)throw missing();await currentObservationParticipant(tx,s);await checkProject(tx,s);const row=await getAppointment(tx,s,id),m=await nativeMilestone(tx,s,String(row.data.milestoneId));if(!m)throw missing();
 const prior=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,blockerTaskType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2),binding=proofDigest(c);
 if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==s.actorId||prior[0].data.projectId!==s.projectId||prior[0].data.appointmentId!==id||prior[0].data.binding!==binding)throw blocked('Original corrective task request changed.');return {receipt:taskReceipt(prior[0],s),replayed:true};}
 if(row.status!=='field_blocked'||row.version!==c.expectedAppointmentVersion||m.version!==c.expectedMilestoneVersion||m.status==='complete'||row.data.fieldBlockedBy!==row.data.assigneeId||row.data.fieldBlockedBy===s.actorId||!actualInstant(row.data.fieldBlockedAt)||!crewFieldBlockReasons.includes(row.data.fieldBlockCode as typeof crewFieldBlockReasons[number]))throw blocked('Review the exact current field blocker.');
 if(await blockerTaskState(tx,s,row))throw blocked('This current field blocker already has a corrective milestone.');
 const today=new Date().toISOString().slice(0,10);if(c.start<today||c.due<c.start)throw blocked('Choose an actual current internal corrective work interval.');
 const [project]=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!project||project.status!=='active'||c.due>String(project.data.targetDate))throw blocked('Corrective work must be within the active project target.');
 const contract=constructionContract.crew_milestone;let data:ReturnType<typeof contract.parse>;try{data=contract.parse({projectId:s.projectId,crew:c.crew,workArea:c.workArea,start:c.start,due:c.due,blocker:'',completed:'',completionNote:'',proofRef:''});contract.validateState({status:'scheduled',data},undefined);}catch{throw blocked('Check the actual corrective milestone.');}
 const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:crew_milestone',status:'scheduled',title:c.title,createdByUserId:s.actorId,data}).returning();
 const f={projectId:s.projectId,appointmentId:id,actorId:s.actorId,requestId:c.requestId,originalMilestoneId:m.id,workerId:row.data.assigneeId,blockedAt:row.data.fieldBlockedAt,blockerCode:row.data.fieldBlockCode,correctiveMilestoneId:made.id,command:c},payload=JSON.stringify(f);
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:blockerTaskType,title:'Native corrective work for actual field blocker',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,requestId:c.requestId,blockedAt:String(row.data.fieldBlockedAt),binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'scheduled'}});await audit(tx,s,saved,'corrective_task_created');
 return {receipt:taskReceipt(saved,s),replayed:false};
});}
export function readBlockerTaskReceipt(s:Scope,id:string,requestId:string){return db.transaction(async tx=>{await lock(tx,s);if(!s.manager)throw missing();await currentObservationParticipant(tx,s);await checkProject(tx,s);const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,blockerTaskType),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length!==1)throw missing();return {receipt:taskReceipt(rows[0],s)};});}

const laborObservationType='construction_crew_labor_observation_v1';
const laborBase=z.object({requestId:observationId,previousId:observationId.nullable(),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive()});
export const crewLaborCommand=z.discriminatedUnion('action',[
 laborBase.extend({action:z.literal('submit'),nonWorkMinutes:z.number().int().min(0).max(1440),note:z.string().trim().min(4).max(500),confirmedActualWork:z.literal(true)}).strict(),
 laborBase.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(500),confirmedInternalOnly:z.literal(true)}).strict()
]);
type LaborCommand=z.infer<typeof crewLaborCommand>;
const laborFacts=z.object({projectId:observationId,appointmentId:observationId,milestoneId:observationId,workerId:observationId,actorId:observationId,command:crewLaborCommand,arrivalId:observationId,departureId:observationId,elapsedMinutes:z.number().int().min(0).max(1440),workedMinutes:z.number().int().min(0).max(1440).nullable()}).strict();
async function laborContext(tx:Tx,s:Scope,id:string){
 const b=await visitObservationContext(tx,s,id),arrival=b.entries[0],departure=b.entries[1],observed=arrival&&departure&&arrival.p.command.action==='arrive'&&departure.p.command.action==='depart';
 const elapsedMinutes=observed?Math.floor((Date.parse(departure.p.recordedAt)-Date.parse(arrival.p.recordedAt))/60000):null;
 const sourceSha256=observed?proofDigest({projectId:s.projectId,appointmentId:id,milestoneId:b.m.id,workerId:b.workerId,arrival,departure}):null;
 const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,laborObservationType),sql`${items.data}->>'appointmentId'=${id}`)).limit(31);
 if(rows.length>30)throw blocked('The internal field labor record limit was reached.');
 const all=rows.map(r=>{const raw=r.data.payload;if(typeof raw!=='string')throw blocked('Stored internal labor history is invalid.');let parsed;try{parsed=laborFacts.safeParse(JSON.parse(raw));}catch{throw blocked('Stored internal labor history is invalid.');}
  if(!parsed.success||proofDigest(parsed.data)!==r.data.sha256||parsed.data.actorId!==r.createdByUserId||parsed.data.projectId!==s.projectId||parsed.data.appointmentId!==id||parsed.data.milestoneId!==b.m.id||parsed.data.workerId!==b.workerId||parsed.data.arrivalId!==arrival?.id||parsed.data.departureId!==departure?.id||parsed.data.command.sourceSha256!==sourceSha256||parsed.data.elapsedMinutes!==elapsedMinutes||r.version!==1||r.status!==parsed.data.command.action)throw blocked('Stored internal labor history is invalid.');return {id:r.id,f:parsed.data,at:r.createdAt.toISOString()};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(r=>r.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored internal labor sequence is invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored internal labor sequence is invalid.');
 for(const [i,e] of chain.entries()){const c=e.f.command,prior=chain[i-1]?.f.command;if(c.action==='submit'){
  if(e.f.actorId!==b.workerId||prior&&!(prior.action==='review'&&prior.decision==='return')||c.nonWorkMinutes>e.f.elapsedMinutes||e.f.workedMinutes!==e.f.elapsedMinutes-c.nonWorkMinutes)throw blocked('Stored internal labor calculation is inconsistent.');
 }else if(e.f.actorId===b.workerId||prior?.action!=='submit'||e.f.workedMinutes!==null)throw blocked('Stored internal labor review is inconsistent.');}
 const tail=chain.at(-1),c=tail?.f.command,current=!!sourceSha256&&elapsedMinutes!==null&&elapsedMinutes>=0&&elapsedMinutes<=1440&&['acknowledged','field_blocked'].includes(b.row.status)&&b.m.status!=='complete';
 return {b,arrival,departure,elapsedMinutes,sourceSha256,chain,tail,canSubmit:current&&b.workerId===s.actorId&&(!c||c.action==='review'&&c.decision==='return'),canReview:current&&s.manager&&b.workerId!==s.actorId&&c?.action==='submit'};
}
function laborView(s:Scope,v:Awaited<ReturnType<typeof laborContext>>){return {projectId:s.projectId,appointmentId:v.b.row.id,milestoneId:v.b.m.id,appointmentVersion:v.b.row.version,milestoneVersion:v.b.m.version,sourceSha256:v.sourceSha256,arrivalAt:v.arrival?.p.recordedAt??null,departureAt:v.departure?.p.recordedAt??null,elapsedMinutes:v.elapsedMinutes,canSubmit:v.canSubmit,canReview:v.canReview,history:v.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,workedMinutes:e.f.workedMinutes,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
export function readCrewLabor(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return laborView(s,await laborContext(tx,s,id));});}
export function writeCrewLabor(s:Scope,id:string,c:LaborCommand){return db.transaction(async tx=>{
 await lock(tx,s);const v=await laborContext(tx,s,id),prior=v.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(prior.f.actorId!==s.actorId||proofDigest(prior.f.command)!==proofDigest(c))throw blocked('Original internal labor action differs.');return laborView(s,v);}
 if(!v.arrival||!v.departure||v.elapsedMinutes===null||c.sourceSha256!==v.sourceSha256||c.expectedAppointmentVersion!==v.b.row.version||c.expectedMilestoneVersion!==v.b.m.version||c.previousId!==(v.tail?.id??null)||v.chain.length>=30||!(c.action==='submit'?v.canSubmit:v.canReview))throw blocked('Current visit or internal labor stage changed.');
 if(c.action==='submit'&&c.nonWorkMinutes>v.elapsedMinutes)throw blocked('Non-work minutes cannot exceed the actual recorded elapsed visit.');
 if(c.action==='review'){await eligibleParticipant(tx,s,v.b.workerId,false);}
 const f:z.infer<typeof laborFacts>={projectId:s.projectId,appointmentId:id,milestoneId:v.b.m.id,workerId:v.b.workerId,actorId:s.actorId,command:c,arrivalId:v.arrival.id,departureId:v.departure.id,elapsedMinutes:v.elapsedMinutes,workedMinutes:c.action==='submit'?v.elapsedMinutes-c.nonWorkMinutes:null};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:laborObservationType,status:c.action,title:'Internal actual field labor reconciliation',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,payload:JSON.stringify(f),sha256:proofDigest(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:laborObservationType,entityId:saved.id,action:'permit_crew_internal_labor_'+c.action,metadata:{projectId:s.projectId,appointmentId:id}});
 return laborView(s,await laborContext(tx,s,id));
});}

// A verified same-slot administrative blocker may be cleared without creating
// a duplicate appointment. Safety blockers and departed visits require the
// separate manager follow-up path; this never certifies a safe worksite.

const fieldProductionType='construction_field_production_report_v1';
const productionBase=z.object({requestId:observationId,previousId:observationId.nullable(),expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive(),departureId:observationId});
const productionLine=z.object({work:z.string().trim().min(2).max(120),unit:z.enum(['pieces','feet','square_feet','cubic_yards','rooms','loads','other']),quantity:z.number().int().min(1).max(100000),reference:z.string().trim().min(2).max(120)}).strict();
export const fieldProductionCommand=z.discriminatedUnion('action',[
 productionBase.extend({action:z.literal('report'),conditions:z.enum(['dry','wet','cold','hot','indoor','other']),crewCount:z.number().int().min(1).max(100),workSummary:z.string().trim().min(4).max(500),quantities:z.array(productionLine).max(12),materialObservation:z.string().trim().max(300),remaining:z.string().trim().max(500),confirmedActualReport:z.literal(true)}).strict(),
 productionBase.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(350)}).strict()
]);
type ProductionCommand=z.infer<typeof fieldProductionCommand>;
const productionFact=z.object({projectId:observationId,appointmentId:observationId,milestoneId:observationId,workerId:observationId,actorId:observationId,command:fieldProductionCommand}).strict();
async function productionContext(tx:Tx,s:Scope,id:string){
 const b=await visitObservationContext(tx,s,id),departure=b.entries[1],rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,fieldProductionType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`)).limit(31);
 if(rows.length>30)throw blocked('Field production report history limit reached.');
 const all=rows.map(r=>{let f;try{f=productionFact.parse(JSON.parse(String(r.data.payload)));}catch{throw blocked('Stored field report could not be verified.');}
  if(proofDigest(f)!==r.data.sha256||r.createdByUserId!==f.actorId||f.projectId!==s.projectId||f.appointmentId!==id||f.milestoneId!==b.m.id||f.workerId!==b.workerId||f.command.departureId!==departure?.id||r.status!==f.command.action||r.version!==1)throw blocked('Stored field report could not be verified.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored field report sequence could not be verified.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored field report sequence is invalid.');
 for(const [i,e] of chain.entries()){const c=e.f.command,prior=chain[i-1]?.f.command;if(c.action==='report'){if(e.f.actorId!==b.workerId||prior&&!(prior.action==='review'&&prior.decision==='return')||new Set(c.quantities.map(x=>x.work.toLowerCase()+'|'+x.unit)).size!==c.quantities.length)throw blocked('Stored field report sequence is invalid.');}else if(e.f.actorId===b.workerId||prior?.action!=='report')throw blocked('Stored independent field review is invalid.');}
 const tail=chain.at(-1),c=tail?.f.command,current=!!departure&&departure.p.command.action==='depart'&&['acknowledged','field_blocked'].includes(b.row.status)&&b.m.status!=='complete';
 return {b,departure,chain,tail,canReport:current&&b.workerId===s.actorId&&(!c||c.action==='review'&&c.decision==='return'),canReview:current&&s.manager&&b.workerId!==s.actorId&&c?.action==='report'};
}
function productionView(s:Scope,b:Awaited<ReturnType<typeof productionContext>>){return {projectId:s.projectId,appointmentId:b.b.row.id,milestoneId:b.b.m.id,appointmentVersion:b.b.row.version,milestoneVersion:b.b.m.version,departureId:b.departure?.id??null,canReport:b.canReport,canReview:b.canReview,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
export function readFieldProduction(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return productionView(s,await productionContext(tx,s,id));});}
export function writeFieldProduction(s:Scope,id:string,c:ProductionCommand){return db.transaction(async tx=>{
 await lock(tx,s);const b=await productionContext(tx,s,id),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(prior.f.actorId!==s.actorId||proofDigest(prior.f.command)!==proofDigest(c))throw blocked('Original field report request changed.');return productionView(s,b);}
 if(b.b.row.version!==c.expectedAppointmentVersion||b.b.m.version!==c.expectedMilestoneVersion||b.departure?.id!==c.departureId||c.previousId!==(b.tail?.id??null)||b.chain.length>=30||!(c.action==='report'?b.canReport:b.canReview))throw blocked('The exact current visit or field report stage changed.');
 if(c.action==='report'&&new Set(c.quantities.map(x=>x.work.toLowerCase()+'|'+x.unit)).size!==c.quantities.length)throw blocked('Record each actual work quantity once per unit.');
 if(!b.departure)throw blocked('Actual departure observation unavailable.');await eligibleParticipant(tx,s,b.b.workerId,false,b.departure.p.recordedAt);
 const f={projectId:s.projectId,appointmentId:id,milestoneId:b.b.m.id,workerId:b.b.workerId,actorId:s.actorId,command:c},[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:fieldProductionType,status:c.action,title:'Actual field production report',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,payload:JSON.stringify(f),sha256:proofDigest(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:fieldProductionType,entityId:saved.id,action:'permit_field_production_'+c.action,metadata:{projectId:s.projectId,appointmentId:id}});return productionView(s,await productionContext(tx,s,id));
});}


const fieldTakeoffType='construction_field_takeoff_v1';
const takeoffBase=z.object({requestId:observationId,previousId:observationId.nullable(),expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive(),arrivalId:observationId});
const measureBase=z.object({label:z.string().trim().min(2).max(120),location:z.string().trim().min(2).max(140),count:z.number().int().min(1).max(1000),reference:z.string().trim().min(2).max(160)});
const takeoffLine=z.discriminatedUnion('kind',[
 measureBase.extend({kind:z.literal('count')}).strict(),measureBase.extend({kind:z.literal('length'),lengthMm:z.number().int().min(1).max(1_000_000)}).strict(),measureBase.extend({kind:z.literal('area'),lengthMm:z.number().int().min(1).max(1_000_000),widthMm:z.number().int().min(1).max(1_000_000)}).strict()
]);
export const fieldTakeoffCommand=z.discriminatedUnion('action',[
 takeoffBase.extend({action:z.literal('measure'),lines:z.array(takeoffLine).min(1).max(12),note:z.string().trim().min(4).max(400),confirmedActualMeasurements:z.literal(true)}).strict(),
 takeoffBase.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:z.string().trim().min(4).max(350)}).strict()
]);
type TakeoffCommand=z.infer<typeof fieldTakeoffCommand>;
function measureResults(lines:z.infer<typeof takeoffLine>[]){
 if(new Set(lines.map(l=>l.label.toLowerCase()+'|'+l.location.toLowerCase()+'|'+l.kind)).size!==lines.length)throw blocked('Record each measured work item, location and measurement type once.');
 return lines.map(l=>({label:l.label,location:l.location,unit:l.kind==='count'?'count':l.kind==='length'?'mm':'mm2',quantity:l.kind==='count'?l.count:l.kind==='length'?l.lengthMm*l.count:l.lengthMm*l.widthMm*l.count}));
}
const takeoffFacts=z.object({projectId:observationId,appointmentId:observationId,milestoneId:observationId,workerId:observationId,actorId:observationId,command:fieldTakeoffCommand,result:z.array(z.object({label:z.string(),location:z.string(),unit:z.enum(['count','mm','mm2']),quantity:z.number().int().positive().max(1_000_000_000_000_000)}).strict()).max(12)}).strict();
async function takeoffContext(tx:Tx,s:Scope,id:string){
 const b=await visitObservationContext(tx,s,id),arrival=b.entries[0],rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,fieldTakeoffType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`)).limit(31);
 if(rows.length>30)throw blocked('Field measurement history limit reached.');
 const all=rows.map(r=>{let f;try{f=takeoffFacts.parse(JSON.parse(String(r.data.payload)));}catch{throw blocked('Stored field measurements could not be verified.');}
  if(proofDigest(f)!==r.data.sha256||r.createdByUserId!==f.actorId||f.projectId!==s.projectId||f.appointmentId!==id||f.milestoneId!==b.m.id||f.workerId!==b.workerId||f.command.arrivalId!==arrival?.id||r.status!==f.command.action||r.version!==1||proofDigest(f.result)!==proofDigest(f.command.action==='measure'?measureResults(f.command.lines):[]))throw blocked('Stored field measurement history invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored field measurement sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored field measurement sequence invalid.');
 for(const [i,e] of chain.entries()){const c=e.f.command,prior=chain[i-1]?.f.command;if(c.action==='measure'){if(e.f.actorId!==b.workerId||prior&&!(prior.action==='review'&&prior.decision==='return'))throw blocked('Stored measurement sequence invalid.');}else if(e.f.actorId===b.workerId||prior?.action!=='measure')throw blocked('Stored independent measurement review invalid.');}
 const tail=chain.at(-1),c=tail?.f.command,current=!!arrival&&arrival.p.command.action==='arrive'&&['acknowledged','field_blocked'].includes(b.row.status)&&b.m.status!=='complete';
 return {b,arrival,chain,tail,canMeasure:current&&b.workerId===s.actorId&&(!c||c.action==='review'&&c.decision==='return'),canReview:current&&s.manager&&b.workerId!==s.actorId&&c?.action==='measure'};
}
function takeoffView(s:Scope,b:Awaited<ReturnType<typeof takeoffContext>>){return {projectId:s.projectId,appointmentId:b.b.row.id,milestoneId:b.b.m.id,appointmentVersion:b.b.row.version,milestoneVersion:b.b.m.version,arrivalId:b.arrival?.id??null,canMeasure:b.canMeasure,canReview:b.canReview,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,result:e.f.result,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
export function readFieldTakeoff(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return takeoffView(s,await takeoffContext(tx,s,id));});}
export function writeFieldTakeoff(s:Scope,id:string,c:TakeoffCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await takeoffContext(tx,s,id),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(prior.f.actorId!==s.actorId||proofDigest(prior.f.command)!==proofDigest(c))throw blocked('Original field measurement request changed.');return takeoffView(s,b);}
 if(!b.arrival||b.b.row.version!==c.expectedAppointmentVersion||b.b.m.version!==c.expectedMilestoneVersion||b.arrival.id!==c.arrivalId||c.previousId!==(b.tail?.id??null)||b.chain.length>=30||!(c.action==='measure'?b.canMeasure:b.canReview))throw blocked('The exact current visit or measurement stage changed.');
 await eligibleParticipant(tx,s,b.b.workerId,false,b.arrival.p.recordedAt);
 const f={projectId:s.projectId,appointmentId:id,milestoneId:b.b.m.id,workerId:b.b.workerId,actorId:s.actorId,command:c,result:c.action==='measure'?measureResults(c.lines):[]};
 const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:fieldTakeoffType,status:c.action,title:'Actual measured field quantities',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,payload:JSON.stringify(f),sha256:proofDigest(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:fieldTakeoffType,entityId:saved.id,action:'permit_field_takeoff_'+c.action,metadata:{projectId:s.projectId,appointmentId:id}});return takeoffView(s,await takeoffContext(tx,s,id));
});}


const logisticsType='construction_site_logistics_v1';
const logisticsBase=z.object({requestId:observationId,previousId:observationId.nullable(),expectedAppointmentVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive(),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/)});
export const siteLogisticsCommand=z.discriminatedUnion('action',[
 logisticsBase.extend({action:z.literal('plan'),meetingPoint:z.string().trim().min(2).max(180),parking:z.string().trim().max(200),staging:z.string().trim().max(200),instructions:z.string().trim().min(4).max(350),confirmedNoCredentials:z.literal(true)}).strict(),
 logisticsBase.extend({action:z.literal('respond'),decision:z.enum(['acknowledge','clarification_needed']),note:z.string().trim().min(4).max(300)}).strict(),
 logisticsBase.extend({action:z.literal('withdraw'),note:z.string().trim().min(4).max(300)}).strict()
]);
type LogisticsCommand=z.infer<typeof siteLogisticsCommand>;
const logisticsFacts=z.object({projectId:observationId,appointmentId:observationId,milestoneId:observationId,workerId:observationId,actorId:observationId,command:siteLogisticsCommand}).strict();
async function logisticsContext(tx:Tx,s:Scope,id:string){
 await currentObservationParticipant(tx,s);await checkProject(tx,s);
 const row=await getAppointment(tx,s,id),m=await nativeMilestone(tx,s,String(row.data.milestoneId));if(!m||typeof row.data.assigneeId!=='string'||!actualInstant(row.data.startsAt)||!actualInstant(row.data.endsAt))throw missing();
 const workerId=row.data.assigneeId,own=workerId===s.actorId,active=['scheduled','acknowledged','field_blocked'].includes(row.status)&&m.status!=='complete'&&Date.parse(row.data.endsAt)>Date.now();
 if(!s.manager&&(!own||!active))throw missing();const sourceSha256=proofDigest({projectId:s.projectId,appointmentId:id,milestoneId:m.id,workerId,startsAt:row.data.startsAt,endsAt:row.data.endsAt});
 const rows=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,logisticsType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`)).limit(41);
 if(rows.length>40)throw blocked('Site logistics history limit reached.');
 const all=rows.map(r=>{let f;try{f=logisticsFacts.parse(JSON.parse(String(r.data.payload)));}catch{throw blocked('Stored site logistics could not be verified.');}
  if(proofDigest(f)!==r.data.sha256||r.createdByUserId!==f.actorId||f.projectId!==s.projectId||f.appointmentId!==id||f.milestoneId!==m.id||f.workerId!==workerId||f.command.sourceSha256!==sourceSha256||r.status!==f.command.action||r.version!==1)throw blocked('Stored site logistics could not be verified.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw blocked('Stored site logistics sequence invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw blocked('Stored site logistics sequence invalid.');
 let plan:typeof all[number]|undefined;for(const [i,e] of chain.entries()){const c=e.f.command,prior=chain[i-1]?.f.command;
  if(c.action==='plan'){if(e.f.actorId===workerId)throw blocked('Stored manager logistics direction invalid.');plan=e;}
  else if(c.action==='respond'){if(!plan||prior?.action!=='plan'||e.f.actorId!==workerId)throw blocked('Stored worker logistics response invalid.');}
  else{if(!plan||e.f.actorId===workerId||prior?.action==='withdraw')throw blocked('Stored logistics withdrawal invalid.');plan=undefined;}}
 const tail=chain.at(-1),canPlan=active&&s.manager&&!own,canRespond=active&&own&&tail?.f.command.action==='plan',canWithdraw=active&&s.manager&&!own&&!!plan;
 return {row,m,workerId,sourceSha256,chain,tail,plan,canPlan,canRespond,canWithdraw};
}
function logisticsView(s:Scope,b:Awaited<ReturnType<typeof logisticsContext>>){return {projectId:s.projectId,appointmentId:b.row.id,milestoneId:b.m.id,appointmentVersion:b.row.version,milestoneVersion:b.m.version,sourceSha256:b.sourceSha256,canPlan:b.canPlan,canRespond:b.canRespond,canWithdraw:b.canWithdraw,currentPlanId:b.plan?.id??null,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
export function readSiteLogistics(s:Scope,id:string){return db.transaction(async tx=>{await lock(tx,s);return logisticsView(s,await logisticsContext(tx,s,id));});}
export function writeSiteLogistics(s:Scope,id:string,c:LogisticsCommand){return db.transaction(async tx=>{await lock(tx,s);const b=await logisticsContext(tx,s,id),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(prior.f.actorId!==s.actorId||proofDigest(prior.f.command)!==proofDigest(c))throw blocked('Original site logistics action changed.');return logisticsView(s,b);}
 if(b.row.version!==c.expectedAppointmentVersion||b.m.version!==c.expectedMilestoneVersion||b.sourceSha256!==c.sourceSha256||c.previousId!==(b.tail?.id??null)||b.chain.length>=40||!(c.action==='plan'?b.canPlan:c.action==='respond'?b.canRespond:b.canWithdraw))throw blocked('Current visit or logistics direction changed.');
 if(c.action==='plan'&&[c.meetingPoint,c.parking,c.staging,c.instructions].some(v=>/https?:\/\/|\b(?:password|passcode|pin code|gate code|door code|access code|keycode|credential)\b/i.test(v)))throw blocked('Use neutral logistics directions without access links or credential details.');
 await eligibleParticipant(tx,s,b.workerId,false);
 const f={projectId:s.projectId,appointmentId:id,milestoneId:b.m.id,workerId:b.workerId,actorId:s.actorId,command:c},[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:logisticsType,status:c.action,title:'Internal field site logistics direction',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,payload:JSON.stringify(f),sha256:proofDigest(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:logisticsType,entityId:saved.id,action:'permit_site_logistics_'+c.action,metadata:{projectId:s.projectId,appointmentId:id}});return logisticsView(s,await logisticsContext(tx,s,id));
});}

const resumeSameType='construction_crew_same_slot_resume_v1';
export const sameSlotResumeBasis=z.object({expectedVersion:z.number().int().positive(),expectedMilestoneVersion:z.number().int().positive()}).strict();
export const sameSlotResumeCommand=sameSlotResumeBasis.extend({requestId:z.string().uuid(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),reference:z.string().trim().min(3).max(160),reason:z.string().trim().min(6).max(400),confirmedActualResolution:z.literal(true)}).strict();
type SameSlotBasis=z.infer<typeof sameSlotResumeBasis>;type SameSlotCommand=z.infer<typeof sameSlotResumeCommand>;
const resumeSameRows=(s:Scope,id:string)=>and(matchTenant(s),eq(items.itemType,resumeSameType),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`);
async function exactResumeParticipant(tx:Tx,s:Scope,userId:string,manager:boolean){
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id WHERE a.tenant_id=${s.tenantId} AND a.user_id=${userId} AND m.slug=${slug} FOR SHARE OF a`);
 await eligibleParticipant(tx,s,userId,manager);
}
async function sameSlotResumeFacts(tx:Tx,s:Scope,id:string,c:SameSlotBasis){
 if(!s.manager)throw missing();await exactResumeParticipant(tx,s,s.actorId,true);
 const row=await getAppointment(tx,s,id),m=await nativeMilestone(tx,s,String(row.data.milestoneId));if(!m)throw missing();
 const workerId=String(row.data.assigneeId);await exactResumeParticipant(tx,s,workerId,false);
 const [project]=await tx.select({id:items.id,version:items.version,status:items.status}).from(items).where(and(matchTenant(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
 if(!project||project.status!=='active'||row.status!=='field_blocked'||row.version!==c.expectedVersion||m.version!==c.expectedMilestoneVersion||row.data.fieldBlockedBy!==workerId||workerId===s.actorId||!actualInstant(row.data.startsAt)||!actualInstant(row.data.endsAt)||!actualInstant(row.data.fieldBlockedAt)||!['access_unavailable','materials_required','prior_work_incomplete'].includes(String(row.data.fieldBlockCode)))throw blocked('Only a current independent administrative blocker on an active unchanged appointment may use this same-slot recovery. Use the separate follow-up for other cases.');
 const corrective=await blockerTaskState(tx,s,row);if(corrective&&!corrective.ready)throw blocked('Complete the recorded corrective milestone with actual proof before same-slot recovery.');
 const startsAt=row.data.startsAt,endsAt=row.data.endsAt;timeBounds(startsAt,endsAt);
 if(Date.now()>=Date.parse(endsAt))throw blocked('The original visit window has ended. Assign a reviewed follow-up visit instead.');
 const pre=await reviewCrewWindowLocked(tx,s,{milestoneId:m.id,assigneeId:workerId,startsAt,endsAt,replacing:{id,expectedVersion:row.version,expectedMilestoneVersion:m.version}});
 if(pre.windowStatus!=='no_recorded_overlap'||!pre.predecessorReady||pre.milestone.stage!=='available_for_internal_review'||!pre.milestone.planning||startsAt.slice(0,10)<pre.milestone.planning.start||endsAt.slice(0,10)>pre.milestone.planning.due)throw blocked('The exact original window, active milestone, worker availability or recorded prerequisites cannot be verified. Plan a reviewed successor.');
 const observation=await visitObservationContext(tx,s,id);
 if(observation.entries.some(e=>e.p.command.action==='depart'||e.p.command.action==='review'))throw blocked('The worker has already recorded departure. Use a separate reviewed follow-up visit.');
 const resourceLabels=(await crewResourceLabels(tx,s,[row])).get(id);if(resourceLabels?.resourceAllocationUnverified)throw blocked('The current named resource allocation cannot be verified. Review the resource desk first.');
 const slots=await tx.select().from(items).where(and(matchTenant(s),eq(items.itemType,'construction_resource_slot_v1'),eq(items.status,'held'),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'appointmentId'=${id}`)).orderBy(items.id).limit(51);
 if(slots.length>50)throw blocked('Too many resource allocations to verify the original visit.');
 const facts={projectId:s.projectId,projectVersion:project.version,appointmentId:id,appointmentVersion:row.version,milestoneId:m.id,milestoneVersion:m.version,workerId,startsAt,endsAt,blockerCode:String(row.data.fieldBlockCode),blockerReason:String(row.data.fieldBlockReason),blockedAt:row.data.fieldBlockedAt,preflightSha256:pre.recoverySha256,resources:slots.map(r=>({id:r.id,version:r.version,data:r.data})),observationIds:observation.entries.map(e=>e.id)};
 return {row,m,facts,review:{projectId:s.projectId,appointmentId:id,appointmentVersion:row.version,milestoneId:m.id,milestoneVersion:m.version,startsAt,endsAt,blockerCode:facts.blockerCode,blockerReason:facts.blockerReason,blockedAt:facts.blockedAt,resourceLabels:resourceLabels?.resourceAllocations??[],sha256:proofDigest(facts),requiresWorkerAcknowledgment:true}};
}
export async function previewSameSlotResume(s:Scope,id:string,c:SameSlotBasis){return db.transaction(async tx=>{await lock(tx,s);return (await sameSlotResumeFacts(tx,s,id,c)).review;});}
function sameSlotReceipt(r:Row,s:Scope,id:string){
 const payload=r.data.payload;if(typeof payload!=='string'||createHash('sha256').update(payload).digest('hex')!==r.data.sha256||r.createdByUserId!==s.actorId)throw blocked('Original same-slot recovery receipt could not be verified.');
 let p;try{p=JSON.parse(payload);}catch{throw blocked('Original same-slot recovery receipt could not be verified.');}
 if(p?.projectId!==s.projectId||p.appointmentId!==id||p.actorId!==s.actorId||p.requestId!==r.data.requestId||p.status!=='scheduled'||p.nextVersion!==p.previousVersion+1)throw blocked('Original same-slot recovery receipt could not be verified.');return {id:r.id,...p};
}
export async function readSameSlotResume(s:Scope,id:string,requestId:string){return db.transaction(async tx=>{
 await lock(tx,s);if(!s.manager)throw missing();await exactResumeParticipant(tx,s,s.actorId,true);await getAppointment(tx,s,id);
 const [r]=await tx.select().from(items).where(and(resumeSameRows(s,id),eq(items.createdByUserId,s.actorId),sql`${items.data}->>'requestId'=${requestId}`)).limit(1);if(!r)throw missing();return {receipt:sameSlotReceipt(r,s,id)};
});}
export async function applySameSlotResume(s:Scope,id:string,c:SameSlotCommand){return db.transaction(async tx=>{
 await lock(tx,s);if(!s.manager)throw missing();await exactResumeParticipant(tx,s,s.actorId,true);await getAppointment(tx,s,id);
 const [prior]=await tx.select().from(items).where(and(resumeSameRows(s,id),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
 const commandSha256=proofDigest(c);if(prior){if(prior.data.commandSha256!==commandSha256)throw blocked('This request is already used.');return {receipt:sameSlotReceipt(prior,s,id),replayed:true};}
 const {row,m,facts,review}=await sameSlotResumeFacts(tx,s,id,c);if(review.sha256!==c.expectedSha256)throw blocked('The reviewed original slot or its evidence changed. Review again.');
 const now=new Date(),payload={projectId:s.projectId,appointmentId:id,actorId:s.actorId,requestId:c.requestId,milestoneId:m.id,milestoneVersion:m.version,workerId:facts.workerId,previousVersion:row.version,nextVersion:row.version+1,startsAt:facts.startsAt,endsAt:facts.endsAt,blockerCode:facts.blockerCode,blockerReason:facts.blockerReason,blockedAt:facts.blockedAt,reference:c.reference,reason:c.reason,reviewSha256:review.sha256,recordedAt:now.toISOString(),status:'scheduled',requiresWorkerAcknowledgment:true};
 const [receipt]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:resumeSameType,title:'Actual administrative blocker cleared for original crew slot',status:'recorded',createdByUserId:s.actorId,data:{projectId:s.projectId,appointmentId:id,requestId:c.requestId,commandSha256,payload:JSON.stringify(payload),sha256:proofDigest(payload)}}).returning();
 // Preserve every previous blocker through the immutable receipt, and require a
 // fresh native acknowledgement. Same assignee, dates and resource holds stay intact.
 const [saved]=await tx.update(items).set({status:'scheduled',version:row.version+1,updatedAt:now,data:{...row.data,acknowledgedBy:null,acknowledgedAt:null,dependencyLinkId:null,predecessorId:null,predecessorVersion:null,predecessorCompletionSha256:null,predecessorChainSha256:null,fieldBlockResolvedAt:now.toISOString(),fieldBlockResolutionReference:c.reference,fieldBlockResolutionReason:c.reason,fieldBlockResolutionId:receipt.id}}).where(and(matchDispatch(s),eq(items.id,id),eq(items.version,row.version),eq(items.status,'field_blocked'))).returning();
 if(!saved)throw blocked('The exact blocked appointment changed.');await audit(tx,s,saved,'same_slot_reopened');return {receipt:sameSlotReceipt(receipt,s,id),replayed:false};
});}
