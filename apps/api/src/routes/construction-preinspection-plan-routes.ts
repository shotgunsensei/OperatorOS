import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {listPreinspection,savePreinspectionTemplate,createPreinspectionPlan,preparePreinspection,decidePreinspection,PreinspectionError} from '../lib/industry/construction-preinspection-plan.js';
const base='/v1/modules/permit-warranty/projects/:projectId/inspections/:inspectionId/preinspection-plan';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),sha=z.string().regex(/^[a-f0-9]{64}$/),version=z.number().int().positive();
const path=z.object({projectId:uuid,inspectionId:uuid}).strict(),query=z.object({}).strict();
const template=z.object({requestId:uuid,templateId:uuid.nullable(),expectedVersion:z.number().int().nonnegative(),title:z.string().trim().min(2).max(160),trade:z.string().trim().min(2).max(120),requirements:z.array(z.object({label:z.string().trim().min(1).max(160),category:z.enum(['photo_reference','report_reference','correction','field_note'])}).strict()).min(1).max(12)}).strict();
const plan=z.object({requestId:uuid,templateId:uuid,templateVersion:version,templateSha256:sha,expectedInspectionVersion:version,expectedPermitVersion:version,previousPlanId:uuid.nullable()}).strict();
const prep=z.object({requestId:uuid,planId:uuid,planSha256:sha,evidence:z.array(z.object({requirementIndex:z.number().int().min(0).max(11),evidenceId:uuid,evidenceVersion:version}).strict()).min(1).max(12),note:z.string().trim().min(6).max(750)}).strict();
const decision=z.object({requestId:uuid,planId:uuid,preparationId:uuid,preparationSha256:sha,decision:z.enum(['accept','return']),note:z.string().trim().min(6).max(750)}).strict();
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the exact preinspection request.'});
const hide=(reply:FastifyReply)=>reply.code(404).send({error:'Inspection preparation not found.'});
function fail(reply:FastifyReply,e:unknown){if(!(e instanceof PreinspectionError))throw e;return reply.code(e.status).send({error:e.message});}
function scope(r:FastifyRequest,p:z.output<typeof path>){const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};return {...p,tenantId:a.tenantContext.tenantId,actorId:a.user.id};}
export function registerPreinspectionPlanRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess('permit-warranty')],write=[...read,requireTenantModuleWriteAccess];
 app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params);if(!p.success||!query.safeParse(r.query).success)return invalid(reply);try{return await listPreinspection(scope(r,p.data));}catch(e){return fail(reply,e);}});
 app.post(base+'/templates',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=template.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await savePreinspectionTemplate(scope(r,p.data),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
 app.post(base,{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=plan.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await createPreinspectionPlan(scope(r,p.data),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
 app.post(base+'/prepare',{onRequest:noStore,preHandler:write,bodyLimit:8192},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=prep.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await preparePreinspection(scope(r,p.data),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
 app.post(base+'/decision',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{if(!manager(r))return hide(reply);const p=path.safeParse(r.params),b=decision.safeParse(r.body);if(!p.success||!b.success||!query.safeParse(r.query).success)return invalid(reply);try{const result=await decidePreinspection(scope(r,p.data),b.data);return reply.code(result.replayed?200:201).send(result);}catch(e){return fail(reply,e);}});
}
