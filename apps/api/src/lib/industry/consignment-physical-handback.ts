import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const module='consignment',lane='consignment-handback-private',reportType='physical_handback_report_v1',closureType='physical_handback_closure_v1';
const path='/v1/modules/consignment/industry-operations/physical-handbacks/:id';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&
 Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<=2147483647;
export function physicalHandbackFacts(stock:{status:string;version:number;data:Row['data']},expectedVersion:number,observedOn:string,today:string){
 const originalOn=stock.data.handoffOn,originalReference=stock.data.handoffReference;
 if(stock.status!=='picked_up'||stock.version!==expectedVersion||!day(originalOn)||!day(observedOn)||
   observedOn<originalOn||observedOn>today||typeof originalReference!=='string'||!originalReference.trim())return null;
 return {originalOn,originalReference};
}
export function confirmPhysicalHandback(author:string,reviewer:string,basis:boolean){
 return author!==reviewer&&basis;
}
const scope=(tenant:string,slug:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
function auth(request:unknown){
 const req=request as {tenantContext:{tenantId:string};user:{id:string}};
 return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
}
async function load(tx:Tx,tenant:string,stockId:string){
 const [stock]=await tx.select().from(items).where(and(...scope(tenant,module),eq(items.itemType,'industry_v1:stock_item'),eq(items.id,stockId))).limit(1);
 const records=await tx.select().from(items).where(and(...scope(tenant,lane),sql`${items.data}->>'stockId'=${stockId}`)).limit(3);
 const reports=records.filter(r=>r.itemType===reportType),closures=records.filter(r=>r.itemType===closureType);
 if(!stock||stock.status!=='picked_up'||reports.length>1||closures.length>1||records.length!==reports.length+closures.length||
   (closures[0]&&closures[0].data.reportId!==reports[0]?.id))return null;
 return {stock,report:reports[0],closure:closures[0]};
}
function present(s:NonNullable<Awaited<ReturnType<typeof load>>>,actor:string){
 const {stock,report,closure}=s;
 return {version:stock.version,originalOn:stock.data.handoffOn,report:report?{id:report.id,observedOn:report.data.observedOn,
   reason:report.data.reason,reference:report.data.reference,canConfirm:!closure&&report.createdByUserId!==actor&&report.data.version===stock.version}:null,
   closure:closure?{id:closure.id,outcome:closure.data.reason,reference:closure.data.reference,confirmedOn:closure.createdAt.toISOString().slice(0,10)}:null};
}
export function registerConsignmentPhysicalHandback(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const preHandler=[requireTenantMember,requireTenantModuleAccess(module)];
 app.get(path,{preHandler},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'Physical handback review requires a manager.'});
   const {id:stockId}=request.params as {id:string},{tenantId,actorId}=auth(request);
   if(!id(stockId))return reply.code(404).send({error:'Completed pickup not found.'});
   const source=await db.transaction(tx=>load(tx,tenantId,stockId),{isolationLevel:'repeatable read',accessMode:'read only'});
   return source?present(source,actorId):reply.code(404).send({error:'Completed pickup not found.'});
 });
 app.post(path,{preHandler:[...preHandler,requireTenantModuleWriteAccess],bodyLimit:1600},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!isManager(request))return reply.code(403).send({error:'Physical handback review requires a manager.'});
   const {id:stockId}=request.params as {id:string},{tenantId,actorId}=auth(request);
   const body=request.body;
   if(!id(stockId)||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==7)
     return reply.code(400).send({error:'Review exact pickup and physical evidence.'});
   const {action,expectedVersion,reportId,observedOn,reference,reason,reviewed}=body as Record<string,unknown>;
   if((action!=='report'&&action!=='confirm')||!version(expectedVersion)||!id(reference)||reviewed!==true||
     (action==='report'?reportId!==null||!day(observedOn)||reason!=='reported_physical_return':
       !id(reportId)||observedOn!==null||(reason!=='witnessed_physical_handback'&&reason!=='cannot_verify')))
     return reply.code(400).send({error:'Review exact pickup and physical evidence.'});
   const result=await db.transaction(async tx=>{
     await lock(tx,tenantId);
     const s=await load(tx,tenantId,stockId);
     if(!s)return {status:404 as const};
     const {stock,report,closure}=s,today=new Date().toISOString().slice(0,10);
     const prior=action==='report'?report:closure;
     if(prior){
       const same=prior.createdByUserId===actorId&&prior.data.reference===reference&&prior.data.reason===reason&&
         prior.data.version===expectedVersion&&prior.data.observedOn===observedOn&&prior.data.reportId===reportId;
       return same?{status:200 as const,payload:present(s,actorId)}:{status:409 as const};
     }
     const registered=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,lane),sql`${items.data}->>'reference' = ${reference}`)).limit(1);
     if(registered.length)return {status:409 as const};
     const observed=action==='report'?observedOn:report?.data.observedOn;
     if(!day(observed))return {status:409 as const};
     const facts=physicalHandbackFacts(stock,expectedVersion,observed,today);
     if(!facts)return {status:409 as const};
     if(action==='confirm'&&(!report||report.id!==reportId||!confirmPhysicalHandback(report.createdByUserId,actorId,
       report.data.version===stock.version&&report.data.originalReference===facts.originalReference&&report.data.originalOn===facts.originalOn)))
       return {status:409 as const};
     const [entry]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:lane,itemType:action==='report'?reportType:closureType,
       title:action==='report'?'Reported physical handback':'Independent physical handback review',status:'recorded',
       data:{stockId,version:expectedVersion,reportId:reportId as string|null,observedOn:observedOn as string|null,reference,reason:reason as string,...facts}}).returning();
     return {status:201 as const,payload:present({stock,report:action==='report'?entry:report,closure:action==='confirm'?entry:closure},actorId)};
   });
   if(!('payload' in result))return reply.code(result.status).send({error:result.status===404?'Completed pickup not found.':'Original pickup changed, evidence was used, or a different manager must confirm.'});
   return reply.code(result.status).send(result.payload);
 });
}
