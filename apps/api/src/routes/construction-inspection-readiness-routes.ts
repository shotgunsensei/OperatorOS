import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {createReadinessPreview,type ReadinessRow} from '../lib/industry/construction-inspection-readiness.js';

const slug='permit-warranty',receiptType='construction_inspection_readiness_receipt_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/inspections/:inspectionId/internal-readiness';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const params=z.object({projectId:uuid,inspectionId:uuid}).strict(),empty=z.object({}).strict();
const command=z.object({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),
  checks:z.object({failureScope:z.literal(true),proofMatches:z.literal(true),correctionAddressed:z.literal(true)}).strict(),
  note:z.string().trim().min(4).max(750)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;inspectionId:string};
type Row=typeof items.$inferSelect;
class Conflict extends Error{}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const reject=(r:FastifyReply,status:number,error:string)=>r.code(status).send({code:'PERMIT_READINESS_REJECTED',error});
const missing=(r:FastifyReply)=>reject(r,404,'Inspection readiness not found.');
function receipt(row:Row){
  const {requestId:_,inputSha256:__,...data}=row.data;
  if(data.reviewerId!==row.createdByUserId)throw new Conflict('The stored review could not be verified.');
  return {id:row.id,...data,sourceSha256:String(data.sourceSha256),reviewedAt:row.createdAt.toISOString()};
}
async function source(tx:Tx,s:Scope,reviewerId:string){
  const heads=await tx.execute<{inspectionVersion:number;permitId:string;permitVersion:number}>(sql`
    SELECT inspection.version AS "inspectionVersion",permit.id AS "permitId",permit.version AS "permitVersion"
    FROM module_workflow_items inspection JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
    JOIN module_workflow_items project ON project.id::text=permit.data->>'projectId'
    WHERE inspection.id=${s.inspectionId} AND inspection.tenant_id=${s.tenantId} AND inspection.module_slug=${slug}
      AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
      AND permit.tenant_id=inspection.tenant_id AND permit.module_slug=inspection.module_slug
      AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
      AND project.id=${s.projectId} AND project.tenant_id=inspection.tenant_id AND project.module_slug=inspection.module_slug
      AND project.item_type='industry_v1:project' AND project.deleted_at IS NULL`);
  const head=heads.rows[0];if(!head)return null;
  const records=await tx.execute<ReadinessRow>(sql`
    SELECT source.id,source.created_by_user_id AS creator,source.status,source.version,source.data,
      CASE WHEN source.item_type='construction_inspection_correction_v1' THEN 'correction' ELSE substring(source.item_type from 13) END AS kind,
      to_char(source.created_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
    FROM module_workflow_items source
    WHERE source.tenant_id=${s.tenantId} AND source.module_slug=${slug} AND source.deleted_at IS NULL AND
      ((source.item_type IN ('industry_v1:inspection_attempt','industry_v1:inspection_evidence') AND source.data->>'inspectionId'=${s.inspectionId})
      OR (source.item_type='construction_inspection_correction_v1' AND source.data->>'projectId'=${s.projectId}
          AND EXISTS (SELECT 1 FROM module_workflow_items failed WHERE failed.id::text=source.data->>'failureId'
            AND failed.tenant_id=source.tenant_id AND failed.module_slug=source.module_slug AND failed.deleted_at IS NULL
            AND failed.item_type='industry_v1:inspection_attempt' AND failed.data->>'inspectionId'=${s.inspectionId})))
    ORDER BY source.created_at DESC,source.id DESC LIMIT 401`);
  if(records.rows.length>400)throw new Conflict('This inspection exceeds the exact source review limit.');
  const candidate=createReadinessPreview({...s,...head},reviewerId,records.rows,true);
  if(!candidate.assignment)return candidate;
  const current=await tx.execute(sql`
    SELECT 1 FROM tenant_users roster JOIN users worker ON worker.id=roster.user_id
      WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${candidate.assignment.worker}
        AND roster.role<>'viewer' AND worker.status='active' AND worker.deleted_at IS NULL`);
  return current.rows.length?candidate:createReadinessPreview({...s,...head},reviewerId,records.rows,false);
}
export function registerConstructionReadinessRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  for(const method of ['GET','POST'] as const) app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
      const p=params.safeParse(r.params),b=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||!empty.safeParse(r.query).success||b?.success===false)return reject(reply,400,'Review all three checks against the exact current evidence.');
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'Only a Permit manager can sign internal readiness.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const scope={tenantId,...p.data};
      const same=and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,receiptType),isNull(items.deletedAt),
        sql`${items.data}->>'projectId'=${scope.projectId}`,sql`${items.data}->>'inspectionId'=${scope.inspectionId}`);
      try{
        const result=await db.transaction(async tx=>{
          // The same tenant lock serializes correction mutation, authority result recording, and exact receipt insertion.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
          const preview=await source(tx,scope,actorId);if(!preview)return null;
          const rows=await tx.select().from(items).where(same).orderBy(desc(items.createdAt),desc(items.id)).limit(101);
          if(rows.length>100)throw new Conflict('This inspection exceeds the readiness history limit.');
          const current=preview.sha256?rows.find(row=>row.data.sourceSha256===preview.sha256):undefined;
          if(!b)return {...preview,current:current?receipt(current):null,history:rows.map(receipt)};
          const input=b.data,inputSha256=hash(input);
          const replay=rows.find(row=>row.data.requestId===input.requestId);
          if(replay){
            if(replay.createdByUserId!==actorId||replay.data.inputSha256!==inputSha256)throw new Conflict('This review request was already recorded with different details.');
            return {receipt:receipt(replay),replayed:true};
          }
          if(preview.state!=='reviewable'||!preview.assignment||!preview.failure||!preview.proof||input.expectedSha256!==preview.sha256)
            throw new Conflict('Reload the inspection. The named correction, proof or actual recorded outcome changed, or another manager must review.');
          if(current)throw new Conflict('An independent manager already signed this exact source.');
          if(rows.length===100)throw new Conflict('This inspection reached its immutable history limit.');
          const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:receiptType,createdByUserId:actorId,
            title:'Internal reinspection readiness review',status:'recorded',data:{projectId:scope.projectId,inspectionId:scope.inspectionId,
              reviewerId:actorId,sourceSha256:preview.sha256,failureId:preview.failure.id,assignmentId:preview.assignment.id,
              assignmentVersion:preview.assignment.version,workerId:preview.assignment.worker,proofId:preview.proof.id,proofVersion:preview.proof.version,
              proofReference:preview.proof.reference,...input.checks,note:input.note,requestId:input.requestId,inputSha256}}).returning();
          await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:receiptType,entityId:row.id,
            action:'permit_internal_reinspection_readiness_reviewed',metadata:{projectId:scope.projectId,inspectionId:scope.inspectionId}});
          return {receipt:receipt(row),replayed:false};
        });
        if(!result)return missing(reply);
        return reply.code('replayed'in result&&!result.replayed?201:200).send(result);
      }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
    }});
}
