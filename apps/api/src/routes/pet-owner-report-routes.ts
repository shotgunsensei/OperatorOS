import {registerPetOwnerPractice} from './pet-owner-practice-routes.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement,resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';

const slug='pet-service-manager';
const released='industry_v1:private_owner_report_release',acknowledged='industry_v1:private_owner_report_ack';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const source={householdId:id,householdVersion:version,petId:id,petVersion:version,visitId:id,visitVersion:version};
const pair=z.object({...source,recipientId:id}).strict();
const query=pair.extend({householdVersion:wireVersion,petVersion:wireVersion,visitVersion:wireVersion}).strict();
const command=z.discriminatedUnion('action',[
  pair.extend({action:z.literal('release'),membershipId:id,accessId:id,reportDigest:digest,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),releaseId:id,visitId:id,recipientId:id,expectedVersion:version}).strict(),
]);
const ackCommand=z.object({releaseId:id,reportDigest:digest,confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
const labels={as_planned:'Completed as planned',adapted:'Completed with adjustments',ended_early:'Ended early'} as const;
const reportSchema=z.object({petName:z.string().trim().min(1).max(160),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  outcome:z.enum(['as_planned','adapted','ended_early']),summary:z.string().trim().min(1).max(1000)}).strict();
type Preview=z.infer<typeof reportSchema>;
export class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact household report is unavailable.');
const conflict=()=>new Refusal(409,'The selected report, recipient or release changed. Recheck before continuing.');
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const safeDate=(s:string)=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const timestamp=(s:unknown)=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const makeDigest=(report:Preview)=>createHash('sha256').update(JSON.stringify(report)).digest('hex');
const receiptSchema=z.object({releaseId:id,reportDigest:digest,membershipId:id,recordedAt:z.string().refine(timestamp)}).strict();
const releaseSchema=pair.extend({membershipId:id,accessId:id,reportDigest:digest,releasedAt:z.string().refine(timestamp)}).strict();
type Release=z.infer<typeof releaseSchema>;

function signed(request:FastifyRequest,manager:boolean,pilotRequired=true){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
    authSession?:{sessionType:string;moduleId?:string}};
  const context=r.tenantContext;
  if(!context||context.status!=='active'||context.viaPlatformRole||!context.membershipRole||
    !r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
    (pilotRequired&&context.tenantId!==process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID)||
    (manager?!['owner','admin','member'].includes(context.membershipRole):context.membershipRole!=='viewer')||
    (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))
    throw missing();
  return {tenantId:context.tenantId,userId:r.user.id};
}
async function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact report selection and confirmation.'});
  request.log.error('Pet household report verification unavailable');
  return reply.code(503).send({error:'The household report could not be verified. Reload before retrying.'});
}
async function exactRecipient(tx:Tx,tenantId:string,userId:string):Promise<Recipient>{
  // The customer gets no ordinary Pet module rights. The specific saved
  // viewer membership and explicit deny row must both remain unchanged.
  const result=await tx.execute<Recipient>(sql`
    SELECT u.id AS "userId", m.id AS "membershipId", a.id AS "accessId", u.name, u.email
    FROM tenant_users m JOIN users u ON u.id=m.user_id
    JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
    JOIN modules mod ON mod.id=a.module_id
    JOIN tenants t ON t.id=m.tenant_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role='viewer'
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
      AND mod.status IN ('live','active','beta') AND t.status='active'
    FOR SHARE OF m,u,a,mod,t
  `);
  if(result.rows.length!==1)throw missing();
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(decision.hasAccess||decision.reason!=='explicit_deny'||decision.viaPlatformRole||
    !await tenantHasModuleEntitlement(tenantId,slug))throw missing();
  return result.rows[0];
}
export async function verifyCurrentManager(tx:Tx,tenantId:string,userId:string){
  const current=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role IN ('owner','admin','member')
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
  if(current.rows.length!==1)throw missing();
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenantId} AND a.user_id=${userId} AND mod.slug=${slug} FOR SHARE OF a`);
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(!decision.hasAccess||decision.viaPlatformRole||!(decision.accessLevel==='manager'||
    decision.accessLevel==='user'&&['owner','admin'].includes(current.rows[0].role)))throw missing();
}
async function readSource(tx:Tx,tenantId:string,input:Source):Promise<Preview>{
  const fetch=async(kind:string,rowId:string,exactVersion:number,status:string)=>
    (await tx.select().from(items).where(and(scope(tenantId,'industry_v1:'+kind),eq(items.id,rowId),
      eq(items.version,exactVersion),eq(items.status,status))).limit(1))[0];
  const household=await fetch('household',input.householdId,input.householdVersion,'active');
  const pet=await fetch('pet_profile',input.petId,input.petVersion,'active');
  const visit=await fetch('service_booking',input.visitId,input.visitVersion,'completed');
  if(!household||!pet||!visit||pet.data.householdId!==household.id||visit.data.petId!==pet.id)throw missing();
  // Deliberately exclude staff, location, notes, contact data and homework/media.
  const result=reportSchema.safeParse({petName:pet.title,date:visit.data.date,outcome:visit.data.careOutcome,summary:visit.data.ownerSummary});
  if(!result.success||!safeDate(result.data.date))throw missing();
  return result.data;
}
function exactRelease(row:Item):Release{
  const d=releaseSchema.safeParse(row.data);
  if(!d.success||row.status!=='active'||row.version!==1||row.deletedAt)throw conflict();
  return d.data;
}
async function readAck(tx:Tx,tenantId:string,row:Item,d:Release){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,acknowledged),
    sql`${items.data}->>'releaseId'=${row.id}`)).limit(2);
  if(!found.length)return null;
  const [a]=found,parsed=receiptSchema.safeParse(a.data);
  if(found.length!==1||a.deletedAt||a.status!=='recorded'||a.version!==1||a.createdByUserId!==d.recipientId||!parsed.success||
    parsed.data.membershipId!==d.membershipId||parsed.data.reportDigest!==d.reportDigest||
    String(parsed.data.recordedAt)<d.releasedAt)throw conflict();
  return {id:a.id,recordedAt:parsed.data.recordedAt};
}
const samePair=(a:Release,b:Source)=>a.householdId===b.householdId&&a.householdVersion===b.householdVersion&&
  a.petId===b.petId&&a.petVersion===b.petVersion&&a.visitId===b.visitId&&a.visitVersion===b.visitVersion&&a.recipientId===b.recipientId;
async function matchingActive(tx:Tx,tenantId:string,input:Source){
  const list=await tx.select().from(items).where(and(scope(tenantId,released),eq(items.status,'active'),
    sql`${items.data}->>'recipientId'=${input.recipientId}`)).limit(201);
  if(list.length>200)throw conflict();
  const parsed=list.map(row=>({row,data:exactRelease(row)}));
  if(parsed.some(x=>x.data.householdId!==input.householdId))throw conflict();
  const matches=parsed.filter(x=>x.data.visitId===input.visitId);
  if(matches.length>1)throw conflict();
  return matches[0]??null;
}
const safeReport=(r:Preview)=>({...r,outcomeLabel:labels[r.outcome]});

export function registerPetOwnerReports(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],
  canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const enabled=process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED==='1'&&
    id.safeParse(process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID).success;
  const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096};
  const viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
  function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
  async function viewerActor(request:FastifyRequest){
    const context=await resolveTenantContext(request);
    if(!context)throw missing();
    (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=context;
    return signed(request,false);
  }
  // Always disclose only this actor's own feature availability. An ordinary
  // production manager sees a disabled result, not a failed network request.
  app.get(path+'/admin/availability',manager,async(request,reply)=>{
    try{
      if(!canManage(request))throw missing();
      const actor=signed(request,true,false);
      return {enabled:enabled&&actor.tenantId===process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID,tenantId:actor.tenantId};
    }catch(error){return failure(reply,request,error);}
  });
  if(!enabled)return;
  app.get(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=query.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const prior=await matchingActive(tx,actor.tenantId,input);
        const priorInfo=prior?{id:prior.row.id,version:prior.row.version}:null;
        // An active stale issue is still explicitly revocable by its manager.
        let recipient:Recipient,report:Preview;
        try{recipient=await exactRecipient(tx,actor.tenantId,input.recipientId);report=await readSource(tx,actor.tenantId,input);}
        catch(e){if(prior&&e instanceof Refusal)return {...input,tenantId:actor.tenantId,state:'stale',release:priorInfo};throw e;}
        const reportDigest=makeDigest(report);
        if(prior&&(!samePair(prior.data,input)||prior.data.membershipId!==recipient.membershipId||
          prior.data.accessId!==recipient.accessId||prior.data.reportDigest!==reportDigest))
          return {...input,tenantId:actor.tenantId,state:'stale',release:priorInfo};
        const receipt=prior?await readAck(tx,actor.tenantId,prior.row,prior.data):null;
        return {...input,state:prior?'released':'available',tenantId:actor.tenantId,
          recipient,report:safeReport(report),reportDigest,release:priorInfo,receipt};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=command.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        if(input.action==='revoke'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.id,input.releaseId))).limit(1);
          if(!row||row.data.visitId!==input.visitId||row.data.recipientId!==input.recipientId)throw missing();
          if(row.status==='revoked'&&row.version===input.expectedVersion+1)
            return {releaseId:row.id,version:row.version,state:'revoked'};
          if(row.version!==input.expectedVersion)throw conflict();
          exactRelease(row);
          await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
          await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
            action:'pet_owner_report_revoked',entityType:released,entityId:row.id,metadata:{moduleSlug:slug}});
          return {releaseId:row.id,version:row.version+1,state:'revoked'};
        }
        if(actor.userId===input.recipientId)throw missing();
        const recipient=await exactRecipient(tx,actor.tenantId,input.recipientId);
        const report=await readSource(tx,actor.tenantId,input),expectedDigest=makeDigest(report);
        if(input.membershipId!==recipient.membershipId||input.accessId!==recipient.accessId||input.reportDigest!==expectedDigest)throw conflict();
        const prior=await matchingActive(tx,actor.tenantId,input);
        if(prior){
          if(!samePair(prior.data,input)||prior.data.reportDigest!==expectedDigest||
            prior.data.membershipId!==recipient.membershipId||prior.data.accessId!==recipient.accessId)throw conflict();
          return {releaseId:prior.row.id,version:prior.row.version,state:'released'};
        }
        // Freeze the scope and digest; source text stays in its original visit.
        const {action,confirmed,...fields}=input;
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:released,
          createdByUserId:actor.userId,title:'Private owner visit report release',status:'active',
          data:{...fields,releasedAt:new Date().toISOString()}}).returning({id:items.id,version:items.version});
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'pet_owner_report_released',entityType:released,entityId:row.id,metadata:{moduleSlug:slug}});
        return {releaseId:row.id,version:row.version,state:'released'};
      });
    }catch(error){return failure(reply,request,error);}
  });
  async function ownerView(tx:Tx,tenantId:string,actor:Recipient,row:Item){
    const d=exactRelease(row);
    if(d.recipientId!==actor.userId||d.membershipId!==actor.membershipId||d.accessId!==actor.accessId)throw missing();
    const report=await readSource(tx,tenantId,d);
    if(makeDigest(report)!==d.reportDigest)throw conflict();
    return {releaseId:row.id,reportDigest:d.reportDigest,report:safeReport(report),
      receipt:await readAck(tx,tenantId,row,d)};
  }
  async function currentOriginal(tx:Tx,tenantId:string,input:{releaseId:string;reportDigest:string},actorId?:string){
    const [row]=await tx.select().from(items).where(and(scope(tenantId,released),eq(items.id,input.releaseId),eq(items.status,'active'))).limit(1);
    if(!row)throw missing();
    const d=exactRelease(row);
    if(actorId&&d.recipientId!==actorId)throw missing();
    const who=await exactRecipient(tx,tenantId,d.recipientId);
    const match=await matchingActive(tx,tenantId,d);
    if(match?.row.id!==row.id)throw conflict();
    const view=await ownerView(tx,tenantId,who,row);
    if(view.reportDigest!==input.reportDigest)throw conflict();
    return {row,d,who};
  }
  registerPetOwnerPractice(app,path,{manager,viewer,managerActor,viewerActor,verifyCurrentManager,lock,currentOriginal,missing,conflict,failure});
  app.get(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request);z.object({}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const recipient=await exactRecipient(tx,actor.tenantId,actor.userId);
        const issued=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(201);
        if(issued.length>200)throw conflict();
        const activeHouseholds=new Set(issued.map(row=>exactRelease(row).householdId));
        if(activeHouseholds.size>1)throw conflict();
        const visits=new Set<string>(),reports:Array<Awaited<ReturnType<typeof ownerView>>>=[];
        for(const row of issued){
          const visitId=String(row.data.visitId);
          if(visits.has(visitId))throw conflict();visits.add(visitId);
          try{reports.push(await ownerView(tx,actor.tenantId,recipient,row));}
          catch(e){if(!(e instanceof Refusal))throw e;/* stale scope never displays */}
        }
        return {tenantId:actor.tenantId,recipientId:actor.userId,reports:reports.sort((a,b)=>b.report.date.localeCompare(a.report.date))};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/acknowledge',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=ackCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const recipient=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.id,input.releaseId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const d=exactRelease(row);
        const match=await matchingActive(tx,actor.tenantId,d);
        if(match?.row.id!==row.id)throw conflict();
        const expected=await ownerView(tx,actor.tenantId,recipient,row);
        if(expected.reportDigest!==input.reportDigest)throw conflict();
        if(expected.receipt)return expected;
        const recordedAt=new Date().toISOString();
        const [ack]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:acknowledged,
          title:'Private owner report receipt',createdByUserId:actor.userId,status:'recorded',
          data:{releaseId:row.id,reportDigest:expected.reportDigest,membershipId:recipient.membershipId,recordedAt}}).returning({id:items.id});
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'pet_owner_report_acknowledged',entityType:acknowledged,entityId:ack.id,metadata:{moduleSlug:slug}});
        return {...expected,receipt:{id:ack.id,recordedAt}};
      });
    }catch(error){return failure(reply,request,error);}
  });
}
