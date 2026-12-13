import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,asc,eq,isNull,sql} from 'drizzle-orm';
import {assertDisposableDatabaseEnvironment} from '../../../../scripts/parity/lib/database.mjs';
import {db,databasePool} from '../../src/db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../src/schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../../src/lib/tenant-auth.js';
import {decideSyntheticCredit,observeSyntheticBalance,parseSyntheticCredit,syntheticBuyer,syntheticId,type SyntheticCreditEntry} from './consignment-store-credit-ledger.js';

export const syntheticStoreCreditPath='/__fixture/consignment/synthetic-store-credit';
export const syntheticStoreCreditKind='synthetic-paper-credit-evidence-v1';
const fixtureModule='consignment-credit-fixture';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const failure=(status:404|409,error:string)=>({ok:false as const,status,error});
const actor=(request:unknown)=>request as {tenantContext:{tenantId:string;role?:string};tenantModuleAccessLevel?:string;user:{id:string}};
const manager=(req:ReturnType<typeof actor>)=>req.tenantModuleAccessLevel==='manager'||req.tenantModuleAccessLevel==='user'&&
  (req.tenantContext.role==='owner'||req.tenantContext.role==='admin');

/** Test harness only. Never import in a production Route, launch config, catalog or module renderer. */
export function registerSyntheticStoreCreditFixture(app:FastifyInstance,capability:{syntheticOnly:true;tenantId:string;buyers:readonly string[]}){
  if(capability.syntheticOnly!==true||!syntheticId(capability.tenantId)||capability.buyers.length<1||capability.buyers.length>8||
    !capability.buyers.every(syntheticBuyer)||new Set(capability.buyers).size!==capability.buyers.length)
    throw new Error('Synthetic store credit fixture requires explicit disposable tenant and pseudonymous buyer allowlist.');
  assertDisposableDatabaseEnvironment({...process.env,DATABASE_URL:databasePool.options.connectionString});
  const {tenantId}=capability,allowed=new Set(capability.buyers);
  const reads=[requireTenantMember,requireTenantModuleAccess('consignment')];
  const writes=[...reads,requireTenantModuleWriteAccess];
  async function retained(tx:Tx):Promise<SyntheticCreditEntry[]>{
    const rows=await tx.select({id:items.id,data:items.data,actorId:items.createdByUserId}).from(items).where(and(
      eq(items.tenantId,tenantId),eq(items.moduleSlug,fixtureModule),eq(items.itemType,syntheticStoreCreditKind),isNull(items.deletedAt),
    )).orderBy(asc(items.createdAt),asc(items.id)).limit(5001);
    return rows.map(row=>({...row.data,id:row.id,actorId:row.actorId}) as SyntheticCreditEntry);
  }
  app.get(syntheticStoreCreditPath+'/:buyer',{preHandler:reads},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=actor(request),{buyer}=request.params as {buyer:string};
    if(req.tenantContext.tenantId!==tenantId||!allowed.has(buyer))return reply.code(404).send({error:'Synthetic fixture not available.'});
    if(!manager(req))return reply.code(403).send({error:'Fixture manager access required.'});
    const rows=await db.transaction(tx=>retained(tx),{isolationLevel:'repeatable read',accessMode:'read only'});
    const snapshot=observeSyntheticBalance(rows,buyer);
    if(!snapshot)return reply.code(409).send({error:'Synthetic observation history is inconsistent. No partial balance was returned.'});
    return {customerKey:buyer,observedBalanceCents:snapshot.observedBalanceCents,instrumentCreated:false,redemptionEnabled:false,
      history:rows.filter(row=>row.customerKey===buyer).map(row=>({...row,subsequentlyVoided:snapshot.voided.has(row.id)}))};
  });
  app.post(syntheticStoreCreditPath,{preHandler:writes,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=actor(request),command=parseSyntheticCredit(request.body);
    if(req.tenantContext.tenantId!==tenantId)return reply.code(404).send({error:'Synthetic fixture not available.'});
    if(!manager(req))return reply.code(403).send({error:'Fixture manager access required.'});
    if(!command)return reply.code(400).send({error:'This fixture accepts verified synthetic issue or exact void evidence only.'});
    if(!allowed.has(command.customerKey))return reply.code(404).send({error:'Synthetic fixture buyer not available.'});
    const result=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'fixture-cs17:'+tenantId},0))`);
      const observations=await retained(tx);
      const decision=decideSyntheticCredit(observations,command,req.user.id,randomUUID());
      if(!decision.ok)return failure(409,decision.error);
      if(decision.replay)return {ok:true as const,entry:decision.entry,replay:true};
      await tx.insert(items).values({
        id:decision.entry.id,tenantId,createdByUserId:req.user.id,moduleSlug:fixtureModule,itemType:syntheticStoreCreditKind,
        title:'Synthetic CS-17 paper observation',status:'observed',data:command,
      });
      await tx.insert(activityFeed).values({tenantId,userId:req.user.id,action:'fixture_synthetic_store_credit_observed',
        entityType:syntheticStoreCreditKind,entityId:decision.entry.id,metadata:{moduleSlug:fixtureModule,
          action:command.action,reference:command.reference,originalId:command.originalId}});
      return {ok:true as const,entry:decision.entry,replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send(result.entry);
  });
}
