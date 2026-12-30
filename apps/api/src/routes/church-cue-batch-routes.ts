import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {churchContract} from '../lib/industry/church.js';
import {producerScope,producerField,enforceChurchProducerCueFence,type ChurchProducerTx as Tx} from '../lib/industry/church-producer-integrity.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/cue-batch/:serviceId',receiptKind='church_cue_batch_v1';
const id=z.string().uuid(),version=z.number().int().positive(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const keys=z.object({serviceId:id}).strict(),readKeys=keys.extend({requestId:id});
const line=z.object({time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),title:z.string().trim().min(2).max(160),owner:z.string().trim().min(1).max(120),instruction:z.string().trim().min(1).max(450),durationMinutes:z.number().int().min(1).max(180).optional()}).strict();
const command=z.object({requestId:id,serviceVersion:version,sheetSha256:sha,confirmed:z.literal(true),lines:z.array(line).min(2).max(12)}).strict();
const receipt=z.object({tenantId:id,serviceId:id,serviceVersion:version,requestId:id,sheetSha256:sha,actorId:id,membershipId:id,inputSha256:sha,
 lines:z.array(line.extend({id,version:z.literal(1),status:z.literal('waiting')})).min(2).max(12)}).strict();
type Receipt=z.infer<typeof receipt>;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const signature=(r:{time:string;title:string})=>r.time+'\0'+r.title.trim().toLowerCase();
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'Exact cue batch is not available.');
const changed=()=>new Refusal(409,'The exact service or run sheet changed. Review the current plan before adding cues.');
const refuse=(reply:FastifyReply,e:unknown)=>{if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});throw e;};
const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the two to twelve complete cue lines and exact reviewed service fields.'});
const scope=(r:FastifyRequest)=>{const {tenantContext,user}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};return {tenantId:tenantContext.tenantId,actorId:user.id,viaPlatformRole:tenantContext.viaPlatformRole};};
type Scope=ReturnType<typeof scope>;
async function member(tx:Tx,s:Scope){
 const [m]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.actorId),inArray(tenantUsers.role,['admin','owner','member']))).limit(1).for('share');
 if(!m||s.viaPlatformRole)throw missing();
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel)||(access.accessLevel!=='manager'&&!['owner','admin'].includes(m.role)))throw missing();
 return m.id;
}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function service(tx:Tx,s:Scope,serviceId:string){
 const [row]=await tx.select().from(items).where(and(...producerScope(s.tenantId,'service'),eq(items.id,serviceId))).limit(1);
 if(!row)throw missing();return row;
}
async function sheet(tx:Tx,s:Scope,serviceId:string){
 const row=await service(tx,s,serviceId);
 const scanLimit=1000;
 const rows=await tx.select().from(items).where(and(...producerScope(s.tenantId,'service_cue'),eq(producerField('serviceId'),serviceId))).limit(scanLimit+1);
 if(rows.length>scanLimit)throw changed();
 const exact=rows.sort((a,b)=>cmp(a.id,b.id)).map(c=>{
  const parsed=line.safeParse({time:c.data.time,title:c.title,owner:c.data.owner,instruction:c.data.instruction,...(c.data.durationMinutes?{durationMinutes:Number(c.data.durationMinutes)}:{})});
  if(!parsed.success||!['waiting','done','skipped'].includes(c.status))throw changed();
  return {id:c.id,version:c.version,status:c.status,...parsed.data};
 });
 let canAdd=row.status==='planned'&&!exact.some(c=>c.status!=='waiting')&&exact.length<=998;
 try{await enforceChurchProducerCueFence({tx,tenantId:s.tenantId,slug,kind:'service_cue',serviceId,badState:changed});}catch(e){if(e instanceof Refusal)canAdd=false;else throw e;}
 return {tenantId:s.tenantId,serviceId,serviceVersion:row.version,sheetSha256:digest({serviceId,version:row.version,status:row.status,rows:exact}),cueCount:exact.length,canAdd,exact};
}
async function retained(tx:Tx,s:Scope,serviceId:string,requestId:string,membershipId:string){
 const saved=await tx.select().from(items).where(and(...producerScope(s.tenantId,receiptKind),eq(producerField('serviceId'),serviceId),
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
export function registerChurchCueBatchRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
 registerCueShift(app,manager);
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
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
    if(!now.canAdd||now.serviceVersion!==c.data.serviceVersion||now.sheetSha256!==c.data.sheetSha256||now.cueCount+c.data.lines.length>1000)throw changed();
    const seen=new Set(now.exact.map(signature));
    for(const l of c.data.lines){const sig=signature(l);if(seen.has(sig))throw new Refusal(409,'Duplicate cue time and title. Nothing was added.');seen.add(sig);}
    // Explicit planned times/durations cannot overlap or cross midnight. Legacy
    // undated-duration cues are points only, never assigned an inferred duration.
    const minute=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3,5));
    const plan=[...now.exact.map(l=>({...l,added:false})),...c.data.lines.map(l=>({...l,added:true}))];
    for(const added of plan.filter(l=>l.added)){
      const start=minute(added.time),end=start+(added.durationMinutes??0);
      if(end>1440)throw new Refusal(409,'A planned cue crosses midnight. Choose an earlier time or shorter duration.');
      if(plan.some(other=>other!==added&&((added.durationMinutes!==undefined&&minute(other.time)>=start&&minute(other.time)<end)||
        (other.durationMinutes!==undefined&&start>=minute(other.time)&&start<minute(other.time)+other.durationMinutes))))
        throw new Refusal(409,'A new planned cue overlaps another recorded cue. Review the times and planned minutes.');
    }
    const savedLines:Receipt['lines']=[];
    for(const l of c.data.lines){
     const data=churchContract.service_cue.parse({serviceId,time:l.time,owner:l.owner,instruction:l.instruction,...(l.durationMinutes!==undefined?{durationMinutes:String(l.durationMinutes)}:{})});
     const [created]=await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:service_cue',title:l.title,status:'waiting',data}).returning({id:items.id,version:items.version});
     if(!created||created.version!==1)throw changed();
     savedLines.push({...l,id:created.id,version:1,status:'waiting'});
     await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_created',entityType:'industry_v1:service_cue',entityId:created.id,metadata:{moduleSlug:slug,status:'waiting',requestId:c.data.requestId}});
    }
    const fact=receipt.parse({tenantId:s.tenantId,serviceId,serviceVersion:now.serviceVersion,requestId:c.data.requestId,sheetSha256:now.sheetSha256,actorId:s.actorId,membershipId:mid,inputSha256,lines:savedLines});
    await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,title:'Native cue batch receipt',status:'recorded',data:{serviceId,requestId:c.data.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
    const view=await retained(tx,s,serviceId,c.data.requestId,mid);if(!view)throw changed();return {view,replay:false};
   });
   return reply.code(result.replay?200:201).send(result.view);
  }catch(e){return refuse(reply,e);}
 });
}


const shiftKind='church_cue_shift_v1';
const shiftCommand=z.object({requestId:id,serviceVersion:version,sheetSha256:sha,confirmed:z.literal(true),
 deltaMinutes:z.number().int().min(-180).max(180).refine(v=>v!==0),
 cues:z.array(z.object({id,version}).strict()).min(2).max(12)}).strict();
const shiftRow=z.object({id,fromVersion:version,version,fromTime:line.shape.time,time:line.shape.time,title:line.shape.title}).strict();
const shiftReceipt=z.object({tenantId:id,serviceId:id,requestId:id,serviceVersion:version,sheetSha256:sha,deltaMinutes:z.number().int(),
 actorId:id,membershipId:id,inputSha256:sha,rows:z.array(shiftRow).min(2).max(12)}).strict();
async function retainedShift(tx:Tx,s:Scope,serviceId:string,requestId:string,mid:string){
 const found=await tx.select().from(items).where(and(...producerScope(s.tenantId,shiftKind),eq(producerField('serviceId'),serviceId),
 sql`${items.data}->>'requestId'=${requestId}`)).limit(2);
 if(found.length>1)throw changed();const row=found[0];if(!row)return null;
 if(row.createdByUserId!==s.actorId)throw missing();
 if(row.status!=='recorded'||typeof row.data.payload!=='string')throw changed();
 let raw:unknown;try{raw=JSON.parse(row.data.payload);}catch{throw changed();}
 const parsed=shiftReceipt.safeParse(raw);if(!parsed.success||digest(parsed.data)!==row.data.sha256)throw changed();
 const f=parsed.data;if(f.tenantId!==s.tenantId||f.serviceId!==serviceId||f.requestId!==requestId||f.actorId!==s.actorId||f.membershipId!==mid)throw missing();
 const {actorId:_,membershipId:__,...view}=f;return view;
}
function registerCueShift(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const route=base+'/shift';
 app.get(route+'/receipts/:requestId',{onRequest:noStore,preHandler:guards},async(r,reply)=>{
  const p=readKeys.safeParse(r.params);
  if(!p.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lock(tx,s);const mid=await member(tx,s);await service(tx,s,p.data.serviceId);
    const saved=await retainedShift(tx,s,p.data.serviceId,p.data.requestId,mid);if(!saved)throw missing();return saved;});}catch(e){return refuse(reply,e);}
 });
 app.post(route,{onRequest:noStore,preHandler:guards,bodyLimit:8192},async(r,reply)=>{
  const p=keys.safeParse(r.params),parsed=shiftCommand.safeParse(r.body);if(!p.success||!parsed.success||!z.object({}).strict().safeParse(r.query).success)return invalid(reply);
  if(!manager(r))return reply.code(404).send({error:missing().message});const s=scope(r),serviceId=p.data.serviceId,c=parsed.data;
  try{const result=await db.transaction(async tx=>{
   await lock(tx,s);const mid=await member(tx,s);await service(tx,s,serviceId);
   const inputSha256=digest(c),prior=await retainedShift(tx,s,serviceId,c.requestId,mid);
   if(prior){if(prior.inputSha256!==inputSha256)throw changed();return {view:prior,replay:true};}
   const now=await sheet(tx,s,serviceId);
   if(!now.canAdd||now.serviceVersion!==c.serviceVersion||now.sheetSha256!==c.sheetSha256||new Set(c.cues.map(x=>x.id)).size!==c.cues.length)throw changed();
   const selected=new Map(c.cues.map(x=>[x.id,x.version]));
   const minute=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3,5));
   const clock=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
   const moved=now.exact.filter(x=>selected.has(x.id));
   if(moved.length!==selected.size||moved.some(x=>x.version!==selected.get(x.id)||x.status!=='waiting'))throw changed();
   const plan=now.exact.map(x=>{if(!selected.has(x.id))return x;
    const n=minute(x.time)+c.deltaMinutes;if(n<0||n>=1440||n+(x.durationMinutes??0)>1440)
      throw new Refusal(409,'A shifted cue falls outside this service day. Nothing was moved.');
    return {...x,time:clock(n)};
   });
   if(new Set(plan.map(signature)).size!==plan.length)throw new Refusal(409,'A shifted cue duplicates a recorded time and title.');
   for(const x of plan.filter(x=>selected.has(x.id))){
    const start=minute(x.time);
    if(plan.some(o=>o!==x&&((x.durationMinutes!==undefined&&minute(o.time)>=start&&minute(o.time)<start+x.durationMinutes)||
      (o.durationMinutes!==undefined&&start>=minute(o.time)&&start<minute(o.time)+o.durationMinutes))))
      throw new Refusal(409,'Shifted cues overlap another planned cue. Nothing was moved.');
   }
   const rows:z.infer<typeof shiftRow>[]=[];
   for(const old of moved){
    const next=plan.find(x=>x.id===old.id)!;
    const data=churchContract.service_cue.parse({serviceId,time:next.time,owner:old.owner,instruction:old.instruction,...(old.durationMinutes!==undefined?{durationMinutes:String(old.durationMinutes)}:{})});
    const [saved]=await tx.update(items).set({data,version:old.version+1,updatedAt:new Date()}).where(and(...producerScope(s.tenantId,'service_cue'),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,'waiting'))).returning({id:items.id,version:items.version});
    if(!saved||saved.version!==old.version+1)throw changed();
    rows.push({id:saved.id,fromVersion:old.version,version:saved.version,fromTime:old.time,time:next.time,title:old.title});
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,action:slug+'_industry_updated',entityType:'industry_v1:service_cue',entityId:saved.id,metadata:{moduleSlug:slug,status:'waiting',requestId:c.requestId,fromTime:old.time,time:next.time}});
   }
   const fact=shiftReceipt.parse({tenantId:s.tenantId,serviceId,requestId:c.requestId,serviceVersion:now.serviceVersion,sheetSha256:now.sheetSha256,
    deltaMinutes:c.deltaMinutes,actorId:s.actorId,membershipId:mid,inputSha256,rows});
   await tx.insert(items).values({tenantId:s.tenantId,createdByUserId:s.actorId,moduleSlug:slug,itemType:'industry_v1:'+shiftKind,title:'Native run-sheet timing adjustment',status:'recorded',
    data:{serviceId,requestId:c.requestId,payload:JSON.stringify(fact),sha256:digest(fact)}});
   const view=await retainedShift(tx,s,serviceId,c.requestId,mid);if(!view)throw changed();return {view,replay:false};
  });return reply.code(result.replay?200:201).send(result.view);}catch(e){return refuse(reply,e);}
 });
}
