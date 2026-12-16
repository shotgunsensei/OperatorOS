import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',deadlineType='construction_jurisdiction_deadline_v1',reviewType='construction_jurisdiction_deadline_review_v1';
const base='/v1/modules/'+slug,project='/projects/:projectId/jurisdiction-deadlines';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const empty=z.object({}).strict(),params=z.object({projectId:uuid}).strict();
const reviewParams=params.extend({deadlineId:uuid});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
});
const edit=z.object({requestId:uuid,sourceId:uuid,sourceVersion:version,permitVersion:version,previousId:uuid.nullable(),
  deadline:day,reference:z.string().trim().min(2).max(200),
  purpose:z.enum(['permit_response','permit_expiration','inspection_response','inspection_follow_up'])}).strict();
const command=z.object({requestId:uuid,sourceVersion:version,permitVersion:version,previousReviewId:uuid.nullable(),
  deadlineSha256:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['acknowledged','escalated']),note:z.string().trim().min(4).max(750)}).strict();
type Row=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Source={sourceId:string;sourceVersion:number;sourceTitle:string;sourceKind:'permit'|'inspection';permitId:string;permitVersion:number;jobId:string;jobTitle:string};
const limit=1000;
class Conflict extends Error{}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fields=['projectId','sourceId','sourceVersion','sourceKind','permitId','permitVersion','purpose','deadline','reference','previousId'] as const;
const deadlineHash=(d:Row['data'])=>hash(Object.fromEntries(fields.map(key=>[key,d[key]])));
const same=(tenantId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const noStore=async (_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
const reject=(res:FastifyReply,status:number,error:string)=>res.code(status).send({code:'PERMIT_JURISDICTION_DEADLINE_REJECTED',error});
const missing=(res:FastifyReply)=>reject(res,404,'Jurisdiction deadline or associated job record not found.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
function expose(r:Row){
  if(r.itemType===deadlineType&&(deadlineHash(r.data)!==r.data.sha256||r.data.recorderId!==r.createdByUserId))
    throw new Conflict('A jurisdiction deadline could not be verified.');
  if(r.itemType===reviewType&&r.data.reviewerId!==r.createdByUserId)throw new Conflict('A jurisdiction review could not be verified.');
  const {requestId:_,inputSha256:__,...data}=r.data;
  return {id:r.id,recordedAt:r.createdAt.toISOString(),data};
}
function sameSource(data:Row['data'],s:Source){
  return data.sourceId===s.sourceId&&data.sourceKind===s.sourceKind&&data.sourceVersion===s.sourceVersion&&
    data.permitId===s.permitId&&data.permitVersion===s.permitVersion&&data.projectId===s.jobId;
}
async function sources(tx:Tx,tenantId:string,sourceIds:string[],projectId?:string){
  if(!sourceIds.length)return [];
  const ids=sql.join(sourceIds.map(id=>sql`${id}::varchar(36)`),sql`,`);
  const result=await tx.execute<Source>(sql`
    SELECT source.id AS "sourceId",source.version AS "sourceVersion",source.title AS "sourceTitle",
      substring(source.item_type from 13) AS "sourceKind", permit.id AS "permitId",permit.version AS "permitVersion",
      job.id AS "jobId",job.title AS "jobTitle"
    FROM module_workflow_items source
    JOIN module_workflow_items permit ON permit.id::text=CASE WHEN source.item_type='industry_v1:permit' THEN source.id::text ELSE source.data->>'permitId' END
    JOIN module_workflow_items job ON job.id::text=permit.data->>'projectId'
    WHERE source.id IN (${ids}) AND source.tenant_id=${tenantId} AND source.module_slug=${slug}
      AND source.item_type IN ('industry_v1:permit','industry_v1:inspection') AND source.deleted_at IS NULL
      AND permit.tenant_id=source.tenant_id AND permit.module_slug=source.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
      AND job.tenant_id=source.tenant_id AND job.module_slug=source.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
      ${projectId?sql`AND job.id=${projectId}`:sql``}`);
  return result.rows;
}
async function entries(tx:Tx,tenantId:string,projectId?:string){
  const all=await tx.select().from(items).where(and(same(tenantId),inArray(items.itemType,[deadlineType,reviewType]),
    projectId?sql`${items.data}->>'projectId'=${projectId}`:undefined)).orderBy(desc(items.createdAt),desc(items.id)).limit(limit+1);
  if(all.length>limit)throw new Conflict('Jurisdiction history exceeds the supported exact queue limit.');
  return all;
}
function audit(tx:Tx,tenantId:string,actorId:string,row:Row,action:string){
  return tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:row.itemType,entityId:row.id,
    action,metadata:{projectId:row.data.projectId,sourceId:row.data.sourceId}});
}
function replay(rows:Row[],requestId:string,inputSha256:string,actorId:string){
  const previous=rows.find(row=>row.data.requestId===requestId);
  if(previous&&(previous.data.inputSha256!==inputSha256||previous.createdByUserId!==actorId))
    throw new Conflict('This request already recorded different details.');
  return previous;
}
export function registerConstructionJurisdictionDeadlines(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const actor=(r:FastifyRequest)=>{const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:a.tenantContext.tenantId,actorId:a.user.id};};
  app.get(base+'/jurisdiction-deadlines',{onRequest:noStore,preHandler:read},async(r,res)=>{
    if(!empty.safeParse(r.query).success)return reject(res,400,'Check the jurisdiction queue request.');
    if(!manager(r))return missing(res);
    const {tenantId}=actor(r);
    try{
      const rows=await db.transaction(async tx=>{
        const all=await entries(tx,tenantId);
        const grouped=new Map<string,Row[]>(),reviews=new Map<string,Row[]>();
        for(const row of all){
          if(row.itemType===deadlineType){
            const key=String(row.data.sourceId)+':'+String(row.data.purpose);grouped.set(key,[...(grouped.get(key)??[]),row]);
          }else{
            const key=String(row.data.deadlineId);reviews.set(key,[...(reviews.get(key)??[]),row]);
          }
        }
        const ids=[...new Set([...grouped.values()].map(editions=>String(editions[0].data.sourceId)))];
        const index=new Map((await sources(tx,tenantId,ids)).map(source=>[source.sourceId,source]));
        return [...grouped.values()].flatMap(editions=>{
          const first=editions[0],source=index.get(String(first.data.sourceId));
          if(!source||source.jobId!==first.data.projectId)return [];
          const current=sameSource(first.data,source),latestReview=reviews.get(first.id)?.[0];
          const stage=!current?'source_changed':latestReview?.data.decision??'unreviewed';
          return [{source,stage,edition:expose(first),latestReview:current&&latestReview?expose(latestReview):null,
            history:editions.map(edition=>({edition:expose(edition),reviews:(reviews.get(edition.id)??[]).map(expose)}))}];
        }).sort((a,b)=>String(a.edition.data.deadline).localeCompare(String(b.edition.data.deadline))||a.edition.id.localeCompare(b.edition.id));
      });
      return res.send({rows});
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
  app.post(base+project,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,res)=>{
    const path=params.safeParse(r.params),body=edit.safeParse(r.body);
    if(!path.success||!body.success||!empty.safeParse(r.query).success)return reject(res,400,'Enter the actual stated date and notice reference.');
    if(!manager(r))return reject(res,403,'Only a Permit manager can record jurisdiction deadlines.');
    const {tenantId,actorId}=actor(r),{projectId}=path.data,input=body.data;
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [source]=await sources(tx,tenantId,[input.sourceId],projectId);
        if(!source)return null;
        if(!input.purpose.startsWith(source.sourceKind+'_'))throw new Conflict('Choose a deadline purpose for this record type.');
        const all=await entries(tx,tenantId,projectId),inputSha256=hash({op:'record',projectId,input});
        const prior=replay(all,input.requestId,inputSha256,actorId);
        if(prior)return {deadline:expose(prior),replayed:true};
        if(input.sourceVersion!==source.sourceVersion||input.permitVersion!==source.permitVersion)
          throw new Conflict('Reload the permit or inspection and verify the stated date again.');
        const head=all.find(row=>row.itemType===deadlineType&&row.data.sourceId===source.sourceId&&row.data.purpose===input.purpose);
        if((head?.id??null)!==input.previousId)throw new Conflict('Reload the current deadline edition before recording a correction.');
        if(head&&sameSource(head.data,source)&&head.data.deadline===input.deadline&&head.data.reference===input.reference)
          throw new Conflict('The exact date and notice reference are already on file.');
        if(all.length>=limit)throw new Conflict('This job reached the jurisdiction history limit.');
        const data={...input,projectId,sourceKind:source.sourceKind,permitId:source.permitId,recorderId:actorId,inputSha256};
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:deadlineType,createdByUserId:actorId,
          title:'Recorded jurisdiction deadline',status:'recorded',data:{...data,sha256:deadlineHash(data)}}).returning();
        await audit(tx,tenantId,actorId,row,'permit_jurisdiction_deadline_recorded');
        return {deadline:expose(row),replayed:false};
      });
      if(!result)return missing(res);
      return res.code(result.replayed?200:201).send(result);
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
  app.post(base+project+'/:deadlineId/review',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,res)=>{
    const path=reviewParams.safeParse(r.params),body=command.safeParse(r.body);
    if(!path.success||!body.success||!empty.safeParse(r.query).success)return reject(res,400,'Review the exact current deadline and enter an internal note.');
    if(!manager(r))return reject(res,403,'Only a Permit manager can review jurisdiction deadlines.');
    const {tenantId,actorId}=actor(r),{projectId,deadlineId}=path.data,input=body.data;
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const all=await entries(tx,tenantId,projectId);
        const deadline=all.find(row=>row.itemType===deadlineType&&row.id===deadlineId);
        if(!deadline)return null;
        const [source]=await sources(tx,tenantId,[String(deadline.data.sourceId)],projectId);
        if(!source)return null;
        const inputSha256=hash({op:'review',projectId,deadlineId,input});
        const prior=replay(all,input.requestId,inputSha256,actorId);
        if(prior)return {review:expose(prior),replayed:true};
        const head=all.find(row=>row.itemType===deadlineType&&row.data.sourceId===source.sourceId&&row.data.purpose===deadline.data.purpose);
        if(!head||head.id!==deadlineId||!sameSource(deadline.data,source)||
          deadlineHash(deadline.data)!==input.deadlineSha256||deadline.data.sha256!==input.deadlineSha256||
          input.sourceVersion!==source.sourceVersion||input.permitVersion!==source.permitVersion)
          throw new Conflict('The recorded date or its permit or inspection changed. Verify the current edition.');
        const last=all.find(row=>row.itemType===reviewType&&row.data.deadlineId===deadlineId);
        if((last?.id??null)!==input.previousReviewId||
          (last&&!(last.data.decision==='acknowledged'&&input.decision==='escalated')))
          throw new Conflict('Reload the current review. Escalation is the only follow-up to an acknowledgment.');
        if(all.length>=limit)throw new Conflict('This job reached the jurisdiction history limit.');
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:reviewType,createdByUserId:actorId,
          title:'Internal jurisdiction deadline review',status:'recorded',
          data:{...input,projectId,sourceId:source.sourceId,deadlineId,reviewerId:actorId,inputSha256}}).returning();
        await audit(tx,tenantId,actorId,row,'permit_jurisdiction_deadline_'+input.decision);
        return {review:expose(row),replayed:false};
      });
      if(!result)return missing(res);
      return res.code(result.replayed?200:201).send(result);
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
}
