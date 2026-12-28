import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError} from '../lib/industry/property-cases.js';
import {propertyVisitProposalService,resolvePropertyVisitLocal} from '../lib/industry/property-vendor-visit-proposals.js';
import {manager,resident,type Scope,type Binding} from './property-resident-arc-intake-routes.js';

const base='/v1/modules/'+slug+'/resident-visit-availability';
const kind='private_hoa_resident_visit_availability_v1';
const appliedKind='private_hoa_resident_visit_preference_application_v1';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),version=z.number().int().positive().max(2147483646);
const choice=z.enum(['available','not_available','different_window']);
const disposition=z.enum(['reviewed','seek_new_window']);
const datetime=z.string().datetime();
const bind=z.object({unitId:id,unitVersion:version,membershipId:id,grantEpoch:z.string(),principalEpoch:z.string(),moduleGrantKey:digest}).strict();
const windowShape=z.object({revision:version,localStart:z.string().regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/),localEnd:z.string().regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/),zone:z.string().max(100)}).strict();
const preferredWindow=z.object({localStart:windowShape.shape.localStart,localEnd:windowShape.shape.localEnd}).strict();
const responseShape=z.object({id,choice,recordedAt:datetime,preferredWindow:preferredWindow.optional()}).strict();
const reviewShape=z.object({id,disposition,actorId:id,reviewedAt:datetime}).strict();
const stored=z.object({jobId:id,recipientId:id,sourceDigest:digest,binding:bind,window:windowShape,priorId:id.nullable(),expiresAt:datetime,releasedAt:datetime,
 response:responseShape.nullable(),review:reviewShape.nullable(),revokedAt:datetime.nullable(),revokedBy:id.nullable()}).strict();
const release=z.object({action:z.literal('release'),jobId:id,recipientId:id,grantId:id,sourceDigest:digest,priorId:id.nullable(),confirmed:z.literal(true)}).strict();
const review=z.object({action:z.literal('review'),jobId:id,recipientId:id,grantId:id,expectedVersion:version,responseId:id,reviewId:id,disposition,confirmed:z.literal(true)}).strict();
const revoke=z.object({action:z.literal('revoke'),jobId:id,recipientId:id,grantId:id,expectedVersion:version,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[release,review,revoke]);
const answer=z.object({grantId:id,expectedVersion:z.literal(1),responseId:id,choice,preferredWindow:preferredWindow.optional(),confirmed:z.literal(true)}).strict();
const empty=z.object({}).strict(),pair=z.object({jobId:id,recipientId:id}).strict();
type Row={id:string;status:string;version:number;created_by_user_id:string;data:unknown};
type Data=z.infer<typeof stored>;
type Window=z.infer<typeof windowShape>;
const service=propertyVisitProposalService(databasePool);
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND'),changed=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const exactBinding=(b:Binding)=>bind.parse({unitId:b.unitId,unitVersion:b.unitVersion,membershipId:b.membershipId,grantEpoch:b.grantEpoch,principalEpoch:b.principalEpoch,moduleGrantKey:b.moduleGrantKey});
const pilot=(t:string)=>process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_PILOT_TENANT_ID).success&&process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_PILOT_TENANT_ID===t;
function scope(r:FastifyRequest):Scope{
 const a=r as FastifyRequest&{tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean;authTokenFingerprint?:string};
 const c=a.tenantContext;if(!c||c.suspended||c.viaPlatformRole||!c.membershipRole||!a.authTokenFingerprint||!pilot(c.tenantId))throw missing();
 const portal=a.hoaPortalOnly===true;
 return {tenant:c.tenantId,actor:a.user.id,portal,manager:!portal&&(a.tenantModuleAccessLevel==='manager'||a.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(c.membershipRole)),level:a.tenantModuleAccessLevel};
}
async function tx<T>(fn:(db:PoolClient)=>Promise<T>){const db=await databasePool.connect();try{await db.query('BEGIN');const result=await fn(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
// A preference is intentionally not a vendor proposal. Resolve in the already verified
// property zone and refuse DST gaps/folds, unreasonable or identical windows.
function validPreference(pref:z.infer<typeof preferredWindow>,window:Window,recordedAt:number){
 if(pref.localEnd<=pref.localStart||pref.localStart===window.localStart&&pref.localEnd===window.localEnd)return false;
 const start=resolvePropertyVisitLocal(pref.localStart,window.zone),end=resolvePropertyVisitLocal(pref.localEnd,window.zone);
 if(!start||!end)return false;
 const a=Date.parse(start),b=Date.parse(end);
 return a>recordedAt&&a<=recordedAt+30*86400000&&b>a&&b-a<=12*3600000;
}
function parse(row:Row):Data{
 const d=stored.parse(row.data);
 const expected=1+Number(!!d.response)+Number(!!d.review)+Number(!!d.revokedAt);
 if(row.version!==expected||row.status!==(d.revokedAt?'revoked':'active')||!!d.revokedAt!==!!d.revokedBy||d.review&&!d.response||d.response?.preferredWindow&&(d.response.choice!=='different_window'||d.response.preferredWindow.localEnd<=d.response.preferredWindow.localStart)||
   Date.parse(d.expiresAt)<=Date.parse(d.releasedAt)||Date.parse(d.expiresAt)-Date.parse(d.releasedAt)>7*86400000)throw changed();
 return d;
}
const active=(row:Row,d:Data)=>row.status==='active'&&Date.parse(d.expiresAt)>Date.now();
async function source(db:PoolClient,s:Scope,jobId:string,recipientId:string){
 const native=await service.currentAcknowledgedVisit(db,{tenantId:s.tenant,userId:s.actor,manager:s.manager},jobId);
 if(!native)return null;
 const b=(await resident(db,s.tenant,recipientId,native.unitId))[0];if(!b)return null;
 const binding=exactBinding(b),window:Window={revision:native.revision,localStart:native.localStart,localEnd:native.localEnd,zone:native.zone};
 const who=(await db.query<{name:string}>("SELECT name FROM users WHERE id=$1 AND status='active' AND deleted_at IS NULL",[recipientId])).rows[0];if(!who)return null;
 return {binding,window,native,recipientName:who.name,unitLabel:b.label,expiresAt:new Date(Math.min(Date.now()+7*86400000,Date.parse(native.startAt))).toISOString(),
 sourceDigest:sha(['hoa-resident-visit-v1',s.tenant,jobId,recipientId,native,binding])};
}
type Proof=NonNullable<Awaited<ReturnType<typeof source>>>;
const same=(d:Data,p:Proof|null)=>!!p&&d.sourceDigest===p.sourceDigest&&sha(d.binding)===sha(p.binding)&&sha(d.window)===sha(p.window);
async function latest(db:PoolClient,t:string,jobId:string,recipientId:string){
 const rows=(await db.query<Row>("SELECT id,status,version,created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND deleted_at IS NULL AND data->>'jobId'=$4 AND data->>'recipientId'=$5 ORDER BY created_at DESC,id LIMIT 51 FOR UPDATE",[t,slug,kind,jobId,recipientId])).rows;
 if(rows.length>50)throw changed();
 const history=rows.map(row=>({row,data:parse(row)}));
 // Follow predecessor identity, not timestamps (same-day reissues can share a clock).
 const roots=history.filter(x=>!x.data.priorId);if(history.length&&roots.length!==1)throw changed();
 let prev=roots[0],n=prev?1:0;
 while(prev){const next=history.filter(x=>x.data.priorId===prev.row.id);if(next.length>1||n>history.length)throw changed();if(!next.length)break;prev=next[0];n++;}
 if(n!==history.length)throw changed();return prev??null;
}
async function byId(db:PoolClient,t:string,grantId:string){
 const q=await db.query<Row>('SELECT id,status,version,created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND deleted_at IS NULL',[t,slug,kind,grantId]);
 return q.rows[0]?{row:q.rows[0],data:parse(q.rows[0])}:null;
}
async function update(db:PoolClient,t:string,row:Row,data:Data,status=row.status){
 const q=await db.query<Row>('UPDATE module_workflow_items SET data=$1,status=$2,version=version+1,updated_at=now() WHERE tenant_id=$3 AND id=$4 AND module_slug=$5 AND item_type=$6 AND version=$7 AND deleted_at IS NULL RETURNING id,status,version,created_by_user_id,data',[data,status,t,row.id,slug,kind,row.version]);if(q.rows.length!==1)throw changed();return q.rows[0];
}
const safe=(row:Row,d:Data)=>({id:row.id,version:row.version,window:d.window,expiresAt:d.expiresAt,purpose:'Maintenance visit availability' as const,
 response:d.response,disposition:d.review?.disposition??null});
async function adminView(db:PoolClient,s:Scope,jobId:string,recipientId:string){
 await manager(db,s);const p=await source(db,s,jobId,recipientId);const old=await latest(db,s.tenant,jobId,recipientId);
 const valid=!!old&&active(old.row,old.data)&&same(old.data,p);
 return {tenantId:s.tenant,jobId,recipientId,source:p?{sourceDigest:p.sourceDigest,window:p.window,unitId:p.binding.unitId,unitLabel:p.unitLabel,recipientName:p.recipientName}:null,priorId:old?.row.id??null,
  canApplyPreference:!!valid&&!!old?.data.response?.preferredWindow&&old.data.review?.disposition==='seek_new_window',
  canRelease:!!p&&(!old||!active(old.row,old.data)),grant:old?{id:old.row.id,version:old.row.version,state:old.row.status==='revoked'?'revoked':valid?'current':'stale',
  exactByMe:old.row.created_by_user_id===s.actor,revokedByMe:old.data.revokedBy===s.actor,response:valid?old.data.response:null,review:valid?old.data.review:null}:null};
}
function failure(r:FastifyRequest,reply:FastifyReply,error:unknown){
 if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact availability fields.'});
 if(error instanceof PropertyCaseError){const status=error.code==='HOA_MANAGER_REQUIRED'?403:error.code==='HOA_CASE_CONFLICT'?409:404;return reply.code(status).send({error:status===409?'The exact proposal, grant or response changed. Recheck.':'This private availability request is unavailable.'});}
 r.log.error('HOA resident visit availability operation failed');return reply.code(503).send({error:'Could not confirm the exact availability request.'});
}
export function registerPropertyResidentVisitAvailability(app:FastifyInstance){
 if(process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_ENABLED!=='1'||!id.safeParse(process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_PILOT_TENANT_ID).success)return;
 const read={onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:4096,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/admin/availability',read,async(r,reply)=>{try{empty.parse(r.query);const s=scope(r);await tx(db=>manager(db,s));return {enabled:true};}catch(e){return failure(r,reply,e);}});
 app.get(base+'/admin',read,async(r,reply)=>{try{const s=scope(r),p=pair.parse(r.query);return await tx(db=>adminView(db,s,p.jobId,p.recipientId));}catch(e){return failure(r,reply,e);}});
 app.post(base+'/admin',write,async(r,reply)=>{try{
  const s=scope(r),i=command.parse(r.body);return await tx(async db=>{
   await manager(db,s);const p=await source(db,s,i.jobId,i.recipientId),old=await latest(db,s.tenant,i.jobId,i.recipientId);
   if(i.action==='release'){
    if(!p||i.sourceDigest!==p.sourceDigest||i.recipientId===s.actor)throw changed();
    if(old?.row.id===i.grantId&&active(old.row,old.data)&&same(old.data,p)&&old.data.priorId===i.priorId&&old.row.created_by_user_id===s.actor)return {grantId:old.row.id};
    if((old?.row.id??null)!==i.priorId||old&&active(old.row,old.data))throw changed();
    const data:Data={jobId:i.jobId,recipientId:i.recipientId,sourceDigest:p.sourceDigest,binding:p.binding,window:p.window,priorId:i.priorId,
      releasedAt:new Date().toISOString(),expiresAt:p.expiresAt,response:null,review:null,revokedAt:null,revokedBy:null};
    await db.query("INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data) VALUES($1,$2,$3,$4,'Private resident availability authorization','active',$5,$6)",[i.grantId,s.tenant,slug,kind,s.actor,data]);
    return {grantId:i.grantId};
   }
   if(!old||old.row.id!==i.grantId)throw missing();
   if(i.action==='revoke'){
    if(old.row.status==='revoked'&&old.row.version===i.expectedVersion+1&&old.data.revokedBy===s.actor)return {grantId:old.row.id};
    if(old.row.status!=='active'||old.row.version!==i.expectedVersion)throw changed();
    await update(db,s.tenant,old.row,{...old.data,revokedAt:new Date().toISOString(),revokedBy:s.actor},'revoked');return {grantId:old.row.id};
   }
   if(!active(old.row,old.data)||!same(old.data,p)||old.data.response?.id!==i.responseId)throw changed();
   if(old.data.review){if(old.data.review.id===i.reviewId&&old.data.review.actorId===s.actor&&old.data.review.disposition===i.disposition&&old.row.version===i.expectedVersion+1)return {grantId:old.row.id};throw changed();}
   if(old.row.version!==i.expectedVersion)throw changed();
   await update(db,s.tenant,old.row,{...old.data,review:{id:i.reviewId,disposition:i.disposition,actorId:s.actor,reviewedAt:new Date().toISOString()}});return {grantId:old.row.id};
  });
 }catch(e){return failure(r,reply,e);}});
 const applyPreference=pair.extend({grantId:id,expectedVersion:version,responseId:id,reviewId:id,sourceDigest:digest,proposalId:id,confirmed:z.literal(true)}).strict();
 const applicationRecord=applyPreference.omit({confirmed:true}).extend({actorId:id,proposalHash:digest,revision:version}).strict();
 type Application=z.infer<typeof applicationRecord>;
 async function appliedReceipt(db:PoolClient,s:Scope,jobId:string,recipientId:string,proposalId:string){
  await manager(db,s);
  const marker=await db.query<Row>(`SELECT id,status,version,created_by_user_id,data FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND deleted_at IS NULL`,[s.tenant,slug,appliedKind,proposalId]);
  if(marker.rows.length!==1||marker.rows[0].status!=='recorded'||marker.rows[0].version!==1||marker.rows[0].created_by_user_id!==s.actor)throw missing();
  const d=applicationRecord.parse(marker.rows[0].data);
  if(d.actorId!==s.actor||d.jobId!==jobId||d.recipientId!==recipientId||d.proposalId!==proposalId)throw missing();
  // Same native work lock/source and actor as the normal proposal desk; no vendor exposure of resident data.
  const proposal=await service.readReviewedPreferenceReceipt(db,{tenantId:s.tenant,userId:s.actor,manager:s.manager},jobId,proposalId);
  if(proposal.proposalHash!==d.proposalHash||proposal.revision!==d.revision)throw changed();
  const old=await latest(db,s.tenant,jobId,recipientId);
  if(!old||old.row.id!==d.grantId||!active(old.row,old.data)||old.row.version!==d.expectedVersion||
    old.data.sourceDigest!==d.sourceDigest||old.data.response?.id!==d.responseId||old.data.review?.id!==d.reviewId||
    old.data.review?.disposition!=='seek_new_window'||old.data.response?.preferredWindow?.localStart!==proposal.localStart||
    old.data.response?.preferredWindow?.localEnd!==proposal.localEnd)throw changed();
  const binding=(await resident(db,s.tenant,recipientId,old.data.binding.unitId))[0];
  if(!binding||sha(exactBinding(binding))!==sha(old.data.binding))throw missing();
  return {proposalId,proposalHash:proposal.proposalHash,revision:proposal.revision,localStart:proposal.localStart,localEnd:proposal.localEnd,
    zone:proposal.zone,grantId:d.grantId,responseId:d.responseId,reviewId:d.reviewId,internalProposalOnly:true as const};
 }
 app.get(base+'/admin/preference-receipt',read,async(r,reply)=>{try{
  const s=scope(r),p=pair.extend({proposalId:id}).strict().parse(r.query);
  return await tx(db=>appliedReceipt(db,s,p.jobId,p.recipientId,p.proposalId));
 }catch(e){return failure(r,reply,e);}});
 app.post(base+'/admin/apply-preference',write,async(r,reply)=>{try{
  const s=scope(r),i=applyPreference.parse(r.body);
  const result=await tx(async db=>{
   await manager(db,s);
   // A retry discovers the redacted original marker without trying to reuse the stale prior proposal.
   const prior=await db.query<Row>(`SELECT id,status,version,created_by_user_id,data FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND deleted_at IS NULL`,[s.tenant,slug,appliedKind,i.proposalId]);
   if(prior.rows.length){
    const d=applicationRecord.parse(prior.rows[0].data);
    if(d.actorId!==s.actor||d.jobId!==i.jobId||d.recipientId!==i.recipientId||d.grantId!==i.grantId||
      d.expectedVersion!==i.expectedVersion||d.responseId!==i.responseId||d.reviewId!==i.reviewId||d.sourceDigest!==i.sourceDigest)throw changed();
    return {created:false,receipt:await appliedReceipt(db,s,i.jobId,i.recipientId,i.proposalId)};
   }
   const p=await source(db,s,i.jobId,i.recipientId),old=await latest(db,s.tenant,i.jobId,i.recipientId);
   if(!p||!old||old.row.id!==i.grantId||old.row.version!==i.expectedVersion||!active(old.row,old.data)||
     !same(old.data,p)||i.sourceDigest!==p.sourceDigest||old.data.response?.id!==i.responseId||old.data.review?.id!==i.reviewId||
     old.data.review?.disposition!=='seek_new_window'||old.data.response?.choice!=='different_window'||!old.data.response?.preferredWindow)throw changed();
   const pref=old.data.response.preferredWindow;if(!validPreference(pref,p.window,Date.now()))throw changed();
   const result=await service.proposeReviewedPreference(db,{tenantId:s.tenant,userId:s.actor,manager:s.manager},i.jobId,i.proposalId,
      p.native.proposalHash,p.native.ackHash,pref.localStart,pref.localEnd);
   if(!result.created||result.proposal.revision!==p.window.revision+1)throw changed();
   const {confirmed:_,...command}=i;
   const record:Application={...command,actorId:s.actor,proposalHash:result.proposal.proposalHash,revision:result.proposal.revision};
   await db.query(`INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data)
    VALUES($1,$2,$3,$4,'Private reviewed visit preference application','recorded',$5,$6)`,[i.proposalId,s.tenant,slug,appliedKind,s.actor,record]);
   return {created:true,receipt:await appliedReceipt(db,s,i.jobId,i.recipientId,i.proposalId)};
  });
  return reply.code(result.created?201:200).send(result.receipt);
 }catch(e){return failure(r,reply,e);}});
 app.get(base+'/mine',read,async(r,reply)=>{try{empty.parse(r.query);const s=scope(r);if(!s.portal)throw missing();return await tx(async db=>{
  if(!(await resident(db,s.tenant,s.actor)).length)return {tenantId:s.tenant,recipientId:s.actor,requests:[]};
  const list=(await db.query<Row>("SELECT id,status,version,created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND deleted_at IS NULL AND status='active' AND data->>'recipientId'=$4 ORDER BY data->>'jobId',id LIMIT 21",[s.tenant,slug,kind,s.actor])).rows;
  if(list.length>20)throw changed();const requests=[];
  for(const row of list){const d=parse(row);if(!active(row,d))continue;const p=await source(db,s,d.jobId,s.actor);const current=await latest(db,s.tenant,d.jobId,s.actor);
   if(current?.row.id===row.id&&active(current.row,current.data)&&same(current.data,p))requests.push(safe(current.row,current.data));}
  return {tenantId:s.tenant,recipientId:s.actor,requests};
 });}catch(e){return failure(r,reply,e);}});
 app.post(base+'/mine',write,async(r,reply)=>{try{const s=scope(r),i=answer.parse(r.body);if(!s.portal)throw missing();return await tx(async db=>{
  const found=await byId(db,s.tenant,i.grantId);if(!found||found.data.recipientId!==s.actor)throw missing();
  const p=await source(db,s,found.data.jobId,s.actor),old=await latest(db,s.tenant,found.data.jobId,s.actor);
  if(!old||old.row.id!==i.grantId||!active(old.row,old.data)||!same(old.data,p))throw changed();
  if(old.data.response){if(old.data.response.id===i.responseId&&old.data.response.choice===i.choice&&
    sha(old.data.response.preferredWindow??null)===sha(i.preferredWindow??null))return safe(old.row,old.data);throw changed();}
  if(old.row.version!==i.expectedVersion)throw changed();
  const recordedAt=new Date().toISOString();
  if(i.preferredWindow&&(i.choice!=='different_window'||!validPreference(i.preferredWindow,old.data.window,Date.parse(recordedAt))))throw changed();
  const d:Data={...old.data,response:{id:i.responseId,choice:i.choice,recordedAt,...(i.preferredWindow?{preferredWindow:i.preferredWindow}:{})}};
  return safe(await update(db,s.tenant,old.row,d),d);
 });}catch(e){return failure(r,reply,e);}});
}
