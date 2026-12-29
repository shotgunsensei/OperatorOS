import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {foodContract} from '../lib/industry/food.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const producerScope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,'food-truck-ops'),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const producerField=(field:string)=>sql`${items.data}->>${field}`;

const slug='food-truck-ops',base='/v1/modules/'+slug+'/industry-operations/prep-item-batch/:serviceId',receiptKind='food_prep_item_batch_v1';
const id=z.string().uuid(),version=z.number().int().positive(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const keys=z.object({serviceId:id}).strict(),readKeys=keys.extend({requestId:id});
const line=z.object({title:z.string().trim().min(2).max(160),quantity:z.number().int().min(1).max(1000000),unit:z.string().trim().min(1).max(32),assignedTo:z.string().trim().min(1).max(100),handoff:z.string().trim().max(700)}).strict();
const command=z.object({requestId:id,serviceVersion:version,sheetSha256:sha,confirmed:z.literal(true),lines:z.array(line).min(2).max(12)}).strict();
const receipt=z.object({tenantId:id,serviceId:id,serviceVersion:version,requestId:id,sheetSha256:sha,actorId:id,membershipId:id,inputSha256:sha,
 lines:z.array(line.extend({id,version:z.literal(1),status:z.literal('pending')})).min(2).max(12)}).strict();
type Receipt=z.infer<typeof receipt>;
const readyKind='food_prep_ready_batch_v1';
const readyCommand=z.object({requestId:id,serviceVersion:version,expectedActorId:id,confirmedPhysicalReady:z.literal(true),
 tasks:z.array(z.object({id,version:version.max(2147483646)}).strict()).min(2).max(12).refine(v=>new Set(v.map(t=>t.id)).size===v.length)}).strict();
const readyReceipt=z.object({tenantId:id,serviceId:id,serviceVersion:version,requestId:id,actorId:id,membershipId:id,inputSha256:sha,
 tasks:z.array(line.extend({id,version,status:z.literal('ready')})).min(2).max(12)}).strict();

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const signature=(r:{title:string;unit:string})=>r.title.trim().toLowerCase()+'\0'+r.unit.trim().toLowerCase();
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'Exact prep batch is not available.');
const changed=()=>new Refusal(409,'The exact service or prep list changed. Review the current plan before adding tasks.');
const refuse=(reply:FastifyReply,e:unknown)=>{if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});throw e;};
const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the two to twelve complete prep tasks and exact reviewed service fields.'});
const scope=(r:FastifyRequest)=>{const {tenantContext,user,authTokenFingerprint}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string};authTokenFingerprint?:string};return {tenantId:tenantContext.tenantId,actorId:user.id,viaPlatformRole:tenantContext.viaPlatformRole,signed:!!authTokenFingerprint};};
type Scope=ReturnType<typeof scope>;
async function member(tx:Tx,s:Scope){
 const [m]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(users.status,'active'),isNull(users.deletedAt),eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),inArray(tenantUsers.role,['admin','owner','member']))).limit(1).for('share');
 if(!m||s.viaPlatformRole||!s.signed)throw missing();
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)||(access.accessLevel!=='manager'&&!['owner','admin'].includes(m.role)))throw missing();
 return m.id;
}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function service(tx:Tx,s:Scope,serviceId:string){
 const [row]=await tx.select().from(items).where(and(...producerScope(s.tenantId,'service_event'),eq(items.id,serviceId))).limit(1);
 if(!row)throw missing();return row;
}
async function sheet(tx:Tx,s:Scope,serviceId:string){
 const row=await service(tx,s,serviceId);
 const scanLimit=1000;
 const rows=await tx.select().from(items).where(and(...producerScope(s.tenantId,'prep_item'),eq(producerField('eventId'),serviceId))).limit(scanLimit+1);
 if(rows.length>scanLimit)throw changed();
 const exact=rows.sort((a,b)=>cmp(a.id,b.id)).map(c=>{
  const parsed=line.safeParse({title:c.title,quantity:c.data.quantity,unit:c.data.unit,assignedTo:c.data.assignedTo,handoff:c.data.handoff});
  if(!parsed.success||!['pending','ready','blocked'].includes(c.status))throw changed();
  return {id:c.id,version:c.version,status:c.status,...parsed.data};
 });
 const canAdd=['planned','prepping'].includes(row.status)&&exact.length<=998;
 return {tenantId:s.tenantId,serviceId,serviceVersion:row.version,sheetSha256:digest({serviceId,version:row.version,status:row.status,rows:exact}),taskCount:exact.length,canAdd,exact,serviceDate:String(row.data.date)};
}
async function retained(tx:Tx,s:Scope,serviceId:string,requestId:string,membershipId:string){
 const saved=await tx.select().from(items).where(and(...producerScope(s.tenantId,receiptKind),eq(producerField('eventId'),serviceId),
  sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(saved.length>1)throw changed();const row=saved[0];if(!row)return null;
 if(row.createdByUserId!==s.actorId)throw missing();
 if(typeof row.data.payload!=='string'||typeof row.data.sha256!=='string'||row.status!=='recorded')throw changed();
 let raw:unknown;try{raw=JSON.parse(row.data.payload);}catch{throw changed();}
 const parsed=receipt.safeParse(raw);if(!parsed.success||digest(parsed.data)!==row.data.sha256)throw changed();
 const fact=parsed.data;if(fact.tenantId!==s.tenantId||fact.serviceId!==serviceId||fact.requestId!==requestId||fact.actorId!==s.actorId||fact.membershipId!==membershipId)throw missing();
 const {actorId:_,membershipId:__,inputSha256:___,...view}=fact;
 return {id:row.id,recordedAt:row.createdAt.toISOString(),...view,inputSha256:fact.inputSha256};
}
async function retainedReady(tx:Tx,s:Scope,serviceId:string,requestId:string,membershipId:string){
 const rows=await tx.select().from(items).where(and(...producerScope(s.tenantId,readyKind),eq(producerField('eventId'),serviceId),eq(producerField('requestId'),requestId))).limit(2);
 if(rows.length>1)throw changed();
 const row=rows[0];if(!row)return null;
 if(row.createdByUserId!==s.actorId)throw missing();
 if(row.status!=='recorded'||row.version!==1||typeof row.data.payload!=='string'||typeof row.data.sha256!=='string')throw changed();
 let raw:unknown;try{raw=JSON.parse(row.data.payload);}catch{throw changed();}
 const parsed=readyReceipt.safeParse(raw);if(!parsed.success||digest(parsed.data)!==row.data.sha256)throw changed();
 const fact=parsed.data;if(fact.actorId!==s.actorId||fact.membershipId!==membershipId||fact.tenantId!==s.tenantId||fact.serviceId!==serviceId||fact.requestId!==requestId)throw missing();
 const {membershipId:_,...view}=fact;
 return {id:row.id,recordedAt:row.createdAt.toISOString(),...view};
}
const seriesBase='/v1/modules/'+slug+'/industry-operations/service-stop-series/:serviceId',seriesKind='food_service_stop_series_v1';
const dateText=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const seriesInput=z.object({requestId:id,expectedActorId:id,serviceVersion:version,firstDate:dateText,count:z.number().int().min(2).max(12),crewLead:z.string().trim().min(1).max(100),brief:z.string().trim().max(700),confirmed:z.literal(true)}).strict();
const seriesEntry=z.object({id,version:z.literal(1),status:z.literal('planned'),title:z.string(),date:dateText,startTime:z.string(),location:z.string(),lead:z.string(),brief:z.string()}).strict();
const seriesReceipt=z.object({tenantId:id,serviceId:id,actorId:id,membershipId:id,requestId:id,serviceVersion:version,inputSha256:sha,entries:z.array(seriesEntry).min(2).max(12)}).strict();
type SeriesReceipt=z.infer<typeof seriesReceipt>;
async function retainedSeries(tx:Tx,s:Scope,sourceId:string,requestId:string,mid:string){
 const rows=await tx.select().from(items).where(and(...producerScope(s.tenantId,seriesKind),eq(producerField('eventId'),sourceId),eq(producerField('requestId'),requestId))).limit(2);
 if(rows.length>1)throw changed();const row=rows[0];if(!row)return null;
 if(row.createdByUserId!==s.actorId||row.status!=='recorded'||row.version!==1||typeof row.data.payload!=='string'||typeof row.data.sha256!=='string')throw missing();
 const p=seriesReceipt.safeParse(JSON.parse(row.data.payload));if(!p.success||digest(p.data)!==row.data.sha256||p.data.tenantId!==s.tenantId||p.data.serviceId!==sourceId||p.data.requestId!==requestId||p.data.actorId!==s.actorId||p.data.membershipId!==mid)throw missing();
 const {membershipId:_,...view}=p.data;return {...view,recordedAt:row.createdAt.toISOString()};
}
function seriesDates(first:string,count:number){return Array.from({length:count},(_,i)=>new Date(Date.parse(first+'T00:00:00Z')+i*7*86400000).toISOString().slice(0,10));}
const multiPrepBase='/v1/modules/'+slug+'/industry-operations/multi-stop-prep',multiPrepKind='food_multi_stop_prep_v1';
const multiPrepCommand=z.object({requestId:id,expectedActorId:id,confirmed:z.literal(true),stops:z.array(z.object({id,version}).strict()).min(2).max(8),
 lines:z.array(line).min(1).max(6)}).strict().refine(v=>new Set(v.stops.map(s=>s.id)).size===v.stops.length&&new Set(v.lines.map(signature)).size===v.lines.length);
const multiPrepReceipt=z.object({tenantId:id,actorId:id,membershipId:id,requestId:id,inputSha256:sha,stops:z.array(z.object({id,version,title:z.string(),date:dateText,
 tasks:z.array(line.extend({id,version:z.literal(1),status:z.literal('pending')})).min(1).max(6)})).min(2).max(8)}).strict();
type MultiReceipt=z.infer<typeof multiPrepReceipt>;
async function retainedMultiPrep(tx:Tx,s:Scope,requestId:string,mid:string){
 const rows=await tx.select().from(items).where(and(...producerScope(s.tenantId,multiPrepKind),eq(producerField('requestId'),requestId))).limit(2);
 if(rows.length>1)throw changed();const row=rows[0];if(!row)return null;
 if(row.createdByUserId!==s.actorId||row.status!=='recorded'||row.version!==1||typeof row.data.payload!=='string'||typeof row.data.sha256!=='string')throw missing();
 const p=multiPrepReceipt.safeParse(JSON.parse(row.data.payload));if(!p.success||digest(p.data)!==row.data.sha256||p.data.tenantId!==s.tenantId||p.data.requestId!==requestId||p.data.actorId!==s.actorId||p.data.membershipId!==mid)throw missing();
 const {membershipId:_,...view}=p.data;return {...view,recordedAt:row.createdAt.toISOString()};
}
export function registerFoodPrepItemBatchRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 app.get(multiPrepBase+'/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=z.object({requestId:id}).strict().safeParse(r.params);if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);const saved=await retainedMultiPrep(tx,s,p.data.requestId,mid);if(!saved)throw missing();return saved;});}catch(e){return refuse(reply,e);}
 });
 app.post(multiPrepBase,{onRequest:noStore,preHandler:guards,bodyLimit:16384},async(r,reply)=>{
  const c=multiPrepCommand.safeParse(r.body);if(!c.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  if(c.data.expectedActorId!==s.actorId)return reply.code(404).send({error:missing().message});
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,s);const mid=await member(tx,s),inputSha256=digest(c.data),prior=await retainedMultiPrep(tx,s,c.data.requestId,mid);
    if(prior){if(prior.inputSha256!==inputSha256)throw changed();return {view:prior,replay:true};}
    const parents=[];
    for(const selected of c.data.stops){
     const parent=await service(tx,s,selected.id),current=await sheet(tx,s,selected.id);
     if(parent.version!==selected.version||!current.canAdd||current.taskCount+c.data.lines.length>1000)throw changed();
     const existing=new Set(current.exact.map(signature));if(c.data.lines.some(l=>existing.has(signature(l))))throw new Refusal(409,'A selected stop already has a matching prep task. Nothing was added.');
     parents.push(parent);
    }
    const stops:MultiReceipt['stops']=[];
    for(const parent of parents){
     const tasks:MultiReceipt['stops'][number]['tasks']=[];
     for(const l of c.data.lines){
      const data=foodContract.prep_item.parse({eventId:parent.id,quantity:l.quantity,unit:l.unit,assignedTo:l.assignedTo,handoff:l.handoff});
      foodContract.prep_item.validateState({status:'pending',data});
      const [created]=await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:prep_item',title:l.title,status:'pending',data}).returning({id:items.id,version:items.version});
      if(!created||created.version!==1)throw changed();
      tasks.push({...l,id:created.id,version:1,status:'pending'});
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_created',entityType:'industry_v1:prep_item',entityId:created.id,metadata:{moduleSlug:slug,status:'pending',requestId:c.data.requestId}});
     }
     stops.push({id:parent.id,version:parent.version,title:parent.title,date:String(parent.data.date),tasks});
    }
    const fact=multiPrepReceipt.parse({tenantId:s.tenantId,actorId:s.actorId,membershipId:mid,requestId:c.data.requestId,inputSha256,stops});
    await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+multiPrepKind,title:'Exact multi-stop prep plan receipt',status:'recorded',data:{requestId:c.data.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
    const view=await retainedMultiPrep(tx,s,c.data.requestId,mid);if(!view)throw changed();return {view,replay:false};
   });return reply.code(result.replay?200:201).send(result.view);
  }catch(e){return refuse(reply,e);}
 });

 app.get(seriesBase+'/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=readKeys.safeParse(r.params);if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);const saved=await retainedSeries(tx,s,p.data.serviceId,p.data.requestId,mid);if(!saved)throw missing();return saved;});}catch(e){return refuse(reply,e);}
 });
 app.post(seriesBase,{onRequest:noStore,preHandler:guards,bodyLimit:8192},async(r,reply)=>{
  const p=keys.safeParse(r.params),c=seriesInput.safeParse(r.body);if(!p.success||!c.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r),sourceId=p.data.serviceId;
  if(c.data.expectedActorId!==s.actorId)return reply.code(404).send({error:missing().message});
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,s);const mid=await member(tx,s),inputSha256=digest(c.data),prior=await retainedSeries(tx,s,sourceId,c.data.requestId,mid);
    if(prior){if(prior.inputSha256!==inputSha256)throw changed();return {view:prior,replay:true};}
    const source=await service(tx,s,sourceId),base=foodContract.service_event.parse(source.data);
    if(source.version!==c.data.serviceVersion||source.status==='cancelled'||c.data.firstDate<=String(base.date))throw new Refusal(409,'The original stop changed or the new dates are not after it.');
    const dates=seriesDates(c.data.firstDate,c.data.count);if(dates.some(d=>!dateText.safeParse(d).success))throw new Refusal(400,'Check the return dates.');
    const occupying=await tx.select().from(items).where(and(...producerScope(s.tenantId,'service_event'),inArray(producerField('date'),dates))).limit(1001);
    if(occupying.length>1000||occupying.some(o=>o.status!=='cancelled'&&String(o.data.startTime)===String(base.startTime)&&String(o.data.location).trim().toLowerCase()===String(base.location).trim().toLowerCase()))throw new Refusal(409,'An existing service stop occupies a proposed date, time and venue. Nothing was added.');
    const entries:SeriesReceipt['entries']=[];
    for(const date of dates){
     const data=foodContract.service_event.parse({date,startTime:base.startTime,location:base.location,lead:c.data.crewLead,brief:c.data.brief,ordersServed:null,closeout:''});
     foodContract.service_event.validateState({status:'planned',data});
     const [created]=await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:service_event',title:source.title,status:'planned',data}).returning({id:items.id,version:items.version});
     if(!created||created.version!==1)throw changed();entries.push(seriesEntry.parse({id:created.id,version:1,status:'planned',title:source.title,date,startTime:data.startTime,location:data.location,lead:data.lead,brief:data.brief}));
     await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_created',entityType:'industry_v1:service_event',entityId:created.id,metadata:{moduleSlug:slug,status:'planned',requestId:c.data.requestId}});
    }
    const fact=seriesReceipt.parse({tenantId:s.tenantId,serviceId:sourceId,actorId:s.actorId,membershipId:mid,requestId:c.data.requestId,serviceVersion:source.version,inputSha256,entries});
    await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+seriesKind,title:'Planned weekly return stop series receipt',status:'recorded',data:{eventId:sourceId,requestId:c.data.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
    const view=await retainedSeries(tx,s,sourceId,c.data.requestId,mid);if(!view)throw changed();return {view,replay:false};
   });return reply.code(result.replay?200:201).send(result.view);
  }catch(e){return refuse(reply,e);}
 });

 app.get(base+'/ready/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=readKeys.safeParse(r.params);if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);await service(tx,s,p.data.serviceId);const found=await retainedReady(tx,s,p.data.serviceId,p.data.requestId,mid);if(!found)throw missing();return found;});}
  catch(e){return refuse(reply,e);}
 });
 app.post(base+'/ready',{onRequest:noStore,preHandler:guards,bodyLimit:8192},async(r,reply)=>{
  const p=keys.safeParse(r.params),c=readyCommand.safeParse(r.body);if(!p.success||!c.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r),serviceId=p.data.serviceId;
  if(c.data.expectedActorId!==s.actorId)return reply.code(404).send({error:missing().message});
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,s);const mid=await member(tx,s),parent=await service(tx,s,serviceId);
    const inputSha256=digest(c.data),prior=await retainedReady(tx,s,serviceId,c.data.requestId,mid);
    if(prior){if(prior.inputSha256!==inputSha256)throw changed();return {view:prior,replay:true};}
    if(!['planned','prepping'].includes(parent.status)||parent.version!==c.data.serviceVersion)throw changed();
    const ids=c.data.tasks.map(task=>task.id);
    const found=await tx.select().from(items).where(and(...producerScope(s.tenantId,'prep_item'),eq(producerField('eventId'),serviceId),inArray(items.id,ids))).for('update');
    if(found.length!==ids.length)throw changed();
    const facts=c.data.tasks.map(t=>{
      const row=found.find(r=>r.id===t.id);
      if(!row||row.status!=='pending'||row.version!==t.version)throw changed();
      const data=foodContract.prep_item.parse(row.data);
      foodContract.prep_item.validateState({status:'ready',data});
      const exact=line.parse({title:row.title,quantity:data.quantity,unit:data.unit,assignedTo:data.assignedTo,handoff:data.handoff});
      return {...exact,id:t.id,version:t.version+1,status:'ready' as const};
    });
    for(const fact of facts){
      const [updated]=await tx.update(items).set({status:'ready',version:fact.version,updatedAt:new Date()}).where(and(...producerScope(s.tenantId,'prep_item'),
        eq(items.id,fact.id),eq(items.version,fact.version-1),eq(items.status,'pending'))).returning({id:items.id});
      if(!updated)throw changed();
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_updated',entityType:'industry_v1:prep_item',entityId:fact.id,metadata:{moduleSlug:slug,from:'pending',status:'ready',version:fact.version,requestId:c.data.requestId}});
    }
    const fact=readyReceipt.parse({tenantId:s.tenantId,serviceId,serviceVersion:parent.version,requestId:c.data.requestId,actorId:s.actorId,membershipId:mid,inputSha256,tasks:facts});
    await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+readyKind,title:'Native packed prep batch receipt',status:'recorded',data:{eventId:serviceId,requestId:c.data.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
    const view=await retainedReady(tx,s,serviceId,c.data.requestId,mid);if(!view)throw changed();return {view,replay:false};
   });return reply.code(result.replay?200:201).send(result.view);
  }catch(e){return refuse(reply,e);}
 });
 app.get(base,{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=keys.safeParse(r.params);if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);await member(tx,s);const {exact:_,...view}=await sheet(tx,s,p.data.serviceId);return view;});}
  catch(e){return refuse(reply,e);}
 });
 app.get(base+'/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=readKeys.safeParse(r.params);if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);await service(tx,s,p.data.serviceId);const found=await retained(tx,s,p.data.serviceId,p.data.requestId,mid);if(!found)throw missing();return found;});}
  catch(e){return refuse(reply,e);}
 });
 app.post(base,{onRequest:noStore,preHandler:guards,bodyLimit:16384},async(r,reply)=>{
  const p=keys.safeParse(r.params),c=command.safeParse(r.body);if(!p.success||!c.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r),serviceId=p.data.serviceId;
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,s);const mid=await member(tx,s);await service(tx,s,serviceId);
    const inputSha256=digest(c.data),prior=await retained(tx,s,serviceId,c.data.requestId,mid);
    if(prior){if(prior.inputSha256!==inputSha256)throw changed();return {view:prior,replay:true};}
    const now=await sheet(tx,s,serviceId);
    if(!now.canAdd||now.serviceVersion!==c.data.serviceVersion||now.sheetSha256!==c.data.sheetSha256||now.taskCount+c.data.lines.length>1000)throw changed();
    const seen=new Set(now.exact.map(signature));
    for(const l of c.data.lines){const sig=signature(l);if(seen.has(sig))throw new Refusal(409,'Duplicate prep title and unit. Nothing was added.');seen.add(sig);}
    const savedLines:Receipt['lines']=[];
    for(const l of c.data.lines){
     const data=foodContract.prep_item.parse({eventId:serviceId,quantity:l.quantity,unit:l.unit,assignedTo:l.assignedTo,handoff:l.handoff});
     foodContract.prep_item.validateState({status:'pending',data});
     const [created]=await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:prep_item',title:l.title,status:'pending',data}).returning({id:items.id,version:items.version});
     if(!created||created.version!==1)throw changed();
     savedLines.push({...l,id:created.id,version:1,status:'pending'});
     await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_created',entityType:'industry_v1:prep_item',entityId:created.id,metadata:{moduleSlug:slug,status:'pending',requestId:c.data.requestId}});
    }
    const fact=receipt.parse({tenantId:s.tenantId,serviceId,serviceVersion:now.serviceVersion,requestId:c.data.requestId,sheetSha256:now.sheetSha256,actorId:s.actorId,membershipId:mid,inputSha256,lines:savedLines});
    await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,title:'Native prep batch receipt',status:'recorded',data:{eventId:serviceId,requestId:c.data.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
    const view=await retained(tx,s,serviceId,c.data.requestId,mid);if(!view)throw changed();return {view,replay:false};
   });
   return reply.code(result.replay?200:201).send(result.view);
  }catch(e){return refuse(reply,e);}
 });
}
