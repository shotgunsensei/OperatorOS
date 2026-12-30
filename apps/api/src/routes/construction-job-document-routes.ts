import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {createAttachmentWithOutcome,detectAttachmentMimeType,postgresAttachmentStorage,getAttachmentServiceStatus} from '../lib/shared-attachments.js';
import {permitWarrantyPrivateProofObjectType,readPrivateProofAttachment} from '../lib/private-proof-attachment.js';
import {configuredPrivateProofPolicy,privateProofPolicyForTenant} from '../lib/industry/construction-private-proof-policy.js';
import {parsePrivateCorrectionFile,privateCorrectionFileBodyLimit,PrivateCorrectionFileInputError} from '../lib/industry/construction-private-correction-file.js';

// Job document custody is a separately enabled native, private supporting-evidence
// record. It never substitutes for an official filing, legal signature, accepted
// completion, coverage finding, PO issuance, or an existing correction proof.
const slug='permit-warranty',documentType='construction_job_document_v1';
const endpoint='/v1/modules/'+slug+'/projects/:projectId/job-documents';
const labels={
 'industry_v1:project':['Site intake / contact document','Owner-supplied job document'],
 'industry_v1:change_order_plan':['Written change proposal','Written change approval'],
 'industry_v1:permit':['Jurisdiction checklist document','Filed application receipt','Issued permit document'],
 'construction_submission_ready_v1':['Frozen packet supporting document'],
 'construction_submission_receipt_v1':['Actual submission receipt document'],
 'industry_v1:inspection':['Pre-inspection checklist evidence','Observed site photo','Inspection report document'],
 'construction_field_punch_v1':['Before-work photo','After-work photo','Repair reference document'],
 'construction_subcontractor_work_order_v1':['Work direction supporting file','Completed scope proof'],
 'industry_v1:closeout':['Certificate','Manual','Turnover sign-off document'],
 'construction_equipment_warranty_edition_v1':['Manufacturer warranty terms','Installation evidence'],
 'industry_v1:warranty':['Reported defect photo','Written warranty provision'],
 'construction_warranty_service_v1':['Repair photo','Repair completion document','Received customer response'],
 'construction_trade_bid_review_v1':['Received bid document'],
 'construction_trade_commitment_v1':['Written trade commitment','Received supplier document'],
 'construction_actual_cost_v1':['Actual cost document'],
} as const;
type SourceKind=keyof typeof labels;
const allowedKinds=Object.keys(labels) as SourceKind[];
const kinds=z.enum(allowedKinds as [SourceKind,...SourceKind[]]);
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),version=z.number().int().positive().max(2_147_483_647),digest=z.string().regex(/^[a-f0-9]{64}$/);
const projectPath=z.object({projectId:uuid}).strict(),itemPath=projectPath.extend({documentId:uuid}),empty=z.object({}).strict();
const uploadInput=z.object({targetId:uuid,targetType:kinds,targetVersion:version,purpose:z.string().trim().min(1).max(90),requestId:uuid,
 mimeType:z.enum(['application/pdf','image/png','image/jpeg']),sha256:digest,contentBase64:z.string(),confirmedActualDocument:z.literal(true)}).strict();
const reviewInput=z.object({requestId:uuid,expectedVersion:version,attachmentVersion:version,decision:z.enum(['reviewed','rejected']),note:z.string().trim().min(4).max(400),confirmedInternalReview:z.literal(true)}).strict();
const exactRead=z.object({version:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(version),attachmentVersion:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(version),sha256:digest}).strict();
const stored=z.object({projectId:uuid,targetId:uuid,targetType:kinds,targetVersion:version,targetDigest:digest,purpose:z.string(),creatorId:uuid,creatorMembershipId:uuid,requestId:uuid,
 attachmentId:uuid,attachmentSha256:digest,mimeType:z.enum(['application/pdf','image/png','image/jpeg']),sizeBytes:z.number().int().min(1).max(2*1024*1024),objectId:z.string(),
 binding:digest,reviewRequestId:uuid.optional(),reviewerId:uuid.optional(),reviewNote:z.string().optional(),reviewAttachmentVersion:version.optional(),reviewDecision:z.enum(['reviewed','rejected']).optional()}).strict();
type Facts=z.infer<typeof stored>;type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean;membershipId?:string};
type Attachment={id:string;created_by_user_id:string;version:number;sha256:string;detected_mime_type:string;scan_status:string;size_bytes:number|string;retained:boolean};
class Refusal extends Error{constructor(readonly status:400|404|409,message:string){super(message);}}
const missing=()=>new Refusal(404,'Exact private job document or assignment unavailable.');
const stale=()=>new Refusal(409,'The native job source, private document or authorization changed. Review the current record.');
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const retention=(tenantId:string)=>process.env.PERMIT_PRIVATE_JOB_DOCUMENTS_ENABLED==='1'?privateProofPolicyForTenant(configuredPrivateProofPolicy(process.env,getAttachmentServiceStatus()),tenantId):null;
const key=(id:string,rev:number,creator:string)=>'jobdoc:'+id+':'+rev+':'+creator;
const nativeDigest=(row:Row)=>sha([row.id,row.itemType,row.version,row.status,row.title,row.data]);
async function verifyActor(tx:Tx,s:Scope){
 const member=await tx.execute<{role:string;id:string}>(sql`SELECT roster.role,roster.id FROM tenant_users roster JOIN users u ON u.id=roster.user_id
 WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member')
 AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});
 if(member.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!['manager','user'].includes(String(access.accessLevel)))throw missing();
 s.membershipId=uuid.parse(member.rows[0].id);
 if(s.manager&&access.accessLevel!=='manager'&&!(access.accessLevel==='user'&&['owner','admin'].includes(member.rows[0].role)))throw missing();
}
async function exactProject(tx:Tx,s:Scope){
 const [job]=await tx.select().from(items).where(and(scope(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
 if(!job||!['active','on_hold'].includes(job.status))throw missing();return job;
}
async function belongs(tx:Tx,s:Scope,row:Row){
 if(row.itemType==='industry_v1:project')return row.id===s.projectId;
 if(row.itemType==='industry_v1:inspection'){
  const [permit]=await tx.select({id:items.id}).from(items).where(and(scope(s),eq(items.itemType,'industry_v1:permit'),eq(items.id,String(row.data.permitId)),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  return !!permit;
 }
 return row.data.projectId===s.projectId;
}
async function assigned(tx:Tx,s:Scope,row:Row){
 if(row.data.assigneeId!==s.actorId)return false;
 if(row.itemType==='construction_field_punch_v1')return ['open','ready','rework'].includes(row.status);
 if(row.itemType==='construction_warranty_service_v1'){
  if(!['assigned','arrived','proof_submitted'].includes(row.status))return false;
  const [claim]=await tx.select({id:items.id}).from(items).where(and(scope(s),eq(items.itemType,'industry_v1:warranty'),eq(items.id,String(row.data.claimId)),sql`${items.data}->>'projectId'=${s.projectId}`,inArray(items.status,['reported','scheduled']))).limit(1);
  return !!claim;
 }
 if(row.itemType==='construction_subcontractor_work_order_v1'){
  if(!['issued','acknowledged','clarification_requested'].includes(row.status))return false;
  const dispatch=await tx.execute<{id:string}>(sql`SELECT d.id FROM module_workflow_items d
  JOIN module_workflow_items m ON m.id::text=d.data->>'milestoneId' AND m.tenant_id=d.tenant_id AND m.module_slug=d.module_slug
  AND m.item_type='industry_v1:crew_milestone' AND m.deleted_at IS NULL AND m.status IN ('scheduled','in_progress','blocked') AND m.data->>'projectId'=${s.projectId}
  WHERE d.tenant_id=${s.tenantId} AND d.module_slug=${slug} AND d.deleted_at IS NULL AND d.item_type='construction_crew_dispatch_v1'
  AND d.id::text=${String(row.data.dispatchId)} AND d.data->>'assigneeId'=${s.actorId} AND d.data->>'projectId'=${s.projectId}
  AND d.status IN ('scheduled','acknowledged') AND d.data->>'endsAt'>=${new Date().toISOString()} LIMIT 1`);
  return dispatch.rows.length===1;
 }
 return false;
}
async function target(tx:Tx,s:Scope,id:string,kind:SourceKind,rev:number){
 const [row]=await tx.select().from(items).where(and(scope(s),eq(items.id,id),eq(items.itemType,kind))).limit(1);
 if(!row||row.version!==rev||!await belongs(tx,s,row)||(!s.manager&&!await assigned(tx,s,row)))throw missing();
 return row;
}
async function moduleId(tx:Tx){const {rows}=await tx.execute<{id:string}>(sql`SELECT id FROM modules WHERE slug=${slug} LIMIT 1`);if(rows.length!==1)throw missing();return rows[0].id;}
function immutable(f:Facts){return [f.projectId,f.targetId,f.targetType,f.targetVersion,f.targetDigest,f.purpose,f.creatorId,f.creatorMembershipId,f.requestId,f.attachmentId,f.attachmentSha256,f.mimeType,f.sizeBytes,f.objectId];}
function facts(row:Row,s:Scope){
 const p=stored.safeParse(row.data);if(!p.success)throw stale();const f=p.data;
 if(f.projectId!==s.projectId||f.creatorId!==row.createdByUserId||f.objectId!==key(f.targetId,f.targetVersion,f.creatorId)||f.binding!==sha(immutable(f))||
 !labels[f.targetType].includes(f.purpose as never)||
 (row.status==='staged'?(row.version!==1||!!f.reviewerId||!!f.reviewRequestId||!!f.reviewDecision||!!f.reviewNote||!!f.reviewAttachmentVersion):
  (!['reviewed','rejected'].includes(row.status)||row.version!==2||!f.reviewerId||f.reviewerId===f.creatorId||!f.reviewRequestId||!f.reviewNote||!f.reviewAttachmentVersion||f.reviewDecision!==row.status)))throw stale();
 return f;
}
async function attachment(tx:Tx,s:Scope,m:string,f:Facts){
 const {rows}=await tx.execute<Attachment>(sql`SELECT id,created_by_user_id,version,sha256,detected_mime_type,scan_status,size_bytes,
 (deleted_at IS NULL AND blob_purged_at IS NULL AND retention_until>statement_timestamp()) AS retained FROM shared_attachments
 WHERE tenant_id=${s.tenantId} AND module_id=${m} AND object_type=${permitWarrantyPrivateProofObjectType} AND object_id=${f.objectId}
 AND id=${f.attachmentId} AND sha256=${f.attachmentSha256} LIMIT 1 FOR SHARE`);
 const a=rows[0];if(!a||a.created_by_user_id!==f.creatorId||a.detected_mime_type!==f.mimeType||Number(a.size_bytes)!==f.sizeBytes)throw stale();return a;
}
function receipt(row:Row,f:Facts,a:Attachment,current:boolean,s:Scope){
 return {id:row.id,targetId:f.targetId,targetType:f.targetType,targetVersion:f.targetVersion,purpose:f.purpose,version:row.version,status:row.status,current,
  sha256:f.attachmentSha256,mimeType:f.mimeType,sizeBytes:f.sizeBytes,attachmentVersion:a.version,scanStatus:a.retained?a.scan_status:'unavailable',
  submittedAt:row.createdAt.toISOString(),requestId:f.creatorId===s.actorId?f.requestId:null,
  reviewRequestId:f.reviewerId===s.actorId?f.reviewRequestId??null:null,reviewNote:s.manager?f.reviewNote??null:null,
  canReview:s.manager&&current&&row.status==='staged'&&f.creatorId!==s.actorId,canDownload:current&&a.retained&&a.scan_status==='clean'&&row.status!=='rejected'};
}
async function currentTarget(tx:Tx,s:Scope,f:Facts){
 try{return nativeDigest(await target(tx,s,f.targetId,f.targetType,f.targetVersion))===f.targetDigest;}catch(e){if(e instanceof Refusal)return false;throw e;}
}
async function readDocument(tx:Tx,s:Scope,id:string){const [row]=await tx.select().from(items).where(and(scope(s),eq(items.itemType,documentType),eq(items.id,id),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);if(!row)throw missing();const f=facts(row,s);if(!s.manager&&(f.creatorId!==s.actorId||f.creatorMembershipId!==s.membershipId))throw missing();return {row,f};}
async function list(tx:Tx,s:Scope,m:string){
 const result=await tx.select().from(items).where(and(scope(s),inArray(items.itemType,allowedKinds),sql`(${items.id}=${s.projectId} OR ${items.data}->>'projectId'=${s.projectId} OR (${items.itemType}='industry_v1:inspection' AND EXISTS (SELECT 1 FROM module_workflow_items p WHERE p.id::text=${items.data}->>'permitId' AND p.tenant_id=${s.tenantId} AND p.module_slug=${slug} AND p.item_type='industry_v1:permit' AND p.deleted_at IS NULL AND p.data->>'projectId'=${s.projectId})))`,
 s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`)).orderBy(items.itemType,items.title,items.id).limit(201);
 if(result.length>200)throw new Refusal(409,'This job exceeds the document-source register limit.');
 const targets=[];for(const row of result){if(!await belongs(tx,s,row)||(!s.manager&&!await assigned(tx,s,row)))continue;const k=row.itemType as SourceKind;targets.push({id:row.id,title:row.title,type:k,version:row.version,status:row.status,purposes:labels[k]});}
 const rows=await tx.select().from(items).where(and(scope(s),eq(items.itemType,documentType),sql`${items.data}->>'projectId'=${s.projectId}`,s.manager?undefined:eq(items.createdByUserId,s.actorId))).orderBy(items.createdAt,items.id).limit(201);
 if(rows.length>200)throw stale();const documents=[];for(const row of rows){const f=facts(row,s),current=await currentTarget(tx,s,f);if(!s.manager&&(!current||f.creatorMembershipId!==s.membershipId))continue;documents.push(receipt(row,f,await attachment(tx,s,m,f),current,s));}
 return {enabled:true,projectId:s.projectId,targets,documents};
}
export function registerConstructionJobDocuments(app:FastifyInstance,isManager:(r:unknown)=>boolean){
 const auth=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...auth,requireTenantModuleWriteAccess];
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const fail=(reply:FastifyReply,e:unknown)=>{if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});if(e instanceof z.ZodError||e instanceof PrivateCorrectionFileInputError)return reply.code(400).send({error:'Check the exact document request.'});return reply.code(503).send({error:'Private document verification unavailable.'});};
 const audience=(r:FastifyRequest):Scope=>{const a=r as unknown as {user:{id:string};tenantContext:{tenantId:string;viaPlatformRole:boolean}};if(a.tenantContext.viaPlatformRole)throw missing();return {tenantId:a.tenantContext.tenantId,actorId:a.user.id,manager:isManager(r),projectId:projectPath.parse({projectId:(r.params as {projectId?:unknown}).projectId}).projectId};};
 const withScope=async<T>(s:Scope,fn:(tx:Tx,m:string,days:number)=>Promise<T>)=>db.transaction(async tx=>{const days=retention(s.tenantId);if(days===null)throw missing();await lock(tx,s);await verifyActor(tx,s);await exactProject(tx,s);return fn(tx,await moduleId(tx),days);});
 app.get(endpoint,{onRequest:noStore,preHandler:auth},async(r,reply)=>{try{empty.parse(r.query);const s=audience(r);if(retention(s.tenantId)===null)return {enabled:false,projectId:s.projectId};return await withScope(s,(tx,m)=>list(tx,s,m));}catch(e){return fail(reply,e);}});
 app.post(endpoint,{onRequest:noStore,preHandler:write,bodyLimit:privateCorrectionFileBodyLimit+2048},async(r,reply)=>{
  try{empty.parse(r.query);const s=audience(r),c=uploadInput.parse(r.body);if(!labels[c.targetType].includes(c.purpose as never))throw new Refusal(400,'Choose the correct native document purpose.');
   const bytes=parsePrivateCorrectionFile({expectedVersion:c.targetVersion,requestId:c.requestId,mimeType:c.mimeType,sha256:c.sha256,contentBase64:c.contentBase64});
   if(detectAttachmentMimeType(bytes.content,c.mimeType)!==c.mimeType)throw new Refusal(400,'Choose a matching PDF, JPEG or PNG.');
   const outcome=await withScope(s,async(tx,m,days)=>{
    const src=await target(tx,s,c.targetId,c.targetType,c.targetVersion),fingerprint=nativeDigest(src);
    const rowScope=and(scope(s),eq(items.itemType,documentType),sql`${items.data}->>'projectId'=${s.projectId}`);
    const prior=await tx.select().from(items).where(and(rowScope,sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
    if(prior.length){if(prior.length!==1)throw stale();const row=prior[0],f=facts(row,s);
     if(f.creatorId!==s.actorId||f.creatorMembershipId!==s.membershipId||f.targetId!==c.targetId||f.targetType!==c.targetType||f.targetVersion!==c.targetVersion||f.targetDigest!==fingerprint||f.purpose!==c.purpose||f.attachmentSha256!==c.sha256||f.mimeType!==c.mimeType||f.sizeBytes!==bytes.content.length)throw stale();
     const a=await attachment(tx,s,m,f),saved=await postgresAttachmentStorage.get({tenantId:s.tenantId,attachmentId:f.attachmentId},tx);if(!a.retained||!saved?.equals(bytes.content))throw stale();
     return {receipt:receipt(row,f,a,true,s),replayed:true};
    }
    const all=await tx.select().from(items).where(rowScope).limit(201);if(all.length>=200)throw new Refusal(409,'Job document capacity reached.');
    const same=all.filter(x=>x.data.targetId===src.id&&x.data.targetVersion===src.version);
    if(same.length>=8||same.some(x=>x.data.attachmentSha256===c.sha256&&x.data.creatorId===s.actorId))throw new Refusal(409,'This revision already has that file or has reached its file limit. Reopen the current register without uploading another copy.');
    const objectId=key(src.id,src.version,s.actorId);
    const made=await createAttachmentWithOutcome({tenantId:s.tenantId,moduleId:m,objectType:permitWarrantyPrivateProofObjectType,objectId,originalName:'job-evidence.'+(c.mimeType==='application/pdf'?'pdf':c.mimeType==='image/jpeg'?'jpg':'png'),declaredMimeType:c.mimeType,content:bytes.content,createdByUserId:s.actorId,idempotencyKey:c.requestId,retentionUntil:new Date(Date.now()+days*86400000)},tx);
    if(made.duplicate)throw stale();const aid=uuid.parse(made.attachment.id);
    const f0={projectId:s.projectId,targetId:src.id,targetType:c.targetType,targetVersion:src.version,targetDigest:fingerprint,purpose:c.purpose,creatorId:s.actorId,creatorMembershipId:uuid.parse(s.membershipId),requestId:c.requestId,attachmentId:aid,attachmentSha256:c.sha256,mimeType:c.mimeType,sizeBytes:bytes.content.length,objectId};
    const f:Facts={...f0,binding:sha(immutable({...f0,binding:''}))};
    const [row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:documentType,status:'staged',title:'Private job supporting document',createdByUserId:s.actorId,data:f}).returning();
    return {receipt:receipt(row,f,await attachment(tx,s,m,f),true,s),replayed:false};
   });return reply.code(outcome.replayed?200:201).send(outcome);
  }catch(e){return fail(reply,e);}
 });
 app.post(endpoint+'/:documentId/review',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
  try{empty.parse(r.query);const p=itemPath.parse(r.params),s=audience(r),c=reviewInput.parse(r.body);if(!s.manager)throw missing();
   return await withScope(s,async(tx,m)=>{const {row,f}=await readDocument(tx,s,p.documentId),a=await attachment(tx,s,m,f);
    if(f.creatorId===s.actorId||!await currentTarget(tx,s,f)||a.version!==c.attachmentVersion)throw stale();
    if(row.status!=='staged'){if(f.reviewerId!==s.actorId||f.reviewRequestId!==c.requestId||f.reviewDecision!==c.decision||f.reviewNote!==c.note||f.reviewAttachmentVersion!==c.attachmentVersion||row.version!==c.expectedVersion+1)throw stale();return {receipt:receipt(row,f,a,true,s),replayed:true};}
    if(row.version!==c.expectedVersion)throw stale();
    if(c.decision==='reviewed'&&!await readPrivateProofAttachment(tx,{tenantId:s.tenantId,moduleId:m,objectType:permitWarrantyPrivateProofObjectType,objectId:f.objectId,attachmentId:f.attachmentId,version:a.version,sha256:f.attachmentSha256}))throw new Refusal(409,'Only the exact scanned retained original can be internally reviewed.');
    const next={...f,reviewRequestId:c.requestId,reviewerId:s.actorId,reviewNote:c.note,reviewDecision:c.decision,reviewAttachmentVersion:a.version};
    const [saved]=await tx.update(items).set({data:next,status:c.decision,version:row.version+1,updatedAt:new Date()}).where(and(scope(s),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'staged'))).returning();if(!saved)throw stale();
    return {receipt:receipt(saved,next,a,true,s),replayed:false};
   });
  }catch(e){return fail(reply,e);}
 });
 app.get(endpoint+'/:documentId/download',{onRequest:noStore,preHandler:auth},async(r,reply)=>{
  try{const p=itemPath.parse(r.params),s=audience(r),q=exactRead.parse(r.query);
   const content=await withScope(s,async(tx,m)=>{const {row,f}=await readDocument(tx,s,p.documentId),a=await attachment(tx,s,m,f);
    if(row.version!==q.version||a.version!==q.attachmentVersion||f.attachmentSha256!==q.sha256||row.status==='rejected'||!await currentTarget(tx,s,f))throw missing();
    const found=await readPrivateProofAttachment(tx,{tenantId:s.tenantId,moduleId:m,objectType:permitWarrantyPrivateProofObjectType,objectId:f.objectId,attachmentId:f.attachmentId,version:a.version,sha256:f.attachmentSha256});if(!found)throw missing();return found;
   });return reply.type(content.mimeType).header('X-Content-Type-Options','nosniff').header('Content-Disposition','attachment; filename="job-evidence.'+(content.mimeType==='application/pdf'?'pdf':content.mimeType==='image/jpeg'?'jpg':'png')+'"').send(content.content);
  }catch(e){return fail(reply,e);}
 });
}

// Only the separately authorized homeowner grant route may call these helpers.
// Internal review alone never creates external access. No arbitrary attachment IDs.
const homeownerPurposes=['Certificate','Manual','Issued permit document'] as const;
export type HomeownerDocumentPin={id:string;version:number;attachmentVersion:number;sha256:string};
export async function currentHomeownerDocument(tx:Tx,s0:{tenantId:string;projectId:string;actorId:string},pin:HomeownerDocumentPin){
 const s={...s0,manager:true};if(retention(s.tenantId)===null)return null;
 try{
  const {row,f}=await readDocument(tx,s,pin.id),m=await moduleId(tx),a=await attachment(tx,s,m,f);
  if(row.status!=='reviewed'||row.version!==pin.version||f.attachmentSha256!==pin.sha256||a.version!==pin.attachmentVersion||
    !homeownerPurposes.includes(f.purpose as typeof homeownerPurposes[number])||!await currentTarget(tx,s,f))return null;
  const file=await readPrivateProofAttachment(tx,{tenantId:s.tenantId,moduleId:m,objectType:permitWarrantyPrivateProofObjectType,objectId:f.objectId,attachmentId:f.attachmentId,version:a.version,sha256:f.attachmentSha256});
  return file?{file,purpose:f.purpose,sizeBytes:f.sizeBytes,mimeType:f.mimeType}:null;
 }catch(e){if(e instanceof Refusal)return null;throw e;}
}
export async function homeownerDocumentCandidates(tx:Tx,s0:{tenantId:string;projectId:string;actorId:string}){
 const s={...s0,manager:true};if(retention(s.tenantId)===null)return [];
 const rows=await tx.select().from(items).where(and(scope(s),eq(items.itemType,documentType),eq(items.status,'reviewed'),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(201);
 if(rows.length>200)throw stale();
 const result=[];for(const row of rows){const f=facts(row,s);if(!homeownerPurposes.includes(f.purpose as typeof homeownerPurposes[number]))continue;
  const pin={id:row.id,version:row.version,attachmentVersion:f.reviewAttachmentVersion!,sha256:f.attachmentSha256};
  const current=await currentHomeownerDocument(tx,s,pin);if(current)result.push({...pin,purpose:current.purpose,mimeType:current.mimeType,sizeBytes:current.sizeBytes});}
 return result;
}
