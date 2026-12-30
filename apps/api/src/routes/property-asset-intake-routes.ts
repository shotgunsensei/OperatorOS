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
 const multiKind='private_hoa_asset_multi_location_intake_v1';
 const multiInput=z.object({requestId:id,sourceConfirmed:z.literal(true),rows:z.array(input.shape.rows.element.extend({unitId:id,unitVersion:z.number().int().positive(),locationKind:z.enum(['unit','common_area'])}).strict()).min(2).max(20)}).strict();
 const multiReceipts=z.array(z.object({id,assetTag:text(64),version:z.literal(1),unitId:id,unitVersion:z.number().int().positive(),locationKind:z.enum(['unit','common_area'])}).strict()).min(2).max(20);
 for(const recover of [false,true])app.post(base+'/multi-location'+(recover?'/recover':''),{preHandler:guards,bodyLimit:65536},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  try{
   const r=request as unknown as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,p=multiInput.parse(request.body);
   const rows=(()=>{try{return p.rows.map(row=>{const {title,unitVersion,...asset}=row;const data=propertyContract.property_asset.parse({...asset,installedOn:null,conditionNote:null,retiredReason:null,sourceConfirmed:true});propertyContract.property_asset.validateState({status:'active',data});return {title,unitVersion,data};});}catch{throw new Rejected(400,'Check the asset intake fields.');}})();
   if(new Set(rows.map(row=>row.data.assetTag)).size!==rows.length)throw new Rejected(409,'Duplicate asset tags in the reviewed batch.');
   const commandDigest=hash(rows);
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!membership)throw new Rejected(403,'Current manager access is required.');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const h=hash([multiKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,multiKind),eq(items.id,receiptId))).limit(1);
    if(prior){const saved=multiReceipts.safeParse(typeof prior.data.assets==='string'?JSON.parse(prior.data.assets):null);if(prior.createdByUserId!==actor||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||!saved.success||hash(saved.data)!==prior.data.receiptDigest)throw new Rejected(409,'This batch does not match the original intake.');return {created:false,assets:saved.data};}
    if(recover)throw new Rejected(404,'Original intake not found.');
    for(const row of rows){
     const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,String(row.data.unitId)),eq(items.version,row.unitVersion),eq(items.status,'active'))).limit(1);
     if(!unit)throw new Rejected(409,'A reviewed property location changed. No assets registered.');
     const [existing]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assetKind),sql`lower(${items.data}->>'assetTag')=lower(${String(row.data.assetTag)})`)).limit(1);
     if(existing)throw new Rejected(409,'An asset tag already exists. No assets registered.');
    }
    const registered=[];
    for(const row of rows){
     const [saved]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:assetKind,title:row.title,status:'active',data:row.data}).returning();
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_created',entityType:assetKind,entityId:saved.id,metadata:{moduleSlug:slug,status:saved.status}});
     registered.push({id:saved.id,assetTag:String(saved.data.assetTag),version:saved.version,unitId:String(saved.data.unitId),unitVersion:row.unitVersion,locationKind:String(saved.data.locationKind)});
    }
    const assets=multiReceipts.parse(registered);
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:multiKind,title:'Reviewed multi-location physical asset intake',status:'recorded',data:{commandDigest,receiptDigest:hash(assets),assets:JSON.stringify(assets)}});
    return {created:true,assets};
   });
   return reply.code(result.created?201:200).send({requestId:p.requestId,assets:result.assets});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError||error instanceof Error&&error.message.startsWith('PROPERTY_'))return reply.code(400).send({error:'Check the reviewed asset fields.'});return reply.code(503).send({error:'Exact multi-location asset intake could not be confirmed.'});}
 });
 const inspectionInput=z.object({requestId:id,unitId:id,unitVersion:z.number().int().positive(),observationsConfirmed:z.literal(true),rows:z.array(z.object({assetId:id,assetVersion:z.number().int().positive(),condition:z.enum(['good','attention','out_of_service','unknown']),note:text(1000),work:z.object({title:text(160),description:text(2000),priority:z.enum(['urgent','standard','planned']),dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict().nullable()}).strict()).min(2).max(20)}).strict();
 const observation=z.object({assetId:id,assetTag:text(64),beforeVersion:z.number().int().positive(),afterVersion:z.number().int().positive(),beforeCondition:text(24),beforeNote:z.string().nullable(),condition:text(24),note:text(1000),workId:id.nullable()}).strict();
 const observations=z.array(observation).min(2).max(20),inspectionKind='private_hoa_asset_inspection_batch_v1';
 app.post(base+'/inspection',{preHandler:guards,bodyLimit:98304},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  try{
   const r=request as unknown as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,p=inspectionInput.parse(request.body),commandDigest=hash([p.unitId,p.unitVersion,p.rows]);
   if(new Set(p.rows.map(row=>row.assetId)).size!==p.rows.length||p.rows.some(row=>row.work&&!['attention','out_of_service'].includes(row.condition)))throw new Rejected(409,'Select distinct observed assets and create work only for a confirmed issue.');
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!membership)throw new Rejected(403,'Current manager access is required.');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const h=hash([inspectionKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,inspectionKind),eq(items.id,receiptId))).limit(1);
    if(prior){const saved=observations.safeParse(typeof prior.data.observations==='string'?JSON.parse(prior.data.observations):null);if(prior.createdByUserId!==actor||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||!saved.success||hash(saved.data)!==prior.data.receiptDigest)throw new Rejected(409,'This inspection reference does not match the retained observation.');return {created:false,observations:saved.data};}
    const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
    if(!unit)throw new Rejected(409,'The reviewed property location changed.');
    const observed=[];
    for(const entry of p.rows){
      const [asset]=await tx.select().from(items).where(and(...scope(tenant,assetKind),eq(items.id,entry.assetId),eq(items.version,entry.assetVersion),eq(items.status,'active'),sql`${items.data}->>'unitId'=${p.unitId}`)).limit(1);
      if(!asset)throw new Rejected(409,'An asset changed or no longer belongs to this location. No observations were saved.');
      const data=propertyContract.property_asset.parse({...asset.data,condition:entry.condition,conditionNote:entry.note});propertyContract.property_asset.validateState({status:'active',data},{status:asset.status,data:asset.data});
      const [saved]=await tx.update(items).set({data,version:asset.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assetKind),eq(items.id,asset.id),eq(items.version,asset.version))).returning();if(!saved)throw new Rejected(409,'Asset changed during review.');
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_updated',entityType:assetKind,entityId:asset.id,metadata:{moduleSlug:slug,from:asset.status,status:saved.status,version:saved.version}});
      let workId:string|null=null;
      if(entry.work){const {title,...details}=entry.work;const workData=propertyContract.maintenance.parse({...details,unitId:p.unitId,assetId:asset.id,assetVersion:saved.version,assetReviewConfirmed:true,category:asset.data.category,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});propertyContract.maintenance.validateState({status:'reported',data:workData});
       const [matching]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,'industry_v1:maintenance'),sql`${items.status}<>'accepted'`,sql`${items.data}->>'assetId'=${asset.id}`,sql`${items.data}->>'dueDate'=${String(workData.dueDate)}`,sql`${items.data}->>'category'=${String(workData.category)}`,sql`${items.data}->>'description'=${String(workData.description)}`)).limit(1);
       if(matching)throw new Rejected(409,'Matching open asset work already exists. No inspection changes were saved.');
       const [work]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:'industry_v1:maintenance',title,status:'reported',data:workData}).returning();workId=work.id;
       await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_created',entityType:work.itemType,entityId:work.id,metadata:{moduleSlug:slug,status:work.status}});
      }
      observed.push({assetId:asset.id,assetTag:String(asset.data.assetTag),beforeVersion:asset.version,afterVersion:saved.version,beforeCondition:String(asset.data.condition),beforeNote:typeof asset.data.conditionNote==='string'?asset.data.conditionNote:null,condition:entry.condition,note:entry.note,workId});
    }
    const saved=observations.parse(observed);
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:inspectionKind,title:'Reviewed physical asset observations',status:'recorded',data:{commandDigest,receiptDigest:hash(saved),observations:JSON.stringify(saved)}});
    return {created:true,observations:saved};
   });
   return reply.code(result.created?201:200).send({requestId:p.requestId,unitId:p.unitId,observations:result.observations});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError||error instanceof Error&&error.message.startsWith('PROPERTY_'))return reply.code(400).send({error:'Check the observed asset and work fields.'});return reply.code(503).send({error:'The exact inspection could not be confirmed.'});}
 });

 const multiInspectionKind='private_hoa_asset_multi_location_inspection_v1';
 const multiInspectionInput=z.object({requestId:id,observationsConfirmed:z.literal(true),rows:z.array(inspectionInput.shape.rows.element.omit({work:true}).extend({unitId:id,unitVersion:z.number().int().positive(),work:z.object({priority:z.enum(['urgent','standard','planned']),dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict().nullable()}).strict()).min(2).max(20)}).strict();
 const multiObservations=z.array(observation.extend({unitId:id,unitVersion:z.number().int().positive()}).strict()).min(2).max(20);
 for(const recover of [false,true])app.post(base+'/inspection-multi-location'+(recover?'/recover':''),{preHandler:guards,bodyLimit:98304},async(request,reply)=>{
  reply.header('Cache-Control','no-store');
  try{
   const r=request as unknown as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,p=multiInspectionInput.parse(request.body),commandDigest=hash(p.rows);
   if(new Set(p.rows.map(row=>row.assetId)).size!==p.rows.length||new Set(p.rows.map(row=>row.unitId)).size<2||p.rows.some(row=>row.work&&!['attention','out_of_service'].includes(row.condition)))throw new Rejected(409,'Review distinct observed assets at multiple locations and create work only for an actual issue.');
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!membership)throw new Rejected(403,'Current manager access is required.');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const h=hash([multiInspectionKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,multiInspectionKind),eq(items.id,receiptId))).limit(1);
    if(prior){const saved=multiObservations.safeParse(typeof prior.data.observations==='string'?JSON.parse(prior.data.observations):null);if(prior.createdByUserId!==actor||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||!saved.success||hash(saved.data)!==prior.data.receiptDigest)throw new Rejected(409,'This reference does not match the retained observations.');return {created:false,observations:saved.data};}
    if(recover)throw new Rejected(404,'Original observation batch not found.');
    const observed=[];
    for(const entry of p.rows){
     const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,entry.unitId),eq(items.version,entry.unitVersion),eq(items.status,'active'))).limit(1);
     const [asset]=await tx.select().from(items).where(and(...scope(tenant,assetKind),eq(items.id,entry.assetId),eq(items.version,entry.assetVersion),eq(items.status,'active'),sql`${items.data}->>'unitId'=${entry.unitId}`)).limit(1);
     if(!unit||!asset)throw new Rejected(409,'A location or asset changed. No observations were saved.');
     const data=propertyContract.property_asset.parse({...asset.data,condition:entry.condition,conditionNote:entry.note});propertyContract.property_asset.validateState({status:'active',data},{status:asset.status,data:asset.data});
     const [saved]=await tx.update(items).set({data,version:asset.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assetKind),eq(items.id,asset.id),eq(items.version,asset.version))).returning();if(!saved)throw new Rejected(409,'Asset changed during review.');
     await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_updated',entityType:assetKind,entityId:asset.id,metadata:{moduleSlug:slug,from:asset.status,status:saved.status,version:saved.version}});
     let workId:string|null=null;
     if(entry.work){
      const workData=propertyContract.maintenance.parse({...entry.work,description:entry.note,unitId:entry.unitId,assetId:asset.id,assetVersion:saved.version,assetReviewConfirmed:true,category:asset.data.category,assignee:null,scheduledDate:null,resolution:null,reviewNote:null});propertyContract.maintenance.validateState({status:'reported',data:workData});
      const [matching]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,'industry_v1:maintenance'),sql`${items.status}<>'accepted'`,sql`${items.data}->>'assetId'=${asset.id}`,sql`${items.data}->>'dueDate'=${String(workData.dueDate)}`,sql`${items.data}->>'category'=${String(workData.category)}`,sql`${items.data}->>'description'=${String(workData.description)}`)).limit(1);
      if(matching)throw new Rejected(409,'Matching open asset work already exists. No observations saved.');
      const [work]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:'industry_v1:maintenance',title:('Follow up: '+asset.title).slice(0,160),status:'reported',data:workData}).returning();workId=work.id;
      await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_created',entityType:work.itemType,entityId:work.id,metadata:{moduleSlug:slug,status:work.status}});
     }
     observed.push({assetId:asset.id,assetTag:String(asset.data.assetTag),unitId:entry.unitId,unitVersion:entry.unitVersion,beforeVersion:asset.version,afterVersion:saved.version,beforeCondition:String(asset.data.condition),beforeNote:typeof asset.data.conditionNote==='string'?asset.data.conditionNote:null,condition:entry.condition,note:entry.note,workId});
    }
    const saved=multiObservations.parse(observed);
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:multiInspectionKind,title:'Reviewed multi-location asset observations',status:'recorded',data:{commandDigest,receiptDigest:hash(saved),observations:JSON.stringify(saved)}});
    return {created:true,observations:saved};
   });
   return reply.code(result.created?201:200).send({requestId:p.requestId,observations:result.observations});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError||error instanceof Error&&error.message.startsWith('PROPERTY_'))return reply.code(400).send({error:'Check observed asset and follow-up fields.'});return reply.code(503).send({error:'Exact multi-location observation could not be confirmed.'});}
 });
 const closeoutKind='private_hoa_asset_work_observation_v1';
 const closeoutInput=z.object({requestId:id,unitId:id,unitVersion:z.number().int().positive(),assetId:id,assetVersion:z.number().int().positive(),
   workId:id,workVersion:z.number().int().positive(),condition:z.enum(['good','attention','out_of_service','unknown']),observation:z.string().trim().min(8).max(1000),
   observedAfterAcceptedWork:z.literal(true)}).strict();
 const closeoutReceipt=z.object({requestId:id,unitId:id,assetId:id,beforeVersion:z.number().int().positive(),afterVersion:z.number().int().positive(),
   workId:id,workVersion:z.number().int().positive(),condition:z.enum(['good','attention','out_of_service','unknown']),beforeCondition:z.string(),observationDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
 async function recordCloseout(request:unknown,reply:any,recover:boolean){
  reply.header('Cache-Control','no-store');
  try{
   const r=request as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean;body?:unknown};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,p=closeoutInput.parse(r.body),commandDigest=hash(p);
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(!membership||limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const key=hash([closeoutKind,tenant,p.workId]),receiptId=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,closeoutKind),eq(items.id,receiptId))).limit(1);
    if(prior){const receipt=closeoutReceipt.safeParse(typeof prior.data.receipt==='string'?JSON.parse(prior.data.receipt):null);
      if(prior.createdByUserId!==actor||prior.data.membershipId!==membership.id||prior.status!=='recorded'||prior.data.commandDigest!==commandDigest||!receipt.success||hash(receipt.data)!==prior.data.receiptDigest)throw new Rejected(409,'This accepted work already has a different retained asset observation.');
      return {created:false,receipt:receipt.data};}
    if(recover)throw new Rejected(409,'No retained observation matches this exact command.');
    const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
    const [asset]=await tx.select().from(items).where(and(...scope(tenant,assetKind),eq(items.id,p.assetId),eq(items.version,p.assetVersion),eq(items.status,'active'),sql`${items.data}->>'unitId'=${p.unitId}`)).limit(1);
    const [work]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:maintenance'),eq(items.id,p.workId),eq(items.version,p.workVersion),eq(items.status,'accepted'),sql`${items.data}->>'unitId'=${p.unitId}`,sql`${items.data}->>'assetId'=${p.assetId}`)).limit(1);
    if(!unit||!asset||!work||work.data.assetVersion!==p.assetVersion||!work.data.resolution||!work.data.reviewNote)throw new Rejected(409,'Accepted work, active asset version or unit changed. Record a fresh ordinary observation instead.');
    const audit=await tx.select({userId:activityFeed.userId,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,work.id),eq(activityFeed.entityType,'industry_v1:maintenance'),eq(activityFeed.action,slug+'_industry_updated'),
      sql`${activityFeed.metadata}->>'version' in (${String(work.version-1)},${String(work.version)})`)).limit(3);
    const submitted=audit.filter(e=>e.metadata?.version===work.version-1&&e.metadata.status==='awaiting_acceptance'),accepted=audit.filter(e=>e.metadata?.version===work.version&&e.metadata.status==='accepted'&&e.metadata.from==='awaiting_acceptance');
    if(audit.length!==2||submitted.length!==1||accepted.length!==1||!submitted[0].userId||!accepted[0].userId||submitted[0].userId===accepted[0].userId||submitted[0].userId===actor)throw new Rejected(409,'Independent accepted work evidence is unavailable.');
    const data=propertyContract.property_asset.parse({...asset.data,condition:p.condition,conditionNote:p.observation});
    propertyContract.property_asset.validateState({status:'active',data},{status:asset.status,data:asset.data});
    const [saved]=await tx.update(items).set({data,version:asset.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assetKind),eq(items.id,asset.id),eq(items.version,asset.version))).returning();
    if(!saved)throw new Rejected(409,'Asset changed during actual observation.');
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_updated',entityType:assetKind,entityId:asset.id,metadata:{moduleSlug:slug,from:'active',status:'active',version:saved.version}});
    const receipt=closeoutReceipt.parse({requestId:p.requestId,unitId:p.unitId,assetId:p.assetId,beforeVersion:asset.version,afterVersion:saved.version,workId:work.id,workVersion:work.version,condition:p.condition,beforeCondition:String(asset.data.condition),observationDigest:hash(p.observation)});
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:closeoutKind,title:'Observed asset condition after accepted maintenance',status:'recorded',data:{membershipId:membership.id,commandDigest,receiptDigest:hash(receipt),receipt:JSON.stringify(receipt)}});
    return {created:true,receipt};
   });return reply.code(result.created?201:200).send(result.receipt);
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the actual observation fields.'});return reply.code(503).send({error:'The exact accepted work observation could not be confirmed.'});}
 }
 app.post(base+'/accepted-work-observation',{preHandler:guards,bodyLimit:8192},(request,reply)=>recordCloseout(request,reply,false));
 app.post(base+'/accepted-work-observation/recover',{preHandler:guards,bodyLimit:8192},(request,reply)=>recordCloseout(request,reply,true));

 const replacementKind='private_hoa_asset_replacement_v1';
 const relocationKind='private_hoa_physical_asset_relocation_v1';
 const moveInput=z.object({requestId:id,assetId:id,assetVersion:z.number().int().positive(),fromUnitId:id,fromUnitVersion:z.number().int().positive(),toUnitId:id,toUnitVersion:z.number().int().positive(),locationKind:z.enum(['unit','common_area']),locationDetail:text(160),condition:z.enum(['good','attention','out_of_service','unknown']),observation:text(1000),reason:z.string().trim().min(8).max(500),actualMoveConfirmed:z.literal(true)}).strict();
 const moveReceipt=z.object({requestId:id,assetId:id,assetTag:text(64),beforeVersion:z.number().int().positive(),afterVersion:z.number().int().positive(),fromUnitId:id,toUnitId:id,fromLocationKind:z.string(),fromLocationDetail:z.string(),fromCondition:z.string(),fromObservation:z.string().nullable(),toLocationKind:z.string(),toLocationDetail:z.string(),condition:z.string(),observation:z.string(),reason:z.string()}).strict();
 async function relocateAsset(request:unknown,reply:any,mode:'move'|'recover'|'history'){
  reply.header('Cache-Control','no-store');
  try{
   const r=request as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean;body?:unknown};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id,command=mode==='history'?null:moveInput.parse(r.body),assetId=command?.assetId??z.object({assetId:id}).strict().parse(r.body).assetId;
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(!membership||limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const [asset]=await tx.select().from(items).where(and(...scope(tenant,assetKind),eq(items.id,assetId))).limit(1);
    if(!asset)throw new Rejected(404,'Asset unavailable.');
    const validate=(row:typeof items.$inferSelect)=>{const parsed=moveReceipt.safeParse(typeof row.data.receipt==='string'?JSON.parse(row.data.receipt):null);
      if(row.status!=='recorded'||row.version!==1||!parsed.success||hash(parsed.data)!==row.data.receiptDigest||parsed.data.assetId!==asset.id||parsed.data.assetTag!==asset.data.assetTag||parsed.data.afterVersion!==parsed.data.beforeVersion+1||parsed.data.afterVersion>asset.version)throw new Rejected(409,'Retained movement evidence is unavailable.');return parsed.data;};
    if(mode==='history'){
      const rows=await tx.select().from(items).where(and(...scope(tenant,relocationKind),sql`${items.data}->>'assetId'=${asset.id}`)).limit(101);
      if(rows.length>100)throw new Rejected(409,'Historical movement limit exceeded.');
      const movements=rows.map(validate).sort((a,b)=>a.beforeVersion-b.beforeVersion);
      if(movements.some((row,i)=>i>0&&(row.beforeVersion<movements[i-1].afterVersion||row.fromUnitId!==movements[i-1].toUnitId))||movements.length&&movements.at(-1)?.toUnitId!==asset.data.unitId)throw new Rejected(409,'Movement history is inconsistent.');
      return {created:false,movements};
    }
    const p=command!,commandDigest=hash(p),h=hash([relocationKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,relocationKind),eq(items.id,receiptId))).limit(1);
    if(prior){if(prior.createdByUserId!==actor||prior.data.commandDigest!==commandDigest)throw new Rejected(409,'Movement reference does not match.');return {created:false,receipt:validate(prior)};}
    if(mode==='recover'||asset.status!=='active'||asset.version!==p.assetVersion||asset.data.unitId!==p.fromUnitId||p.fromUnitId===p.toUnitId)throw new Rejected(409,'The reviewed physical asset or locations changed.');
    for(const [unitId,unitVersion] of [[p.fromUnitId,p.fromUnitVersion],[p.toUnitId,p.toUnitVersion]] as const){
      const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,unitId),eq(items.version,unitVersion),eq(items.status,'active'))).limit(1);
      if(!unit)throw new Rejected(409,'Both reviewed property locations must be current.');
    }
    const [open]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,'industry_v1:maintenance'),sql`${items.status}<>'accepted'`,sql`${items.data}->>'assetId'=${asset.id}`)).limit(1);
    const [bound]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,'private_hoa_preventive_asset_binding_v1'),sql`${items.data}->>'assetId'=${asset.id}`)).limit(1);
    const [replacement]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,replacementKind),sql`(${items.data}->>'oldAssetId'=${asset.id} OR ${items.data}->>'newAssetId'=${asset.id})`)).limit(1);
    const history=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,relocationKind),sql`${items.data}->>'assetId'=${asset.id}`)).limit(100);
    if(open||bound||replacement||history.length>=100)throw new Rejected(409,'Resolve open work first; a bound preventive plan or replacement lineage requires separate review.');
    const data=propertyContract.property_asset.parse({...asset.data,unitId:p.toUnitId,locationKind:p.locationKind,locationDetail:p.locationDetail,condition:p.condition,conditionNote:p.observation});
    propertyContract.property_asset.validateState({status:'active',data});
    const [moved]=await tx.update(items).set({data,version:asset.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assetKind),eq(items.id,asset.id),eq(items.version,asset.version),eq(items.status,'active'))).returning();
    if(!moved)throw new Rejected(409,'The asset changed during movement.');
    const receipt=moveReceipt.parse({requestId:p.requestId,assetId:asset.id,assetTag:asset.data.assetTag,beforeVersion:asset.version,afterVersion:moved.version,fromUnitId:p.fromUnitId,toUnitId:p.toUnitId,fromLocationKind:asset.data.locationKind,fromLocationDetail:asset.data.locationDetail,fromCondition:asset.data.condition,fromObservation:asset.data.conditionNote,toLocationKind:p.locationKind,toLocationDetail:p.locationDetail,condition:p.condition,observation:p.observation,reason:p.reason});
    await tx.insert(activityFeed).values({tenantId:tenant,userId:actor,action:slug+'_industry_updated',entityType:assetKind,entityId:asset.id,metadata:{moduleSlug:slug,from:'active',status:'active',version:moved.version}});
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:relocationKind,title:'Verified physical asset movement',status:'recorded',data:{assetId:asset.id,commandDigest,receiptDigest:hash(receipt),receipt:JSON.stringify(receipt)}});
    return {created:true,receipt};
   });
   return reply.code(result.created?201:200).send(mode==='history'?{assetId,movements:result.movements}:{receipt:result.receipt});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the verified movement fields.'});return reply.code(503).send({error:'Exact equipment movement could not be confirmed.'});}
 }
 app.post(base+'/relocation',{preHandler:guards,bodyLimit:8192},(request,reply)=>relocateAsset(request,reply,'move'));
 app.post(base+'/relocation/recover',{preHandler:guards,bodyLimit:8192},(request,reply)=>relocateAsset(request,reply,'recover'));
 app.post(base+'/relocation/history',{preHandler:guards,bodyLimit:1024},(request,reply)=>relocateAsset(request,reply,'history'));

 const replaceInput=z.object({requestId:id,unitId:id,unitVersion:z.number().int().positive(),oldAssetId:id,oldVersion:z.number().int().positive(),reason:z.string().trim().min(8).max(500),replacementConfirmed:z.literal(true),
   replacement:z.object({title:text(160),assetTag:text(64),manufacturer:optional(100),model:optional(100),serialNumber:optional(120),installedOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),condition:z.enum(['good','attention','out_of_service','unknown']),conditionNote:optional(1000)}).strict()}).strict();
 const replacementReceipt=z.object({oldAssetId:id,oldTag:text(64),oldVersion:z.number().int().positive(),retiredVersion:z.number().int().positive(),newAssetId:id,newTag:text(64),newVersion:z.literal(1),unitId:id}).strict();
 async function replacementAction(request:any,reply:any,mode:'replace'|'recover'|'history'){
  reply.header('Cache-Control','no-store');
  try{
   const r=request as {tenantContext?:{tenantId:string;viaPlatformRole:boolean;status:string};user?:{id:string};hoaPortalOnly?:boolean};
   if(!r.tenantContext||!r.user||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||r.hoaPortalOnly||!canManage(request))throw new Rejected(403,'Current manager access is required.');
   const tenant=r.tenantContext.tenantId,actor=r.user.id;
   const command=mode==='history'?null:replaceInput.parse(request.body);
   const historyId=mode==='history'?z.object({assetId:id}).strict().parse(request.body).assetId:null;
   const result=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenant+':'+slug},0))`);
    const [membership]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenant),eq(users.id,actor),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1).for('share');
    if(!membership)throw new Rejected(403,'Current manager access is required.');
    const limited=await tx.execute(sql`select 1 from hoa_case_portal_principals where tenant_id=${tenant} and user_id=${actor} limit 1`),access=await resolveTenantModuleAccess(actor,tenant,slug,{requireTenantGrants:true});
    if(limited.rows.length||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(membership.role)))throw new Rejected(403,'Current manager access is required.');
    const asset=async(assetId:string)=>{const [row]=await tx.select().from(items).where(and(...scope(tenant,assetKind),eq(items.id,assetId))).limit(1);return row;};
    const validate=async(marker:typeof items.$inferSelect)=>{
      const receipt=replacementReceipt.safeParse(typeof marker.data.receipt==='string'?JSON.parse(marker.data.receipt):null);
      if(marker.status!=='recorded'||!receipt.success||hash(receipt.data)!==marker.data.receiptDigest||
        marker.data.oldAssetId!==receipt.data.oldAssetId||marker.data.newAssetId!==receipt.data.newAssetId)throw new Rejected(409,'Retained replacement evidence is unavailable.');
      const d=receipt.data,old=await asset(d.oldAssetId),next=await asset(d.newAssetId);
      if(!old||!next||old.status!=='retired'||old.version!==d.retiredVersion||d.retiredVersion!==d.oldVersion+1||
        old.data.assetTag!==d.oldTag||next.data.assetTag!==d.newTag||old.data.unitId!==d.unitId||next.data.unitId!==d.unitId||old.data.locationKind!==next.data.locationKind||
        next.version<d.newVersion)throw new Rejected(409,'Retained replacement evidence is no longer exact.');
      return d;
    };
    if(historyId){
      if(!await asset(historyId))throw new Rejected(404,'Asset is unavailable.');
      const rows=await tx.select().from(items).where(and(...scope(tenant,replacementKind),sql`(${items.data}->>'oldAssetId'=${historyId} OR ${items.data}->>'newAssetId'=${historyId})`)).limit(3);
      if(rows.length>2)throw new Rejected(409,'Replacement history could not be confirmed.');
      const lineage=[];for(const row of rows)lineage.push(await validate(row));
      if(new Set(lineage.map(d=>d.oldAssetId)).size!==lineage.length||new Set(lineage.map(d=>d.newAssetId)).size!==lineage.length)throw new Rejected(409,'Replacement history is inconsistent.');
      return {created:false,lineage};
    }
    const p=command!,commandDigest=hash(p),h=hash([replacementKind,tenant,actor,membership.id,p.requestId]),receiptId=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    const [prior]=await tx.select().from(items).where(and(...scope(tenant,replacementKind),eq(items.id,receiptId))).limit(1);
    if(prior){if(prior.createdByUserId!==actor||prior.data.commandDigest!==commandDigest)throw new Rejected(409,'The replacement reference no longer matches.');return {created:false,receipt:await validate(prior)};}
    if(mode==='recover')throw new Rejected(409,'No exact retained replacement receipt is available.');
    const [unit]=await tx.select().from(items).where(and(...scope(tenant,'industry_v1:unit'),eq(items.id,p.unitId),eq(items.version,p.unitVersion),eq(items.status,'active'))).limit(1);
    const old=await asset(p.oldAssetId);
    if(!unit||!old||old.status!=='active'||old.version!==p.oldVersion||old.data.unitId!==p.unitId)throw new Rejected(409,'The reviewed asset or property location changed.');
    const [work]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,'industry_v1:maintenance'),sql`${items.status}<>'accepted'`,sql`${items.data}->>'assetId'=${old.id}`)).limit(1);
    if(work)throw new Rejected(409,'Accept all linked open work before replacing this asset.');
    const {title,...newFields}=p.replacement;
    let newData,retiredData;
    try{
      newData=propertyContract.property_asset.parse({...newFields,unitId:p.unitId,locationKind:old.data.locationKind,locationDetail:old.data.locationDetail,category:old.data.category,retiredReason:null,sourceConfirmed:true});
      propertyContract.property_asset.validateState({status:'active',data:newData});
      retiredData=propertyContract.property_asset.parse({...old.data,retiredReason:p.reason});
      propertyContract.property_asset.validateState({status:'retired',data:retiredData},{status:old.status,data:old.data});
    }catch{throw new Rejected(400,'Check the verified replacement fields.');}
    const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,assetKind),sql`lower(${items.data}->>'assetTag')=lower(${String(newData.assetTag)})`)).limit(1);
    if(duplicate)throw new Rejected(409,'Use a new unique equipment tag.');
    const [retired]=await tx.update(items).set({status:'retired',data:retiredData,version:old.version+1,updatedAt:new Date()}).where(and(...scope(tenant,assetKind),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,'active'))).returning();
    if(!retired)throw new Rejected(409,'Asset changed during replacement.');
    const [replacement]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:assetKind,title,status:'active',data:newData}).returning();
    const receipt=replacementReceipt.parse({oldAssetId:old.id,oldTag:old.data.assetTag,oldVersion:old.version,retiredVersion:retired.version,newAssetId:replacement.id,newTag:replacement.data.assetTag,newVersion:replacement.version,unitId:p.unitId});
    await tx.insert(activityFeed).values([{tenantId:tenant,userId:actor,action:slug+'_industry_updated',entityType:assetKind,entityId:old.id,metadata:{moduleSlug:slug,from:old.status,status:retired.status,version:retired.version}},{tenantId:tenant,userId:actor,action:slug+'_industry_created',entityType:assetKind,entityId:replacement.id,metadata:{moduleSlug:slug,status:replacement.status}}]);
    await tx.insert(items).values({id:receiptId,tenantId:tenant,createdByUserId:actor,moduleSlug:slug,itemType:replacementKind,title:'Verified physical asset replacement',status:'recorded',data:{oldAssetId:receipt.oldAssetId,newAssetId:receipt.newAssetId,commandDigest,receiptDigest:hash(receipt),receipt:JSON.stringify(receipt)}});
    return {created:true,receipt};
   });
   return reply.code(result.created?201:200).send(mode==='history'?{assetId:historyId,lineage:result.lineage}:{requestId:command!.requestId,receipt:result.receipt});
  }catch(error){if(error instanceof Rejected)return reply.code(error.status).send({error:error.message});if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the verified replacement fields.'});return reply.code(503).send({error:'Exact asset replacement could not be confirmed.'});}
 }
 app.post(base+'/replacement',{preHandler:guards,bodyLimit:8192},(request,reply)=>replacementAction(request,reply,'replace'));
 app.post(base+'/replacement/recover',{preHandler:guards,bodyLimit:8192},(request,reply)=>replacementAction(request,reply,'recover'));
 app.post(base+'/replacement/history',{preHandler:guards,bodyLimit:1024},(request,reply)=>replacementAction(request,reply,'history'));

}
