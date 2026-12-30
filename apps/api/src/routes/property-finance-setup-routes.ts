import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {financeId,financeSeal,financeFund} from '../lib/industry/property-finance-core.js';
import {financeSetupDraft,propertyFinanceSetup,verifyPropertyFinanceSetupSchema} from '../lib/industry/property-finance-setup.js';
const base='/v1/modules/'+slug+'/finance-setup',fund=z.object({fund:financeFund}).strict(),empty=z.object({}).strict();
const action=z.object({requestId:financeId,digest:financeSeal,action:z.enum(['approve','enable','disable','revoke','withdraw']),reason:z.string().trim().min(8).max(250),userId:financeId.optional(),confirmed:z.literal(true)}).strict().refine(x=>(x.action==='revoke')===!!x.userId);
function actor(r:FastifyRequest):PropertyActor{const a=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};return {tenantId:a.tenantContext.tenantId,userId:a.user.id,manager:!a.hoaPortalOnly&&!a.tenantContext.viaPlatformRole&&a.tenantContext.status==='active'&&['owner','admin'].includes(a.tenantContext.membershipRole??'')};}
function failure(reply:FastifyReply,r:FastifyRequest,e:unknown){
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Review exact finance chart, roles and policy source.'});
 if(e instanceof PropertyCaseError)return reply.code(e.code==='HOA_CASE_CONFLICT'?409:e.code==='HOA_MANAGER_REQUIRED'?403:404).send({error:'Finance setup unavailable or exact approval/role changed.'});
 r.log.error('HOA finance setup unavailable');return reply.code(503).send({error:'Setup result unconfirmed. Refresh original request before taking another action.'});
}
export function registerPropertyFinanceSetupRoutes(app:FastifyInstance,service=propertyFinanceSetup(databasePool)){
 const read={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:65536,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base,read,async(r,reply)=>{try{empty.parse(r.query);return await service.overview(actor(r));}catch(e){return failure(reply,r,e);}});
 app.post(base+'/:fund',write,async(r,reply)=>{try{empty.parse(r.query);return await service.prepare(actor(r),fund.parse(r.params).fund,financeSetupDraft.parse(r.body));}catch(e){return failure(reply,r,e);}});
 app.post(base+'/:fund/:id',write,async(r,reply)=>{try{empty.parse(r.query);const p=fund.extend({id:financeId}).parse(r.params),b=action.parse(r.body);return await service.transition(actor(r),p.fund,p.id,b.digest,b.requestId,b.action,b.reason,b.userId);}catch(e){return failure(reply,r,e);}});
}
export async function mountPropertyFinanceSetupIfEnabled(app:FastifyInstance){
 if(process.env.OPERATOROS_HOA_FINANCE_SETUP_ENABLED!=='1')return false;
 await verifyPropertyFinanceSetupSchema(databasePool);registerPropertyFinanceSetupRoutes(app);return true;
}
