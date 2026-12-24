import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement,resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {petContract} from '../lib/industry/pet.js';
import {enforcePetStaffRequestIntake} from '../lib/industry/pet-staff-request-intake.js';

const slug='pet-service-manager';
const granted='industry_v1:private_owner_timing_grant',requested='industry_v1:private_owner_timing_request',
  verified='industry_v1:private_owner_timing_verification',staffKind='industry_v1:staff_request_intake';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const iso=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const window=z.enum(['morning','afternoon','evening','any']);
const pair=z.object({householdId:id,householdVersion:version,petId:id,petVersion:version,visitId:id,visitVersion:version,recipientId:id}).strict();
const query=pair.extend({householdVersion:wireVersion,petVersion:wireVersion,visitVersion:wireVersion}).strict();
const manageCommand=z.discriminatedUnion('action',[
  pair.extend({action:z.literal('grant'),membershipId:id,accessId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),grantId:id,recipientId:id,visitId:id,expectedVersion:version,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('verify'),grantId:id,requestId:id,requestDigest:digest,confirmed:z.literal(true)}).strict(),
]);
const ownerCommand=z.object({grantId:id,preferredDate:date,preferredWindow:window,confirmed:z.literal(true)}).strict();
const grantSchema=pair.extend({membershipId:id,accessId:id,sourceDigest:digest,issuedAt:iso,expiresAt:iso}).strict();
const requestSchema=z.object({grantId:id,recipientId:id,membershipId:id,sourceDigest:digest,
  preferredDate:date,preferredWindow:window,requestDigest:digest,recordedAt:iso}).strict();
const verificationSchema=z.object({grantId:id,requestId:id,requestDigest:digest,staffIntakeId:id,recordedAt:iso}).strict();
const previewSchema=z.object({petName:z.string().trim().min(1).max(160),bookingDate:date,bookingTime:time}).strict();
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day=86_400_000,grantLife=7*day;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;
type Grant=z.infer<typeof grantSchema>;
type RequestData=z.infer<typeof requestSchema>;
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
type Preview=z.infer<typeof previewSchema>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact household timing request is unavailable.');
const conflict=()=>new Refusal(409,'The selected booking, authorization or timing request changed. Recheck before continuing.');
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));

function signed(request:FastifyRequest,manager:boolean){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
    authSession?:{sessionType:string;moduleId?:string}};
  const c=r.tenantContext;
  if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!r.user?.id||
    !id.safeParse(r.user.id).success||!r.authTokenFingerprint||
    c.tenantId!==process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID||
    (manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
    (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
  return {tenantId:c.tenantId,userId:r.user.id};
}
function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact request selection and confirmation.'});
  request.log.error('Pet household timing request verification unavailable');
  return reply.code(503).send({error:'The timing request could not be verified. Reload before retrying.'});
}
async function now(tx:Tx){
  const r=await tx.execute<{ms:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as ms`);
  const ms=r.rows[0]?.ms;if(!Number.isFinite(ms))throw conflict();return ms;
}
async function exactRecipient(tx:Tx,tenantId:string,userId:string):Promise<Recipient>{
  // The customer gets no ordinary Pet module rights. The specific saved
  // viewer membership and explicit deny row must both remain unchanged.
  const result=await tx.execute<Recipient>(sql`
    SELECT u.id AS "userId", m.id AS "membershipId", a.id AS "accessId", u.name, u.email
    FROM tenant_users m JOIN users u ON u.id=m.user_id
    JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
    JOIN modules mod ON mod.id=a.module_id
    JOIN tenants t ON t.id=m.tenant_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role='viewer'
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
      AND mod.status IN ('live','active','beta') AND t.status='active'
    FOR SHARE OF m,u,a,mod,t
  `);
  if(result.rows.length!==1)throw missing();
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(decision.hasAccess||decision.reason!=='explicit_deny'||decision.viaPlatformRole||
    !await tenantHasModuleEntitlement(tenantId,slug))throw missing();
  return result.rows[0];
}
async function verifyCurrentManager(tx:Tx,tenantId:string,userId:string){
  const current=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role IN ('owner','admin','member')
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
  if(current.rows.length!==1)throw missing();
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenantId} AND a.user_id=${userId} AND mod.slug=${slug} FOR SHARE OF a`);
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(!decision.hasAccess||decision.viaPlatformRole||!(decision.accessLevel==='manager'||
    decision.accessLevel==='user'&&['owner','admin'].includes(current.rows[0].role)))throw missing();
}

async function readSource(tx:Tx,tenantId:string,input:Source){
  const fetch=async(kind:string,rowId:string,exactVersion:number,status:string)=>
    (await tx.select().from(items).where(and(scope(tenantId,'industry_v1:'+kind),eq(items.id,rowId),
      eq(items.version,exactVersion),eq(items.status,status))).limit(1).for('share'))[0];
  const household=await fetch('household',input.householdId,input.householdVersion,'active');
  const pet=await fetch('pet_profile',input.petId,input.petVersion,'active');
  const visit=await fetch('service_booking',input.visitId,input.visitVersion,'booked');
  if(!household||!pet||!visit||pet.data.householdId!==household.id||visit.data.petId!==pet.id)throw missing();
  const preview=previewSchema.safeParse({petName:pet.title,bookingDate:visit.data.date,bookingTime:visit.data.startTime});
  if(!preview.success)throw missing();
  // Only this exact booking/date/time and pet name is proposed for release.
  // Not even a report grant can convey this distinct authority.
  const sourceDigest=hash([input.householdId,input.householdVersion,input.petId,input.petVersion,input.visitId,input.visitVersion,preview.data]);
  return {preview:preview.data,sourceDigest};
}
const samePair=(a:Source,b:Source)=>a.householdId===b.householdId&&a.householdVersion===b.householdVersion&&
  a.petId===b.petId&&a.petVersion===b.petVersion&&a.visitId===b.visitId&&a.visitVersion===b.visitVersion&&a.recipientId===b.recipientId;
function exactGrant(row:Item):Grant{
  const d=grantSchema.safeParse(row.data);
  if(!d.success||row.status!=='active'||row.version!==1||row.deletedAt||
    Date.parse(d.data.expiresAt)-Date.parse(d.data.issuedAt)!==grantLife||row.createdByUserId===d.data.recipientId)throw conflict();
  return d.data;
}
async function matchingActive(tx:Tx,tenantId:string,input:Source){
  const list=await tx.select().from(items).where(and(scope(tenantId,granted),eq(items.status,'active'),
    or(sql`${items.data}->>'recipientId'=${input.recipientId}`,sql`${items.data}->>'visitId'=${input.visitId}`))).limit(201);
  if(list.length>200)throw conflict();
  const parsed=list.map(row=>({row,data:exactGrant(row)}));
  if(parsed.some(x=>x.data.recipientId===input.recipientId&&x.data.householdId!==input.householdId||
    x.data.visitId===input.visitId&&x.data.recipientId!==input.recipientId))throw conflict();
  const matches=parsed.filter(x=>x.data.visitId===input.visitId&&x.data.recipientId===input.recipientId);
  if(matches.length>1)throw conflict();return matches[0]??null;
}
async function currentGrant(tx:Tx,tenantId:string,row:Item,recipient?:Recipient){
  const g=exactGrant(row);
  const who=recipient??await exactRecipient(tx,tenantId,g.recipientId);
  if(who.userId!==g.recipientId||who.membershipId!==g.membershipId||who.accessId!==g.accessId||
    await now(tx)>=Date.parse(g.expiresAt))throw missing();
  const match=await matchingActive(tx,tenantId,g);
  if(match?.row.id!==row.id)throw conflict();
  const source=await readSource(tx,tenantId,g);
  if(source.sourceDigest!==g.sourceDigest)throw conflict();
  return {g,who,...source};
}
const requestDigest=(grantId:string,g:Grant,preferredDate:string,preferredWindow:string)=>
  hash([grantId,g.recipientId,g.membershipId,g.sourceDigest,preferredDate,preferredWindow]);
async function getRequest(tx:Tx,tenantId:string,row:Item,g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,requested),
    sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
  if(!found.length)return null;
  const [r]=found,d=requestSchema.safeParse(r.data);
  if(found.length!==1||r.deletedAt||r.status!=='pending'||r.version!==1||r.createdByUserId!==g.recipientId||!d.success||
    d.data.recipientId!==g.recipientId||d.data.grantId!==row.id||d.data.membershipId!==g.membershipId||d.data.sourceDigest!==g.sourceDigest||
    d.data.requestDigest!==requestDigest(row.id,g,d.data.preferredDate,d.data.preferredWindow)||
    d.data.recordedAt<g.issuedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
  return {row:r,data:d.data};
}
async function getVerification(tx:Tx,tenantId:string,grantId:string,request:{row:Item;data:RequestData},g:Grant){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,verified),
    sql`${items.data}->>'requestId'=${request.row.id}`)).limit(2);
  if(!found.length)return null;
  const [v]=found,d=verificationSchema.safeParse(v.data);
  if(found.length!==1||v.deletedAt||v.status!=='recorded'||v.version!==1||v.createdByUserId===g.recipientId||!d.success||
    d.data.grantId!==grantId||d.data.requestId!==request.row.id||d.data.requestDigest!==request.data.requestDigest||
    d.data.recordedAt<request.data.recordedAt||d.data.recordedAt>=g.expiresAt)throw conflict();
  const [staff]=await tx.select().from(items).where(and(scope(tenantId,staffKind),eq(items.id,d.data.staffIntakeId))).limit(1);
  if(!staff||staff.createdByUserId!==v.createdByUserId||staff.data.recordedBy!==v.createdByUserId||
    staff.data.householdId!==g.householdId||staff.data.petId!==g.petId||staff.data.visitId!==g.visitId||staff.data.visitVersion!==g.visitVersion||
    staff.data.requestType!=='alternate_time'||staff.data.source!=='existing_verified_request'||staff.data.staffVerified!==true||
    staff.data.preferredDate!==request.data.preferredDate||staff.data.preferredWindow!==request.data.preferredWindow||
    !['pending','follow_up_reviewed','declined','closed_stale'].includes(staff.status))throw conflict();
  return {id:v.id,staffIntakeId:staff.id,recordedAt:d.data.recordedAt};
}
async function requestView(tx:Tx,tenantId:string,row:Item,g:Grant,forManager=false){
  const req=await getRequest(tx,tenantId,row,g);if(!req)return null;
  const review=await getVerification(tx,tenantId,row.id,req,g);
  return {id:req.row.id,digest:req.data.requestDigest,preferredDate:req.data.preferredDate,preferredWindow:req.data.preferredWindow,
    recordedAt:req.data.recordedAt,state:review?'verified_for_staff':'pending',verification:review?
      {id:review.id,recordedAt:review.recordedAt,...(forManager?{staffIntakeId:review.staffIntakeId}:{})}:null};
}
async function audit(tx:Tx,tenantId:string,userId:string,action:string,entityType:string,entityId:string){
  await tx.insert(activityFeed).values({tenantId,userId,action,entityType,entityId,metadata:{moduleSlug:slug}});
}
const grantInfo=(row:Item,g:Grant)=>({id:row.id,version:row.version,expiresAt:g.expiresAt});

export function registerPetOwnerTiming(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],
  canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const enabled=process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED==='1'&&
    id.safeParse(process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID).success;
  const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096};
  const viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
  function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
  async function viewerActor(request:FastifyRequest){
    const c=await resolveTenantContext(request);if(!c)throw missing();
    (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return signed(request,false);
  }
  // The ordinary manager workspace can check its own availability even when
  // disabled. A support/platform override is never a household grant authority.
  app.get(path+'/admin/availability',manager,async(request,reply)=>{
    try{
      const c=(request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext;
      if(!canManage(request)||!c)throw missing();
      let available=false;
      if(enabled&&c.tenantId===process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID){
        try{signed(request,true);available=true;}catch(e){if(!(e instanceof Refusal))throw e;}
      }
      return {enabled:available,tenantId:c.tenantId};
    }catch(error){return failure(reply,request,error);}
  });
  if(!enabled)return;
  app.get(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=query.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const prior=await matchingActive(tx,actor.tenantId,input);
        const info=prior?grantInfo(prior.row,prior.data):null;
        let who:Recipient,source:{preview:Preview;sourceDigest:string};
        try{who=await exactRecipient(tx,actor.tenantId,input.recipientId);source=await readSource(tx,actor.tenantId,input);}
        catch(e){if(prior&&e instanceof Refusal)return {...input,tenantId:actor.tenantId,state:'stale',grant:info};throw e;}
        if(prior&&(!samePair(prior.data,input)||prior.data.membershipId!==who.membershipId||prior.data.accessId!==who.accessId||
          prior.data.sourceDigest!==source.sourceDigest||await now(tx)>=Date.parse(prior.data.expiresAt)))
          return {...input,tenantId:actor.tenantId,state:'stale',grant:info};
        return {...input,tenantId:actor.tenantId,state:prior?'granted':'available',grant:info,recipient:who,...source,
          request:prior?await requestView(tx,actor.tenantId,prior.row,prior.data,true):null};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=manageCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        if(input.action==='revoke'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId))).limit(1);
          if(!row||row.data.visitId!==input.visitId||row.data.recipientId!==input.recipientId)throw missing();
          if(row.status==='revoked'&&row.version===input.expectedVersion+1)return {grantId:row.id,version:row.version,state:'revoked'};
          if(row.version!==input.expectedVersion)throw conflict();exactGrant(row);
          await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
          await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_grant_revoked',granted,row.id);
          return {grantId:row.id,version:row.version+1,state:'revoked'};
        }
        if(input.action==='verify'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'))).limit(1);
          if(!row)throw missing();
          const {g}=await currentGrant(tx,actor.tenantId,row);
          const req=await getRequest(tx,actor.tenantId,row,g);
          if(!req||req.row.id!==input.requestId||req.data.requestDigest!==input.requestDigest)throw conflict();
          const prior=await getVerification(tx,actor.tenantId,row.id,req,g);
          if(prior)return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'verified_for_staff',...prior};
          const data=petContract.staff_request_intake.parse({householdId:g.householdId,petId:g.petId,visitId:g.visitId,visitVersion:g.visitVersion,
            requestType:'alternate_time',source:'existing_verified_request',staffVerified:true,
            preferredDate:req.data.preferredDate,preferredWindow:req.data.preferredWindow});
          // Explicit current manager attestation, exact stored request, same
          // ordinary intake validation and lock. No direct appointment write.
          await enforcePetStaffRequestIntake({tx,tenantId:actor.tenantId,next:{status:'pending',data},actorId:actor.userId,
            badState:(m)=>new Refusal(409,m),notFound:missing});
          const recordedAt=new Date(await now(tx)).toISOString();
          if(recordedAt>=g.expiresAt)throw missing();
          const [staff]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:staffKind,
            title:'Staff-verified household timing request',status:'pending',data,createdByUserId:actor.userId}).returning({id:items.id});
          const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:verified,
            title:'Private household timing request verification',status:'recorded',createdByUserId:actor.userId,
            data:{grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,staffIntakeId:staff.id,recordedAt}}).returning({id:items.id});
          await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_verified',verified,receipt.id);
          await audit(tx,actor.tenantId,actor.userId,slug+'_industry_created',staffKind,staff.id);
          return {grantId:row.id,requestId:req.row.id,requestDigest:req.data.requestDigest,state:'verified_for_staff',
            id:receipt.id,staffIntakeId:staff.id,recordedAt};
        }
        if(actor.userId===input.recipientId)throw missing();
        const who=await exactRecipient(tx,actor.tenantId,input.recipientId),source=await readSource(tx,actor.tenantId,input);
        if(input.membershipId!==who.membershipId||input.accessId!==who.accessId||input.sourceDigest!==source.sourceDigest)throw conflict();
        const prior=await matchingActive(tx,actor.tenantId,input);
        if(prior){
          if(!samePair(prior.data,input))throw conflict();await currentGrant(tx,actor.tenantId,prior.row,who);
          return {grantId:prior.row.id,version:1,state:'granted',expiresAt:prior.data.expiresAt};
        }
        const ms=await now(tx),issuedAt=new Date(ms).toISOString(),expiresAt=new Date(ms+grantLife).toISOString();
        const {action,confirmed,...fields}=input;
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:granted,
          title:'Private booked visit timing request grant',status:'active',createdByUserId:actor.userId,
          data:{...fields,issuedAt,expiresAt}}).returning({id:items.id});
        await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_granted',granted,row.id);
        return {grantId:row.id,version:1,state:'granted',expiresAt};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request);const query=z.object({entry:z.literal('1').optional()}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const rows=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(201);
        if(rows.length>200||new Set(rows.map(r=>exactGrant(r).householdId)).size>1||
          new Set(rows.map(r=>exactGrant(r).visitId)).size!==rows.length)throw conflict();
        const grants=[];
        for(const row of rows){
          try{
            const {g,preview}=await currentGrant(tx,actor.tenantId,row,who);
            grants.push({grantId:row.id,expiresAt:g.expiresAt,preview,request:await requestView(tx,actor.tenantId,row,g)});
          }catch(e){if(!(e instanceof Refusal))throw e;/* absent on expiration, changed membership, or booking */}
        }
        if(query.entry==='1')return {tenantId:actor.tenantId,recipientId:actor.userId,active:grants.length,attention:grants.filter(g=>!g.request).length,pending:grants.filter(g=>g.request?.state==='pending').length};
        return {tenantId:actor.tenantId,recipientId:actor.userId,grants};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=ownerCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const who=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,granted),eq(items.id,input.grantId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const {g,preview}=await currentGrant(tx,actor.tenantId,row,who);
        if(Math.abs(Date.parse(input.preferredDate+'T00:00:00Z')-Date.parse(preview.bookingDate+'T00:00:00Z'))>14*day)
          throw new Refusal(400,'Choose a preferred date within 14 days of the original visit.');
        const expected=requestDigest(row.id,g,input.preferredDate,input.preferredWindow),prior=await getRequest(tx,actor.tenantId,row,g);
        if(prior){
          if(prior.data.requestDigest!==expected)throw conflict();
          return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
        }
        const recordedAt=new Date(await now(tx)).toISOString();if(recordedAt>=g.expiresAt)throw missing();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:requested,
          title:'Private household timing request',status:'pending',createdByUserId:actor.userId,
          data:{grantId:row.id,recipientId:g.recipientId,membershipId:g.membershipId,sourceDigest:g.sourceDigest,
            preferredDate:input.preferredDate,preferredWindow:input.preferredWindow,requestDigest:expected,recordedAt}}).returning({id:items.id});
        await audit(tx,actor.tenantId,actor.userId,'pet_owner_timing_requested',requested,saved.id);
        return {grantId:row.id,request:await requestView(tx,actor.tenantId,row,g)};
      });
    }catch(error){return failure(reply,request,error);}
  });
}
