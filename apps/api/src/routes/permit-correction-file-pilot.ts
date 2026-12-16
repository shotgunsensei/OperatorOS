import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool, db } from '../db.js';
import { moduleWorkflowItems as items, tenantModules, tenants, tenantUserModuleAccess, tenantUsers, users } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { resolveTenantModuleAccess } from '../lib/tenant-entitlements.js';
import {
  createAttachmentWithOutcome, detectAttachmentMimeType, getAttachmentServiceStatus,
  getAttachmentStorageAdapter, PERMIT_CORRECTION_FILE_KIND,
} from '../lib/shared-attachments.js';

const slug='permit-warranty';
const type='permit_correction_file_pilot_v1';
const maxBytes=256*1024;
const uuid=z.string().uuid().transform(v=>v.toLowerCase());
const rev=z.number().int().min(1).max(2_147_483_647);
const b64Max=Math.ceil(maxBytes/3)*4;
const scopeParams=z.object({projectId:uuid,correctionId:uuid}).strict();
const downloadParams=scopeParams.extend({fileId:uuid}).strict();
const fileMime=z.enum(['image/png','image/jpeg','application/pdf']);
const upload=z.object({expectedVersion:rev,evidenceId:uuid,evidenceVersion:rev,requestId:uuid,mime:fileMime,contentBase64:z.string().min(4).max(b64Max)}).strict();
const readQuery=z.object({version:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(rev)}).strict();
const base='/v1/modules/permit-warranty/projects/:projectId/inspection-corrections/:correctionId/private-file-pilot';
type Ref=z.infer<typeof scopeParams>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string;manager:boolean;moduleId:string};
type Scope=Ref&Actor;
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const name=(mime:z.infer<typeof fileMime>)=>'inspection-proof.'+({'image/png':'png','image/jpeg':'jpg','application/pdf':'pdf'}[mime]);
class Rejected extends Error {
  constructor(readonly status:400|404|409|503,message:string){super(message);}
}
const missing=()=>new Rejected(404,'Correction file not found.');
const stale=()=>new Rejected(409,'Review the current correction and file safety status.');
const bad=()=>new Rejected(400,'Choose a bounded PNG, JPEG, or PDF file.');
const fail=(reply:FastifyReply,error:unknown)=>error instanceof Rejected
  ?reply.code(error.status).send({error:error.message}):reply.code(500).send({error:'Private correction file unavailable.'});

async function audience(r:FastifyRequest,fixtureTenant:string):Promise<Actor>{
  const a=r as unknown as {user:{id:string};tenantContext:{tenantId:string;membershipRole?:string;viaPlatformRole?:boolean}};
  const ctx=a.tenantContext;
  if(ctx.tenantId!==fixtureTenant||ctx.viaPlatformRole||!['owner','admin','member'].includes(ctx.membershipRole??''))throw missing();
  const match=await resolveTenantModuleAccess(a.user.id,ctx.tenantId,slug,{requireTenantGrants:true});
  if(!match.hasAccess||match.viaPlatformRole||!match.moduleId||!['user','manager'].includes(match.accessLevel))throw missing();
  return {tenantId:ctx.tenantId,userId:a.user.id,moduleId:match.moduleId,
    manager:match.accessLevel==='manager'};
}

async function correction(tx:Tx,s:Scope,version:number,forUpload:boolean){
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
  // Central session/entitlement checks above are necessary but not sufficient.
  // Pin a current explicit private pilot grant and real membership while the
  // correction and bytes are read. General tenant ownership is not a grant.
  const [membership]=await tx.select({role:tenantUsers.role,access:tenantUserModuleAccess.accessLevel}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId))
    .innerJoin(tenants,eq(tenants.id,tenantUsers.tenantId))
    .innerJoin(tenantModules,and(eq(tenantModules.tenantId,tenantUsers.tenantId),eq(tenantModules.moduleId,s.moduleId)))
    .innerJoin(tenantUserModuleAccess,and(eq(tenantUserModuleAccess.tenantId,tenantUsers.tenantId),
      eq(tenantUserModuleAccess.userId,tenantUsers.userId),eq(tenantUserModuleAccess.moduleId,s.moduleId)))
    .where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,s.userId),eq(users.status,'active'),isNull(users.deletedAt),
      eq(tenants.status,'active'),eq(tenantModules.status,'enabled'))).for('share').limit(1);
  if(!membership||!['owner','admin','member'].includes(membership.role)||!['user','manager'].includes(membership.access))throw missing();
  const currentManager=s.manager&&membership.access==='manager';
  const [project]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),
    eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'),isNull(items.deletedAt))).limit(1);
  const [found]=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),
    eq(items.id,s.correctionId),eq(items.itemType,'construction_inspection_correction_v1'),
    sql`${items.data}->>'projectId'=${s.projectId}`,isNull(items.deletedAt))).for('share').limit(1);
  if(!project||!found||(found.data.assigneeId!==s.userId&&(forUpload||!currentManager)))throw missing();
  if(found.version!==version||(forUpload&&found.status!=='assigned'))throw stale();
  return {found,currentManager};
}
async function pinEvidence(tx:Tx,s:Scope,row:typeof items.$inferSelect,evidenceId:string,evidenceVersion:number){
  const proof=await tx.execute<{inspectionId:string;permitId:string}>(sql`
    SELECT ins.id AS "inspectionId",permit.id AS "permitId"
    FROM module_workflow_items proof
    JOIN module_workflow_items fail ON fail.id=${String(row.data.failureId)}
      AND fail.tenant_id=proof.tenant_id AND fail.module_slug=proof.module_slug
      AND fail.item_type='industry_v1:inspection_attempt' AND fail.deleted_at IS NULL
      AND fail.data->>'outcome'='corrections_required' AND fail.data->>'inspectionId'=proof.data->>'inspectionId'
    JOIN module_workflow_items ins ON ins.id=proof.data->>'inspectionId'
      AND ins.tenant_id=proof.tenant_id AND ins.module_slug=proof.module_slug
      AND ins.item_type='industry_v1:inspection' AND ins.deleted_at IS NULL
    JOIN module_workflow_items permit ON permit.id=ins.data->>'permitId'
      AND permit.tenant_id=proof.tenant_id AND permit.module_slug=proof.module_slug
      AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL AND permit.data->>'projectId'=${s.projectId}
    WHERE proof.id=${evidenceId} AND proof.tenant_id=${s.tenantId} AND proof.module_slug=${slug}
      AND proof.item_type='industry_v1:inspection_evidence' AND proof.deleted_at IS NULL
      AND proof.version=${evidenceVersion} AND proof.created_by_user_id=${String(row.data.assigneeId)}
      AND proof.created_at>fail.created_at
      AND proof.data->>'category' IN ('photo_reference','report_reference','correction')
      AND length(trim(proof.data->>'reference'))>0 AND proof.data->>'observed'>=fail.data->>'occurred'
    FOR SHARE OF proof,fail,ins,permit
  `);
  if(proof.rows.length!==1)throw missing();
  if(row.data.lastReturnId!=null||row.data.returnedEvidenceId!=null){
    const returnId=uuid.safeParse(row.data.lastReturnId);
    const returnedProof=uuid.safeParse(row.data.returnedEvidenceId);
    if(!returnId.success||!returnedProof.success||evidenceId===returnedProof.data)throw stale();
    // Match native submission: compare persisted PostgreSQL timestamps, not a
    // wall-clock display value or client timestamp. The evidence row is locked above.
    const boundary=await tx.execute<{id:string}>(sql`
      SELECT returned.id FROM module_workflow_items returned
      JOIN module_workflow_items proof ON proof.id=${evidenceId} AND proof.tenant_id=returned.tenant_id
        AND proof.module_slug=returned.module_slug AND proof.created_at>returned.created_at
      WHERE returned.id=${returnId.data} AND returned.tenant_id=${s.tenantId} AND returned.module_slug=${slug}
        AND returned.item_type='construction_inspection_proof_return_v1' AND returned.deleted_at IS NULL
        AND returned.data->>'projectId'=${s.projectId} AND returned.data->>'correctionId'=${s.correctionId}
        AND returned.data->>'workerId'=${String(row.data.assigneeId)}
      FOR SHARE OF returned
    `);
    if(boundary.rows.length!==1)throw stale();
  }
  return proof.rows[0];
}

const scoped=(s:Scope,version:number)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),
  isNull(items.deletedAt),sql`${items.data}->>'correctionId'=${s.correctionId}`,
  sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'correctionVersion'=${String(version)}`);

function parseFile(form:z.infer<typeof upload>){
  const base64=form.contentBase64;
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)||base64.length%4!==0)throw bad();
  const bytes=Buffer.from(base64,'base64');
  if(bytes.length===0||bytes.length>maxBytes||bytes.toString('base64')!==base64)throw bad();
  let observed:string;
  try{observed=detectAttachmentMimeType(bytes,form.mime);}catch{throw bad();}
  if(observed!==form.mime)throw bad();
  return {bytes,sha256:digest(bytes)};
}

async function save(s:Scope,form:z.infer<typeof upload>){
  return db.transaction(async tx=>{
    const {found}=await correction(tx,s,form.expectedVersion,true);
    const lineage=await pinEvidence(tx,s,found,form.evidenceId,form.evidenceVersion);
    const {bytes,sha256}=parseFile(form);
    const prior=await tx.select().from(items).where(scoped(s,form.expectedVersion)).limit(2);
    if(prior.length>1)throw stale();
    if(prior[0]){
      const row=prior[0];
      if(row.createdByUserId!==s.userId||row.data.requestId!==form.requestId||row.data.sha256!==sha256||row.data.mime!==form.mime||row.data.evidenceId!==form.evidenceId||
        row.data.evidenceVersion!==form.evidenceVersion||row.data.inspectionId!==lineage.inspectionId||row.data.permitId!==lineage.permitId)throw stale();
      // A matching request is not a current receipt if custody has expired,
      // been deleted, or no longer matches the original attachment metadata.
      const {receipt}=await accessibleReceipt(tx,s,form.expectedVersion,row.id);
      if(receipt.size!==bytes.length)throw stale();
      return {id:row.id,mime:form.mime,replayed:true,sha256,size:bytes.length};
    }
    if(!getAttachmentServiceStatus().scanner.configured)throw new Rejected(503,'The private file scanner is unavailable.');
    const id=randomUUID();
    const {attachment,duplicate}=await createAttachmentWithOutcome({
      tenantId:s.tenantId,moduleId:s.moduleId,objectType:PERMIT_CORRECTION_FILE_KIND,objectId:id,
      createdByUserId:s.userId,originalName:name(form.mime),declaredMimeType:form.mime,content:bytes,
      retentionUntil:new Date(Date.now()+24*60*60*1000),
    },tx);
    if(duplicate||attachment.scan_status!=='pending'||attachment.sha256!==sha256)throw stale();
    await tx.insert(items).values({id,tenantId:s.tenantId,moduleSlug:slug,itemType:type,title:'Synthetic private correction file',
      status:'recorded',createdByUserId:s.userId,data:{requestId:form.requestId,projectId:s.projectId,correctionId:s.correctionId,
        correctionVersion:form.expectedVersion,evidenceId:form.evidenceId,evidenceVersion:form.evidenceVersion,
        permitId:lineage.permitId,inspectionId:lineage.inspectionId,attachmentId:String(attachment.id),sha256,mime:form.mime,size:bytes.length}});
    return {id,mime:form.mime,replayed:false,sha256,size:bytes.length};
  });
}

async function accessibleReceipt(tx:Tx,s:Scope,version:number,fileId?:string){
  const {found,currentManager}=await correction(tx,s,version,false);
  const assigned=found.data.assigneeId===s.userId;
  const submitted=found.status==='submitted';
  if(!assigned&&!currentManager)throw missing();
  const rows=await tx.select().from(items).where(and(scoped(s,submitted?version-1:version),
    fileId?eq(items.id,fileId):undefined)).limit(2);
  const row=rows[0];
  if(!row||rows.length!==1||row.createdByUserId!==found.data.assigneeId)throw missing();
  if(!submitted&&!(found.status==='assigned'&&assigned))throw stale();
  const evidenceId=uuid.safeParse(row.data.evidenceId),evidenceVersion=rev.safeParse(row.data.evidenceVersion);
  if(!evidenceId.success||!evidenceVersion.success||
    (submitted&&(found.data.evidenceId!==evidenceId.data||found.data.submittedBy!==found.data.assigneeId)))throw stale();
  const lineage=await pinEvidence(tx,s,found,evidenceId.data,evidenceVersion.data);
  if(row.data.inspectionId!==lineage.inspectionId||row.data.permitId!==lineage.permitId)throw stale();
  const parsed=fileMime.safeParse(row.data.mime),size=row.data.size;
  if(!parsed.success||typeof row.data.attachmentId!=='string'||typeof row.data.sha256!=='string'||
    typeof size!=='number'||!Number.isSafeInteger(size)||size<1||size>maxBytes)throw stale();
  const attachmentId=row.data.attachmentId;
  const proof=await tx.execute<{scanStatus:string}>(sql`
    SELECT scan_status AS "scanStatus" FROM shared_attachments WHERE id=${attachmentId}
      AND tenant_id=${s.tenantId} AND module_id=${s.moduleId} AND object_type=${PERMIT_CORRECTION_FILE_KIND}
      AND object_id=${row.id} AND deleted_at IS NULL AND retention_until>NOW()
      AND sha256=${row.data.sha256} AND detected_mime_type=${parsed.data}
    FOR SHARE`);
  if(proof.rows.length!==1)throw stale();
  const scan=proof.rows[0].scanStatus;
  return {receipt:{id:row.id,mime:parsed.data,size,status:scan==='clean'?'clean':scan==='pending'?'pending':'withheld'},
    attachmentId,sha256:row.data.sha256};
}
async function bytesFor(s:Scope,version:number,fileId:string){
  return db.transaction(async tx=>{
    const {receipt,attachmentId,sha256}=await accessibleReceipt(tx,s,version,fileId);
    if(receipt.status!=='clean')throw stale();
    const bytes=await getAttachmentStorageAdapter().get({tenantId:s.tenantId,attachmentId},tx);
    if(!bytes||bytes.length!==receipt.size||digest(bytes)!==sha256)throw stale();
    return {bytes,mime:receipt.mime};
  });
}

/** Explicit disposable signed rehearsal; this registrar is never mounted by normal startup. */
export async function mountPermitCorrectionFilePilot(app:FastifyInstance,tenantId:string,env:NodeJS.ProcessEnv){
  const tenant=uuid.safeParse(tenantId);
  if(!tenant.success||process.env.NODE_ENV!=='test'||env.PARITY_DATABASE_IS_DISPOSABLE!=='1')return false;
  try {
    const target=new URL(databasePool.options.connectionString??'');
    const label=target.pathname.slice(1);
    if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
      target.search||target.hash||!/^operatoros_permit_custody_test_[a-z0-9_]+$/.test(label))return false;
    const check=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1 AND
      (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[label]);
    if(check.rows[0]?.safe!==true)return false;
  } catch {return false;}
  const opts={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{
    reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');
  },preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:b64Max+2048};
  app.post(base,opts,async(r,reply)=>{
    try {
      const actor=await audience(r,tenant.data);
      const params=scopeParams.safeParse(r.params),form=upload.safeParse(r.body);
      if(!params.success||!form.success||!z.object({}).strict().safeParse(r.query).success)throw bad();
      const saved=await save({...params.data,...actor},form.data);
      return reply.code(saved.replayed?200:201).send(saved);
    }catch(error){return fail(reply,error);}
  });
  app.get(base+'/receipt',opts,async(r,reply)=>{
    try{
      const actor=await audience(r,tenant.data);
      const param=scopeParams.safeParse(r.params),query=readQuery.safeParse(r.query);
      if(!param.success||!query.success)throw missing();
      const s={...param.data,...actor};
      return (await db.transaction(tx=>accessibleReceipt(tx,s,query.data.version))).receipt;
    }catch(error){return fail(reply,error);}
  });
  app.get(base+'/:fileId',opts,async(r,reply)=>{
    try {
      const actor=await audience(r,tenant.data);
      const param=downloadParams.safeParse(r.params),query=readQuery.safeParse(r.query);
      if(!param.success||!query.success)throw missing();
      const {bytes,mime}=await bytesFor({...param.data,...actor},query.data.version,param.data.fileId);
      return reply.header('Content-Type','application/octet-stream').header('Content-Disposition','attachment; filename="'+name(mime)+'"').send(bytes);
    }catch(error){return fail(reply,error);}
  });
  return true;
}
