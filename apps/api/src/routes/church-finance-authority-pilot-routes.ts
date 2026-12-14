import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool, db } from '../db.js';
import { moduleWorkflowItems as items, tenantUsers, tenants, users } from '../schema.js';
import { requireTenantAdmin, requireTenantMember } from '../lib/tenant-auth.js';
import { registerChurchFinanceBatchPilot } from './church-finance-batch-pilot-routes.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';

// This namespace is not a module/catalog slug and is unreachable from general Church CRUD.
const namespace='church-finance-authority-pilot',kind='designated-reviewer',withdrawal='reviewer-revocation';
const base='/v1/modules/church-ops/finance-authority-pilot';
const id=z.string().uuid();
const batchOption=z.object({syntheticOnly:z.literal(true),
  recorders:z.array(id).min(1).max(8),knownFunds:z.array(z.string().regex(/^[A-Z][A-Z0-9_-]{1,23}$/)).min(1).max(8),
}).strict().refine(p=>new Set(p.recorders).size===p.recorders.length&&new Set(p.knownFunds).size===p.knownFunds.length);
const change=z.discriminatedUnion('action',[
  z.object({action:z.literal('appoint'),userId:id}).strict(),
  z.object({action:z.literal('revoke'),userId:id,designationId:id}).strict(),
]);
const txScope=(tenantId:string,itemType:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,namespace),eq(items.itemType,itemType),isNull(items.deletedAt),
];
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string;expectedTokenVersion?:number};

function subject(request:FastifyRequest) {
  const {tenantContext,user,authSession}=request as unknown as {
    tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string};authSession?:{sessionType:string;tokenVersion?:number};
  };
  return authSession?.sessionType==='platform'&&!tenantContext.viaPlatformRole?
    {tenantId:tenantContext.tenantId,userId:user.id,expectedTokenVersion:authSession.tokenVersion??0}:null;
}
class Denied extends Error {
  constructor(readonly status:number){super('Private finance authority is not available for this request.');}
}
const missing=()=>new Denied(404);
function failure(reply:FastifyReply,error:unknown) {
  if(error instanceof Denied)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact account and designation identifiers.'});
  return reply.code(503).send({error:'Private finance authority could not be verified.'});
}
async function lock(tx:Tx,tenantId:string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${namespace+':'+tenantId},0))`);
  const [tenant]=await tx.select({status:tenants.status}).from(tenants).where(eq(tenants.id,tenantId)).limit(1).for('share');
  if(tenant?.status!=='active')throw missing();
}
async function currentAccount(tx:Tx,actor:Actor) {
  // Share-lock the exact membership and identity until the proof/action transaction commits.
  const rows=await tx.select({membershipId:tenantUsers.id,role:tenantUsers.role,tokenVersion:users.tokenVersion,
    verifiedAt:users.emailVerifiedAt,platformRole:users.platformRole}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),
      eq(tenantUsers.userId,actor.userId),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
  if(rows.length!==1||rows[0].platformRole!=='user'||!rows[0].verifiedAt)throw missing();
  if(actor.expectedTokenVersion!==undefined&&rows[0].tokenVersion!==actor.expectedTokenVersion)throw missing();
  return rows[0];
}
async function activeDesignation(tx:Tx,actor:Actor) {
  const rows=await tx.select().from(items).where(and(...txScope(actor.tenantId,kind),eq(items.status,'active'),
    sql`${items.data}->>'userId' = ${actor.userId}`)).limit(2);
  if(rows.length>1)throw new Denied(409);
  return rows[0];
}
function valid(row:Row,account:Awaited<ReturnType<typeof currentAccount>>) {
  return account.role==='member'&&row.data.membershipId===account.membershipId&&
    row.data.tokenVersion===account.tokenVersion&&row.data.verifiedAt===account.verifiedAt?.toISOString();
}

/** Test/staging authority proof only. Intentionally not mounted by standard
 * runtime; the second loopback/database check cannot be bypassed by configuration. */
export async function registerChurchFinanceAuthorityPilot(
  app:FastifyInstance,fixtureTenantId?:string,environment:NodeJS.ProcessEnv=process.env,syntheticBatches?:unknown,
) {
  if(!id.safeParse(fixtureTenantId).success||environment.PARITY_DATABASE_IS_DISPOSABLE!=='1')return;
  try {
    const target=new URL(databasePool.options.connectionString??'');
    const name=target.pathname.slice(1);
    if(!['postgresql:','postgres:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
      target.search||target.hash||!/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(name))return;
    const proof=await databasePool.query<{safe:boolean}>(`select current_database()=$1 and
      (inet_server_addr()<<='127.0.0.0/8' or inet_server_addr()='::1') as safe`,[name]);
    if(proof.rows[0]?.safe!==true)return;
  }catch{return;}
  const batchPolicy=batchOption.safeParse(syntheticBatches);
  const recorders=new Set(batchPolicy.success?batchPolicy.data.recorders:[]);
  const onRequest=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');};
  async function exact(request:FastifyRequest) {
    const actor=subject(request);
    if(!actor||actor.tenantId!==fixtureTenantId||!await tenantHasModuleEntitlement(actor.tenantId,'church-ops'))throw missing();
    return actor;
  }
  if(batchPolicy.success)registerChurchFinanceBatchPilot(app,async(tx,request)=>{
    try{
      const actor=await exact(request);
      await lock(tx,actor.tenantId);
      const account=await currentAccount(tx,actor),grant=await activeDesignation(tx,actor);
      if(account.role!=='member')return null;
      if(recorders.has(actor.userId))return grant?null:{...actor,role:'recorder'};
      if(grant&&valid(grant,account))return {...actor,role:'reviewer',designationId:grant.id};
      return null;
    }catch(error){if(error instanceof Denied)return null;throw error;}
  },new Set(batchPolicy.data.knownFunds));
  app.get(base+'/reviewer-proof',{onRequest,preHandler:requireTenantMember},async(request,reply)=>{
    try {
      const actor=await exact(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const account=await currentAccount(tx,actor),grant=await activeDesignation(tx,actor);
        if(!grant||!valid(grant,account))throw missing();
        return {capability:'church-finance-reviewer',scope:'synthetic-authority-only',ledgerAvailable:false};
      });
    }catch(e){return failure(reply,e);}
  });

  app.get(base+'/designations/:userId',{onRequest,preHandler:requireTenantAdmin},async(request,reply)=>{
    try {
      const actor=await exact(request),{userId}=z.object({userId:id}).strict().parse(request.params);
      if(actor.userId===userId)throw missing();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const admin=await currentAccount(tx,actor);
        if(admin.role!=='admin'&&admin.role!=='owner')throw missing();
        const target={tenantId:actor.tenantId,userId},grant=await activeDesignation(tx,target);
        if(!grant)throw missing();
        let eligible=false;
        try{eligible=valid(grant,await currentAccount(tx,target));}
        catch(error){if(!(error instanceof Denied))throw error;}
        return {designationId:grant.id,state:eligible?'active':'stale'};
      });
    }catch(e){return failure(reply,e);}
  });
  app.post(base+'/designations',{onRequest,preHandler:requireTenantAdmin,bodyLimit:2048},async(request,reply)=>{
    try {
      const actor=await exact(request),input=change.parse(request.body);
      if(input.userId===actor.userId)throw missing();
      const subject={tenantId:actor.tenantId,userId:input.userId};
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const admin=await currentAccount(tx,actor);
        if(admin.role!=='admin'&&admin.role!=='owner')throw missing();
        const grant=await activeDesignation(tx,subject);
        if(input.action==='revoke') {
          if(!grant||grant.id!==input.designationId)throw new Denied(409);
          await tx.update(items).set({status:'revoked',version:grant.version+1,updatedAt:new Date()}).where(eq(items.id,grant.id));
          await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:namespace,itemType:withdrawal,title:'Reviewer designation revoked',
            createdByUserId:actor.userId,status:'recorded',data:{designationId:grant.id}});
          return {designationId:grant.id,active:false};
        }
        if(recorders.has(subject.userId))throw missing();
        const reviewer=await currentAccount(tx,subject);
        if(reviewer.role!=='member')throw missing();
        if(grant) {
          if(!valid(grant,reviewer))throw new Denied(409);
          return {designationId:grant.id,active:true};
        }
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:namespace,itemType:kind,
          title:'Church finance reviewer designation',createdByUserId:actor.userId,status:'active',
          data:{userId:subject.userId,membershipId:reviewer.membershipId,tokenVersion:reviewer.tokenVersion,
            verifiedAt:reviewer.verifiedAt?.toISOString()??null}}).returning({id:items.id});
        return {designationId:row.id,active:true};
      });
    }catch(e){return failure(reply,e);}
  });
}
