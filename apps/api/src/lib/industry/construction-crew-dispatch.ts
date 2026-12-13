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
type Replacement={id:string;expectedVersion:number;reason:string};
type Action={action:'acknowledge';expectedVersion:number}|{action:'cancel';expectedVersion:number;reason:string};
export class DispatchError extends Error{
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new DispatchError(404,'Crew appointment or milestone not found.');
const blocked=(message:string)=>new DispatchError(409,message);
const active=(status:string)=>status==='scheduled'||status==='acknowledged';
const matchTenant=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const matchDispatch=(s:Scope)=>and(matchTenant(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function view(r:Row,s:Scope){
  const {requestId:_,inputDigest:__,...data}=r.data;
  return {id:r.id,title:r.title,status:r.status,version:r.version,data,
    canAcknowledge:r.status==='scheduled'&&r.data.assigneeId===s.actorId,canChange:s.manager&&active(r.status)};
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
    if(s.manager)await checkProject(tx,s);
    const rows=await tx.select().from(items).where(and(matchDispatch(s),
      s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`))
      .orderBy(sql`case when ${items.status} in ('scheduled','acknowledged') then 0 else 1 end`,sql`${items.data}->>'startsAt'`,items.id).limit(201);
    if(rows.length>200)throw blocked('This job exceeds the crew dispatch review limit.');
    return rows.map(row=>view(row,s));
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
    if(replacing&&old&&(old.version!==replacing.expectedVersion||!active(old.status)||old.data.milestoneId!==c.milestoneId))
      throw blocked('This appointment changed. Reload before replacing it.');
    const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId))).limit(1);
    if(!member||member.role==='viewer')throw blocked('Choose a team member with Permit & Warranty write access.');
    const [existingMilestone]=await tx.select({id:items.id}).from(items).where(and(matchDispatch(s),
      sql`${items.status} in ('scheduled','acknowledged')`,sql`${items.data}->>'milestoneId'=${m.id}`,
      old?sql`${items.id}<>${old.id}`:undefined)).limit(1);
    if(existingMilestone)throw blocked('This milestone already has an active appointment. Reschedule it instead.');
    const [overlap]=await tx.select({id:items.id}).from(items).where(and(matchTenant(s),eq(items.itemType,type),
      sql`${items.status} in ('scheduled','acknowledged')`,sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
      sql`(${items.data}->>'startsAt') < ${c.endsAt} AND (${items.data}->>'endsAt') > ${c.startsAt}`,
      old?sql`${items.id}<>${old.id}`:undefined)).limit(1);
    if(overlap)throw blocked('That worker already has an appointment during this time.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,title:m.title,status:'scheduled',
      createdByUserId:s.actorId,data:{...c,projectId:s.projectId,workArea:String(m.data.workArea),crew:String(m.data.crew),
        scheduledBy:s.actorId,scheduledAt:new Date().toISOString(),replacesId:old?.id??null,inputDigest}}).returning();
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
    if(row.version!==c.expectedVersion)throw blocked('This appointment changed. Reload before retrying.');
    if(c.action==='acknowledge'&&row.data.assigneeId!==s.actorId)throw new DispatchError(403,'Only the assigned worker can acknowledge this appointment.');
    if(!active(row.status)||(c.action==='acknowledge'&&row.status!=='scheduled'))throw blocked('This appointment is no longer at that stage.');
    const status=c.action==='acknowledge'?'acknowledged':'cancelled';
    const data=c.action==='acknowledge'?{...row.data,acknowledgedBy:s.actorId,acknowledgedAt:new Date().toISOString()}:
      {...row.data,cancelledBy:s.actorId,cancelledAt:new Date().toISOString(),cancellationReason:c.reason};
    const [saved]=await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()})
      .where(and(matchDispatch(s),eq(items.id,id),eq(items.version,row.version))).returning();
    if(!saved)throw blocked('This appointment changed. Reload before retrying.');
    await audit(tx,s,saved,status);
    return view(saved,s);
  });
}
