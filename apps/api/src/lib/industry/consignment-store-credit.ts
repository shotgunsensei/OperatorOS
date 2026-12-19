import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {code,historyCap,nextCredit,parseCommand,uuid,type Entry} from './consignment-store-credit-rules.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const lane='consignment-store-credit-private', type='internal_customer_credit_entry_v1';
const path='/v1/modules/consignment/industry-operations/store-credit/:account';
const scoped=(tenantId:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,lane),eq(rows.itemType,type),isNull(rows.deletedAt));
function actor(request:unknown){
 const req=request as {tenantContext:{tenantId:string};user:{id:string}};
 return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
}
function view(row:typeof rows.$inferSelect):Entry{
 const {kind,reference,cents,delta,originalId,reason,revision}=row.data as Omit<Entry,'id'|'recordedAt'>;
 return {id:row.id,kind,reference,cents,delta,originalId,reason,revision,recordedAt:row.createdAt.toISOString()};
}
async function history(tx:Tx,tenantId:string,account:string){
 const records=await tx.select().from(rows).where(and(scoped(tenantId),sql`${rows.data}->>'account' = ${account}`)).limit(historyCap+1);
 const entries=records.map(view).sort((a,b)=>a.revision-b.revision);
 let balance=0;
 if(entries.length>historyCap||entries.some((entry,i)=>{
   if(!Number.isSafeInteger(entry.delta)||entry.revision!==i+1||!uuid(entry.id))return true;
   const parsed=parseCommand({kind:entry.kind,reference:entry.reference,cents:entry.cents,originalId:entry.originalId,reason:entry.reason,revision:i,reviewed:true});
   if(!parsed)return true;
   const next=nextCredit(entries.slice(0,i),parsed);
   if(!next||next.delta!==entry.delta)return true;
   balance=next.balance;return false;
 }))return null;
 return {entries,balance,revision:entries.length};
}
export function registerConsignmentStoreCredit(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const guards=[requireTenantMember,requireTenantModuleAccess('consignment')];
 app.get(path,{preHandler:guards},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Store credit requires manager access.'});
   const {account}=request.params as {account:string};
   if(!code(account))return reply.code(400).send({error:'Use an opaque customer account code.'});
   const {tenantId}=actor(request);
   const result=await db.transaction(tx=>history(tx,tenantId,account),{isolationLevel:'repeatable read',accessMode:'read only'});
   return result?{accountCode:account,...result}:reply.code(409).send({error:'Credit history requires reconciliation.'});
 });
 app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1500},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Store credit requires manager access.'});
   const {account}=request.params as {account:string},command=parseCommand(request.body);
   if(!code(account)||!command)return reply.code(400).send({error:'Confirm an exact amount, evidence UUID and reason.'});
   const {tenantId,actorId}=actor(request);
   const result=await db.transaction(async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'consignment-credit-v1:'+tenantId},0))`);
     const [prior]=await tx.select().from(rows).where(and(scoped(tenantId),sql`${rows.data}->>'reference' = ${command.reference}`)).limit(1);
     const current=await history(tx,tenantId,account);
     if(!current)return null;
     if(prior){
       const saved=prior.data;
       if(prior.createdByUserId!==actorId||saved.account!==account||saved.kind!==command.kind||
          saved.cents!==command.cents||saved.originalId!==command.originalId||saved.reason!==command.reason||
          saved.revision!==command.revision+1)return null;
       return {replay:true,entry:view(prior),...current};
     }
     const next=nextCredit(current.entries,command);
     if(!next)return null;
     const [entry]=await tx.insert(rows).values({tenantId,moduleSlug:lane,itemType:type,createdByUserId:actorId,
       title:'Internal customer credit entry',status:'recorded',data:{account,kind:command.kind,reference:command.reference,
       cents:command.cents,reason:command.reason,originalId:command.originalId,delta:next.delta,revision:next.revision}}).returning();
     const record=view(entry);
     return {replay:false,entry:record,entries:[...current.entries,record],balance:next.balance,revision:next.revision};
   });
   if(!result)return reply.code(409).send({error:'Credit changed, evidence was used, or the requested balance is unavailable. Reload before review.'});
   return reply.code(result.replay?200:201).send({accountCode:account,...result});
 });
}
