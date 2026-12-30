import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {registerPreinspectionPlanRoutes} from './construction-preinspection-plan-routes.js';
import {createReadinessPreview,type ReadinessRow} from '../lib/industry/construction-inspection-readiness.js';

const slug='permit-warranty',receiptType='construction_inspection_readiness_receipt_v1';
const withdrawalType='construction_inspection_readiness_withdrawal_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/inspections/:inspectionId/internal-readiness';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const params=z.object({projectId:uuid,inspectionId:uuid}).strict(),empty=z.object({}).strict();
const command=z.object({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),
  checks:z.object({failureScope:z.literal(true),proofMatches:z.literal(true),correctionAddressed:z.literal(true)}).strict(),
  note:z.string().trim().min(4).max(750)}).strict();
const withdrawalCommand=z.object({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),
  reasonCode:z.enum(['site_conditions_changed','wrong_repair_reference','evidence_requires_recheck'])}).strict();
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
const exactRows=(s:Scope,type:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),
  isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'inspectionId'=${s.inspectionId}`);
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function reviewHistory(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(exactRows(s,receiptType)).orderBy(desc(items.createdAt),desc(items.id)).limit(101);
  const withdrawals=await tx.select().from(items).where(exactRows(s,withdrawalType)).orderBy(desc(items.createdAt),desc(items.id)).limit(101);
  if(rows.length>100||withdrawals.length>100)throw new Conflict('This inspection exceeds the readiness history limit.');
  const originalWithdrawals=new Map<string,Row>(),requests=new Set<string>();
  for(const row of withdrawals){
    const d=row.data;
    const original=rows.find(r=>r.id===d.originalReceiptId);
    if(!original||typeof d.requestId!=='string'||!row.createdByUserId||d.reviewerId!==row.createdByUserId||
      original.data.reviewerId!==original.createdByUserId||d.assignmentId!==original.data.assignmentId||
      d.proofId!==original.data.proofId||d.proofVersion!==original.data.proofVersion||d.sourceSha256!==original.data.sourceSha256||
      !withdrawalCommand.safeParse({requestId:d.requestId,expectedSha256:d.sourceSha256,reasonCode:d.reasonCode}).success||
      d.inputSha256!==hash([original.id,{requestId:d.requestId,expectedSha256:d.sourceSha256,reasonCode:d.reasonCode}])||
      originalWithdrawals.has(original.id)||requests.has(d.requestId))throw new Conflict('The stored readiness withdrawal could not be verified.');
    originalWithdrawals.set(original.id,row);requests.add(d.requestId);
  }
  return {rows,withdrawals,originalWithdrawals};
}
const withdrawal=(row:Row)=>({id:row.id,originalReceiptId:row.data.originalReceiptId,reasonCode:row.data.reasonCode,
  withdrawnAt:row.createdAt.toISOString()});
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
  registerPreinspectionPlanRoutes(app,manager);
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  for(const method of ['GET','POST'] as const) app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
      const p=params.safeParse(r.params),b=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||!empty.safeParse(r.query).success||b?.success===false)return reject(reply,400,'Review all three checks against the exact current evidence.');
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'Only a Permit manager can sign internal readiness.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const scope={tenantId,...p.data};
      try{
        const result=await db.transaction(async tx=>{
          // The same tenant lock serializes correction mutation, authority results, and exact review or withdrawal.
          await lock(tx,scope);
          const preview=await source(tx,scope,actorId);if(!preview)return null;
          const {rows,withdrawals,originalWithdrawals}=await reviewHistory(tx,scope);
          const current=preview.sha256?rows.find(row=>row.data.sourceSha256===preview.sha256):undefined;
          const withheld=preview.state==='reviewable'&&preview.assignment&&preview.proof
            ?withdrawals.find(row=>row.data.assignmentId===preview.assignment?.id&&row.data.proofId===preview.proof?.id):undefined;
          if(!b)return {...preview,current:current&&!withheld?receipt(current):null,
            ...(withheld?{withdrawal:withdrawal(withheld)}:{}),
            history:rows.map(row=>{
              const withdrawn=withdrawals.find(entry=>entry.data.originalReceiptId===row.id);
              return {...receipt(row),...(withdrawn?{withdrawal:withdrawal(withdrawn)}:{})};
            })};
          const input=b.data,inputSha256=hash(input);
          const replay=rows.find(row=>row.data.requestId===input.requestId);
          if(replay){
            if(replay.createdByUserId!==actorId||replay.data.inputSha256!==inputSha256)throw new Conflict('This review request was already recorded with different details.');
            return {receipt:receipt(replay),replayed:true};
          }
          if(preview.state!=='reviewable'||!preview.assignment||!preview.failure||!preview.proof||input.expectedSha256!==preview.sha256)
            throw new Conflict('Reload the inspection. The named correction, proof or actual recorded outcome changed, or another manager must review.');
          if(withheld)throw new Conflict('That repair reference was withdrawn. Return the submitted reference and review new evidence.');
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
  app.post(url+'/:reviewId/withdraw',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    if(!manager(r))return reject(reply,403,'Only a Permit manager can withdraw internal readiness.');
    const p=params.extend({reviewId:uuid}).safeParse(r.params),b=withdrawalCommand.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Choose the exact signed review and reason.');
    const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    const {reviewId,...location}=p.data,scope={tenantId,...location},input=b.data,inputSha256=hash([reviewId,input]);
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,scope);
        const preview=await source(tx,scope,actorId);if(!preview)return null;
        const {rows,withdrawals,originalWithdrawals}=await reviewHistory(tx,scope);
        const selected=rows.find(row=>row.id===reviewId);if(!selected)return null;
        const prior=withdrawals.find(row=>row.data.requestId===input.requestId);
        if(prior){
          if(prior.createdByUserId!==actorId||prior.data.inputSha256!==inputSha256)
            throw new Conflict('This withdrawal request was already recorded with different details.');
          return {withdrawal:withdrawal(prior),replayed:true};
        }
        const signed=receipt(selected),assignment=preview.assignment,proof=preview.proof;
        if(!assignment||!proof||assignment.worker===actorId||preview.state!=='reviewable'||preview.sha256!==signed.sourceSha256||
          signed.sourceSha256!==input.expectedSha256||selected.data.assignmentId!==assignment.id||
          selected.data.assignmentVersion!==assignment.version||selected.data.proofId!==proof.id||selected.data.proofVersion!==proof.version||
          originalWithdrawals.has(selected.id)||withdrawals.length>=100)
          throw new Conflict('Reload and check the exact current signed readiness before withdrawing it.');
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:withdrawalType,createdByUserId:actorId,
          title:'Internal reinspection readiness withdrawn',status:'recorded',data:{...location,originalReceiptId:reviewId,
            sourceSha256:signed.sourceSha256,assignmentId:assignment.id,proofId:proof.id,proofVersion:proof.version,
            reviewerId:actorId,requestId:input.requestId,reasonCode:input.reasonCode,inputSha256}}).returning();
        await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:withdrawalType,entityId:row.id,
          action:'permit_internal_reinspection_readiness_withdrawn',metadata:location});
        return {withdrawal:withdrawal(row),replayed:false};
      });
      return result?reply.code(result.replayed?200:201).send(result):missing(reply);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
}
