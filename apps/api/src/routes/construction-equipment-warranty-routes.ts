import {installedAssetCommand,readInstalledAsset,writeInstalledAsset,installedAssetGroupCommand,readInstalledAssetGroup,applyInstalledAssetGroup,installedAssetReviewGroupCommand,readInstalledAssetReviewGroup,applyInstalledAssetReviewGroup,InstalledAssetError} from '../lib/industry/construction-installed-asset.js';
import {readEquipmentMaintenance,writeEquipmentMaintenance,equipmentMaintenanceCommand,maintenanceWorkdayCommand,readMaintenanceWorkday,applyMaintenanceWorkday,maintenanceReviewWorkdayCommand,readMaintenanceReviewWorkday,applyMaintenanceReviewWorkday,MaintenanceError} from '../lib/industry/construction-equipment-maintenance.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {constructionEquipmentEditionDigest,constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from '../lib/industry/construction-equipment-register-integrity.js';
import {registerConstructionWarrantyClockRoutes} from './construction-warranty-clock-routes.js';
import {registerConstructionWarrantyEvidenceReview} from './construction-warranty-evidence-review-routes.js';
import {registerConstructionEquipmentExpiryFollowupRoutes} from './construction-equipment-expiry-followup-routes.js';
import {ConstructionCloseoutError,isCurrentCloseoutInTransaction,readConstructionCloseout} from '../lib/industry/construction-closeout-store.js';

const slug='permit-warranty',itemType=constructionEquipmentWarrantyEditionType;
const path='/v1/modules/'+slug+'/projects/:projectId/equipment-warranty-register';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const params=z.object({projectId:uuid}).strict();
const empty=z.object({}).strict();
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const d=new Date(value+'T00:00:00Z');return +d===+d&&d.toISOString().slice(0,10)===value;
});
const cmd=z.object({requestId:uuid,expectedVersion:z.number().int().min(0).max(20),
  assetTag:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/).transform(v=>v.toUpperCase()),
  equipment:z.string().trim().min(2).max(160),warrantyReference:z.string().trim().min(1).max(160),
  startsOn:day,endsOn:day,sourceId:uuid,sourceSha256:sha,reviewNote:z.string().trim().min(4).max(750)}).strict()
  .refine(value=>value.endsOn>=value.startsOn);
type Row=typeof items.$inferSelect;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function view(row:Row){
  if(!verifiesConstructionEquipmentEdition(row.data,row.createdByUserId))
    throw new RegisterConflict('The stored equipment edition could not be verified.');
  const {requestId:_,inputSha256:__,...data}=row.data;
  return {id:row.id,data,recordedAt:row.createdAt.toISOString()};
}
class RegisterConflict extends Error {}
const noStore=async (_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_EQUIPMENT_WARRANTY_REJECTED',error});
const missing=(reply:FastifyReply)=>reject(reply,404,'Job or signed turnover source not found.');

export function registerConstructionEquipmentWarrantyRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  registerConstructionWarrantyEvidenceReview(app,manager);
  registerConstructionWarrantyClockRoutes(app,manager);
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  registerConstructionEquipmentExpiryFollowupRoutes(app,manager,read,write);
  for(const method of ['GET','POST'] as const)app.route({method,url:'/v1/modules/'+slug+'/equipment-maintenance-workday',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:32768}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const c=method==='POST'?maintenanceWorkdayCommand.safeParse(r.body):undefined;if(!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check actual assigned maintenance reports.');
   const scope={tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await applyMaintenanceWorkday(scope,c.data):await readMaintenanceWorkday(scope);}catch(e){if(e instanceof MaintenanceError)return reject(reply,e.status,e.message);throw e;}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:'/v1/modules/'+slug+'/equipment-maintenance-review-workday',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:32768}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const c=method==='POST'?maintenanceReviewWorkdayCommand.safeParse(r.body):undefined;if(!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check actual independent maintenance reviews.');
   const scope={tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await applyMaintenanceReviewWorkday(scope,c.data):await readMaintenanceReviewWorkday(scope);}catch(e){if(e instanceof MaintenanceError)return reject(reply,e.status,e.message);throw e;}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:path+'/:editionId/maintenance-work',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const p=params.extend({editionId:uuid}).safeParse(r.params),c=method==='POST'?equipmentMaintenanceCommand.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check actual maintenance work.');
   const audience={...p.data,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await writeEquipmentMaintenance(audience,c.data):await readEquipmentMaintenance(audience);}catch(e){if(e instanceof MaintenanceError)return reject(reply,e.status,e.message);throw e;}
  }});

  for(const method of ['GET','POST'] as const)app.route({method,url:path+'/installed-observation-group',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:32768}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const p=params.safeParse(r.params),c=method==='POST'?installedAssetGroupCommand.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check the actual installed asset observation group.');
   const s={...p.data,editionId:'',tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await applyInstalledAssetGroup(s,c.data):await readInstalledAssetGroup(s);}catch(e){if(e instanceof InstalledAssetError)return reject(reply,e.status,e.message);throw e;}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:path+'/installed-review-group',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:32768}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const p=params.safeParse(r.params),c=method==='POST'?installedAssetReviewGroupCommand.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check the actual installed asset review group.');
   const s={...p.data,editionId:'',tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await applyInstalledAssetReviewGroup(s,c.data):await readInstalledAssetReviewGroup(s);}catch(e){if(e instanceof InstalledAssetError)return reject(reply,e.status,e.message);throw e;}
  }});
  for(const method of ['GET','POST'] as const)app.route({method,url:path+'/:editionId/installed-details',onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
   const actor=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};if(!manager(r)||actor.tenantContext.viaPlatformRole)return missing(reply);
   const p=params.extend({editionId:uuid}).safeParse(r.params),c=method==='POST'?installedAssetCommand.safeParse(r.body):undefined;if(!p.success||!empty.safeParse(r.query).success||c?.success===false)return reject(reply,400,'Check the actual installed asset observation.');
   const s={...p.data,tenantId:actor.tenantContext.tenantId,actorId:actor.user.id};try{return c?.success?await writeInstalledAsset(s,c.data):await readInstalledAsset(s);}catch(e){if(e instanceof InstalledAssetError)return reject(reply,e.status,e.message);throw e;}
  }});
  for(const method of ['GET','POST'] as const) app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
      const parsed=params.safeParse(r.params),body=method==='POST'?cmd.safeParse(r.body):null;
      if(!parsed.success||!empty.safeParse(r.query).success||body?.success===false) return reject(reply,400,'Check the equipment record, reference and calendar dates.');
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'A Permit manager must review equipment warranty dates.');
      const {projectId}=parsed.data;
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const scope={tenantId,projectId,actorId};
      const local=and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
      const editions=and(local,eq(items.itemType,itemType),sql`${items.data}->>'projectId'=${projectId}`);
      try{
        const result=await db.transaction(async tx=>{
          if(body)await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
          const [job]=await tx.select({id:items.id}).from(items).where(and(local,eq(items.id,projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
          if(!job)return null;
          const rows=await tx.select().from(items).where(editions).orderBy(desc(items.createdAt),desc(items.id)).limit(201);
          if(rows.length>200)throw new RegisterConflict('This job exceeded the equipment register capacity.');
          if(!body)return {editions:rows.map(view)};
          const input=body.data,inputSha256=hash(input);
          const retry=rows.find(row=>row.data.requestId===input.requestId);
          if(retry){
            if(retry.data.inputSha256!==inputSha256||retry.createdByUserId!==actorId)
              throw new RegisterConflict('This review request was already recorded with different details.');
            return {edition:view(retry),replayed:true};
          }
          const prior=rows.filter(row=>row.data.assetTag===input.assetTag).sort((a,b)=>Number(b.data.edition)-Number(a.data.edition))[0];
          if(prior)view(prior);
          if((prior?.data.edition??0)!==input.expectedVersion)
            throw new RegisterConflict('Reload the equipment history and review the exact current edition.');
          if(rows.length===200||input.expectedVersion===20)throw new RegisterConflict('This job or asset reached its immutable edition limit.');
          const source=await readConstructionCloseout(scope,input.sourceId,tx);
          if(source.digest!==input.sourceSha256||source.format!=='operatoros-permit-closeout-v2'||
            !JSON.parse(source.manifest).entries.some((entry:{kind?:string})=>entry.kind==='turnover_signoff'))
            throw new RegisterConflict('Review the exact verified turnover packet before recording dates.');
          if(!await isCurrentCloseoutInTransaction(tx,scope,input.sourceId,input.sourceSha256))
            throw new RegisterConflict('This turnover version is no longer current. Review an attested successor before recording a new equipment edition.');
          const {expectedVersion,...details}=input;
          const data={projectId,...details,sourceSerial:source.serial,sourceAttestedAt:source.attestedAt,reviewerId:actorId,
            edition:expectedVersion+1,previousId:prior?.id??null,previousSha256:prior?.data.editionSha256??null,inputSha256};
          const at=new Date();
          const [entry]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType,createdByUserId:actorId,title:input.equipment,
            status:'recorded',data:{...data,editionSha256:constructionEquipmentEditionDigest(data)},createdAt:at,updatedAt:at}).returning();
          await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:itemType,entityId:entry.id,
            action:'permit_equipment_warranty_reviewed',metadata:{projectId,edition:data.edition}});
          return {edition:view(entry),replayed:false};
        });
        if(!result)return missing(reply);
        return reply.code('replayed' in result&&!result.replayed?201:200).send(result);
      }catch(error){
        if(error instanceof RegisterConflict)return reject(reply,409,error.message);
        if(error instanceof ConstructionCloseoutError)return error.code==='PROJECT_NOT_FOUND'?missing(reply):reject(reply,409,error.message);
        throw error;
      }
    }});
}
