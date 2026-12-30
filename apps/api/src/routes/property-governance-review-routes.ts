import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {financeId,financeSeal} from '../lib/industry/property-finance-core.js';
import {governanceKind,governanceDraft,propertyGovernanceReview,verifyPropertyGovernanceReviewSchema} from '../lib/industry/property-governance-review.js';
const base='/v1/modules/'+slug+'/governance-review',source=z.object({kind:governanceKind,id:financeId}).strict(),empty=z.object({}).strict();
const command=z.object({requestId:financeId,digest:financeSeal,action:z.enum(['accept','return','acknowledge','withdraw']),reason:z.string().trim().min(8).max(500),confirmed:z.literal(true)}).strict();
function actor(r:FastifyRequest):PropertyActor{const a=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};return {tenantId:a.tenantContext.tenantId,userId:a.user.id,manager:!a.hoaPortalOnly&&!a.tenantContext.viaPlatformRole&&a.tenantContext.status==='active'&&['owner','admin'].includes(a.tenantContext.membershipRole??'')};}
function failure(reply:FastifyReply,r:FastifyRequest,e:unknown){
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check exact governance evidence fields.'});
 if(e instanceof PropertyCaseError)return reply.code(e.code==='HOA_CASE_CONFLICT'?409:e.code==='HOA_MANAGER_REQUIRED'?403:404).send({error:'Current exact source, policy, reviewer or eligibility is unavailable.'});
 r.log.error('HOA private governance review unavailable');return reply.code(503).send({error:'Result unconfirmed. Refresh or retry the identical request.'});
}
export function registerPropertyGovernanceReviewRoutes(app:FastifyInstance,service=propertyGovernanceReview(databasePool)){
 const read={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:32768,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/:kind/:id',read,async(r,reply)=>{try{empty.parse(r.query);const p=source.parse(r.params);return await service.overview(actor(r),p.kind,p.id);}catch(e){return failure(reply,r,e);}});
 app.post(base+'/:kind/:id',write,async(r,reply)=>{try{empty.parse(r.query);const p=source.parse(r.params);return await service.prepare(actor(r),p.kind,p.id,governanceDraft.parse(r.body));}catch(e){return failure(reply,r,e);}});
 app.post(base+'/:kind/:id/:recordId',write,async(r,reply)=>{try{empty.parse(r.query);const p=source.extend({recordId:financeId}).parse(r.params),b=command.parse(r.body);return await service.transition(actor(r),p.kind,p.id,p.recordId,b.requestId,b.digest,b.action,b.reason);}catch(e){return failure(reply,r,e);}});
}
export async function mountPropertyGovernanceReviewIfEnabled(app:FastifyInstance){
 if(process.env.OPERATOROS_HOA_GOVERNANCE_REVIEW_ENABLED!=='1')return false;await verifyPropertyGovernanceReviewSchema(databasePool);registerPropertyGovernanceReviewRoutes(app);return true;
}
