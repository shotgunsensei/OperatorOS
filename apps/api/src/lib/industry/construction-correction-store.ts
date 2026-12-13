import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers, users } from '../../schema.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import { assertReinspection,assertWorkerProof,type CorrectionEvidence } from './construction-correction-rules.js';

const slug='permit-warranty';
const type='construction_inspection_correction_v1'; // Deliberately not exposed by the generic API.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string;manager:boolean};
type Command={action:'assign';failureId:string;assigneeId:string;instructions:string}|{action:'submit';expectedVersion:number;evidenceId:string}|{action:'verify';expectedVersion:number;reinspectionId:string};
type Row=typeof items.$inferSelect;
type Source=CorrectionEvidence & { createdAt:number };
const scoped=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const correctionScope=(s:Scope)=>and(scoped(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`);
const display=(r:Row)=>({id:r.id,status:r.status,version:r.version,data:r.data});
export class CorrectionError extends Error {
  constructor(readonly status:403|404|409,message:string){super(message);}
}
const missing=()=>new CorrectionError(404,'Correction or inspection not found.');
const blocked=(message:string)=>new CorrectionError(409,message);
async function ensureProject(tx:Tx,s:Scope) {
  const rows=await tx.select({id:items.id}).from(items).where(and(scoped(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!rows.length)throw missing();
}
async function source(tx:Tx,s:Scope,id:string):Promise<Source> {
  const result=await tx.execute<Source>(sql`
    SELECT source.id,substring(source.item_type from 13) AS kind,source.data, source.created_by_user_id AS creator, (extract(epoch FROM source.created_at)*1000000)::double precision AS "createdAt"
    FROM module_workflow_items source
    JOIN module_workflow_items inspection ON inspection.id::text=source.data->>'inspectionId'
    JOIN module_workflow_items permit ON permit.id::text=inspection.data->>'permitId'
    WHERE source.id=${id} AND source.tenant_id=${s.tenantId} AND source.module_slug=${slug}
      AND source.item_type IN ('industry_v1:inspection_attempt','industry_v1:inspection_evidence')
      AND source.deleted_at IS NULL AND inspection.tenant_id=source.tenant_id AND inspection.module_slug=source.module_slug
      AND inspection.item_type='industry_v1:inspection' AND inspection.deleted_at IS NULL
      AND permit.tenant_id=source.tenant_id AND permit.module_slug=source.module_slug AND permit.item_type='industry_v1:permit'
      AND permit.deleted_at IS NULL AND permit.data->>'projectId'=${s.projectId}`);
  if(!result.rows.length)throw missing();
  return result.rows[0];
}

export async function listConstructionCorrections(s:Scope) {
  return db.transaction(async tx=>{
    if(s.manager)await ensureProject(tx,s);
    const rows=await tx.select().from(items).where(and(correctionScope(s),
      s.manager?undefined:sql`${items.data}->>'assigneeId'=${s.actorId}`)).orderBy(items.createdAt,items.id).limit(201);
    if(rows.length>200)throw blocked('This job exceeds the correction review limit.');
    return rows.map(row=>({...display(row),canSubmit:row.status==='assigned'&&row.data.assigneeId===s.actorId}));
  });
}

/** Only managers receive a list of currently active same-tenant team members; no emails. */
export async function listCorrectionTeam(s:Scope) {
  if(!s.manager)throw missing();
  return db.transaction(async tx=>{
    await ensureProject(tx,s);
    const rows=await tx.selectDistinct({id:users.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
      eq(tenantUsers.tenantId,s.tenantId),ne(tenantUsers.role,'viewer'),eq(users.status,'active'),isNull(users.deletedAt)))
      .orderBy(users.name,users.id).limit(201);
    if(rows.length>200)throw blocked('The correction team exceeds the supported roster size.');
    return rows;
  });
}

/** Shares the permit tenant lock with source recording and closeout attestation. */
export async function commandConstructionCorrection(s:Scope,id:string|undefined,c:Command) {
  if(c.action!=='submit'&&!s.manager)throw new CorrectionError(403,'A manager must perform this correction action.');
  if(c.action==='assign'){
    const access=await resolveTenantModuleAccess(c.assigneeId,s.tenantId,slug);
    if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw blocked('Choose a tenant team member with write access.');
  }
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
    if(c.action==='assign'){
      await ensureProject(tx,s);
      const f=await source(tx,s,c.failureId);
      if(f.kind!=='inspection_attempt'||f.data.outcome!=='corrections_required')throw blocked('Choose a failed inspection attempt.');
      const [member]=await tx.select({role:tenantUsers.role}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,s.tenantId),eq(tenantUsers.userId,c.assigneeId))).limit(1);
      if(!member||member.role==='viewer')throw blocked('Choose a tenant team member with write access.');
      const [prior]=await tx.select().from(items).where(and(correctionScope(s),sql`${items.data}->>'failureId'=${f.id}`)).limit(1);
      if(prior)throw blocked('A correction already exists for that attempt; reload its record.');
      const [created]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
        title:'Inspection correction',status:'assigned',createdByUserId:s.actorId,data:{projectId:s.projectId,
          failureId:f.id,assigneeId:c.assigneeId,instructions:c.instructions,due:String(f.data.correctionDue),assignedBy:s.actorId}}).returning();
      await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:created.id,action:'permit_inspection_correction_assigned',metadata:{projectId:s.projectId,version:created.version}});
      return display(created);
    }
    if(!id)throw missing();
    const [r]=await tx.select().from(items).where(and(correctionScope(s),eq(items.id,id))).limit(1);
    if(!r||(!s.manager&&r.data.assigneeId!==s.actorId))throw missing();
    if(r.version!==c.expectedVersion)throw blocked('Someone changed this correction. Reload before retrying.');
    const f=await source(tx,s,String(r.data.failureId));
    const worker=String(r.data.assigneeId);
    const data={...r.data};
    if(c.action==='submit'){
      if(worker!==s.actorId)throw new CorrectionError(403,'Only the assigned team member can submit proof.');
      if(r.status!=='assigned')throw blocked('This correction already has submitted proof.');
      const e=await source(tx,s,c.evidenceId);
      try{assertWorkerProof(f,e,worker);}catch(err){throw blocked((err as Error).message);}
      if(e.createdAt<=f.createdAt)throw blocked('Record repair proof after the failed inspection was recorded.');
      Object.assign(data,{evidenceId:e.id,submittedBy:s.actorId,submittedAt:new Date().toISOString()});
    }else{
      if(r.status!=='submitted')throw blocked('The assigned worker must submit proof before manager verification.');
      const e=await source(tx,s,String(data.evidenceId)),p=await source(tx,s,c.reinspectionId);
      try{assertReinspection(f,e,p,worker,s.actorId);}catch(err){throw blocked((err as Error).message);}
      if(p.createdAt<=e.createdAt)throw blocked('The recorded reinspection predates the repair evidence.');
      Object.assign(data,{reinspectionId:p.id,verifiedBy:s.actorId,verifiedAt:new Date().toISOString()});
    }
    const status=c.action==='submit'?'submitted':'verified';
    const [updated]=await tx.update(items).set({status,data,version:r.version+1,updatedAt:new Date()}).where(and(correctionScope(s),eq(items.id,id),eq(items.version,r.version))).returning();
    if(!updated)throw blocked('Someone changed this correction. Reload before retrying.');
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:id,
      action:'permit_inspection_correction_'+status,metadata:{projectId:s.projectId,version:updated.version}});
    return display(updated);
  });
}
