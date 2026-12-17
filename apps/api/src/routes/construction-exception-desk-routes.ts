import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess} from '../lib/tenant-auth.js';
import {listPermitExceptions,permitExceptionUrgency,recheckPermitFollowup} from '../lib/industry/construction-exception-desk.js';

const slug='permit-warranty';
const day=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value=>{
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
});
const query=z.object({asOf:day,kind:z.enum(['correction','warranty','crew','permit']).optional(),
  urgency:z.enum(['overdue','due_today','due_soon']).optional(),
  afterDate:day.optional(),afterRank:z.enum(['1','2','3','4']).transform(Number).optional(),
  afterId:z.string().uuid().transform(s=>s.toLowerCase()).optional(),
 }).strict().refine(value=>[value.afterDate,value.afterRank,value.afterId].filter(v=>v!==undefined).length%3===0&&
  (!value.afterDate||!value.urgency||permitExceptionUrgency(value.afterDate,value.asOf)===value.urgency));
const denied=(reply:FastifyReply)=>reply.code(400).send({code:'PERMIT_EXCEPTION_FILTER_INVALID',error:'Check the exception desk filters.'});
const noStore=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};

export function registerConstructionExceptionRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  app.get('/v1/modules/'+slug+'/exception-desk',{onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},
    async(request,reply)=>{
      const q=query.safeParse(request.query);
      if(!q.success)return denied(reply);
      const r=request as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const {asOf,kind,urgency,afterDate,afterRank,afterId}=q.data;
      const after=afterDate&&afterRank&&afterId?{due:afterDate,rank:afterRank,id:afterId}:undefined;
      return reply.send(await listPermitExceptions({tenantId:r.tenantContext.tenantId,actorId:r.user.id,manager:manager(request)},{asOf,kind,urgency,after}));
    });
  app.get('/v1/modules/'+slug+'/exception-desk/permit/:jobId/:permitId',
    {onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
      const missing=()=>reply.code(404).send({error:'Permit follow-up not found.'});
      if(!manager(request))return missing();
      const id=z.string().uuid().transform(s=>s.toLowerCase());
      const path=z.object({jobId:id,permitId:id}).strict().safeParse(request.params);
      const parsed=z.object({asOf:day,due:day,version:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().max(2147483647))})
        .strict().safeParse(request.query);
      if(!path.success||!parsed.success)return denied(reply);
      const r=request as unknown as {tenantContext:{tenantId:string}};
      const detail=await recheckPermitFollowup(r.tenantContext.tenantId,path.data.jobId,path.data.permitId,parsed.data);
      if(detail.state==='missing')return missing();
      if(detail.state==='changed')return reply.code(409).send({error:'The permit follow-up changed. Refresh the exception desk.'});
      return detail.focus;
  });
}
