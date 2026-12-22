import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug} from '../lib/industry/property-case-fence.js';
import {savePropertyJournalProposal,previewPropertyJournalProposal,recordPropertyJournalReview,readPropertyJournalReview} from '../lib/industry/property-journal-review-pilot.js';
import {requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';

const entry='/v1/modules/hoa-property-management/industry-operations/journal-review';
const path=entry+'/:proposalId';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const version=z.number().int().positive().max(2_147_483_647);
const selection={packetId:uuid,revision:version,requestId:uuid,confirmed:z.literal(true)};
const prepare=z.object({...selection,fundId:z.enum(['operating','reserve']),periodId:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  chartVersion:version,lines:z.array(z.object({accountId:z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    side:z.enum(['debit','credit']),cents:z.number().int().positive().max(999_999_999)}).strict()).min(2).max(8)}).strict();
const confirm=z.object(selection).strict();
const params=z.object({proposalId:uuid}).strict();
type Request=FastifyRequest & {tenantContext?:TenantContext; tenantModuleAccessLevel?:string;
  authSession?:{sessionType:string;tenantId?:string;moduleId?:string}; user?:{id:string;status:string;deletedAt?:Date|null}};
type Pilot={tenantId:string;preparerId:string;reviewerId:string;pool:Pool};
const unavailable=(reply:FastifyReply)=>reply.code(404).send({error:'Journal proposal is unavailable.'});
const unconfirmed=(reply:FastifyReply)=>reply.code(503).send({error:'Journal review result could not be confirmed. Retry the same request.'});

// Inert unless separately registered by the exact disposable pilot host.
export function registerPropertyJournalReviewPilotRoutes(app:FastifyInstance,pilot?:Pilot){
  if(!pilot)return;
  const {tenantId,preparerId,reviewerId}=z.object({tenantId:uuid,preparerId:uuid,reviewerId:uuid})
    .refine(ids=>ids.preparerId!==ids.reviewerId).parse(pilot);
  const actor=(req:FastifyRequest,role:'prepare'|'review'|'either')=>{
    const {tenantContext:ctx,authSession:session,tenantModuleAccessLevel:level,user}=req as Request;
    if(!ctx||ctx.tenantId!==tenantId||ctx.status!=='active'||ctx.viaPlatformRole||!ctx.membershipRole||
      ctx.membershipRole==='viewer'||!level||level==='viewer'||level==='none'||!user||user.status!=='active'||user.deletedAt||
      session?.sessionType!=='module'||session.tenantId!==tenantId||session.moduleId!==propertyModuleSlug) return null;
    if(!((role!=='review'&&user.id===preparerId)||(role!=='prepare'&&user.id===reviewerId)))return null;
    return {tenantId,actorId:user.id};
  };
  const options={bodyLimit:4096,onRequest:async (_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  const access=requireTenantModuleAccess(propertyModuleSlug);
  const get={...options,preHandler:[access]},post={...options,preHandler:[access,requireTenantModuleWriteAccess]};
  app.post(entry,post,async(req,reply)=>{
    const who=actor(req,'prepare');
    if(!who)return unavailable(reply);
    const body=prepare.safeParse(req.body);
    if(!body.success)return reply.code(400).send({error:'Confirm the exact fund, period, chart and anonymous lines.'});
    try{
      const proposal=await savePropertyJournalProposal(pilot.pool,who,body.data);
      return proposal ? {proposal:{...proposal,requestId:body.data.requestId}} : unavailable(reply);
    }catch{return unconfirmed(reply);}
  });
  app.get(path,get,async(req,reply)=>{
    const who=actor(req,'either'),key=params.safeParse(req.params);
    if(!who||!key.success)return unavailable(reply);
    try{
      const receipt=await readPropertyJournalReview(pilot.pool,who,key.data.proposalId);
      if(receipt)return {receipt};
      const preview=who.actorId===reviewerId&&await previewPropertyJournalProposal(pilot.pool,who,key.data.proposalId);
      return preview?{preview}:unavailable(reply);
    }catch{return unconfirmed(reply);}
  });
  app.post(path+'/review',post,async(req,reply)=>{
    const who=actor(req,'review'),key=params.safeParse(req.params);
    if(!who||!key.success)return unavailable(reply);
    const command=confirm.safeParse(req.body);
    if(!command.success)return reply.code(400).send({error:'Confirm the exact proposal and source revision.'});
    try{
      const receipt=await recordPropertyJournalReview(pilot.pool,who,{...key.data,...command.data});
      return receipt?{receipt}:unavailable(reply);
    }catch{return unconfirmed(reply);}
  });
}
