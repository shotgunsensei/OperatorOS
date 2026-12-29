import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {churchContract} from '../lib/industry/church.js';
import {producerScope,type ChurchProducerTx as Tx} from '../lib/industry/church-producer-integrity.js';
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/adult-attendance-batch/:serviceId',marker='church_attendance_batch_v1';
const id=z.string().uuid(),version=z.number().int().positive();
const key=z.object({serviceId:id}).strict(),receiptKey=key.extend({requestId:id});
const row=z.object({coverageId:id,coverageVersion:version,volunteerId:id}).strict();
const command=z.object({requestId:id,serviceVersion:version,serviceDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),observedEachAdult:z.literal(true),rows:z.array(row).min(2).max(12)}).strict();
type Command=z.infer<typeof command>;type Data=ReturnType<typeof churchContract.volunteer_attendance.parse>;
const stored=z.object({tenantId:id,serviceId:id,actorId:id,membershipId:id,command,receipts:z.array(row.extend({id,title:z.string(),status:z.literal('checked_in'),version:z.literal(1)})).min(2).max(12)}).strict();
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export class ChurchAttendanceBatchRefusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const unavailable=()=>new ChurchAttendanceBatchRefusal(404,'Exact adult attendance batch is unavailable.');
const changed=()=>new ChurchAttendanceBatchRefusal(409,'Service, attendance or assignment changed. Refresh and review every adult again. Nothing new was recorded.');
const invalid=()=>new ChurchAttendanceBatchRefusal(400,'Select two to twelve distinct exact confirmed roles and verify each adult in person.');
const failure=(reply:FastifyReply,e:unknown)=>{if(e instanceof ChurchAttendanceBatchRefusal)return reply.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return reply.code(400).send({error:invalid().message});throw e;};
function scope(r:FastifyRequest){const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};return {tenantId:tenantContext.tenantId,actorId:user.id,viaPlatformRole:tenantContext.viaPlatformRole};}
type Scope=ReturnType<typeof scope>;
async function member(tx:Tx,s:Scope){
 const [m]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1).for('share');
 if(!m||s.viaPlatformRole)throw unavailable();
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)||(access.accessLevel!=='manager'&&!['owner','admin'].includes(m.role)))throw unavailable();
 return m.id;
}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function read(tx:Tx,s:Scope,kind:string,rowId:string){const [r]=await tx.select().from(items).where(and(...producerScope(s.tenantId,kind),eq(items.id,rowId))).limit(1).for('share');if(!r)throw unavailable();return r;}
async function receipt(tx:Tx,s:Scope,serviceId:string,requestId:string,membershipId:string){
 const found=await tx.select().from(items).where(and(...producerScope(s.tenantId,marker),sql`${items.data}->>'serviceId'=${serviceId}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(!found.length)return null;const m=found[0];if(found.length!==1||m.createdByUserId!==s.actorId||m.status!=='recorded'||m.version!==1||typeof m.data.payload!=='string')throw unavailable();
 let raw:unknown;try{raw=JSON.parse(m.data.payload);}catch{throw unavailable();}
 const parsed=stored.safeParse(raw);if(!parsed.success||sha(parsed.data)!==m.data.sha256)throw unavailable();const fact=parsed.data;
 if(fact.tenantId!==s.tenantId||fact.actorId!==s.actorId||fact.serviceId!==serviceId||fact.membershipId!==membershipId||fact.command.requestId!==requestId||fact.receipts.length!==fact.command.rows.length||new Set(fact.receipts.map(r=>r.id)).size!==fact.receipts.length)throw unavailable();
 for(const [i,r] of fact.receipts.entries()){
  const wanted=fact.command.rows[i],actual=await read(tx,s,'volunteer_attendance',r.id);
  if(r.coverageId!==wanted.coverageId||r.coverageVersion!==wanted.coverageVersion||r.volunteerId!==wanted.volunteerId||actual.status!=='checked_in'||actual.version!==1||actual.title!==r.title||actual.createdByUserId!==s.actorId||actual.data.serviceId!==serviceId||actual.data.serviceDate!==fact.command.serviceDate||Number(actual.data.serviceVersion)!==fact.command.serviceVersion||actual.data.coverageId!==r.coverageId||Number(actual.data.coverageVersion)!==r.coverageVersion||actual.data.volunteerId!==r.volunteerId)throw unavailable();
 }
 return {id:m.id,tenantId:s.tenantId,serviceId,requestId,serviceDate:fact.command.serviceDate,serviceVersion:fact.command.serviceVersion,recordedAt:m.createdAt.toISOString(),rows:fact.receipts,commandDigest:sha(fact.command)};
}
export function registerChurchAdultAttendanceBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,guard:(tx:Tx,tenantId:string,actorId:string,title:string,data:Data)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 app.get(base+'/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  try{const p=receiptKey.parse(r.params);z.object({}).strict().parse(r.query);if(!manager(r))throw unavailable();const s=scope(r);return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);const prior=await receipt(tx,s,p.serviceId,p.requestId,mid);if(!prior)throw unavailable();return prior;});}catch(e){return failure(reply,e);}
 });
 app.post(base,{onRequest:noStore,preHandler:guards,bodyLimit:8192},async(r,reply)=>{
  try{const p=key.parse(r.params),c:Command=command.parse(r.body);z.object({}).strict().parse(r.query);if(!manager(r))throw unavailable();const s=scope(r);
   if(new Set(c.rows.map(x=>x.coverageId)).size!==c.rows.length)throw invalid();
   const result=await db.transaction(async tx=>{
    await lock(tx,s);const mid=await member(tx,s);const existing=await receipt(tx,s,p.serviceId,c.requestId,mid);if(existing){if(existing.commandDigest!==sha(c))throw changed();return {receipt:existing,replay:true};}
    const service=await read(tx,s,'service',p.serviceId);if(service.status!=='planned'||service.version!==c.serviceVersion||service.data.date!==c.serviceDate)throw changed();
    const receipts:z.infer<typeof stored>['receipts']=[];
    for(const x of c.rows){const coverage=await read(tx,s,'coverage',x.coverageId);if(coverage.version!==x.coverageVersion||coverage.data.serviceId!==service.id||coverage.data.volunteerId!==x.volunteerId)throw changed();
      const data=churchContract.volunteer_attendance.parse({serviceId:service.id,serviceDate:c.serviceDate,serviceVersion:String(c.serviceVersion),coverageId:x.coverageId,coverageVersion:String(x.coverageVersion),volunteerId:x.volunteerId});
      await guard(tx,s.tenantId,s.actorId,coverage.title,data);
      const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:volunteer_attendance',createdByUserId:s.actorId,title:coverage.title,status:'checked_in',data}).returning({id:items.id,version:items.version});
      if(!saved||saved.version!==1)throw changed();receipts.push({...x,id:saved.id,title:coverage.title,status:'checked_in',version:1});
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_created',entityType:'industry_v1:volunteer_attendance',entityId:saved.id,metadata:{moduleSlug:slug,status:'checked_in',requestId:c.requestId}});
    }
    const fact=stored.parse({tenantId:s.tenantId,serviceId:service.id,actorId:s.actorId,membershipId:mid,command:c,receipts});
    await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:'+marker,createdByUserId:s.actorId,title:'Native staffed adult attendance batch receipt',status:'recorded',data:{serviceId:service.id,requestId:c.requestId,payload:JSON.stringify(fact),sha256:sha(fact)}});
    const saved=await receipt(tx,s,service.id,c.requestId,mid);if(!saved)throw changed();return {receipt:saved,replay:false};
   });return reply.code(result.replay?200:201).send(result.receipt);
  }catch(e){return failure(reply,e);}
 });
}
