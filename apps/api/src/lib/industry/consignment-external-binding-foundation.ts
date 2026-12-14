import {consignorPreviewArchive} from './consignment-document-preview.js';
import {authorizeSelfStockRead,summarizeSelfStock} from './consignment-self-stock-policy.js';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

// UNMOUNTED CS-15 foundation. There is no production external-claim
// provider, staff auth hook, route, self-service read, token or invite.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const nativeSlug='consignment',privateSlug='consignment-private-binding-foundation';
const stateType='private_consignor_binding_state_v1',eventType='private_consignor_binding_event_v1';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const knownVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
export type TrustedConsignorSubject={tenantId:string;userId:string;kind:'consignment_external';active:boolean;sourceVersion:number};
export type TrustedConsignorSubjectReader=(tx:Tx,scope:{tenantId:string;userId:string})=>Promise<TrustedConsignorSubject|null>;
type Command={action:'activate'|'revoke';userId:string;consignorId:string;expectedVersion:number;bindingId:string|null;reference:string};
const fail=(status:400|403|404|409,error:string)=>({ok:false as const,status,error});
const rows=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,privateSlug),isNull(items.deletedAt)];

export function parseUnexposedConsignorBinding(raw:unknown):Command|null{
  const fields=['action','userId','consignorId','expectedVersion','bindingId','reference','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))return null;
  const r=raw as Record<string,unknown>;
  if(!id(r.userId)||!id(r.consignorId)||typeof r.reference!=='string'||r.reviewed!==true)return null;
  const reference=r.reference.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{3,79}$/.test(reference))return null;
  if(r.action==='activate'&&r.bindingId===null&&r.expectedVersion===0)
    return {action:r.action,userId:r.userId,consignorId:r.consignorId,expectedVersion:0,bindingId:null,reference};
  if(r.action==='revoke'&&id(r.bindingId)&&knownVersion(r.expectedVersion))
    return {action:r.action,userId:r.userId,consignorId:r.consignorId,expectedVersion:r.expectedVersion,bindingId:r.bindingId,reference};
  return null;
}
export function isExactExternalClaim(claim:TrustedConsignorSubject|null,tenantId:string,userId:string){
  return Boolean(claim&&claim.kind==='consignment_external'&&claim.tenantId===tenantId&&claim.userId===userId&&knownVersion(claim.sourceVersion));
}
export function externalConsignorBlocksStaff(sticky:boolean, claim:TrustedConsignorSubject|null,tenantId:string,userId:string){
  // If not blocked, the *existing* signed staff authorization must still
  // run; this true/false result never grants anything and must stay scoped.
  return sticky||isExactExternalClaim(claim,tenantId,userId);
}
async function isTenantConsignmentManager(tx:Tx,tenantId:string,actorId:string){
  const result=await tx.execute(sql`
    SELECT m.user_id
      FROM tenant_users m JOIN tenants t ON t.id=m.tenant_id
      JOIN users u ON u.id=m.user_id
      JOIN tenant_modules tm ON tm.tenant_id=t.id
      JOIN modules mod ON mod.id=tm.module_id
      WHERE t.id=${tenantId} AND m.user_id=${actorId} AND m.role IN ('owner','admin')
        AND t.status='active' AND t.archived_at IS NULL
        AND u.status='active' AND u.deleted_at IS NULL
        AND mod.slug=${nativeSlug} AND mod.archived_at IS NULL AND mod.status IN ('active','live','beta')
        AND tm.status IN ('enabled','beta','trial','purchased')
        AND NOT EXISTS (
          SELECT 1 FROM tenant_user_module_access g
          WHERE g.tenant_id=t.id AND g.module_id=mod.id AND g.user_id=u.id AND g.access_level IN ('none','viewer')
        )
        AND (tm.allow_all_members OR EXISTS (
          SELECT 1 FROM tenant_user_module_access g
          WHERE g.tenant_id=t.id AND g.module_id=mod.id AND g.user_id=u.id
            AND g.access_level IN ('user','manager','module_user','module_admin')
        ))
      FOR SHARE OF m,t,u,tm,mod`);
  return result.rows.length===1;
}
async function eligibleExternalUser(tx:Tx,tenantId:string,userId:string){
  const result=await tx.execute(sql`SELECT target.id FROM users target JOIN tenants t ON t.id=${tenantId}
    WHERE target.id=${userId} AND target.status='active' AND target.deleted_at IS NULL AND target.platform_role='user'
      AND target.role='user' AND t.owner_user_id<>target.id
      AND NOT EXISTS(SELECT 1 FROM tenant_users m WHERE m.tenant_id=t.id AND m.user_id=target.id)
      AND NOT EXISTS(SELECT 1 FROM saas_workspaces w WHERE w.tenant_id=t.id AND w.owner_id=target.id)
      AND NOT EXISTS(SELECT 1 FROM saas_workspaces w JOIN workspace_memberships m ON m.workspace_id=w.id
        WHERE w.tenant_id=t.id AND m.user_id=target.id)
      AND NOT EXISTS(SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
        WHERE a.tenant_id=t.id AND a.user_id=target.id AND mod.slug=${nativeSlug} AND a.access_level<>'none')
    FOR SHARE OF target,t`);
  return result.rows.length===1;
}
const summary=(row:{id:string;version:number;status:string;data:Record<string,unknown>})=>({
  id:row.id,version:row.version,status:row.status,userId:row.data.userId,consignorId:row.data.consignorId,
});
async function writeAudit(tx:Tx,tenantId:string,actorId:string,command:Command,stateId:string,version:number,subjectVersion:unknown){
  const [entry]=await tx.insert(items).values({
    tenantId,createdByUserId:actorId,moduleSlug:privateSlug,itemType:eventType,status:'recorded',title:'Private consignor binding audit',
    data:{...command,stateId,resultVersion:version,subjectVersion:knownVersion(subjectVersion)?subjectVersion:null},
  }).returning({id:items.id});
  await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'private_consignor_binding_'+command.action,
    entityType:eventType,entityId:entry.id,metadata:{moduleSlug:privateSlug,stateId,version}});
}
/** Caller supplies the verified session subject; request JSON must never set it. */
export async function manageUnexposedConsignorBinding(scope:{tenantId:string;actorId:string},raw:unknown,readClaim:TrustedConsignorSubjectReader){
  const {tenantId,actorId}=scope,command=parseUnexposedConsignorBinding(raw);
  if(!id(tenantId)||!id(actorId)||!command)return fail(400,'Invalid binding command.');
  return db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'private-consignor-binding:'+tenantId},0))`);
    if(!await isTenantConsignmentManager(tx,tenantId,actorId))return fail(403,'A signed Consignment tenant owner or administrator is required.');
    const lane=rows(tenantId);
    const [prior]=await tx.select().from(items).where(and(...lane,eq(items.itemType,eventType),
      sql`${items.data}->>'reference' = ${command.reference}`)).limit(1);
    if(prior){
      if(prior.createdByUserId!==actorId||!Object.entries(command).every(([key,value])=>prior.data[key]===value))
        return fail(409,'This exact binding evidence reference is already used.');
      const [existing]=await tx.select().from(items).where(and(...lane,eq(items.itemType,stateType),
        eq(items.id,String(prior.data.stateId)))).limit(1);
      if(!existing||existing.version!==prior.data.resultVersion)
        return fail(409,'The original binding action has since changed. Read the current evidence rather than replaying it.');
      return {ok:true as const,replay:true,binding:summary(existing)};
    }
    if(command.action==='revoke'){
      const [current]=await tx.select().from(items).where(and(...lane,eq(items.itemType,stateType),eq(items.id,String(command.bindingId)),
        sql`${items.data}->>'userId' = ${command.userId}`,sql`${items.data}->>'consignorId' = ${command.consignorId}`)).limit(1);
      if(!current)return fail(404,'Binding not found.');
      if(current.status!=='active'||current.version!==command.expectedVersion)
        return fail(409,'Binding is no longer active at the reviewed version.');
      const [revoked]=await tx.update(items).set({status:'revoked',version:current.version+1,updatedAt:new Date()})
        .where(and(...lane,eq(items.id,current.id),eq(items.itemType,stateType),eq(items.status,'active'),eq(items.version,current.version))).returning();
      if(!revoked)return fail(409,'Binding changed. No scope was expanded.');
      await writeAudit(tx,tenantId,actorId,command,revoked.id,revoked.version,current.data.subjectVersion);
      return {ok:true as const,replay:false,binding:summary(revoked)};
    }
    const [party]=await tx.select({id:items.id}).from(items).where(and(
      eq(items.tenantId,tenantId),eq(items.moduleSlug,nativeSlug),eq(items.itemType,'industry_v1:consignor'),
      eq(items.id,command.consignorId),eq(items.status,'active'),isNull(items.deletedAt),
    )).limit(1).for('share');
    if(!party)return fail(404,'Native consignor not found.');
    const claim=await readClaim(tx,{tenantId,userId:command.userId});
    if(!claim?.active||!isExactExternalClaim(claim,tenantId,command.userId)||!await eligibleExternalUser(tx,tenantId,command.userId))
      return fail(409,'Only an explicitly flagged active external subject without staff membership or Consignment access qualifies.');
    const [known]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,stateType),
      sql`${items.data}->>'userId' = ${command.userId}`)).limit(1);
    if(known)return fail(409,'The subject already has binding evidence. Revocation is terminal in this foundation.');
    const [partyBinding]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,stateType),eq(items.status,'active'),
      sql`${items.data}->>'consignorId' = ${command.consignorId}`)).limit(1);
    if(partyBinding)return fail(409,'This consignor already has an active subject binding.');
    const [state]=await tx.insert(items).values({
      tenantId,createdByUserId:actorId,moduleSlug:privateSlug,itemType:stateType,status:'active',title:'Private consignor binding',
      data:{userId:command.userId,consignorId:command.consignorId,subjectVersion:claim.sourceVersion},
    }).returning();
    await writeAudit(tx,tenantId,actorId,command,state.id,state.version,claim.sourceVersion);
    return {ok:true as const,replay:false,binding:summary(state)};
  });
}
/** Criterion to deny only the Consignment staff lane; never a private portal entitlement. No call sites are mounted. */
export async function readUnexposedConsignmentStaffFence(scope:{tenantId:string;userId:string},readClaim:TrustedConsignorSubjectReader){
  if(!id(scope.tenantId)||!id(scope.userId))throw new Error('Invalid signed staff fence scope.');
  const {tenantId,userId}=scope;
  return db.transaction(async tx=>{
    // Even a revoked marker stays sticky. Do not filter by deleted_at here:
    // external identity must not silently become staff via a soft delete.
    const [sticky]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,privateSlug),
      eq(items.itemType,stateType),sql`${items.data}->>'userId' = ${userId}`)).limit(1);
    return sticky?'deny_consignment_staff_external' as const:
      externalConsignorBlocksStaff(false,await readClaim(tx,scope),tenantId,userId)?'deny_consignment_staff_external' as const:'use_existing_staff_auth' as const;
  },{isolationLevel:'repeatable read',accessMode:'read only'});
}

/** Dormant service only: scope must originate in verified session, never URL/body.
 * There is intentionally no arbitrary consignor or stock ID argument.
 * Claim provider and a global external-principal fence are launch prerequisites.
 */
async function withBoundConsignor<T>(scope:{tenantId:string;userId:string},readClaim:TrustedConsignorSubjectReader,
  project:(tx:Tx,consignorId:string)=>Promise<T>){
  const {tenantId,userId}=scope;
  const denied=()=>fail(404,'Consignor stock summary unavailable.');
  if(!id(tenantId)||!id(userId))return denied();
  return db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'private-consignor-binding:'+tenantId},0))`);
    const claim=await readClaim(tx,{tenantId,userId});
    if(!claim?.active||!isExactExternalClaim(claim,tenantId,userId)||!await eligibleExternalUser(tx,tenantId,userId))return denied();
    const access=await tx.execute(sql`select t.id from tenants t join tenant_modules tm on tm.tenant_id=t.id
      join modules m on m.id=tm.module_id where t.id=${tenantId} and t.status='active' and t.archived_at is null
      and m.slug=${nativeSlug} and m.status in ('active','live','beta') and m.archived_at is null
      and tm.status in ('enabled','beta','trial','purchased') for share of t,tm,m`);
    if(access.rows.length!==1)return denied();
    const bindings=await tx.select({tenantId:items.tenantId,status:items.status,data:items.data}).from(items)
      .where(and(...rows(tenantId),eq(items.itemType,stateType),sql`${items.data}->>'userId' = ${userId}`)).limit(2);
    const consignorId=authorizeSelfStockRead({tenantId,userId},claim,bindings.map(b=>({
      tenantId:b.tenantId,userId:typeof b.data.userId==='string'?b.data.userId:'',
      status:b.status,subjectVersion:b.data.subjectVersion,consignorId:b.data.consignorId,
    })));
    if(!consignorId)return denied();
    const [party]=await tx.select({id:items.id}).from(items).where(and(
      eq(items.tenantId,tenantId),eq(items.moduleSlug,nativeSlug),eq(items.itemType,'industry_v1:consignor'),
      eq(items.id,consignorId),eq(items.status,'active'),isNull(items.deletedAt))).for('share').limit(1);
    if(!party)return denied();
    return project(tx,consignorId);
  });
}
export async function readUnexposedConsignorSelfStock(scope:{tenantId:string;userId:string},readClaim:TrustedConsignorSubjectReader){
  const {tenantId}=scope;
  return withBoundConsignor(scope,readClaim,async(tx,consignorId)=>{
    // Group result is the only stock projection, even inside this service.
    const tallies=await tx.select({status:items.status,count:sql<number>`count(*)`.mapWith(Number)}).from(items).where(and(
      eq(items.tenantId,tenantId),eq(items.moduleSlug,nativeSlug),eq(items.itemType,'industry_v1:stock_item'),
      isNull(items.deletedAt),sql`${items.data}->>'consignorId' = ${consignorId}`)).groupBy(items.status);
    return {ok:true as const,summary:summarizeSelfStock(tallies)};
  });
}

/** Dormant boundary: the release reader must be trusted server state serialized with the
 * subject lock above, never a browser argument, manager preview or inferred identity. */
export type TrustedConsignorStatementRelease={
 tenantId:string;userId:string;consignorId:string;statementId:string;version:number;digest:string;active:boolean;
};
export type TrustedConsignorReleaseReader=(tx:Tx,key:{tenantId:string;userId:string;consignorId:string;statementId:string})=>Promise<TrustedConsignorStatementRelease|null>;
export async function readUnexposedConsignorReleasedStatement(scope:{tenantId:string;userId:string},
  statementId:string,readClaim:TrustedConsignorSubjectReader,readRelease:TrustedConsignorReleaseReader){
  const denied=()=>fail(404,'Consignor statement unavailable.');
  if(!id(statementId))return denied();
  return withBoundConsignor(scope,readClaim,async(tx,consignorId)=>{
    const {tenantId,userId}=scope;
    const release=await readRelease(tx,{tenantId,userId,consignorId,statementId});
    if(!release?.active||release.tenantId!==tenantId||release.userId!==userId||release.consignorId!==consignorId||
      release.statementId!==statementId||!knownVersion(release.version)||!/^[a-f0-9]{64}$/.test(release.digest))return denied();
    const [archive]=await tx.select({data:items.data}).from(items).where(and(
      eq(items.tenantId,tenantId),eq(items.moduleSlug,nativeSlug),eq(items.itemType,'industry_v1:period_statement'),
      eq(items.status,'closed'),eq(items.id,statementId),eq(items.version,release.version),isNull(items.deletedAt),
      sql`${items.data}->>'consignorId'=${consignorId}`,sql`${items.data}->>'sourceDigest'=${release.digest}`)).for('share').limit(1);
    const verified=archive&&consignorPreviewArchive(archive.data);
    if(!verified||verified.periodThrough>=new Date().toISOString().slice(0,10))return denied();
    const {month,periodStart,periodThrough,closingCents}=verified;
    return {ok:true as const,statement:{month,periodStart,periodThrough,closingCents}};
  });
}
