/** Disposable fixture only. This is not an application registrar or lifecycle. */
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../src/db.js';
import {moduleWorkflowItems as items,tenants,tenantUsers,users} from '../../src/schema.js';
import {authenticate} from '../../src/lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../../src/lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../../src/lib/tenant-entitlements.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Claims=FastifyRequest&{user:{id:string};authSession?:{sessionType:string};tenantContext?:TenantContext;tenantModuleAccessLevel?:string};
export type ExternalAuthority={authorityId:string;sequence:number;subjectId:string;tenantId:string;householdId:string;status:'active'|'deactivated'};
type Scope={tenantId:string;householdId:string};
type SafeManifest={petCount:number};
type Fixtures={authorityFor(subjectId:string):Promise<ExternalAuthority[]>;readSafeManifest(scope:Scope):Promise<SafeManifest>};

const slug='pet-service-manager';
export const fixtureBindingType='test_fixture_pet_household_binding';
export const fixturePath='/_fixture/pet-household-fence';
export const fixtureManagerPath='/_fixture/pet-household-fence/manage';
const id=z.string().uuid().transform(value=>value.toLowerCase());
const version=z.number().int().positive().max(2147483646);
const timingKind='test_fixture_pending_pet_timing';
const day=86_400_000;
function civil(date:unknown){
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
  const ms=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date?ms:NaN;
}
const timingInput=z.object({requestId:id,visitId:id,expectedVisitVersion:version,
  preferredDate:z.string().refine(v=>Number.isFinite(civil(v))),preferredWindow:z.enum(['morning','afternoon','evening','any']),
  pendingOnly:z.literal(true),
}).strict();
async function timingDbIsDisposable(){
  try{
    const dest=new URL(databasePool.options.connectionString??''),label=dest.pathname.slice(1);
    if(!['postgres:','postgresql:'].includes(dest.protocol)||!['127.0.0.1','localhost','[::1]'].includes(dest.hostname)||
      dest.search||dest.hash||!/(?:^|_)test(?:_|$)/.test(label))return false;
    const proof=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1 AND
      (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[label]);
    return proof.rows[0]?.safe===true;
  }catch{return false;}
}

const empty=z.object({}).strict();
class FenceError extends Error{constructor(readonly status:number,message:string){super(message);}}
const hidden=()=>new FenceError(404,'Fixture household scope not found.');
const stale=()=>new FenceError(409,'Fixture authority or binding is stale.');
const lock=async(tx:Tx,userId:string)=>{await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${fixtureBindingType+':'+userId},0))`);};
const linked=(subject:string)=>and(eq(items.moduleSlug,slug),eq(items.itemType,fixtureBindingType),
  sql`${items.data}->>'subjectId'=${subject}`);
function parent(req:FastifyRequest){
  const actor=req as Claims;
  if(actor.authSession?.sessionType!=='platform')throw hidden();
  return actor.user.id;
}
function manager(req:FastifyRequest){
  const actor=req as Claims,ctx=actor.tenantContext;
  if(actor.authSession?.sessionType!=='platform'||!ctx?.membershipRole||ctx.viaPlatformRole||
    (actor.tenantModuleAccessLevel!=='manager'&&!(actor.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(ctx.membershipRole))))throw hidden();
  return {id:actor.user.id,tenantId:ctx.tenantId};
}
function result(reply:FastifyReply,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Invalid fixture scope input.'});
  if(error instanceof FenceError)return reply.code(error.status).send({error:error.message});
  return reply.code(503).send({error:'Fixture scope could not be verified.'});
}
async function external(tx:Tx,subject:string,tenantId:string){
  const [user]=await tx.select({status:users.status,role:users.role,platformRole:users.platformRole}).from(users).where(eq(users.id,subject)).limit(1);
  const [tenant]=await tx.select({status:tenants.status}).from(tenants).where(eq(tenants.id,tenantId)).limit(1);
  const [membership]=await tx.select({id:tenantUsers.userId}).from(tenantUsers)
    .where(and(eq(tenantUsers.userId,subject),eq(tenantUsers.tenantId,tenantId))).limit(1);
  if(!user||user.status!=='active'||user.role!=='user'||user.platformRole!=='user'||tenant?.status!=='active'||membership||
     (await resolveTenantModuleAccess(subject,tenantId,slug)).hasAccess)throw hidden();
}
async function isHousehold(tx:Tx,tenantId:string,householdId:string){
  const [row]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
    eq(items.itemType,'industry_v1:household'),eq(items.id,householdId),eq(items.status,'active'),isNull(items.deletedAt))).limit(1);
  if(!row)throw hidden();
}

/** Explicit test injection is required; configuration alone does not mount this. */
export function registerPetHouseholdFenceFixture(app:FastifyInstance,fixtures?:Fixtures){
  if(!fixtures)return;
  if(process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||process.env.NODE_ENV!=='test')
    throw new Error('The Pet subject fence may run only on a marked disposable test database.');
  const noStore=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const managerGuards={onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:1024};
  const actorGuards={onRequest:noStore,preHandler:[authenticate],bodyLimit:256};
  async function proof(subjectId:string){
    const candidates=await fixtures!.authorityFor(subjectId);
    if(candidates.length!==1)throw hidden();
    const row=candidates[0];
    if(row.subjectId!==subjectId||row.status!=='active'||!id.safeParse(row.authorityId).success||
      !id.safeParse(row.tenantId).success||!id.safeParse(row.householdId).success||!version.safeParse(row.sequence).success)throw hidden();
    return row;
  }
  async function currentSubject(tx:Tx,subjectId:string){
    await lock(tx,subjectId);
    const matches=await tx.select().from(items)
      .where(and(linked(subjectId),eq(items.status,'bound'),isNull(items.deletedAt))).limit(2);
    if(matches.length!==1)throw hidden();
    const binding=matches[0];
    await external(tx,subjectId,binding.tenantId);
    const authority=await proof(subjectId);
    if(authority.tenantId!==binding.tenantId||authority.householdId!==binding.data.householdId||
      authority.authorityId!==binding.data.authorityId||authority.sequence!==binding.data.authoritySequence)throw hidden();
    await isHousehold(tx,binding.tenantId,authority.householdId);
    return {binding,authority};
  }
  app.post(fixtureManagerPath+'/bind',managerGuards,async(req,reply)=>{
    try{
      empty.parse(req.query);
      const actor=manager(req);
      const input=z.object({subjectId:id,householdId:id,authorityId:id,authoritySequence:version}).strict().parse(req.body);
      const bound=await db.transaction(async tx=>{
        await lock(tx,input.subjectId);
        await external(tx,input.subjectId,actor.tenantId);
        const authority=await proof(input.subjectId);
        if(authority.tenantId!==actor.tenantId||authority.householdId!==input.householdId)throw hidden();
        if(authority.authorityId!==input.authorityId||authority.sequence!==input.authoritySequence)throw stale();
        await isHousehold(tx,actor.tenantId,input.householdId);
        const history=await tx.select().from(items).where(linked(input.subjectId));
        const live=history.filter(row=>row.status==='bound'&&!row.deletedAt);
        if(live.length>1)throw hidden();
        if(live.length===1){
          const row=live[0];
          if(row.tenantId!==authority.tenantId||row.data.householdId!==authority.householdId||
            row.data.authorityId!==authority.authorityId||row.data.authoritySequence!==authority.sequence)throw stale();
          return {row,replay:true};
        }
        if(history.some(row=>row.data.authorityId===authority.authorityId||
          !version.safeParse(row.data.authoritySequence).success||Number(row.data.authoritySequence)>=authority.sequence))throw stale();
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:fixtureBindingType,status:'bound',
          title:'Disposable explicit external subject binding',createdByUserId:actor.id,
          data:{subjectId:input.subjectId,householdId:input.householdId,authorityId:authority.authorityId,authoritySequence:authority.sequence}}).returning();
        return {row,replay:false};
      });
      return reply.code(bound.replay?200:201).send({id:bound.row.id,version:bound.row.version});
    }catch(error){return result(reply,error);}
  });
  app.patch(fixtureManagerPath+'/:id/revoke',managerGuards,async(req,reply)=>{
    try{
      empty.parse(req.query);
      const actor=manager(req), input=z.object({bindingId:id,expectedVersion:version}).strict()
        .parse({bindingId:(req.params as {id:string}).id,...(z.object({expectedVersion:version}).strict().parse(req.body))});
      return await db.transaction(async tx=>{
        const local=and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,fixtureBindingType),
          eq(items.id,input.bindingId),isNull(items.deletedAt));
        const [prior]=await tx.select().from(items).where(local).limit(1);
        if(!prior||typeof prior.data.subjectId!=='string')throw hidden();
        await lock(tx,prior.data.subjectId);
        const [row]=await tx.select().from(items).where(local).limit(1);
        if(!row)throw hidden();
        if(row.status==='revoked'&&row.version===input.expectedVersion+1)return {state:'revoked',version:row.version};
        if(row.version!==input.expectedVersion||row.status!=='bound')throw stale();
        const [saved]=await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()})
          .where(and(local,eq(items.version,row.version))).returning({version:items.version});
        if(!saved)throw stale();
        return {state:'revoked',version:saved.version};
      });
    }catch(error){return result(reply,error);}
  });
  app.get(fixturePath,actorGuards,async(req,reply)=>{
    try{
      empty.parse(req.query);
      if(req.headers['x-tenant-id']!==undefined)throw hidden();
      const subjectId=parent(req);
      return await db.transaction(async tx=>{
        const {binding,authority}=await currentSubject(tx,subjectId);
        const pinned=await fixtures.readSafeManifest({tenantId:binding.tenantId,householdId:authority.householdId});
        if(!Number.isSafeInteger(pinned.petCount)||pinned.petCount<0)throw hidden();
        return {manifest:{petCount:pinned.petCount}};
      });
    }catch(error){return result(reply,error);}
  });
  app.post(fixturePath+'/timing-request',actorGuards,async(req,reply)=>{
    try{
      empty.parse(req.query);
      if(req.headers['x-tenant-id']!==undefined||!await timingDbIsDisposable())throw hidden();
      const input=timingInput.parse(req.body),subjectId=parent(req);
      const submission=await db.transaction(async tx=>{
        const {binding,authority}=await currentSubject(tx,subjectId);
        const tenantId=binding.tenantId;
        // Always subject first, then the existing Pet tenant/booking lock. No
        // live scheduling or ledger command is invoked on this test-only path.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
        const native=and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
        const [booking]=await tx.select().from(items).where(and(native,eq(items.itemType,'industry_v1:service_booking'),
          eq(items.id,input.visitId))).limit(1).for('share');
        if(!booking||!id.safeParse(booking.data.petId).success)throw hidden();
        const [pet]=await tx.select({id:items.id}).from(items).where(and(native,eq(items.itemType,'industry_v1:pet_profile'),
          eq(items.id,String(booking.data.petId)),eq(items.status,'active'),
          sql`${items.data}->>'householdId'=${authority.householdId}`)).limit(1).for('share');
        if(!pet)throw hidden();
        const original=civil(booking.data.date),chosen=civil(input.preferredDate);
        const today=civil(new Date().toISOString().slice(0,10));
        if(booking.status!=='booked'||booking.version!==input.expectedVisitVersion||!Number.isFinite(original)||
          original<today||chosen<today||Math.abs(chosen-original)>14*day)throw stale();
        const data={subjectId,householdId:authority.householdId,petId:pet.id,authorityId:authority.authorityId,
          authoritySequence:authority.sequence,bindingId:binding.id,bindingVersion:binding.version,
          visitId:booking.id,expectedVisitVersion:booking.version,requestId:input.requestId,
          preferredDate:input.preferredDate,preferredWindow:input.preferredWindow};
        const privateScope=and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'pet-owner-request-fixture'),
          eq(items.itemType,timingKind),isNull(items.deletedAt));
        const prior=await tx.select().from(items).where(and(privateScope,sql`(
          (${items.data}->>'visitId'=${input.visitId} AND ${items.data}->>'expectedVisitVersion'=${String(input.expectedVisitVersion)})
          OR (${items.data}->>'subjectId'=${subjectId} AND ${items.data}->>'requestId'=${input.requestId})
        )`)).limit(2);
        if(prior.length){
          const row=prior[0];
          if(prior.length!==1||row.status!=='pending'||!Object.entries(data).every(([key,value])=>row.data[key]===value))throw stale();
          return {receipt:{id:row.id,state:'pending',preferredDate:input.preferredDate,preferredWindow:input.preferredWindow},replayed:true};
        }
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:'pet-owner-request-fixture',itemType:timingKind,status:'pending',
          title:'Synthetic owner timing request',createdByUserId:subjectId,data}).returning({id:items.id});
        return {receipt:{id:row.id,state:'pending',preferredDate:input.preferredDate,preferredWindow:input.preferredWindow},replayed:false};
      });
      return reply.code(submission.replayed?200:201).send(submission.receipt);
    }catch(error){return result(reply,error);}
  });
}
