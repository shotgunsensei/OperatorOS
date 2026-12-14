import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers} from '../../schema.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';

const slug='permit-warranty';
const type='construction_crew_dispatch_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
export type Appointment={requestId:string;milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;assignmentNote:string};
type Replacement={id:string;expectedVersion:number;reason:string;expectedMilestoneVersion?:number};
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
    return rows.map(row=>view(row,s,blockedIds.has(row.id)));
  });
}
export async function scheduleCrew(s:Scope,c:Appointment,replacing?:Replacement){
  if(!s.manager)throw new DispatchError(403,'A manager assigns or reschedules field crew.');
  timeBounds(c.startsAt,c.endsAt);
  await db.transaction(tx=>checkProject(tx,s));
  const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug);
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a team member with Permit & Warranty write access.');
  const inputDigest=createHash('sha256').update(JSON.stringify({c,replacing:replacing??null}),'utf8').digest('hex');
  return db.transaction(async tx=>{
    await lock(tx,s);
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
    if(replacing?.expectedMilestoneVersion!==undefined&&Date.parse(c.startsAt)<Date.now())
      throw blocked('Choose a future successor visit.');
    if(replacing?.expectedMilestoneVersion!==undefined){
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
        reviewedMilestoneVersion:replacing?.expectedMilestoneVersion??null,inputDigest}}).returning();
    if(old&&replacing){
      const [replaced]=await tx.update(items).set({status:'replaced',version:old.version+1,updatedAt:new Date(),data:{...old.data,
        replacedBy:s.actorId,replacedAt:new Date().toISOString(),replacementId:saved.id,replacementReason:replacing.reason}})
        .where(and(matchDispatch(s),eq(items.id,old.id),eq(items.version,old.version))).returning();
      if(!replaced)throw blocked('This appointment changed. Reload before replacing it.');
      await audit(tx,s,replaced,'replaced');
    }
    await audit(tx,s,saved,'scheduled');
    return {appointment:view(saved,s),replayed:false};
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
        fieldBlockCode:c.reasonCode,fieldBlockReason:c.reason}})
        .where(and(matchDispatch(s),eq(items.id,id),eq(items.version,row.version))).returning();
      if(!saved)throw blocked('The exact appointment changed.');
      await audit(tx,s,saved,'field_blocked');
      return view(saved,s);
    }
    if(row.version!==c.expectedVersion)throw blocked('This appointment changed. Reload before retrying.');
    if(c.action==='acknowledge'&&row.data.assigneeId!==s.actorId)throw new DispatchError(403,'Only the assigned worker can acknowledge this appointment.');
    if(!active(row.status)||(c.action==='acknowledge'&&row.status!=='scheduled'))throw blocked('This appointment is no longer at that stage.');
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

type Preflight={milestoneId:string;assigneeId:string;startsAt:string;endsAt:string;replacing?:{id:string;expectedVersion:number}};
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
    if(replacing&&(!active(replacing.status)||replacing.version!==c.replacing?.expectedVersion||replacing.data.milestoneId!==source.id))
      throw blocked('The exact appointment being replaced changed. Reload the current dispatch.');
    const [occupied]=await tx.select({id:items.id}).from(items).where(and(matchDispatch(s),
      sql`${items.status} in ('scheduled','acknowledged')`,sql`${items.data}->>'milestoneId'=${source.id}`,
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
    return {checkedAt:new Date().toISOString(),startsAt:c.startsAt,endsAt:c.endsAt,assigneeId:c.assigneeId,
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
  return {appointment:{id:existing.id,version:existing.version},original,proposed,windowStatus:report.windowStatus,
    overlaps:report.overlaps,unverifiedSources:report.unverifiedSources,predecessorReady:report.predecessorReady,
    milestone:report.milestone,authorityAppointmentVerified:false as const,dispatched:false as const};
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
