import type {FastifyInstance,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {db} from '../db.js';
import {requireTenantAdmin,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {authorizeNinjamationSync} from '../lib/ninjamation-sync.js';
import {appendActivityEvent} from '../lib/shared-usage-activity.js';
import {resolveReviewedCatalog,adoptionInput,reviewedPlatformCatalog} from '../lib/ninjamation-reviewed-catalog.js';
import {sha256} from '../lib/ninjamation.js';

const base='/v1/modules/ninjamation/product/reviewed-catalog';
const read=[requireTenantModuleAccess('ninjamation')],write=[...read,requireTenantModuleWriteAccess,requireTenantAdmin];
function scope(request:FastifyRequest){
 const r=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
 return {tenantId:r.tenantContext.tenantId,userId:r.user.id,normal:!r.tenantContext.viaPlatformRole};
}
type CatalogEntry=ReturnType<typeof resolveReviewedCatalog>[number];
type ReadTx=Pick<typeof db,'execute'>;
async function existingEdition(tx:ReadTx,tenantId:string,entry:CatalogEntry,lock=false){
 const {evidence,manifestDigest}=entry;
 const prior=await tx.execute(sql`SELECT s.id,s.status,s.sync_state,s.source_commit,s.source_blob_sha,s.source_content_sha256,
   s.current_version_number,s.approved_at,s.approved_by_user_id,s.deleted_at,v.id AS version_id,v.content,v.content_sha256,v.provenance_json
   FROM ninjamation_scripts s JOIN ninjamation_script_versions v ON v.tenant_id=s.tenant_id AND v.script_id=s.id AND v.version_number=s.current_version_number
   WHERE s.tenant_id=${tenantId} AND s.source='catalog_import' AND s.source_repository=${evidence.repository} AND s.source_path=${evidence.path}
   ${lock?sql`FOR UPDATE OF s`:sql``}`);
 if(!prior.rows.length)return {state:'available' as const};
 const row=prior.rows[0],provenance=row.provenance_json as {reviewedCatalogDigest?:string};
 if(prior.rows.length!==1||row.deleted_at||row.current_version_number!==1||row.status!=='approved'||row.sync_state!=='active'||!row.approved_at||row.source_commit!==evidence.commit||row.source_blob_sha!==evidence.blob||
    row.source_content_sha256!==evidence.contentSha256||row.content_sha256!==evidence.contentSha256||typeof row.content!=='string'||sha256(row.content)!==evidence.contentSha256||
    provenance?.reviewedCatalogDigest!==manifestDigest)return {state:'conflict' as const};
 const witness=await tx.execute(sql`SELECT id FROM ninjamation_reviews WHERE tenant_id=${tenantId} AND script_id=${String(row.id)} AND script_version_id=${String(row.version_id)}
   AND reviewer_user_id=${String(row.approved_by_user_id)} AND decision='approved' AND note=${'Tenant administrator adopted exact platform-reviewed edition '+manifestDigest+'; independent review reference '+evidence.review.reference} LIMIT 2`);
 if(witness.rows.length!==1)return {state:'conflict' as const};
 return {state:'adopted' as const,scriptId:String(row.id)};
}
// Test fixtures pass synthetic entries at app construction only; production
// registration supplies no entries and uses the immutable release manifest.
export function registerNinjamationReviewedCatalogRoutes(app:FastifyInstance,entries:readonly unknown[]=reviewedPlatformCatalog){
 const catalog=resolveReviewedCatalog(entries);
 app.get(base,{preHandler:read},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');const a=scope(request);
  const listed=[];
  for(const entry of catalog){
   const {script,evidence,manifestDigest}=entry;
   const adopted=a.normal?await db.transaction(async tx=>{
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    return existingEdition(tx,a.tenantId,entry);
   }):{state:'conflict' as const};
   listed.push({name:script.sourceDisplayName,path:evidence.path,commit:evidence.commit,
    contentSha256:evidence.contentSha256,license:evidence.review.license,reviewReference:evidence.review.reference,manifestDigest,
    adoptionState:adopted.state,...(adopted.state==='adopted'?{adoptedScriptId:adopted.scriptId}:{})});
  }
  return {tenantId:a.tenantId,entries:listed};
 });
 // The release-owned, independently reviewed catalog is already approved for
 // read-only redistribution. Organization adoption is needed for native
 // workflow records, not for an authorized member to inspect the exact bytes.
 app.get(base+'/:manifestDigest/source',{preHandler:read},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const a=scope(request),digest=(request.params as {manifestDigest?:unknown}).manifestDigest;
  if(!a.normal||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
    Object.keys((request.query??{}) as object).length)return reply.code(404).send({error:'Exact reviewed edition is not available.'});
  const entry=catalog.find(row=>row.manifestDigest===digest);
  if(!entry||sha256(entry.script.content)!==entry.evidence.contentSha256)return reply.code(404).send({error:'Exact reviewed edition is not available.'});
  return {tenantId:a.tenantId,manifestDigest:digest,contentSha256:entry.evidence.contentSha256,commit:entry.evidence.commit,
    path:entry.evidence.path,license:entry.evidence.review.license,reviewReference:entry.evidence.review.reference,
    fileName:entry.script.fileName,content:entry.script.content,executionEnabled:false,organizationAdoptionRequiredForRunbook:true};
 });
 app.post(base+'/adopt',{preHandler:write,bodyLimit:2048},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');const a=scope(request),input=adoptionInput.safeParse(request.body);
  if(!a.normal)return reply.code(403).send({error:'Current organization administrator required.'});
  if(!input.success)return reply.code(400).send({error:'Confirm an exact reviewed edition.'});
  const entry=catalog.find(row=>row.manifestDigest===input.data.manifestDigest);
  if(!entry)return reply.code(404).send({error:'Exact reviewed edition is not available.'});
  const {script,evidence,manifestDigest}=entry;
  const result=await db.transaction(async tx=>{
   const module=await tx.execute(sql`SELECT id FROM modules WHERE slug='ninjamation' LIMIT 1`);
   if(!module.rows[0])return null;
   const moduleId=String(module.rows[0].id);
   await authorizeNinjamationSync({...a,moduleId},tx);
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'scriptops-reviewed:'+a.tenantId+':'+evidence.path},0))`);
   const prior=await existingEdition(tx,a.tenantId,entry,true);
   if(prior.state==='conflict')return null;
   if(prior.state==='adopted')return {scriptId:prior.scriptId,created:false};
   const inserted=await tx.execute(sql`INSERT INTO ninjamation_scripts(tenant_id,created_by_user_id,owner_user_id,approved_by_user_id,name,source_display_name,description,
      language,category,source,risk_tier,status,approved_at,file_name,tags,source_repository,source_branch,source_path,source_commit,source_blob_sha,source_content_sha256,source_license,sync_state)
     VALUES (${a.tenantId},${a.userId},${a.userId},${a.userId},${script.persistedName},${script.sourceDisplayName},${script.description},${script.language},${script.category},'catalog_import','low','approved',NOW(),${script.fileName},${JSON.stringify(script.tags)}::jsonb,
       ${evidence.repository},${evidence.branch},${evidence.path},${evidence.commit},${evidence.blob},${evidence.contentSha256},${evidence.review.license},'active') ON CONFLICT DO NOTHING RETURNING id`);
   if(!inserted.rows[0])return null;
   const id=String(inserted.rows[0].id);
   const version=await tx.execute(sql`INSERT INTO ninjamation_script_versions(tenant_id,script_id,version_number,content,content_sha256,static_analysis,created_by_user_id,provenance_json,source_commit,source_blob_sha,safety_status)
    VALUES (${a.tenantId},${id},1,${script.content},${evidence.contentSha256},${script.staticAnalysis},${a.userId},${{...evidence,reviewedCatalogDigest:manifestDigest}},${evidence.commit},${evidence.blob},'admin_reviewed') RETURNING id`);
   await tx.execute(sql`INSERT INTO ninjamation_reviews(tenant_id,script_id,script_version_id,reviewer_user_id,decision,note)
     VALUES (${a.tenantId},${id},${String(version.rows[0].id)},${a.userId},'approved',${'Tenant administrator adopted exact platform-reviewed edition '+manifestDigest+'; independent review reference '+evidence.review.reference})`);
   await appendActivityEvent({tenantId:a.tenantId,moduleId,actorUserId:a.userId,objectType:'ninjamation_script',objectId:id,eventType:'catalog.reviewed_adopted',
     summary:'Organization administrator adopted a platform-reviewed script edition.',metadata:{manifestDigest,contentSha256:evidence.contentSha256},correlationId:request.id},tx);
   return {scriptId:id,created:true};
  }).catch(error=>{if((error as {code?:string}).code==='NINJAMATION_SYNC_AUTHORITY_REVOKED')return null;throw error;});
  if(!result)return reply.code(409).send({error:'The exact edition or current authorization could not be confirmed. Existing scripts were not changed.'});
  return reply.code(result.created?201:200).send({tenantId:a.tenantId,manifestDigest,scriptId:result.scriptId,created:result.created});
 });
}
