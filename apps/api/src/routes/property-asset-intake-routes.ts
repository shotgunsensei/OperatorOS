import {createHash} from 'node:crypto';
import type {FastifyInstance,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {propertyContract} from '../lib/industry/property.js';
const slug='hoa-property-management',receiptKind='private_hoa_asset_intake_batch_v1',assetKind='industry_v1:property_asset';
const id=z.string().uuid(),text=(max:number)=>z.string().trim().min(1).max(max),optional=(max:number)=>text(max).nullable();
const input=z.object({requestId:id,unitId:id,unitVersion:z.number().int().positive(),locationKind:z.enum(['unit','common_area']),sourceConfirmed:z.literal(true),rows:z.array(z.object({title:text(160),assetTag:text(64),locationDetail:text(160),category:z.enum(['plumbing','electrical','exterior','grounds','common_area','other']),condition:z.enum(['good','attention','out_of_service','unknown']),manufacturer:optional(100),model:optional(100),serialNumber:optional(120)}).strict()).min(2).max(20)}).strict();
const receiptRows=z.array(z.object({id,assetTag:text(64),version:z.literal(1)}).strict()).min(2).max(20);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
class Rejected extends Error{constructor(readonly status:number,message:string){super(message);}}
const scope=(tenant:string,kind:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt)];
export function registerPropertyAssetIntake(app:FastifyInstance,base:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean){
 app.post(base,{preHandler:guards,bodyLimit:65536},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  try{
   const r=request as unknown as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,p=input.parse(request.body);
   const rows=(()=>{try{return p.rows.map(row=>{const {title,...asset}=row;const data=propertyContract.property_asset.parse({...asset,unitId:p.unitId,locationKind:p.locationKind,installedOn:null,conditionNote:null,retiredReason:null,sourceConfirmed:true});propertyContract.property_asset.validateState({status:'active',data});return {title,data};});}catch{throw new Rejected(400,'Check the asset intake fields.');}})();
   if(new Set(rows.map(row=>row.data.assetTag)).size!==rows.length)throw new Rejected(409,'Duplicate asset tags in the reviewed batch.');
   const commandDigest=hash([p.unitId,p.unitVersion,p.locationKind,rows]);
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!membership)throw new Rejected(403,'Current manager access is required.');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`);
    const access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const h=hash([receiptKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,receiptKind),eq(items.id,receiptId))).limit(1);
    if(prior){const saved=receiptRows.safeParse(typeof prior.data.assets==='string'?JSON.parse(prior.data.assets):null);if(prior.createdByUserId!==actor||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||!saved.success||hash(saved.data)!==prior.data.receiptDigest)throw new Rejected(409,'This batch reference does not match the retained intake.');return {created:false,assets:saved.data};}
    const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
    if(!unit)throw new Rejected(409,'The reviewed property location changed. Refresh the register.');
    const registered=[];
    for(const row of rows){
      const [existing]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assetKind),sql`lower(${items.data}->>'assetTag')=lower(${String(row.data.assetTag)})`)).limit(1);
      if(existing)throw new Rejected(409,'An asset tag already exists. No new assets were registered.');
      const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:assetKind,title:row.title,status:'active',data:row.data}).returning();
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_created',entityType:assetKind,entityId:saved.id,metadata:{moduleSlug:slug,status:saved.status}});
      registered.push({id:saved.id,assetTag:String(saved.data.assetTag),version:saved.version});
    }
    const assets=receiptRows.parse(registered);
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:receiptKind,title:'Reviewed physical asset intake batch',status:'recorded',data:{commandDigest,receiptDigest:hash(assets),assets:JSON.stringify(assets)}});
    return {created:true,assets};
   });
   return reply.code(result.created?201:200).send({requestId:p.requestId,unitId:p.unitId,assets:result.assets});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError||error instanceof Error&&error.message.startsWith('PROPERTY_'))return reply.code(400).send({error:'Check the asset intake fields.'});return reply.code(503).send({error:'The exact asset batch could not be confirmed.'});}
 });
}
