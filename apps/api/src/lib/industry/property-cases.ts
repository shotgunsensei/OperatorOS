import {createHash,randomUUID} from 'node:crypto';
import {propertyContract} from './property.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import type { Pool, PoolClient } from 'pg';
import { isPropertyPortalOnly, propertyModuleSlug } from './property-case-fence.js';

export type PropertyActor = { tenantId: string; userId: string; manager: boolean };
type Role = 'owner' | 'admin' | 'member' | 'viewer';
type Status = 'received' | 'under_review' | 'closed';
type Row = {
  case_id: string; unit_id: string | null; reporter_id: string | null; reviewer_id: string | null;
  description: string; status: Status; version: number; public_note: string | null; internal_note: string | null;
};
type FollowupRow={followup_id:string;note:string;received_at:Date};
const followupReceipt=(row:FollowupRow)=>({id:row.followup_id,note:row.note,receivedAt:row.received_at.toISOString()});
const closureDigest=(actor:PropertyActor,row:Row,notes:FollowupRow[])=>createHash('sha256')
  .update(JSON.stringify(['hoa-resident-thread-closure-v1',actor.tenantId,row.case_id,row.version,actor.userId,
    notes.map(note=>[note.followup_id,note.received_at.toISOString(),note.note])])).digest('hex');
async function caseFollowups(client:PoolClient,tenant:string,caseId:string){
  return (await client.query<FollowupRow>(`
    SELECT followup_id,note,received_at FROM hoa_case_followups
    WHERE tenant_id=$1 AND case_id=$2 ORDER BY received_at,followup_id LIMIT 51
  `,[tenant,caseId])).rows;
}
export const repairProgressUpdates={
  assessing:'The reviewer is assessing the work required.',
  visit_planning:'The reviewer is working on a suitable visit window.',
  parts_pending:'The reviewer is checking materials or parts needed for the repair.',
  work_in_progress:'The reported repair work is in progress.',
  verification_pending:'The repair is awaiting follow-up verification.',
  clarification_needed:'The reviewer needs further clarification before progressing the report.',
} as const;
export type RepairProgressStage=keyof typeof repairProgressUpdates;
export const closureRequestNotes={
  resolved:'Resident requests reviewer closure: I believe the reported concern has been resolved. Please review before closing; this is not repair acceptance or a waiver.',
  no_longer_needed:'Resident requests reviewer closure: I no longer need action on this report. Please review before closing; this is not repair acceptance or a waiver.',
  duplicate:'Resident requests reviewer closure: I believe this duplicates another report. Please review before closing; this is not repair acceptance or a waiver.',
} as const;
export type ClosureRequestReason=keyof typeof closureRequestNotes;
export function closureRequestKey(actor:PropertyActor,id:string,reason:ClosureRequestReason){
  const hash=createHash('sha256').update(JSON.stringify(['hoa-resident-closure-request-v1',actor.tenantId,id,actor.userId,reason])).digest('hex');
  return hash.slice(0,8)+'-'+hash.slice(8,12)+'-5'+hash.slice(13,16)+'-a'+hash.slice(17,20)+'-'+hash.slice(20,32);
}

function currentClosureRequests(actor:PropertyActor,row:Row,notes:FollowupRow[]){
  if(!row.reporter_id)return [];
  const reporter={...actor,userId:row.reporter_id};
  return notes.flatMap(note=>{
    const reason=(Object.keys(closureRequestNotes) as ClosureRequestReason[]).find(key=>
      note.note===closureRequestNotes[key]&&note.followup_id===closureRequestKey(reporter,row.case_id,key));
    return reason?[{id:note.followup_id,reason}]:[];
  });
}
type Event = 'resident_granted' | 'resident_revoked' | 'submitted' | 'reviewer_assigned' | 'reviewer_removed' | 'review_updated';

export class PropertyCaseError extends Error {
  constructor(readonly code: 'HOA_CASE_NOT_FOUND' | 'HOA_CASE_CONFLICT' | 'HOA_MANAGER_REQUIRED') {
    super(code);
  }
}
const absent = () => new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict = () => new PropertyCaseError('HOA_CASE_CONFLICT');
const receipt = (row: Row) => ({ id:row.case_id, status:row.status, version:row.version, update:row.public_note });
const clarificationPrefix='Resident clarification requested: ';
const answerPrefix='Reply to resident clarification: ';
function clarificationKey(actor:PropertyActor,row:Row,question:string){
 const h=createHash('sha256').update(JSON.stringify(['hoa-case-clarification-v1',actor.tenantId,row.case_id,row.reporter_id,row.reviewer_id,question])).digest('hex');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
const reviewerReturnKind='private_hoa_case_reviewer_return_v1';
const returnKey=(actor:PropertyActor,id:string,version:number)=>{
  const digest=createHash('sha256').update(JSON.stringify(['hoa-case-review-return-v1',actor.tenantId,id,version,actor.userId])).digest('hex');
  return digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
};

async function member(client: PoolClient, tenant: string, user: string): Promise<Role> {
  const { rows } = await client.query<{role: Role}>(`
    SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.deleted_at IS NULL AND u.status='active'
    FOR SHARE OF m,u
  `, [tenant,user]);
  if (rows.length !== 1) throw absent();
  return rows[0].role;
}
async function resident(client: PoolClient, tenant: string, unit: string | null, user: string) {
  if (!unit) return false;
  const result = await client.query(`
    SELECT 1 FROM hoa_case_residents r JOIN module_workflow_items unit ON unit.id=r.unit_id AND unit.tenant_id=r.tenant_id
    WHERE r.tenant_id=$1 AND r.unit_id=$2 AND r.user_id=$3 AND r.active
      AND unit.module_slug='hoa-property-management' AND unit.item_type='industry_v1:unit' AND unit.status='active'
      AND unit.deleted_at IS NULL
    FOR SHARE OF r,unit
  `, [tenant,unit,user]);
  return result.rows.length === 1;
}
async function hasResidencyConflict(client: PoolClient, tenant: string, unit: string | null, user: string) {
  if(!unit) return false;
  const result=await client.query(`
    SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active FOR SHARE
  `,[tenant,unit,user]);
  return result.rows.length>0;
}
async function limitPrincipal(client: PoolClient, actor: PropertyActor, user: string) {
  const role=await member(client,actor.tenantId,user);
  // This command is for residents, vendors, and separately admitted reviewers,
  // never a silent downgrade of the tenant owner or an administrator.
  if (role==='owner'||role==='admin'||user===actor.userId) throw conflict();
  await client.query(`
    INSERT INTO hoa_case_portal_principals (tenant_id,user_id,limited_by) VALUES ($1,$2,$3)
    ON CONFLICT (tenant_id,user_id) DO NOTHING
  `,[actor.tenantId,user,actor.userId]);
}
async function log(client: PoolClient, actor: PropertyActor, action: Event, unit: string|null, row: Row|null) {
  await client.query(`
    INSERT INTO hoa_case_audit (tenant_id,actor_id,case_id,unit_id,event,case_version) VALUES ($1,$2,$3,$4,$5,$6)
  `, [actor.tenantId, actor.userId, row?.case_id ?? null, unit, action, row?.version ?? null]);
}

export function propertyCaseService(pool: Pick<Pool,'connect'>) {
  async function transaction<T>(actor: PropertyActor, command: (client:PoolClient)=>Promise<T>):Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await member(client,actor.tenantId,actor.userId);
      const result = await command(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function find(client: PoolClient, tenant: string, id: string, write = false): Promise<Row> {
    const { rows } = await client.query<Row>(
      `SELECT case_id,unit_id,reporter_id,reviewer_id,description,status,version,public_note,internal_note
       FROM hoa_private_cases WHERE tenant_id=$1 AND case_id=$2 ${write ? 'FOR UPDATE' : 'FOR SHARE'}`,[tenant,id]);
    if (!rows[0]) throw absent();
    return rows[0];
  }

  async function assertRouting(client:PoolClient,actor:PropertyActor) {
    if(await isPropertyPortalOnly(client,actor.tenantId,actor.userId)) throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
  }

  async function canReview(client: PoolClient, actor: PropertyActor, row: Row) {
    return row.reviewer_id === actor.userId && row.reporter_id !== actor.userId &&
      (await member(client,actor.tenantId,actor.userId)) !== 'viewer' &&
      !(await hasResidencyConflict(client,actor.tenantId,row.unit_id,actor.userId));
  }

  async function clarificationReviewer(client:PoolClient,actor:PropertyActor,row:Row,requireQuestionAuthor=false){
    if(!row.reviewer_id||!await canReview(client,{...actor,userId:row.reviewer_id},row))return false;
    const grant=await client.query(`SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
      WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL AND a.access_level IN ('user','manager') FOR SHARE OF a,m`,[actor.tenantId,row.reviewer_id,propertyModuleSlug]);
    if(grant.rows.length!==1)return false;
    if(!requireQuestionAuthor)return true;
    const witness=(await client.query<{actor_id:string;event:string}>(`SELECT actor_id,event FROM hoa_case_audit WHERE tenant_id=$1 AND case_id=$2 AND event IN ('review_updated','reviewer_assigned','reviewer_removed') ORDER BY case_version DESC LIMIT 1`,[actor.tenantId,row.case_id])).rows[0];
    return witness?.event==='review_updated'&&witness.actor_id===row.reviewer_id;
  }
  const nativeReviewUpdateKind='private_hoa_case_accepted_native_review_v1';
  const nativeReviewText='Management reviewed the completed internal maintenance work. Your report remains under review.';
  const nativeReviewHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const caseMaintenanceKind='private_hoa_case_maintenance_origin_v1';
  const caseMaintenanceKey=(tenant:string,id:string)=>{const key=createHash('sha256').update(JSON.stringify([caseMaintenanceKind,tenant,id])).digest('hex');return key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);};
  async function nativeReviewContext(client:PoolClient,actor:PropertyActor,id:string){
    if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
    await assertRouting(client,actor);
    const role=await member(client,actor.tenantId,actor.userId),access=await resolveTenantModuleAccess(actor.userId,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
    if(role==='viewer'||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(role)))throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
    const row=await find(client,actor.tenantId,id,true);
    if(!row.unit_id||!row.reporter_id||!await canReview(client,actor,row))throw absent();
    const grant=(await client.query<{epoch:string;membership:string;portal_epoch:string;unit_version:number}>(`
      SELECT r.changed_at::text AS epoch,m.id AS membership,p.limited_at::text AS portal_epoch,u.version AS unit_version
      FROM hoa_case_residents r JOIN tenant_users m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id
      JOIN users person ON person.id=r.user_id AND person.status='active' AND person.deleted_at IS NULL
      JOIN hoa_case_portal_principals p ON p.tenant_id=r.tenant_id AND p.user_id=r.user_id
      JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 AND r.unit_id=$2 AND r.user_id=$3 AND r.active AND m.role='member'
       AND u.module_slug=$4 AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF r,m,person,p,u`,[actor.tenantId,row.unit_id,row.reporter_id,propertyModuleSlug])).rows;
    if(grant.length!==1)throw absent();
    const grantPin=nativeReviewHash([actor.tenantId,id,row.unit_id,row.reporter_id,grant[0].epoch,grant[0].membership,grant[0].portal_epoch,grant[0].unit_version]);
    const origin=(await client.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{digest?:string;workId?:string;unitId?:string;sourceVersion?:number}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,[caseMaintenanceKey(actor.tenantId,id),actor.tenantId,propertyModuleSlug,caseMaintenanceKind])).rows[0];
    if(!origin||origin.created_by_user_id!==actor.userId||origin.status!=='recorded'||origin.version!==1||origin.deleted_at||origin.data.unitId!==row.unit_id||!origin.data.workId||!origin.data.digest||!/^[a-f0-9]{64}$/.test(origin.data.digest)||typeof origin.data.sourceVersion!=='number'||!Number.isInteger(origin.data.sourceVersion)||origin.data.sourceVersion>row.version)throw conflict();
    const work=(await client.query<{id:string;version:number;status:string;title:string;data:Record<string,unknown>;created_by_user_id:string|null}>(`SELECT id,version,status,title,data,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type='industry_v1:maintenance' AND deleted_at IS NULL AND data->>'unitId'=$4 FOR SHARE`,[actor.tenantId,origin.data.workId,propertyModuleSlug,row.unit_id])).rows[0];
    if(!work||work.created_by_user_id!==actor.userId||work.status!=='accepted'||typeof work.data.resolution!=='string'||!work.data.resolution||typeof work.data.reviewNote!=='string'||!work.data.reviewNote)throw conflict();
    const audits=(await client.query<{id:string;user_id:string|null;metadata:Record<string,unknown>}>(`SELECT id,user_id,metadata FROM activity_feed WHERE tenant_id=$1 AND entity_type='industry_v1:maintenance' AND entity_id=$2 AND action=$3 AND metadata->>'version' IN ($4,$5) ORDER BY id LIMIT 3 FOR SHARE`,[actor.tenantId,work.id,propertyModuleSlug+'_industry_updated',String(work.version-1),String(work.version)])).rows;
    const submitted=audits.filter(e=>e.metadata.version===work.version-1&&e.metadata.status==='awaiting_acceptance'),accepted=audits.filter(e=>e.metadata.version===work.version&&e.metadata.status==='accepted'&&e.metadata.from==='awaiting_acceptance');
    if(audits.length!==2||submitted.length!==1||accepted.length!==1||!submitted[0].user_id||!accepted[0].user_id||submitted[0].user_id===accepted[0].user_id||submitted[0].user_id===actor.userId)throw conflict();
    const workDigest=nativeReviewHash([work.id,work.version,work.status,work.title,work.data,origin.data.digest,submitted[0].id,submitted[0].user_id,accepted[0].id,accepted[0].user_id]);
    const h=nativeReviewHash([nativeReviewUpdateKind,actor.tenantId,id,work.id]),key=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const prior=(await client.query<{created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null;data:{caseId?:string;workId?:string;workDigest?:string;sourceVersion?:number;publishedVersion?:number;reviewDigest?:string;grantPin?:string;publicHash?:string}}>(`SELECT created_by_user_id,status,version,deleted_at,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE`,[actor.tenantId,key,propertyModuleSlug,nativeReviewUpdateKind])).rows[0];
    if(prior){const p=prior.data;
      if(prior.created_by_user_id!==actor.userId||prior.status!=='recorded'||prior.version!==1||prior.deleted_at||p.caseId!==id||p.workId!==work.id||p.workDigest!==workDigest||p.grantPin!==grantPin||!p.sourceVersion||p.publishedVersion!==p.sourceVersion+1||row.version<p.publishedVersion||typeof p.reviewDigest!=='string'||typeof p.publicHash!=='string'||row.version===p.publishedVersion&&nativeReviewHash(row.public_note)!==p.publicHash)throw conflict();
      return {row,work,key,grantPin,receipt:{state:'published' as const,caseId:id,workId:work.id,workVersion:work.version,workDigest,sourceVersion:p.sourceVersion,publishedVersion:p.publishedVersion,reviewDigest:p.reviewDigest,current:row.version===p.publishedVersion}};
    }
    if(row.status!=='under_review'||row.version>=2147483646||row.public_note?.includes(nativeReviewText))throw conflict();
    const preview=row.public_note?row.public_note+'\n'+nativeReviewText:nativeReviewText;
    if([...preview].length>300)throw conflict();
    const reviewDigest=nativeReviewHash([nativeReviewUpdateKind,actor.tenantId,actor.userId,id,row.version,grantPin,workDigest,row.public_note,preview]);
    return {row,work,key,grantPin,review:{state:'ready' as const,caseId:id,workId:work.id,workVersion:work.version,workDigest,sourceVersion:row.version,reviewDigest,preview}};
  }
  async function activeUnit(client:PoolClient,tenant:string,unitId:string|null,lock=false){
    if(!unitId)return false;
    const result=await client.query(`
      SELECT 1 FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management'
        AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL ${lock?'FOR SHARE':''}
    `,[unitId,tenant]);
    return result.rows.length===1;
  }

  // A current operational acknowledgement proves neither legal delivery nor consent/closure.
  // Residence and membership epochs ensure a removed/regranted account never inherits a prior acknowledgement.
  const ackKind='private_hoa_resident_update_ack_v1';
  async function ackBasis(client:PoolClient,tenant:string,row:Row){
    if(!row.public_note||!row.reporter_id||!row.unit_id||row.status==='received')return null;
    const grant=await client.query<{epoch:string;membership:string;role:string;portal_epoch:string}>(`
      SELECT r.changed_at::text AS epoch,m.id AS membership,m.role,p.limited_at::text AS portal_epoch
      FROM hoa_case_residents r JOIN tenant_users m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id
      JOIN users a ON a.id=r.user_id AND a.status='active' AND a.deleted_at IS NULL
      JOIN hoa_case_portal_principals p ON p.tenant_id=r.tenant_id AND p.user_id=r.user_id
      JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 AND r.unit_id=$2 AND r.user_id=$3 AND r.active AND m.role='member'
      AND u.module_slug=$4 AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
      FOR SHARE OF r,m,a,p,u
    `,[tenant,row.unit_id,row.reporter_id,propertyModuleSlug]);
    const source=grant.rows[0];if(grant.rows.length!==1||!source)return null;
    const digest=createHash('sha256').update(JSON.stringify([ackKind,tenant,row.case_id,row.unit_id,row.reporter_id,
      source.epoch,source.membership,source.role,source.portal_epoch,row.version,row.status,row.public_note])).digest('hex');
    return {digest,key:digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32)};
  }
  async function acknowledged(client:PoolClient,tenant:string,row:Row,basis:NonNullable<Awaited<ReturnType<typeof ackBasis>>>){
    const result=await client.query<{created_at:Date;created_by_user_id:string|null;data:Record<string,unknown>;status:string;deleted_at:Date|null}>(`
      SELECT created_at,created_by_user_id,data,status,deleted_at FROM module_workflow_items
      WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE
    `,[tenant,basis.key,propertyModuleSlug,ackKind]);
    const stored=result.rows[0];if(!stored)return null;
    if(stored.status!=='recorded'||stored.deleted_at||stored.created_by_user_id!==row.reporter_id||stored.data.caseId!==row.case_id||
      stored.data.caseVersion!==row.version||stored.data.basisDigest!==basis.digest)throw conflict();
    return stored.created_at.toISOString();
  }
  return {
    async readUpdateAcknowledgment(actor:PropertyActor,id:string,reviewerAllowed:boolean){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,id);
        const reporter=row.reporter_id===actor.userId&&await resident(client,actor.tenantId,row.unit_id,actor.userId);
        if(!reporter&&!(reviewerAllowed&&await canReview(client,actor,row)))throw absent();
        const basis=reporter&&!reviewerAllowed?null:await ackBasis(client,actor.tenantId,row);
        const at=basis?await acknowledged(client,actor.tenantId,row,basis):null;
        return {caseId:id,version:row.version,status:row.status,available:!!basis,acknowledgedAt:at,
          ...(reporter?{update:row.public_note,digest:basis?.digest??null}:{})};
      });
    },
    async acknowledgeUpdate(actor:PropertyActor,id:string,version:number,digest:string){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,id,true);
        if(row.reporter_id!==actor.userId||!await resident(client,actor.tenantId,row.unit_id,actor.userId))throw absent();
        const basis=await ackBasis(client,actor.tenantId,row);
        if(!basis||version!==row.version||digest!==basis.digest)throw conflict();
        const prior=await acknowledged(client,actor.tenantId,row,basis);
        if(prior)return {caseId:id,version,status:row.status,digest,acknowledgedAt:prior};
        await client.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,$4,$5,'Private current resident-read acknowledgement','recorded',$6::jsonb)`,
          [basis.key,actor.tenantId,actor.userId,propertyModuleSlug,ackKind,JSON.stringify({caseId:id,caseVersion:version,basisDigest:digest})]);
        const at=await acknowledged(client,actor.tenantId,row,basis);
        if(!at)throw conflict();
        return {caseId:id,version,status:row.status,digest,acknowledgedAt:at};
      });
    },
    async restrictToPortal(actor:PropertyActor,user:string) {
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        await limitPrincipal(client,actor,user);
        return {portalOnly:true};
      });
    },

    async access(actor:PropertyActor,includeFollowupEligibility=false) {
      return transaction(actor,async client=>{
        const portalOnly=await isPropertyPortalOnly(client,actor.tenantId,actor.userId);
        const reviewer=await client.query(`
          SELECT 1 FROM hoa_private_cases c WHERE c.tenant_id=$1 AND c.reviewer_id=$2
            AND c.reporter_id IS DISTINCT FROM $2
            AND NOT EXISTS (SELECT 1 FROM hoa_case_residents r
              WHERE r.tenant_id=c.tenant_id AND r.unit_id=c.unit_id AND r.user_id=$2 AND r.active)
            LIMIT 1
        `,[actor.tenantId,actor.userId]);
        const role=await member(client,actor.tenantId,actor.userId);
        const reviewEligible=role!=='viewer'&&reviewer.rows.length>0;
        const residence=includeFollowupEligibility?await client.query(`
          SELECT 1 FROM hoa_case_residents r JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
          WHERE r.tenant_id=$1 AND r.user_id=$2 AND r.active AND u.deleted_at IS NULL
            AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active'
          LIMIT 1
        `,[actor.tenantId,actor.userId]):null;
        return {portalOnly,canRoute:actor.manager&&!portalOnly,canReview:reviewEligible,
          ...(includeFollowupEligibility?{canFollowupAsResident:Boolean(residence?.rows.length)}:{})};
      });
    },

    async setResident(actor: PropertyActor, unit: string, user: string, active: boolean) {
      if (!actor.manager) throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        if (active) await limitPrincipal(client,actor,user);
        const { rows } = await client.query(`
          SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE
        `,[actor.tenantId,unit]);
        if (!rows.length) throw absent();
        const changed = await client.query(active ? `
          INSERT INTO hoa_case_residents (tenant_id,unit_id,user_id,changed_by) VALUES ($1,$2,$3,$4)
          ON CONFLICT (tenant_id,unit_id,user_id) DO UPDATE
            SET active=true,changed_by=excluded.changed_by,changed_at=now()
          WHERE NOT hoa_case_residents.active
        ` : `
          UPDATE hoa_case_residents SET active=false,changed_by=$4,changed_at=now()
          WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active
        `,[actor.tenantId,unit,user,actor.userId]);
        if(!active&&changed.rowCount){
          const masked=await client.query<Row>(`UPDATE hoa_private_cases SET reviewer_id=NULL,version=version+1,updated_at=now() WHERE tenant_id=$1 AND unit_id=$2 AND reviewer_id=$3 RETURNING case_id,version`,[actor.tenantId,unit,user]);
          for(const row of masked.rows)await log(client,actor,'reviewer_removed',unit,row);
        }
        if (changed.rowCount) await log(client,actor,active?'resident_granted':'resident_revoked',unit,null);
        return { active };
      });
    },

    async residencyLedger(actor:PropertyActor,unitId:string){
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        const location=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,unitId]);
        if(location.rows.length!==1)throw absent();
        const rows=await client.query<{user_id:string;name:string|null;active:boolean;epoch:string}>(`SELECT r.user_id,CASE WHEN a.deleted_at IS NULL AND a.status='active' THEN a.name ELSE NULL END AS name,r.active,r.changed_at::text AS epoch
          FROM hoa_case_residents r LEFT JOIN users a ON a.id=r.user_id WHERE r.tenant_id=$1 AND r.unit_id=$2 ORDER BY r.active DESC,r.changed_at DESC,r.user_id LIMIT 101`,[actor.tenantId,unitId]);
        return {unitId,grants:rows.rows.slice(0,100).map(r=>({userId:r.user_id,name:r.name??'Unavailable account',active:r.active,epoch:r.epoch})),more:rows.rows.length>100};
      });
    },
    async revokeResidencyCohort(actor:PropertyActor,unitId:string,entries:{userId:string;epoch:string}[]){
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      if(entries.length<1||entries.length>20||new Set(entries.map(e=>e.userId)).size!==entries.length)throw conflict();
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        const location=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,unitId]);
        if(location.rows.length!==1)throw absent();
        const ordered=[...entries].sort((a,b)=>a.userId.localeCompare(b.userId));
        const locked=[];
        for(const entry of ordered){
          const r=await client.query<{active:boolean;epoch:string}>(`SELECT active,changed_at::text AS epoch FROM hoa_case_residents WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 FOR UPDATE`,[actor.tenantId,unitId,entry.userId]);
          if(r.rows.length!==1||!r.rows[0].active||r.rows[0].epoch!==entry.epoch)throw conflict();
          locked.push(entry);
        }
        const revoked=[];
        for(const entry of locked){
          // A residence-based conflict previously blocked any old same-unit reviewer assignment. Clear it, rather than accidentally restoring that access on move-out.
          const prior=await client.query<Row>(`UPDATE hoa_private_cases SET reviewer_id=NULL,version=version+1,updated_at=now() WHERE tenant_id=$1 AND unit_id=$2 AND reviewer_id=$3 RETURNING case_id,version`,[actor.tenantId,unitId,entry.userId]);
          for(const row of prior.rows)await log(client,actor,'reviewer_removed',unitId,row);
          const result=await client.query<{epoch:string}>(`UPDATE hoa_case_residents SET active=false,changed_by=$4,changed_at=now() WHERE tenant_id=$1 AND unit_id=$2 AND user_id=$3 AND active RETURNING changed_at::text AS epoch`,[actor.tenantId,unitId,entry.userId,actor.userId]);
          if(result.rows.length!==1)throw conflict();await log(client,actor,'resident_revoked',unitId,null);
          revoked.push({userId:entry.userId,active:false,previousEpoch:entry.epoch,epoch:result.rows[0].epoch,reviewerAssignmentsRemoved:prior.rows.length});
        }
        return {unitId,revoked};
      });
    },
    async submit(actor: PropertyActor, id: string, unit: string, description: string) {
      return transaction(actor,async client=>{
        if (!(await resident(client,actor.tenantId,unit,actor.userId))) throw absent();
        const { rows } = await client.query<Row>(`
          INSERT INTO hoa_private_cases (tenant_id,case_id,unit_id,reporter_id,description)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,case_id) DO NOTHING
          RETURNING case_id,status,version,public_note
        `,[actor.tenantId,id,unit,actor.userId,description]);
        if (rows[0]) {
          await log(client,actor,'submitted',unit,rows[0]);
          return { created:true, receipt:receipt(rows[0]) };
        }
        const row = await find(client,actor.tenantId,id);
        if (row.reporter_id !== actor.userId || row.unit_id !== unit) throw absent();
        if (row.description !== description) throw conflict();
        return { created:false, receipt:receipt(row) };
      });
    },

    async publishClarification(actor:PropertyActor,caseId:string,expectedVersion:number,question:string){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,caseId,true),update=clarificationPrefix+question;
        if(!await canReview(client,actor,row)||!await clarificationReviewer(client,actor,row))throw absent();
        if(row.status!=='under_review'||!row.reporter_id||!await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw conflict();
        if(row.version===expectedVersion+1&&row.public_note===update)return receipt(row);
        if(row.version!==expectedVersion||row.public_note===update)throw conflict();
        const previous=await client.query('SELECT 1 FROM hoa_case_followups WHERE tenant_id=$1 AND case_id=$2 AND followup_id=$3',[actor.tenantId,caseId,clarificationKey(actor,row,question)]);
        if(previous.rows.length)throw conflict();
        const saved=await client.query<Row>(`UPDATE hoa_private_cases SET public_note=$3,version=version+1,updated_at=now() WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,status,version,public_note`,[actor.tenantId,caseId,update]);
        await log(client,actor,'review_updated',row.unit_id,saved.rows[0]);return receipt(saved.rows[0]);
      });
    },
    async readClarification(actor:PropertyActor,caseId:string,reviewerAllowed:boolean){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,caseId);
        const reporter=row.reporter_id===actor.userId&&await resident(client,actor.tenantId,row.unit_id,actor.userId);
        if(!reporter&&!(reviewerAllowed&&await canReview(client,actor,row)))throw absent();
        const question=row.public_note?.startsWith(clarificationPrefix)?row.public_note.slice(clarificationPrefix.length):null;
        if(!question||row.status!=='under_review'||!await clarificationReviewer(client,actor,row,true))return {caseId,version:row.version,available:false};
        const key=clarificationKey(actor,row,question),prior=(await client.query<FollowupRow>('SELECT followup_id,note,received_at FROM hoa_case_followups WHERE tenant_id=$1 AND case_id=$2 AND followup_id=$3',[actor.tenantId,caseId,key])).rows[0];
        if(prior&&!prior.note.startsWith(answerPrefix+question+'\nResident answer: '))throw conflict();
        return {caseId,version:row.version,available:true,question,key,answer:prior?followupReceipt(prior):null,canAnswer:reporter&&!prior};
      });
    },
    async answerClarification(actor:PropertyActor,caseId:string,expectedVersion:number,key:string,question:string,answer:string){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,caseId,true);
        if(row.reporter_id!==actor.userId||!await resident(client,actor.tenantId,row.unit_id,actor.userId))throw absent();
        const note=answerPrefix+question+'\nResident answer: '+answer;
        const same=(await client.query<FollowupRow>('SELECT followup_id,note,received_at FROM hoa_case_followups WHERE tenant_id=$1 AND case_id=$2 AND followup_id=$3',[actor.tenantId,caseId,key])).rows[0];
        if(same){if(same.note!==note||key!==clarificationKey(actor,row,question))throw conflict();return {created:false,followup:followupReceipt(same)};}
        if(row.status!=='under_review'||row.version!==expectedVersion||row.public_note!==clarificationPrefix+question||key!==clarificationKey(actor,row,question)||!await clarificationReviewer(client,actor,row,true))throw conflict();
        const count=await client.query<{at_limit:boolean}>('SELECT count(*)>=50 AS at_limit FROM hoa_case_followups WHERE tenant_id=$1 AND case_id=$2',[actor.tenantId,caseId]);if(count.rows[0]?.at_limit)throw conflict();
        const added=await client.query<FollowupRow>('INSERT INTO hoa_case_followups(tenant_id,case_id,followup_id,note) VALUES ($1,$2,$3,$4) RETURNING followup_id,note,received_at',[actor.tenantId,caseId,key,note]);
        await client.query('UPDATE hoa_private_cases SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND case_id=$2',[actor.tenantId,caseId]);return {created:true,followup:followupReceipt(added.rows[0])};
      });
    },

    async addFollowup(actor:PropertyActor, caseId:string, followupId:string, note:string, expectedVersion?:number) {
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,caseId,true);
        if(row.reporter_id!==actor.userId || !(await resident(client,actor.tenantId,row.unit_id,actor.userId))) throw absent();
        const same=await client.query<FollowupRow>(`
          SELECT followup_id,note,received_at FROM hoa_case_followups
          WHERE tenant_id=$1 AND case_id=$2 AND followup_id=$3
        `,[actor.tenantId,caseId,followupId]);
        if(same.rows[0]) {
          if(same.rows[0].note!==note) throw conflict();
          return {created:false,followup:followupReceipt(same.rows[0])};
        }
        if(row.status==='closed'||(expectedVersion!==undefined&&row.version!==expectedVersion)) throw conflict();
        const count=await client.query<{at_limit:boolean}>(`
          SELECT count(*)>=50 AS at_limit FROM hoa_case_followups WHERE tenant_id=$1 AND case_id=$2
        `,[actor.tenantId,caseId]);
        if(count.rows[0]?.at_limit) throw conflict();
        const added=await client.query<FollowupRow>(`
          INSERT INTO hoa_case_followups(tenant_id,case_id,followup_id,note) VALUES ($1,$2,$3,$4)
          RETURNING followup_id,note,received_at
        `,[actor.tenantId,caseId,followupId,note]);
        // A reviewer cannot close from a snapshot that predates the resident follow-up.
        await client.query(`
          UPDATE hoa_private_cases SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND case_id=$2
        `,[actor.tenantId,caseId]);
        return {created:true,followup:followupReceipt(added.rows[0])};
      });
    },

    async readFollowups(actor:PropertyActor, caseId:string, reviewerAllowed:boolean, forClosure=false) {
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,caseId);
        const isReporter=row.reporter_id===actor.userId && await resident(client,actor.tenantId,row.unit_id,actor.userId);
        if((forClosure||!isReporter)&&!(reviewerAllowed&&await canReview(client,actor,row)))throw absent();
        const notes=await caseFollowups(client,actor.tenantId,caseId);
        if(forClosure&&notes.length>50)throw conflict();
        return {followups:notes.slice(0,50).map(followupReceipt),...(forClosure?{closureBasis:{
          caseId:row.case_id,caseVersion:row.version,noteCount:notes.length,
          digest:row.status==='under_review'&&notes.length?closureDigest(actor,row,notes):null,
        },closureRequests:currentClosureRequests(actor,row,notes)}:{})};
      });
    },

    async duplicateOptions(actor:PropertyActor,id:string,reviewerAllowed:boolean){
      if(!reviewerAllowed)throw absent();
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,id);
        if(!await canReview(client,actor,row)||!await clarificationReviewer(client,actor,row)||row.status!=='under_review'||
          !row.reporter_id||!row.unit_id||!await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw absent();
        await member(client,actor.tenantId,row.reporter_id);
        const notes=await caseFollowups(client,actor.tenantId,id);
        if(notes.length>50||!currentClosureRequests(actor,row,notes).some(request=>request.reason==='duplicate'))throw absent();
        const others=(await client.query<Row>(`SELECT case_id,unit_id,reporter_id,reviewer_id,status,version,description,public_note,internal_note
          FROM hoa_private_cases c WHERE c.tenant_id=$1 AND c.unit_id=$2 AND c.reporter_id=$3 AND c.reviewer_id=$4
           AND c.case_id<>$5 AND c.status='under_review'
           AND NOT EXISTS(SELECT 1 FROM module_workflow_items link WHERE link.tenant_id=c.tenant_id AND link.module_slug=$6
            AND link.item_type='private_hoa_case_duplicate_link_v1' AND link.status='recorded' AND link.deleted_at IS NULL AND link.data->>'sourceId'=c.case_id::text)
          ORDER BY c.case_id LIMIT 21`,[actor.tenantId,row.unit_id,row.reporter_id,actor.userId,id,propertyModuleSlug])).rows;
        const candidates=[];
        for(const candidate of others.slice(0,20))if(await canReview(client,actor,candidate))candidates.push({id:candidate.case_id,version:candidate.version,description:candidate.description});
        const saved=(await client.query<{data:any}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
          AND item_type='private_hoa_case_duplicate_link_v1' AND status='recorded' AND deleted_at IS NULL
          AND data->>'sourceId'=$3 ORDER BY created_at DESC,id LIMIT 1`,[actor.tenantId,propertyModuleSlug,id])).rows[0]?.data;
        const current=saved&&saved.actorId===actor.userId&&saved.sourceVersion===row.version&&candidates.some(target=>target.id===saved.targetId&&target.version===saved.targetVersion)?saved:null;
        return {caseId:id,caseVersion:row.version,options:candidates,more:others.length>20,current:current?{targetId:current.targetId,targetVersion:current.targetVersion,sourceVersion:current.sourceVersion}:null};
      });
    },
    async linkDuplicate(actor:PropertyActor,id:string,expectedVersion:number,targetId:string,targetVersion:number,requestId:string){
      if(id===targetId)throw conflict();
      return transaction(actor,async client=>{
        // Both exact assigned records are locked in stable order; no other
        // reporter or unit becomes visible and no case state is changed.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-case-duplicate-request/'+actor.tenantId+'/'+requestId]);
        const pins=new Map<string,Row>();
        for(const key of [id,targetId].sort())pins.set(key,await find(client,actor.tenantId,key,true));
        const row=pins.get(id)!,target=pins.get(targetId)!;
        if(!await canReview(client,actor,row)||!await canReview(client,actor,target)||!await clarificationReviewer(client,actor,row)||
          row.reporter_id===null||row.reporter_id!==target.reporter_id||!row.unit_id||row.unit_id!==target.unit_id||
          !await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw absent();
        if(row.status!=='under_review'||target.status!=='under_review'||target.version!==targetVersion)throw conflict();
        await member(client,actor.tenantId,row.reporter_id);
        const notes=await caseFollowups(client,actor.tenantId,id);
        if(notes.length>50||!currentClosureRequests(actor,row,notes).some(request=>request.reason==='duplicate'))throw conflict();
        const digest=createHash('sha256').update(JSON.stringify(['hoa-case-duplicate-link-v1',actor.tenantId,actor.userId,id,expectedVersion,targetId,targetVersion,requestId])).digest('hex');
        const previous=(await client.query<{data:any;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
          AND item_type='private_hoa_case_duplicate_link_v1' AND status='recorded' AND deleted_at IS NULL AND data->>'requestId'=$3 LIMIT 2`,
          [actor.tenantId,propertyModuleSlug,requestId])).rows;
        if(previous.length){
          if(previous.length!==1||previous[0].created_by_user_id!==actor.userId||previous[0].data.digest!==digest||row.version!==expectedVersion+1)throw conflict();
          return {caseId:id,sourceVersion:row.version,targetId,targetVersion,requestId};
        }
        if(row.version!==expectedVersion)throw conflict();
        const outgoing=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_link_v1'
          AND status='recorded' AND deleted_at IS NULL AND data->>'sourceId'=$3 LIMIT 1`,[actor.tenantId,propertyModuleSlug,targetId]);
        // Canonical target cannot be itself a duplicate trail; no hidden cycles.
        const incoming=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_link_v1'
          AND status='recorded' AND deleted_at IS NULL AND data->>'targetId'=$3 LIMIT 1`,[actor.tenantId,propertyModuleSlug,id]);
        if(outgoing.rowCount||incoming.rowCount)throw conflict();
        const saved=(await client.query<Row>(`UPDATE hoa_private_cases SET version=version+1,updated_at=now() WHERE tenant_id=$1 AND case_id=$2 AND version=$3 RETURNING *`,
          [actor.tenantId,id,expectedVersion])).rows[0];
        if(!saved)throw conflict();
        const data={sourceId:id,sourceVersion:saved.version,targetId,targetVersion,requestId,actorId:actor.userId,digest};
        await client.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,'private_hoa_case_duplicate_link_v1','Private reviewed duplicate relation','recorded',$4::jsonb)`,
          [actor.tenantId,actor.userId,propertyModuleSlug,JSON.stringify(data)]);
        await log(client,actor,'review_updated',row.unit_id,saved);
        return {caseId:id,sourceVersion:saved.version,targetId,targetVersion,requestId};
      });
    },

    async closeReviewedDuplicate(actor:PropertyActor,id:string,expectedVersion:number,targetId:string,targetVersion:number,threadDigest:string,requestId:string){
      if(id===targetId)throw conflict();
      return transaction(actor,async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-case-duplicate-close/'+actor.tenantId+'/'+requestId]);
        const pins=new Map<string,Row>();
        for(const key of [id,targetId].sort())pins.set(key,await find(client,actor.tenantId,key,true));
        const row=pins.get(id)!,target=pins.get(targetId)!;
        if(!await canReview(client,actor,row)||!await canReview(client,actor,target)||!await clarificationReviewer(client,actor,row)||
          !row.reporter_id||target.reporter_id!==row.reporter_id||!row.unit_id||target.unit_id!==row.unit_id||
          !await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw absent();
        await member(client,actor.tenantId,row.reporter_id);
        const commandDigest=createHash('sha256').update(JSON.stringify(['hoa-case-duplicate-close-v1',actor.tenantId,actor.userId,id,expectedVersion,targetId,targetVersion,threadDigest,requestId])).digest('hex');
        const update='Duplicate report reviewed and closed. The related concern remains under review.';
        const retained=(await client.query<{data:any;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_closure_v1' AND status='recorded' AND deleted_at IS NULL
          AND data->>'requestId'=$3 LIMIT 2`,[actor.tenantId,propertyModuleSlug,requestId])).rows;
        if(retained.length){
          if(retained.length!==1||retained[0].created_by_user_id!==actor.userId||retained[0].data.commandDigest!==commandDigest||
            row.status!=='closed'||row.version!==expectedVersion+1||row.public_note!==update)throw conflict();
          return receipt(row);
        }
        if(row.status!=='under_review'||row.version!==expectedVersion||target.status!=='under_review'||target.version!==targetVersion)throw conflict();
        const notes=await caseFollowups(client,actor.tenantId,id);
        if(notes.length>50||!currentClosureRequests(actor,row,notes).some(r=>r.reason==='duplicate')||closureDigest(actor,row,notes)!==threadDigest)throw conflict();
        const links=(await client.query<{data:any;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_link_v1' AND status='recorded' AND deleted_at IS NULL
          AND data->>'sourceId'=$3 AND data->>'sourceVersion'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,id,String(expectedVersion)])).rows;
        const link=links[0]?.data;
        if(links.length!==1||links[0].created_by_user_id!==actor.userId||link.actorId!==actor.userId||link.targetId!==targetId||
          link.targetVersion!==targetVersion||link.sourceVersion!==expectedVersion||typeof link.requestId!=='string')throw conflict();
        const originalDigest=createHash('sha256').update(JSON.stringify(['hoa-case-duplicate-link-v1',actor.tenantId,actor.userId,id,expectedVersion-1,targetId,targetVersion,link.requestId])).digest('hex');
        if(link.digest!==originalDigest)throw conflict();
        const outgoing=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_link_v1'
          AND status='recorded' AND deleted_at IS NULL AND data->>'sourceId'=$3 LIMIT 1`,[actor.tenantId,propertyModuleSlug,targetId]);
        if(outgoing.rowCount)throw conflict();
        const saved=(await client.query<Row>(`UPDATE hoa_private_cases SET status='closed',public_note=$3,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND case_id=$2 AND version=$4 RETURNING *`,[actor.tenantId,id,update,expectedVersion])).rows[0];
        if(!saved)throw conflict();
        await client.query(`INSERT INTO module_workflow_items(tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES($1,$2,$3,'private_hoa_case_duplicate_closure_v1','Private reviewed duplicate closure','recorded',$4::jsonb)`,
          [actor.tenantId,actor.userId,propertyModuleSlug,JSON.stringify({sourceId:id,sourceVersion:saved.version,targetId,targetVersion,requestId,commandDigest,linkDigest:originalDigest})]);
        await log(client,actor,'review_updated',row.unit_id,saved);
        return receipt(saved);
      });
    },

    /** Recover a previously closed duplicate and follow its actual current related report, without changing either. */
    async readDuplicateClosure(actor:PropertyActor,id:string,reviewerAllowed:boolean){
      if(!reviewerAllowed)throw absent();
      return transaction(actor,async client=>{
        const historical=(await client.query<{data:Record<string,unknown>;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_closure_v1' AND status='recorded' AND deleted_at IS NULL
          AND data->>'sourceId'=$3 LIMIT 2`,[actor.tenantId,propertyModuleSlug,id])).rows;
        const h=historical[0]?.data;
        if(historical.length!==1||!h||historical[0].created_by_user_id!==actor.userId||typeof h.targetId!=='string'||h.targetId===id||
          typeof h.sourceVersion!=='number'||typeof h.targetVersion!=='number'||!Number.isSafeInteger(h.sourceVersion)||!Number.isSafeInteger(h.targetVersion)||
          typeof h.requestId!=='string')throw absent();
        const pinned=new Map<string,Row>();
        for(const key of [id,h.targetId].sort())pinned.set(key,await find(client,actor.tenantId,key));
        const row=pinned.get(id)!,target=pinned.get(h.targetId)!;
        if(!await canReview(client,actor,row)||!await canReview(client,actor,target)||!await clarificationReviewer(client,actor,row)||
          row.status!=='closed'||row.version!==h.sourceVersion||row.public_note!=='Duplicate report reviewed and closed. The related concern remains under review.'||
          !row.reporter_id||target.reporter_id!==row.reporter_id||!row.unit_id||target.unit_id!==row.unit_id||target.version<h.targetVersion||
          !await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw absent();
        await member(client,actor.tenantId,row.reporter_id);
        const notes=await caseFollowups(client,actor.tenantId,id);
        if(notes.length>50||!currentClosureRequests(actor,row,notes).some(r=>r.reason==='duplicate'))throw conflict();
        const priorVersion=row.version-1;
        const threadDigest=closureDigest(actor,{...row,version:priorVersion},notes);
        const commandDigest=createHash('sha256').update(JSON.stringify(['hoa-case-duplicate-close-v1',actor.tenantId,actor.userId,id,priorVersion,h.targetId,h.targetVersion,threadDigest,h.requestId])).digest('hex');
        if(commandDigest!==h.commandDigest)throw conflict();
        const relations=(await client.query<{data:Record<string,unknown>;created_by_user_id:string}>(`SELECT data,created_by_user_id FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type='private_hoa_case_duplicate_link_v1' AND status='recorded' AND deleted_at IS NULL
          AND data->>'sourceId'=$3 AND data->>'sourceVersion'=$4 LIMIT 2 FOR SHARE`,[actor.tenantId,propertyModuleSlug,id,String(priorVersion)])).rows;
        const link=relations[0]?.data;
        if(relations.length!==1||!link||relations[0].created_by_user_id!==actor.userId||link.actorId!==actor.userId||link.targetId!==target.case_id||
          link.targetVersion!==h.targetVersion||link.sourceVersion!==priorVersion||typeof link.requestId!=='string')throw conflict();
        const linkDigest=createHash('sha256').update(JSON.stringify(['hoa-case-duplicate-link-v1',actor.tenantId,actor.userId,id,priorVersion-1,target.case_id,h.targetVersion,link.requestId])).digest('hex');
        if(link.digest!==linkDigest||h.linkDigest!==linkDigest)throw conflict();
        return {closedReport:receipt(row),relatedAtClosureVersion:h.targetVersion,relatedNow:{id:target.case_id,status:target.status,version:target.version}};
      });
    },

    async decideClosureRequest(actor:PropertyActor,id:string,expectedVersion:number,digest:string,requestId:string,decision:'close'|'continue',reason:string){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,id,true);
        if(!(await canReview(client,actor,row)))throw absent();
        if(row.status!=='under_review'||row.version!==expectedVersion||!row.reporter_id||!await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw conflict();
        await member(client,actor.tenantId,row.reporter_id);
        const notes=await caseFollowups(client,actor.tenantId,id);
        if(notes.length>50||!currentClosureRequests(actor,row,notes).some(item=>item.id===requestId)||closureDigest(actor,row,notes)!==digest)throw conflict();
        const status=decision==='close'?'closed':'under_review';
        const update=(decision==='close'?'Closure request reviewed; report closed. ':'Closure request reviewed; report remains open. ')+reason;
        const {rows}=await client.query<Row>(`UPDATE hoa_private_cases SET status=$3,public_note=$4,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,status,version,public_note`,[actor.tenantId,id,status,update]);
        await log(client,actor,'review_updated',row.unit_id,rows[0]);
        return receipt(rows[0]);
      });
    },

    async readResidentReceipt(actor: PropertyActor, id: string) {
      return transaction(actor,async client=>{
        const row = await find(client,actor.tenantId,id);
        if (row.reporter_id !== actor.userId || !(await resident(client,actor.tenantId,row.unit_id,actor.userId))) throw absent();
        return receipt(row);
      });
    },

    async residentWorkspace(actor: PropertyActor) {
      return transaction(actor,async client=>{
        const units = await client.query<{id:string;property:string;code:string}>(`
          SELECT u.id,u.data->>'propertyName' AS property,u.data->>'unitCode' AS code
          FROM hoa_case_residents r JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
          WHERE r.tenant_id=$1 AND r.user_id=$2 AND r.active AND u.deleted_at IS NULL
            AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active'
          ORDER BY property,code,u.id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        const reports = await client.query<Row>(`
          SELECT c.case_id,c.status,c.version,c.public_note
          FROM hoa_private_cases c
          JOIN hoa_case_residents r ON r.tenant_id=c.tenant_id AND r.unit_id=c.unit_id AND r.user_id=c.reporter_id
          JOIN module_workflow_items u ON u.id=r.unit_id AND u.tenant_id=r.tenant_id
          WHERE c.tenant_id=$1 AND c.reporter_id=$2 AND r.active AND u.deleted_at IS NULL
            AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active'
          ORDER BY c.created_at DESC,c.case_id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        return { units:units.rows, reports:reports.rows.map(receipt) };
      });
    },

    async reviewerWorkspace(actor: PropertyActor) {
      return transaction(actor,async client=>{
        if ((await member(client,actor.tenantId,actor.userId))==='viewer') throw absent();
        const { rows } = await client.query<Row>(`
          SELECT c.case_id,c.status,c.version,c.public_note FROM hoa_private_cases c
          WHERE c.tenant_id=$1 AND c.reviewer_id=$2 AND c.reporter_id IS DISTINCT FROM $2
            AND NOT EXISTS (SELECT 1 FROM hoa_case_residents r
              WHERE r.tenant_id=c.tenant_id AND r.unit_id=c.unit_id AND r.user_id=$2 AND r.active)
          ORDER BY (c.status='closed'),c.updated_at DESC,c.case_id LIMIT 100
        `,[actor.tenantId,actor.userId]);
        return { assigned:rows.map(receipt) };
      });
    },

    async routingOptions(actor:PropertyActor) {
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        const units=await client.query<{id:string;name:string}>(`
          SELECT id, concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
          ORDER BY name,id LIMIT 250
        `,[actor.tenantId]);
        const people=await client.query<{id:string;name:string;role:Role}>(`
          SELECT u.id,u.name,m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.user_id<>$2 AND u.status='active' AND u.deleted_at IS NULL
          ORDER BY u.name,u.id LIMIT 250
        `,[actor.tenantId,actor.userId]);
        const option=({id,name}:{id:string;name:string})=>({id,name});
        return {
          units:units.rows,
          residents:people.rows.filter(p=>p.role==='member'||p.role==='viewer').map(option),
          reviewers:people.rows.filter(p=>p.role!=='viewer').map(option),
        };
      });
    },

    async listRoutingQueue(actor: PropertyActor,needsReviewer=false,unavailableReviewer=false) {
      if (!actor.manager) throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        if(unavailableReviewer){
          const {rows}=await client.query<Row & {created_at:Date}>(`
            SELECT c.case_id,c.status,c.version,c.reviewer_id,c.created_at
            FROM hoa_private_cases c JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id
              AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
            WHERE c.tenant_id=$1 AND c.status!='closed' AND c.reviewer_id IS NOT NULL
              AND (NOT EXISTS(SELECT 1 FROM tenant_users m JOIN users p ON p.id=m.user_id
                WHERE m.tenant_id=c.tenant_id AND m.user_id=c.reviewer_id AND m.role<>'viewer' AND p.status='active' AND p.deleted_at IS NULL)
                OR EXISTS(SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
                  WHERE a.tenant_id=c.tenant_id AND a.user_id=c.reviewer_id AND m.slug='hoa-property-management' AND m.archived_at IS NULL AND a.access_level='viewer'))
            ORDER BY c.created_at,c.case_id LIMIT 100
          `,[actor.tenantId]);
          return rows.map(row=>({id:row.case_id,status:row.status,version:row.version,reviewerId:row.reviewer_id,update:null,receivedAt:row.created_at.toISOString()}));
        }
        if(needsReviewer){
          const {rows}=await client.query<Pick<Row,'case_id'|'status'|'version'>&{created_at:Date}>(`
            SELECT c.case_id,c.status,c.version,c.created_at FROM hoa_private_cases c
            JOIN module_workflow_items u ON u.id=c.unit_id AND u.tenant_id=c.tenant_id
              AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
            WHERE c.tenant_id=$1 AND c.status!='closed' AND c.reviewer_id IS NULL
            ORDER BY c.created_at,c.case_id LIMIT 100
          `,[actor.tenantId]);
          return rows.map(row=>({id:row.case_id,status:row.status,version:row.version,reviewerId:null,update:null,receivedAt:row.created_at.toISOString()}));
        }
        const { rows } = await client.query<Row>(`
          SELECT case_id,status,version,public_note,reviewer_id FROM hoa_private_cases
          WHERE tenant_id=$1 AND status!='closed' ORDER BY created_at DESC,case_id LIMIT 100
        `,[actor.tenantId]);
        return rows.map(row=>({ ...receipt(row), reviewerId:row.reviewer_id }));
      });
    },

    async assignReviewer(actor: PropertyActor, id: string, expectedVersion: number, reviewerId: string|null, unavailablePrior?:string) {
      if (!actor.manager) throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        const row = await find(client,actor.tenantId,id,true);
        if ((row.status === 'closed' && reviewerId !== null) || row.version !== expectedVersion) throw conflict();
        if(unavailablePrior){
          if(row.status==='closed'||row.reviewer_id!==unavailablePrior||!reviewerId||reviewerId===unavailablePrior||
            !await activeUnit(client,actor.tenantId,row.unit_id,true))throw conflict();
          const old=await client.query<{role:Role;status:string;deleted_at:Date|null}>(`
            SELECT m.role,p.status,p.deleted_at FROM tenant_users m JOIN users p ON p.id=m.user_id
            WHERE m.tenant_id=$1 AND m.user_id=$2 FOR SHARE OF m,p
          `,[actor.tenantId,unavailablePrior]);
          if(old.rows.some(p=>p.role!=='viewer'&&p.status==='active'&&!p.deleted_at)){
            const view=await client.query(`SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
              WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL AND a.access_level='viewer' FOR SHARE OF a,m`,
              [actor.tenantId,unavailablePrior,propertyModuleSlug]);
            if(view.rows.length!==1)throw conflict();
          }
          const grant=await client.query(`SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
            WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL AND a.access_level IN ('user','manager') FOR SHARE OF a,m`,
            [actor.tenantId,reviewerId,propertyModuleSlug]);
          if(grant.rows.length!==1)throw absent();
        }
        if (reviewerId !== null) {
          const role = await member(client,actor.tenantId,reviewerId);
          if (role==='viewer' || reviewerId===row.reporter_id || reviewerId===actor.userId ||
              await hasResidencyConflict(client,actor.tenantId,row.unit_id,reviewerId)) throw absent();
        }
        if (reviewerId===row.reviewer_id) return {...receipt(row),reviewerId:row.reviewer_id};
        const updated = await client.query<Row>(`
          UPDATE hoa_private_cases SET reviewer_id=$3,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,status,version,public_note,reviewer_id
        `,[actor.tenantId,id,reviewerId]);
        await log(client,actor,reviewerId?'reviewer_assigned':'reviewer_removed',row.unit_id,updated.rows[0]);
        return {...receipt(updated.rows[0]),...(unavailablePrior?{update:null}:{}),reviewerId:updated.rows[0].reviewer_id};
      });
    },

    /** Route a selected queue of unresolved cases as one native transaction, without exposing their evidence. */
    async assignReviewerBatch(actor:PropertyActor,requestId:string,reviewerId:string,entries:{id:string;expectedVersion:number;expectedReviewerId?:string|null}[]){
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      if(entries.length<2||entries.length>20||new Set(entries.map(entry=>entry.id)).size!==entries.length)throw conflict();
      const ordered=[...entries].sort((a,b)=>a.id.localeCompare(b.id));
      const digest=createHash('sha256').update(JSON.stringify(['hoa-case-batch-v1',actor.tenantId,actor.userId,requestId,reviewerId,ordered])).digest('hex');
      const key=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
      const kind='private_hoa_case_batch_assignment_v1';
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.tenantId+':hoa-case-batch:'+requestId]);
        const role=await member(client,actor.tenantId,reviewerId);
        if(role==='viewer'||reviewerId===actor.userId)throw absent();
        const reviewerGrant=await client.query(`
          SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL
            AND a.access_level IN ('user','manager') FOR SHARE OF a,m
        `,[actor.tenantId,reviewerId,propertyModuleSlug]);
        if(reviewerGrant.rows.length!==1)throw absent();
        // A consistent lock order also serializes an ordinary single-case action with the batch.
        const rows:Row[]=[];
        for(const entry of ordered){
          const row=await find(client,actor.tenantId,entry.id,true);
          if(row.reporter_id===reviewerId||await hasResidencyConflict(client,actor.tenantId,row.unit_id,reviewerId))throw absent();
          if(!await activeUnit(client,actor.tenantId,row.unit_id,true))throw conflict();
          rows.push(row);
        }
        const existing=await client.query<{data:Record<string,unknown>;created_by_user_id:string|null;deleted_at:Date|null;status:string}>(`
          SELECT data,created_by_user_id,deleted_at,status FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'requestId'=$4 FOR SHARE
        `,[actor.tenantId,propertyModuleSlug,kind,requestId]);
        const result={requestId,reviewerId,assignments:ordered.map(entry=>({id:entry.id,version:entry.expectedVersion+1}))};
        if(existing.rows.length){
          const prior=existing.rows[0];
          if(existing.rows.length!==1||prior.deleted_at||prior.status!=='recorded'||prior.created_by_user_id!==actor.userId||
             prior.data.digest!==digest||rows.some((row,index)=>row.version!==ordered[index].expectedVersion+1||
               row.reviewer_id!==reviewerId||row.status==='closed'))throw conflict();
          return result;
        }
        // Existing callers omit expectedReviewerId and retain unassigned-only semantics.
        if(rows.some((row,index)=>row.status==='closed'||row.reviewer_id!==(ordered[index].expectedReviewerId??null)||
          row.reviewer_id===reviewerId||row.version!==ordered[index].expectedVersion))throw conflict();
        for(const row of rows){
          const updated=await client.query<Row>(`
            UPDATE hoa_private_cases SET reviewer_id=$3,version=version+1,updated_at=now()
            WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,version
          `,[actor.tenantId,row.case_id,reviewerId]);
          await log(client,actor,'reviewer_assigned',row.unit_id,updated.rows[0]);
        }
        // Private operational receipt binds retries to this specific batch, not another manager's assignment.
        await client.query(`
          INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES ($1,$2,$3,$4,$5,'Private case routing batch receipt','recorded',$6::jsonb)
        `,[key,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({requestId,digest})]);
        return result;
      });
    },

    /** Begin internal review of selected newly received assignments; never close or alter staff evidence. */
    async beginReviewBatch(actor:PropertyActor,requestId:string,entries:{id:string;expectedVersion:number}[]){
      if(entries.length<2||entries.length>20||new Set(entries.map(entry=>entry.id)).size!==entries.length)throw conflict();
      const ordered=[...entries].sort((a,b)=>a.id.localeCompare(b.id));
      const kind='private_hoa_case_review_begin_batch_v1';
      const update='A reviewer has begun reviewing your report.';
      const digest=createHash('sha256').update(JSON.stringify([kind,actor.tenantId,actor.userId,requestId,ordered])).digest('hex');
      const key=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
      return transaction(actor,async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.tenantId+':hoa-case-review-begin:'+requestId]);
        const reviewerGrant=await client.query(`
          SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL
            AND a.access_level IN ('user','manager') FOR SHARE OF a,m
        `,[actor.tenantId,actor.userId,propertyModuleSlug]);
        if(reviewerGrant.rows.length!==1)throw absent();
        const rows:Row[]=[];
        for(const entry of ordered){
          const row=await find(client,actor.tenantId,entry.id,true);
          if(!await canReview(client,actor,row))throw absent();
          if(!await activeUnit(client,actor.tenantId,row.unit_id,true))throw conflict();
          rows.push(row);
        }
        const existing=await client.query<{data:Record<string,unknown>;created_by_user_id:string|null;deleted_at:Date|null;status:string}>(`
          SELECT data,created_by_user_id,deleted_at,status FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND data->>'requestId'=$4 FOR SHARE
        `,[actor.tenantId,propertyModuleSlug,kind,requestId]);
        const result={requestId,reviews:ordered.map(entry=>({id:entry.id,version:entry.expectedVersion+1,status:'under_review' as const,update}))};
        if(existing.rows.length){
          const prior=existing.rows[0];
          if(existing.rows.length!==1||prior.deleted_at||prior.status!=='recorded'||prior.created_by_user_id!==actor.userId||
            prior.data.digest!==digest||rows.some((row,index)=>row.version!==ordered[index].expectedVersion+1||
               row.status!=='under_review'||row.public_note!==update))throw conflict();
          return result;
        }
        if(rows.some((row,index)=>row.status!=='received'||row.public_note!==null||row.version!==ordered[index].expectedVersion))throw conflict();
        for(const row of rows){
          const updated=await client.query<Row>(`
            UPDATE hoa_private_cases SET status='under_review',public_note=$3,version=version+1,updated_at=now()
            WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,version
          `,[actor.tenantId,row.case_id,update]);
          await log(client,actor,'review_updated',row.unit_id,updated.rows[0]);
        }
        await client.query(`
          INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES ($1,$2,$3,$4,$5,'Private case review start batch receipt','recorded',$6::jsonb)
        `,[key,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({requestId,digest})]);
        return result;
      });
    },

    async updateRepairProgress(actor:PropertyActor,entries:{id:string;expectedVersion:number;stage:RepairProgressStage}[]){
      if(entries.length<1||entries.length>20||new Set(entries.map(e=>e.id)).size!==entries.length)throw conflict();
      return transaction(actor,async client=>{
        const reviewerGrant=await client.query(`SELECT 1 FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND m.slug=$3 AND m.archived_at IS NULL AND a.access_level IN ('user','manager') FOR SHARE OF a,m`,[actor.tenantId,actor.userId,propertyModuleSlug]);
        if(reviewerGrant.rows.length!==1)throw absent();
        const checked=[];
        for(const entry of [...entries].sort((a,b)=>a.id.localeCompare(b.id))){
          const row=await find(client,actor.tenantId,entry.id,true),update=repairProgressUpdates[entry.stage];
          if(!await canReview(client,actor,row))throw absent();
          if(row.status!=='under_review'||row.version!==entry.expectedVersion||!update||row.public_note===update||!row.reporter_id||!await activeUnit(client,actor.tenantId,row.unit_id,true)||!await resident(client,actor.tenantId,row.unit_id,row.reporter_id))throw conflict();
          checked.push({row,update});
        }
        const reports=[];
        for(const {row,update} of checked){
          const saved=await client.query<Row>(`UPDATE hoa_private_cases SET public_note=$3,version=version+1,updated_at=now()
            WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,status,version,public_note`,[actor.tenantId,row.case_id,update]);
          if(!saved.rows[0])throw conflict();
          await log(client,actor,'review_updated',row.unit_id,saved.rows[0]);reports.push(receipt(saved.rows[0]));
        }
        return {reports};
      });
    },
    reviewAcceptedOperationalMaintenance(actor:PropertyActor,id:string){return transaction(actor,async client=>{const context=await nativeReviewContext(client,actor,id);return context.receipt??context.review!;});},
    recordAcceptedOperationalMaintenance(actor:PropertyActor,id:string,input:{workId:string;workVersion:number;workDigest:string;sourceVersion:number;reviewDigest:string}){
      return transaction(actor,async client=>{
        const context=await nativeReviewContext(client,actor,id),current=context.receipt??context.review!;
        if(current.workId!==input.workId||current.workVersion!==input.workVersion||current.workDigest!==input.workDigest||current.sourceVersion!==input.sourceVersion||current.reviewDigest!==input.reviewDigest)throw conflict();
        if(context.receipt)return {created:false,receipt:context.receipt};
        const review=context.review!,row=context.row;
        const updated=(await client.query<Row>(`UPDATE hoa_private_cases SET public_note=$3,version=version+1,updated_at=now() WHERE tenant_id=$1 AND case_id=$2 AND version=$4 AND reviewer_id=$5 AND status='under_review' RETURNING case_id,version,status,public_note`,[actor.tenantId,id,review.preview,review.sourceVersion,actor.userId])).rows[0];
        if(!updated||updated.version!==review.sourceVersion+1)throw conflict();
        await log(client,actor,'review_updated',row.unit_id,updated);
        await client.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private accepted native maintenance review status','recorded',$6::jsonb)`,[context.key,actor.tenantId,actor.userId,propertyModuleSlug,nativeReviewUpdateKind,JSON.stringify({caseId:id,workId:input.workId,workDigest:input.workDigest,sourceVersion:input.sourceVersion,publishedVersion:updated.version,reviewDigest:input.reviewDigest,grantPin:context.grantPin,publicHash:nativeReviewHash(review.preview)})]);
        return {created:true,receipt:{state:'published' as const,caseId:id,workId:review.workId,workVersion:review.workVersion,workDigest:review.workDigest,sourceVersion:review.sourceVersion,publishedVersion:updated.version,reviewDigest:review.reviewDigest,current:true}};
      });
    },
    createOperationalMaintenance(actor:PropertyActor,id:string,input:{expectedVersion:number;title:string;description:string;category:string;priority:string;dueDate:string},recover=false){
      if(!actor.manager)throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
      return transaction(actor,async client=>{
        await assertRouting(client,actor);
        const role=await member(client,actor.tenantId,actor.userId),access=await resolveTenantModuleAccess(actor.userId,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
        if(role==='viewer'||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(role)))throw new PropertyCaseError('HOA_MANAGER_REQUIRED');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
        const row=await find(client,actor.tenantId,id,true);
        if(!await canReview(client,actor,row)||!row.unit_id||!await activeUnit(client,actor.tenantId,row.unit_id,true))throw absent();
        const kind=caseMaintenanceKind,marker=caseMaintenanceKey(actor.tenantId,id);
        const digest=createHash('sha256').update(JSON.stringify([kind,actor.tenantId,id,actor.userId,input.expectedVersion,input.title,input.description,input.category,input.priority,input.dueDate])).digest('hex');
        const prior=(await client.query<{data:{digest?:string;workId?:string;unitId?:string};created_by_user_id:string|null;status:string;version:number;deleted_at:Date|null}>(
          'SELECT data,created_by_user_id,status,version,deleted_at FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type=$4 FOR SHARE',[marker,actor.tenantId,propertyModuleSlug,kind])).rows[0];
        if(prior){
          if(prior.created_by_user_id!==actor.userId||prior.status!=='recorded'||prior.version!==1||prior.deleted_at||prior.data.digest!==digest||prior.data.unitId!==row.unit_id||!prior.data.workId)throw conflict();
          const work=(await client.query<{id:string;status:string}>(`SELECT id,status FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug=$3 AND item_type='industry_v1:maintenance' AND deleted_at IS NULL AND data->>'unitId'=$4 FOR SHARE`,[prior.data.workId,actor.tenantId,propertyModuleSlug,row.unit_id])).rows[0];
          if(!work)throw conflict();
          return {created:false,receipt:{caseId:id,sourceVersion:input.expectedVersion,workId:work.id,workStatus:work.status}};
        }
        if(recover||row.status!=='under_review'||row.version!==input.expectedVersion)throw conflict();
        // Only a separately authored operational scope may enter the wider ordinary work desk.
        if([row.description,row.internal_note,row.public_note].some(value=>!!value&&(input.title===value||input.description===value)))throw conflict();
        let data;try{data=propertyContract.maintenance.parse({unitId:row.unit_id,category:input.category,priority:input.priority,description:input.description,dueDate:input.dueDate,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});propertyContract.maintenance.validateState({status:'reported',data});}catch{throw conflict();}
        const duplicate=await client.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:maintenance' AND deleted_at IS NULL AND status<>'accepted' AND data->>'unitId'=$3 AND data->>'dueDate'=$4 AND data->>'category'=$5 AND data->>'description'=$6 LIMIT 1`,[actor.tenantId,propertyModuleSlug,row.unit_id,input.dueDate,input.category,input.description]);
        if(duplicate.rows.length)throw conflict();
        const workId=randomUUID();
        await client.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,'industry_v1:maintenance',$5,'reported',$6::jsonb)`,[workId,actor.tenantId,actor.userId,propertyModuleSlug,input.title,JSON.stringify(data)]);
        await client.query(`INSERT INTO activity_feed(tenant_id,user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,'industry_v1:maintenance',$4,$5::jsonb)`,[actor.tenantId,actor.userId,propertyModuleSlug+'_industry_created',workId,JSON.stringify({moduleSlug:propertyModuleSlug,status:'reported'})]);
        await client.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Private repair report maintenance origin','recorded',$6::jsonb)`,[marker,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({digest,workId,unitId:row.unit_id,sourceVersion:row.version})]);
        return {created:true,receipt:{caseId:id,sourceVersion:input.expectedVersion,workId,workStatus:'reported'}};
      });
    },
    async readReview(actor: PropertyActor, id: string) {
      return transaction(actor,async client=>{
        const row = await find(client,actor.tenantId,id);
        if (!(await canReview(client,actor,row))) throw absent();
        const ordinaryManager=actor.manager&&!await isPropertyPortalOnly(client,actor.tenantId,actor.userId)&&await activeUnit(client,actor.tenantId,row.unit_id);
        let maintenanceLink:{workId:string|null;workStatus:string;canReviewAccepted?:true}|undefined;
        if(ordinaryManager){
          const origin=(await client.query<{work_id:string|null;work_status:string|null;creator:string|null}>(`SELECT w.id AS work_id,w.status AS work_status,m.created_by_user_id AS creator FROM module_workflow_items m
            LEFT JOIN module_workflow_items w ON w.id::text=m.data->>'workId' AND w.tenant_id=m.tenant_id AND w.module_slug=m.module_slug
              AND w.item_type='industry_v1:maintenance' AND w.deleted_at IS NULL AND w.created_by_user_id=m.created_by_user_id AND w.data->>'unitId'=$5
              AND m.status='recorded' AND m.version=1 AND m.deleted_at IS NULL AND m.data->>'unitId'=$5
            WHERE m.id=$1 AND m.tenant_id=$2 AND m.module_slug=$3 AND m.item_type=$4`,[caseMaintenanceKey(actor.tenantId,id),actor.tenantId,propertyModuleSlug,caseMaintenanceKind,row.unit_id])).rows[0];
          if(origin)maintenanceLink={workId:origin.work_id,workStatus:origin.work_status??'unavailable',...(origin.work_status==='accepted'&&origin.creator===actor.userId?{canReviewAccepted:true as const}:{})};
        }
        return { ...receipt(row), description:row.description, internalNote:row.internal_note,
          ...(row.status!=='closed'&&await activeUnit(client,actor.tenantId,row.unit_id)?{canReturnToRouting:true as const}:{}),
          ...(maintenanceLink?{maintenanceLink}:ordinaryManager&&row.status==='under_review'?{canCreateMaintenance:true as const}:{}) };
      });
    },

    async returnReviewToRouting(actor:PropertyActor,id:string,expectedVersion:number){
      return transaction(actor,async client=>{
        const row=await find(client,actor.tenantId,id,true);
        const key=returnKey(actor,id,expectedVersion);
        const result={id,version:expectedVersion+1,returnedToRouting:true as const};
        const stored=await client.query<{status:string;data:Record<string,unknown>;created_by_user_id:string|null;deleted_at:Date|null}>(`
          SELECT status,data,created_by_user_id,deleted_at FROM module_workflow_items
          WHERE tenant_id=$1 AND id=$2 AND module_slug=$3 AND item_type=$4
        `,[actor.tenantId,key,propertyModuleSlug,reviewerReturnKind]);
        const prior=stored.rows[0];
        if(prior){
          if(prior.status!=='recorded'||prior.deleted_at||prior.created_by_user_id!==actor.userId||prior.data?.caseId!==id||
            prior.data?.expectedVersion!==expectedVersion||prior.data?.returnedVersion!==result.version||row.version<result.version)throw conflict();
          return {created:false,receipt:result};
        }
        if(!await canReview(client,actor,row))throw absent();
        if(row.status==='closed'||row.version!==expectedVersion||!await activeUnit(client,actor.tenantId,row.unit_id,true))throw conflict();
        const updated=await client.query<Row>(`
          UPDATE hoa_private_cases SET reviewer_id=NULL,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,version
        `,[actor.tenantId,id]);
        await log(client,actor,'reviewer_removed',row.unit_id,updated.rows[0]);
        // Keep only the redacted actor-bound receipt: a lost reply must not require access to released evidence.
        await client.query(`
          INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES ($1,$2,$3,$4,$5,'Private case reviewer return receipt','recorded',$6::jsonb)
        `,[key,actor.tenantId,actor.userId,propertyModuleSlug,reviewerReturnKind,
          JSON.stringify({caseId:id,expectedVersion,returnedVersion:result.version})]);
        return {created:true,receipt:result};
      });
    },

    async updateReview(actor: PropertyActor, id:string, expectedVersion:number, status:'under_review'|'closed', update:string, internalNote:string|null,
      thread:{enabled?:boolean;reviewedDigest?:string}={}) {
      return transaction(actor,async client=>{
        const row = await find(client,actor.tenantId,id,true);
        if (!(await canReview(client,actor,row))) throw absent();
        if (row.version !== expectedVersion || row.status === 'closed' || (status==='closed' && row.status!=='under_review')) throw conflict();
        if(status==='closed'){
          // The same case row lock serializes new resident notes and closure.
          // Do not silently bypass already durable notes if their UI is disabled.
          const table=thread.enabled||(await client.query<{present:boolean}>(
            "SELECT to_regclass('hoa_case_followups') IS NOT NULL AS present")).rows[0]?.present;
          const notes=table?await caseFollowups(client,actor.tenantId,id):[];
          if(notes.length>50||(notes.length?(!thread.enabled||thread.reviewedDigest!==closureDigest(actor,row,notes)):
            thread.reviewedDigest!==undefined))throw conflict();
        }else if(thread.reviewedDigest!==undefined)throw conflict();
        const { rows } = await client.query<Row>(`
          UPDATE hoa_private_cases SET status=$3,public_note=$4,internal_note=$5,version=version+1,updated_at=now()
          WHERE tenant_id=$1 AND case_id=$2 RETURNING case_id,status,version,public_note
        `,[actor.tenantId,id,status,update,internalNote]);
        await log(client,actor,'review_updated',row.unit_id,rows[0]);
        return receipt(rows[0]);
      });
    },
  };
}
