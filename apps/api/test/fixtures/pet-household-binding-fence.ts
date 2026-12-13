/** Disposable fixture only. This is not an application registrar or lifecycle. */
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../src/db.js';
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
        await lock(tx,subjectId);
        const rows=await tx.select().from(items).where(and(linked(subjectId),eq(items.status,'bound'),isNull(items.deletedAt))).limit(2);
        if(rows.length!==1)throw hidden();
        const row=rows[0];
        await external(tx,subjectId,row.tenantId);
        const authority=await proof(subjectId);
        if(authority.tenantId!==row.tenantId||authority.householdId!==row.data.householdId||
          authority.authorityId!==row.data.authorityId||authority.sequence!==row.data.authoritySequence)throw hidden();
        await isHousehold(tx,row.tenantId,authority.householdId);
        const pinned=await fixtures.readSafeManifest({tenantId:row.tenantId,householdId:authority.householdId});
        if(!Number.isSafeInteger(pinned.petCount)||pinned.petCount<0)throw hidden();
        return {manifest:{petCount:pinned.petCount}};
      });
    }catch(error){return result(reply,error);}
  });
}
