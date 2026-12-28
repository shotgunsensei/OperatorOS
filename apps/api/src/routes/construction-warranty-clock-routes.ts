import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {activateWarrantyClock,activateWarrantyClockBatch,listWarrantyClock,previewWarrantyClock,previewClockCallback,createClockCallback,readClockCallback,WarrantyClockError} from '../lib/industry/construction-warranty-clock.js';
const base='/v1/modules/permit-warranty/projects/:projectId/warranty-clock';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),sha=z.string().regex(/^[a-f0-9]{64}$/);
const path=z.object({projectId:uuid}).strict(),query=z.object({}).strict();
const choice=z.object({termId:uuid,expectedTermVersion:z.number().int().positive(),targetKind:z.enum(['trade','asset']),assetEditionId:uuid.nullable(),packetId:uuid,packetDigest:sha,eventId:uuid,note:z.string().trim().min(6).max(750)}).strict();
const confirm=z.object({choice,requestId:uuid,expectedSha256:sha,confirmedInternalClock:z.literal(true)}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the exact warranty clock request.'});
const hide=(reply:FastifyReply)=>reply.code(404).send({error:'Project or coverage clock not found.'});
function fail(reply:FastifyReply,e:unknown){if(!(e instanceof WarrantyClockError))throw e;return reply.code(e.status).send({error:e.message});}
function scope(r:FastifyRequest,projectId:string){const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};return {tenantId:a.tenantContext.tenantId,actorId:a.user.id,projectId};}
export function registerConstructionWarrantyClockRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')],write=[...read,requireTenantModuleWriteAccess];
 const callback=z.object({activationId:uuid,activationSha256:sha,title:z.string().trim().min(2).max(160),reported:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),due:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),contact:z.string().trim().min(1).max(120),note:z.string().trim().min(6).max(550),reportReference:z.string().trim().min(3).max(180)}).strict();
 app.post(base+'/callback-review',{onRequest:noStore,preHandler:read,bodyLimit:4096},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=callback.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{return await previewClockCallback(scope(r,p.data.projectId),b.data);}catch(e){return fail(reply,e);}});
 app.post(base+'/callback-create',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=z.object({input:callback,requestId:uuid,expectedSha256:sha,confirmedReportedOnly:z.literal(true)}).strict().safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await createClockCallback(scope(r,p.data.projectId),b.data.input,b.data.requestId,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
 app.get(base+'/callback-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await readClockCallback(scope(r,p.data.projectId),p.data.requestId);}catch(e){return fail(reply,e);}});
 app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await listWarrantyClock(scope(r,p.data.projectId));}catch(e){return fail(reply,e);}});
 app.post(base+'/review',{onRequest:noStore,preHandler:read,bodyLimit:4096},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=choice.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{return await previewWarrantyClock(scope(r,p.data.projectId),b.data);}catch(e){return fail(reply,e);}});
 app.post(base+'/batch',{onRequest:noStore,preHandler:write,bodyLimit:16384},async(r,reply)=>{
  if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=z.object({confirmedInternalClock:z.literal(true),items:z.array(confirm.omit({confirmedInternalClock:true})).min(2).max(10)}).strict().safeParse(r.body);
  if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const saved=await activateWarrantyClockBatch(scope(r,p.data.projectId),b.data.items);return reply.code(saved.replayed?200:201).send(saved);}catch(e){return fail(reply,e);}
 });
 app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=confirm.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const saved=await activateWarrantyClock(scope(r,p.data.projectId),b.data.choice,b.data.requestId,b.data.expectedSha256);return reply.code(saved.replayed?200:201).send(saved);}catch(e){return fail(reply,e);}});
}
