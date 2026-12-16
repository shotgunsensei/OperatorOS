import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,asc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchContract } from '../lib/industry/church.js';
import { churchScope,enforceChurchFollowupCreate } from '../lib/industry/church-service-handoff.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/staffing-closeout';
const closeKind='church_service_staffing_closeout',rowLimit=250;
const uuid=z.string().uuid(),key=z.object({id:uuid});
const version=z.number().int().positive().max(2_147_483_646);
const query=z.object({serviceVersion:z.coerce.number().int().positive().max(2_147_483_646)}).strict();
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const seal=z.object({serviceVersion:version,digest,confirmed:z.literal(true)}).strict();
const sealReceiptQuery=query.extend({digest});
const dueDate=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
});
const gapShape={closeoutId:uuid,closeoutDigest:z.string().regex(/^[a-f0-9]{64}$/),roleId:uuid};
const gapQuery=z.object({...gapShape,roleVersion:query.shape.serviceVersion}).strict();
const ownerChoice=z.object({linkId:uuid,linkVersion:version,rosterVersion:version}).strict();
type OwnerChoice=z.infer<typeof ownerChoice>;
const followup=z.object({...gapShape,roleVersion:version,ownerUserId:uuid.optional(),ownerChoice:ownerChoice.optional(),
  due:dueDate,adultStaffVerified:z.literal(true),confirmed:z.literal(true)}).strict()
  .refine(input=>Boolean(input.ownerUserId)!==Boolean(input.ownerChoice));
const followupKind='church_service_followup';
const closeoutField=sql<string>`${items.data} ->> 'staffingCloseoutId'`;
const roleField=sql<string>`${items.data} ->> 'staffingRoleId'`;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
type State='open'|'not-confirmed'|'matched-arrival'|'no-arrival-record'|'unmatched-arrival';
type Line={roleId:string;roleVersion:number;role:string;state:State;arrivalId:string|null};
type Summary={serviceId:string;serviceVersion:number;title:string;date:string;time:string;closedAt:string;archiveId:string;
  rows:Line[];orphanedReceiptCount:number;sourceDigest:string};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No staffing closeout is available.');
const conflict=(message:string)=>new Refusal(409,message);
const serviceField=sql<string>`${items.data} ->> 'serviceId'`;
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function stored(tx:Tx,who:Actor,serviceId:string){
  const receipts=await tx.select().from(items).where(and(...churchScope(who.tenantId,closeKind),eq(items.status,'sealed'),
    eq(serviceField,serviceId))).limit(2);
  if(receipts.length>1)throw conflict('Staffing closeout history needs review.');
  return receipts[0];
}
function archived(row:Row){
  const payload=row.data.snapshot;
  if(typeof payload!=='string'||hash(payload)!==row.data.snapshotDigest)throw conflict('The sealed evidence could not be verified.');
  return {id:row.id,digest:row.data.snapshotDigest,sealedAt:row.createdAt,summary:JSON.parse(payload) as Summary};
}
function recordedChoice(row:Row){
  return row.data.staffingOwnerLinkId?{linkId:row.data.staffingOwnerLinkId,linkVersion:row.data.staffingOwnerLinkVersion,
    rosterVersion:row.data.staffingOwnerRosterVersion}:undefined;
}
function followupView(row:Row){
  const choice=recordedChoice(row);
  return {id:row.id,status:row.status,version:row.version,roleId:row.data.staffingRoleId,roleVersion:row.data.staffingRoleVersion,
    ownerUserId:row.data.ownerUserId,due:row.data.due,acknowledgedAt:row.data.acknowledgedAt||null,completedAt:row.data.completedAt||null,
    ...(choice?{ownerChoice:choice}:{})};
}
async function rosterOwners(tx:Tx,who:Actor,pin?:OwnerChoice){
  const links=await tx.select({id:items.id,version:items.version,userId:sql<string>`${items.data}->>'userId'`,
    rosterId:sql<string>`${items.data}->>'volunteerId'`}).from(items).where(and(
      ...churchScope(who.tenantId,'volunteer_identity_link'),eq(items.status,'active'))).limit(rowLimit+1);
  if(links.length>rowLimit)throw conflict('The linked roster exceeds this lookup. Use the exact verified staff account instead.');
  const unique=links.filter(link=>uuid.safeParse(link.userId).success&&uuid.safeParse(link.rosterId).success&&
    links.filter(other=>other.userId===link.userId||other.rosterId===link.rosterId).length===1&&
    (!pin||(pin.linkId===link.id&&pin.linkVersion===link.version)));
  if(!unique.length)return [];
  const allowedQuery=tx.select({id:tenantUsers.userId}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,who.tenantId),inArray(tenantUsers.userId,unique.map(link=>link.userId)),
    inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt)));
  const active=new Set((await (pin?allowedQuery.for('share'):allowedQuery)).map(row=>row.id));
  const roster=await tx.select({id:items.id,name:items.title,version:items.version,team:sql<string>`${items.data}->>'team'`}).from(items)
    .where(and(...churchScope(who.tenantId,'volunteer'),eq(items.status,'active'),inArray(items.id,unique.map(link=>link.rosterId))));
  return unique.flatMap(link=>{
    const person=roster.find(row=>row.id===link.rosterId&&(!pin||row.version===pin.rosterVersion));
    return person&&active.has(link.userId)?[{linkId:link.id,linkVersion:link.version,rosterVersion:person.version,
      name:person.name,team:person.team??'',userId:link.userId}]:[];
  }).sort((a,b)=>a.name.localeCompare(b.name)||a.linkId.localeCompare(b.linkId));
}
async function followups(tx:Tx,who:Actor,closedId:string){
  const history=await tx.select().from(items).where(and(...churchScope(who.tenantId,followupKind),eq(closeoutField,closedId)))
    .orderBy(asc(items.id)).limit(rowLimit+1);
  if(history.length>rowLimit)throw conflict('The archived staffing follow-up history needs review.');
  return history.map(followupView);
}
const gapAction:Partial<Record<State,string>>={
  open:'Review why this role remained open and prepare the next staffing plan.',
  'not-confirmed':'Review the unconfirmed assignment and prepare the next staffing plan.',
  'no-arrival-record':'Review the missing arrival record. It does not establish that anyone failed to attend.',
  'unmatched-arrival':'Review the earlier or unmatched arrival evidence without changing the original record.',
};
async function exactGap(tx:Tx,who:Actor,id:string,input:z.infer<typeof gapQuery>){
  const closing=await stored(tx,who,id);
  if(!closing||closing.id!==input.closeoutId)throw missing();
  const frozen=archived(closing);
  if(frozen.digest!==input.closeoutDigest||frozen.summary.serviceId!==id)
    throw conflict('The sealed staffing closeout changed. Reload its exact evidence.');
  const line=frozen.summary.rows.find(row=>row.roleId===input.roleId&&row.roleVersion===input.roleVersion);
  const instruction=line?gapAction[line.state]:undefined;
  if(!line||!instruction)throw conflict('Choose an exact unresolved staffing line, not a verified arrival.');
  const anchors=await tx.select({id:items.id}).from(items).where(and(...churchScope(who.tenantId,'church_service_archive'),
    eq(items.id,frozen.summary.archiveId),eq(serviceField,id),eq(items.status,'recorded'),
    sql`(${items.data} ->> 'serviceVersion')=${String(frozen.summary.serviceVersion)}`)).limit(1);
  if(anchors.length!==1)throw conflict('The original archived service could not be verified.');
  return {closing,frozen,line,instruction};
}
async function reconstruct(tx:Tx,who:Actor,serviceId:string,serviceVersion:number):Promise<Summary>{
  const [service]=await tx.select().from(items).where(and(...churchScope(who.tenantId,'service'),eq(items.id,serviceId))).limit(1);
  if(!service)throw missing();
  if(service.status!=='completed'||service.version!==serviceVersion)throw conflict('Select the exact completed service version.');
  const archive=await tx.select().from(items).where(and(...churchScope(who.tenantId,'church_service_archive'),eq(serviceField,serviceId),
    eq(items.status,'recorded'))).limit(2);
  if(archive.length!==1||archive[0].data.serviceVersion!==serviceVersion||archive[0].data.date!==service.data.date||
    archive[0].data.time!==service.data.time||typeof archive[0].data.closedAt!=='string')
    throw conflict('There is no exact contemporaneous service archive for this version.');
  const at=Date.parse(archive[0].data.closedAt);
  if(!Number.isFinite(at))throw conflict('The original archive clock could not be verified.');
  const roles=await tx.select().from(items).where(and(...churchScope(who.tenantId,'coverage'),eq(serviceField,serviceId)))
    .orderBy(asc(items.id)).limit(rowLimit+1);
  const arrivals=await tx.select().from(items).where(and(...churchScope(who.tenantId,'volunteer_attendance'),
    eq(serviceField,serviceId),eq(items.status,'checked_in'))).orderBy(asc(items.id)).limit(rowLimit+1);
  if(roles.length>rowLimit||arrivals.length>rowLimit)throw conflict('This service exceeds the bounded staffing review. No closeout was sealed.');
  const knownRoles=new Set(roles.map(role=>role.id));
  const rows=roles.map((role):Line=>{
    const observations=arrivals.filter(r=>r.data.coverageId===role.id);
    if(role.status!=='open'&&role.status!=='assigned'&&role.status!=='confirmed')throw conflict('An unknown role state blocks closeout.');
    const eligible=observations.filter(r=>typeof role.data.volunteerId==='string'&&!!role.data.volunteerId&&
      r.data.volunteerId===role.data.volunteerId&&r.data.serviceDate===service.data.date&&
      Number(r.data.serviceVersion)===serviceVersion-1&&Number(r.data.coverageVersion)===role.version&&r.title===role.title);
    // The original check-in enforces the exact planned/confirmed versions under
    // this tenant lock. Do not compare PostgreSQL transaction-start timestamps
    // to application wall-clock edits to infer ordering.
    // Exactly one total observation must match to claim verified arrival.
    const matched=role.status==='confirmed'&&eligible.length===1&&observations.length===1;
    const state:State=matched?'matched-arrival':observations.length?'unmatched-arrival':role.status==='confirmed'?'no-arrival-record':
      role.status==='assigned'?'not-confirmed':'open';
    return {roleId:role.id,roleVersion:role.version,role:role.title,state,arrivalId:matched?eligible[0].id:null};
  });
  return {serviceId,serviceVersion,title:archive[0].title,date:String(archive[0].data.date),time:String(archive[0].data.time),
    closedAt:archive[0].data.closedAt,archiveId:archive[0].id,rows,
    sourceDigest:hash(arrivals.map(r=>[r.id,r.version,r.data.coverageId,r.data.coverageVersion,r.data.serviceVersion,r.createdAt.toISOString()])),
    orphanedReceiptCount:arrivals.filter(row=>!knownRoles.has(String(row.data.coverageId))).length};
}

export async function registerChurchStaffingCloseoutRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const options={preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096,
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  function actor(request:unknown){
    const {tenantContext,user}=request as {tenantContext:{tenantId:string;viaPlatformRole:boolean;membershipRole:string|null};user:{id:string}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,error:unknown){
    if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
    if(error instanceof z.ZodError)return reply.code(400).send({error:'Choose an exact archived service and reviewed evidence.'});
    return reply.code(503).send({error:'The staffing closeout could not be verified. Check for a recorded receipt before retrying.'});
  }
  app.get(base+'/:id',options,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params),{serviceVersion}=query.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const prior=await stored(tx,who,id);
        if(prior){
          if(prior.data.serviceVersion!==serviceVersion)throw conflict('That is not the sealed service version.');
          return {receipt:archived(prior),followups:await followups(tx,who,prior.id)};
        }
        const summary=await reconstruct(tx,who,id,serviceVersion);
        return {review:{summary,digest:hash([who.tenantId,who.userId,summary])}};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/seal',options,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params),input=seal.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const old=await stored(tx,who,id);
        if(old){
          if(old.data.serviceVersion===input.serviceVersion&&old.data.reviewDigest===input.digest&&old.createdByUserId===who.userId)
            return {status:200,body:{receipt:archived(old)}} as const;
          throw conflict('This service already has a different sealed closeout.');
        }
        const summary=await reconstruct(tx,who,id,input.serviceVersion);
        if(hash([who.tenantId,who.userId,summary])!==input.digest)
          throw conflict('The staffing evidence changed. Reopen the exact review before sealing.');
        const snapshot=JSON.stringify(summary);
        const [saved]=await tx.insert(items).values({
          tenantId:who.tenantId,moduleSlug:slug,itemType:'industry_v1:'+closeKind,createdByUserId:who.userId,status:'sealed',
          title:'Adult service staffing closeout',data:{serviceId:id,serviceVersion:input.serviceVersion,
            snapshot,snapshotDigest:hash(snapshot),reviewDigest:input.digest},
        }).returning();
        return {status:201,body:{receipt:archived(saved)}} as const;
      });
      return reply.code(result.status).send(result.body);
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id/seal-receipt',options,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params),input=sealReceiptQuery.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const saved=await stored(tx,who,id);
        if(!saved||saved.createdByUserId!==who.userId||saved.data.serviceVersion!==input.serviceVersion||
          saved.data.reviewDigest!==input.digest)throw missing();
        const receipt=archived(saved);
        if(receipt.summary.serviceId!==id||receipt.summary.serviceVersion!==input.serviceVersion)throw missing();
        return {receipt,reviewDigest:input.digest,followups:await followups(tx,who,saved.id)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id/follow-up-owners',options,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params),input=gapQuery.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        await exactGap(tx,who,id,input);
        const choices=await rosterOwners(tx,who);
        const label=(choice:{name:string;team:string})=>JSON.stringify([choice.name.trim().toLowerCase(),choice.team.trim().toLowerCase()]);
        const unambiguous=choices.filter(choice=>choices.filter(other=>label(other)===label(choice)).length===1);
        return {...input,candidates:unambiguous.map(({linkId,linkVersion,rosterVersion,name,team})=>({linkId,linkVersion,rosterVersion,name,team}))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/follow-up',options,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params),input=followup.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const {closing,frozen,line,instruction}=await exactGap(tx,who,id,input);
        if(input.due<frozen.summary.date)throw conflict('The handoff due date cannot precede the archived service date.');
        const selected=input.ownerChoice?(await rosterOwners(tx,who,input.ownerChoice))[0]:null;
        if(input.ownerChoice&&!selected)throw conflict('The roster owner changed. Refresh and review the intended adult again.');
        const ownerUserId=selected?.userId??input.ownerUserId;
        const [prior]=await tx.select().from(items).where(and(...churchScope(who.tenantId,followupKind),eq(closeoutField,closing.id),
          eq(roleField,line.roleId))).limit(1);
        if(prior){
          if(prior.createdByUserId===who.userId&&prior.data.ownerUserId===ownerUserId&&prior.data.due===input.due&&
            prior.data.staffingRoleVersion===line.roleVersion&&hash(recordedChoice(prior)??null)===hash(input.ownerChoice??null))return {status:200,body:{followup:followupView(prior)}} as const;
          throw conflict('This exact staffing line already has a private follow-up.');
        }
        const data=churchContract.church_service_followup.parse({serviceId:id,ownerUserId,due:input.due,
          team:'Service operations',task:line.role+': '+instruction});
        await enforceChurchFollowupCreate({tx,tenantId:who.tenantId,slug,kind:followupKind,
          next:{status:'assigned',data},badState:conflict,notFound:missing});
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:slug,
          itemType:'industry_v1:'+followupKind,title:'Review archived staffing gap',status:'assigned',
          data:{...data,staffingCloseoutId:closing.id,staffingCloseoutDigest:frozen.digest,
            staffingRoleId:line.roleId,staffingRoleVersion:line.roleVersion,staffingArchiveId:frozen.summary.archiveId,
            staffingServiceVersion:frozen.summary.serviceVersion,adultStaffOwnerVerified:true,
            ...(selected?{staffingOwnerLinkId:selected.linkId,staffingOwnerLinkVersion:selected.linkVersion,staffingOwnerRosterVersion:selected.rosterVersion}:{})},
        }).returning();
        return {status:201,body:{followup:followupView(saved)}} as const;
      });
      return reply.code(result.status).send(result.body);
    }catch(e){return fail(reply,e);}
  });
}
