import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as rows} from '../schema.js';
import {petCareRecoveryScope} from '../lib/industry/pet-care-recovery-scope.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
const slug='pet-service-manager',kind='industry_v1:private_purpose_contact';
const scope=(tenantId:string,itemType:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,itemType),isNull(rows.deletedAt));
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const purpose=z.enum(['emergency','pickup']);
const pair={householdId:id,petId:id};
const listSpec=z.object(pair).strict();
const stamp=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const phone=z.string().regex(/^\+[1-9][0-9]{7,14}$/);
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('issue'),...pair,purpose,phone,consentVerified:z.literal(true),
    expiresAt:z.string().refine(stamp)}).strict(),
  z.object({action:z.literal('replace'),...pair,purpose,phone,consentVerified:z.literal(true),
    expiresAt:z.string().refine(stamp),contactId:id,expectedVersion:version}).strict(),
  z.object({action:z.literal('revoke'),...pair,purpose,contactId:id,expectedVersion:version}).strict(),
  z.object({action:z.literal('reveal'),visitId:id,expectedVersion:version,purpose,neededNow:z.literal(true)}).strict(),
]);
const unavailable={error:'Private visit contacts are not available for this request.'};
const conflict={error:'The exact contact or visit changed. Review the current record.'};
const ms=60_000;

function encryptionKey(){
  const encoded=process.env.PET_VISIT_CONTACT_KEY;
  if(!encoded||!/^([A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(encoded))return null;
  const bytes=Buffer.from(encoded,'base64');
  return bytes.length===32&&bytes.toString('base64')===encoded?bytes:null;
}
function aad(tenantId:string,householdId:string,petId:string,purpose:string,expiresAt:string,nonce:string){
  return Buffer.from(JSON.stringify(['pet-private-purpose-contact-v1',tenantId,householdId,petId,purpose,expiresAt,nonce]));
}
function pack(key:Buffer,clear:string,binding:Buffer){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(binding);
  return Buffer.concat([iv,cipher.update(clear,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
function unpack(key:Buffer,value:unknown,binding:Buffer){
  if(typeof value!=='string'||value.length>96)return null;
  try{
    const payload=Buffer.from(value,'base64');
    if(payload.length<36||payload.length>45)return null;
    const cipher=createDecipheriv('aes-256-gcm',key,payload.subarray(0,12));
    cipher.setAAD(binding);cipher.setAuthTag(payload.subarray(-16));
    const number=Buffer.concat([cipher.update(payload.subarray(12,-16)),cipher.final()]).toString('utf8');
    return phone.safeParse(number).success?number:null;
  }catch{return null;}
}
function identity(request:FastifyRequest){
  const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string};
    authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  if(!r.tenantContext?.membershipRole||!r.user?.id||typeof r.authTokenFingerprint!=='string'||
    (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))return null;
  return {tenantId:r.tenantContext.tenantId,actorId:r.user.id,fingerprint:r.authTokenFingerprint};
}
async function petHousehold(tx:Tx,tenantId:string,petId:string,householdId:string){
  const [pet]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'industry_v1:pet_profile'),eq(rows.id,petId),
    eq(rows.status,'active'),sql`${rows.data}->>'householdId'=${householdId}`)).limit(1);
  if(!pet)return false;
  const [house]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'industry_v1:household'),eq(rows.id,householdId),
    eq(rows.status,'active'))).limit(1);
  return !!house;
}
async function forPet(tx:Tx,tenantId:string,petId:string,householdId:string){
  return tx.select().from(rows).where(and(scope(tenantId,kind),
    sql`${rows.data}->>'petId'=${petId} and ${rows.data}->>'householdId'=${householdId}`)).limit(61);
}
type ContactSummary={purpose:z.infer<typeof purpose>;state:string;contactId?:string;version?:number;
  expiresAt?:string;replacesContactId?:string;replacedAt?:string};
function summary(values:Row[],now:number):ContactSummary[]{
  return purpose.options.map(use=>{
    const match=values.filter(row=>row.data.purpose===use&&row.status==='issued');
    const live=match.filter(row=>stamp(row.data.expiresAt)&&Date.parse(String(row.data.expiresAt))>now);
    if(match.some(row=>!stamp(row.data.expiresAt))||live.length>1)return {purpose:use,state:'unverified'};
    if(live.length===1)return {purpose:use,state:'active',contactId:live[0].id,version:live[0].version,expiresAt:String(live[0].data.expiresAt),
      ...(id.safeParse(live[0].data.replacesContactId).success?{replacesContactId:String(live[0].data.replacesContactId),
        replacedAt:stamp(live[0].data.replacedAt)?String(live[0].data.replacedAt):undefined}:{})};
    return {purpose:use,state:match.length?'expired':'not_configured'};
  });
}
async function nowAt(tx:Tx){
  const clock=await tx.execute<{now:number}>(sql`select (extract(epoch from clock_timestamp())*1000)::float8 as now`);
  const now=clock.rows[0]?.now;
  if(!Number.isFinite(now))throw new Error('Pet contact clock unavailable');
  return now;
}
export function registerPetVisitContacts(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    isManager:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const auth=identity(request);
    if(!auth||!isManager(request))return reply.code(404).send(unavailable);
    const selected=listSpec.safeParse(request.query);
    if(!selected.success)return reply.code(400).send(unavailable);
    try{
      const result=await db.transaction(async tx=>{
        const {householdId,petId}=selected.data;
        if(!await petHousehold(tx,auth.tenantId,petId,householdId))return null;
        const rows=await forPet(tx,auth.tenantId,petId,householdId),enabled=!!encryptionKey();
        return rows.length>60?{enabled,contacts:[]}:{enabled,contacts:summary(rows,await nowAt(tx))};
      },{accessMode:'read only',isolationLevel:'repeatable read'});
      return result??reply.code(404).send(unavailable);
    }catch{request.log.error('Pet visit contact metadata unavailable');return reply.code(503).send(unavailable);}
  });
  app.post(path,{preHandler:guards,bodyLimit:1536},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const auth=identity(request);
    if(!auth)return reply.code(404).send(unavailable);
    const parsed=command.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send(unavailable);
    const input=parsed.data,{tenantId,actorId,fingerprint}=auth;
    if(input.action!=='reveal'&&!isManager(request))return reply.code(404).send(unavailable);
    // Revocation must remain possible even when the key is missing or rotated.
    const key=encryptionKey();
    if(!key&&input.action!=='revoke')return reply.code(503).send(unavailable);
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const now=await nowAt(tx);
        if(input.action==='reveal'){
          const assigned=await petCareRecoveryScope(tx,{tenantId,userId:actorId,fingerprint,visitId:input.visitId,version:input.expectedVersion});
          if(!assigned)return {status:404,body:unavailable};
          const [visit]=await tx.select({data:rows.data}).from(rows).where(and(scope(tenantId,'industry_v1:service_booking'),
            eq(rows.id,input.visitId),eq(rows.version,input.expectedVersion),eq(rows.status,'arrived'))).limit(1);
          const start=Date.parse(String(visit?.data.actualArrivedAt)),duration=visit?.data.duration;
          if(!visit||!Number.isFinite(start)||typeof duration!=='number'||!Number.isInteger(duration)||duration<5||
            now<start||now>=start+Math.min(duration+15,240)*ms)return {status:404,body:unavailable};
          const petId=id.safeParse(visit.data.petId);
          if(!petId.success)return {status:404,body:unavailable};
          const [profile]=await tx.select({data:rows.data}).from(rows).where(and(scope(tenantId,'industry_v1:pet_profile'),
            eq(rows.id,petId.data),eq(rows.status,'active'))).limit(1);
          const household=id.safeParse(profile?.data.householdId);
          if(!household.success||!await petHousehold(tx,tenantId,petId.data,household.data))return {status:404,body:unavailable};
          const history=await forPet(tx,tenantId,petId.data,household.data);
          if(history.length>60)return {status:404,body:unavailable};
          const entry=summary(history,now).find(row=>row.purpose===input.purpose&&row.state==='active');
          const contact=history.find(row=>row.id===entry?.contactId);
          if(!contact||!stamp(contact.data.expiresAt)||typeof contact.data.nonce!=='string')return {status:404,body:unavailable};
          const verifiedAt=await nowAt(tx),remaining=Math.floor(Math.min(30_000,start+Math.min(duration+15,240)*ms-verifiedAt,
            Date.parse(String(contact.data.expiresAt))-verifiedAt));
          if(remaining<1)return {status:404,body:unavailable};
          const number=unpack(key!,contact.data.encryptedPhone,aad(tenantId,household.data,petId.data,input.purpose,
            String(contact.data.expiresAt),contact.data.nonce));
          if(!number)return {status:404,body:unavailable};
          await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'pet_private_contact_revealed',entityType:kind,
            entityId:contact.id,metadata:{moduleSlug:slug,purpose:input.purpose,visitId:input.visitId,visitVersion:input.expectedVersion}});
          return {status:200,body:{purpose:input.purpose,phone:number,visibleMs:remaining}};
        }
        const {householdId,petId}=input;
        if(input.action==='revoke'){
          // Scope by the original stored pair, even if the pet later changes households.
          const [contact]=await tx.select().from(rows).where(and(scope(tenantId,kind),eq(rows.id,input.contactId),
            sql`${rows.data}->>'petId'=${petId} and ${rows.data}->>'householdId'=${householdId} and ${rows.data}->>'purpose'=${input.purpose}`)).limit(1);
          if(!contact)return {status:404,body:unavailable};
          if(contact.status==='revoked'&&contact.version===input.expectedVersion+1)return {status:200,body:{state:'revoked'}};
          if(contact.status!=='issued'||contact.version!==input.expectedVersion)return {status:409,body:conflict};
          const revokedAt=new Date(Math.floor(now)),saved={...contact.data,revokedAt:revokedAt.toISOString(),revokedBy:actorId};
          delete (saved as Record<string,unknown>).encryptedPhone;
          await tx.update(rows).set({data:saved,status:'revoked',version:contact.version+1,updatedAt:revokedAt})
            .where(and(scope(tenantId,kind),eq(rows.id,contact.id),eq(rows.version,contact.version)));
          return {status:200,body:{state:'revoked'}};
        }
        if(!await petHousehold(tx,tenantId,petId,householdId))return {status:404,body:unavailable};
        const history=await forPet(tx,tenantId,petId,householdId),state=summary(history,now).find(row=>row.purpose===input.purpose)?.state;
        const expiry=Date.parse(input.expiresAt);
        if(history.length>=60||state==='unverified'||expiry<=now||expiry-now>90*1440*ms)
          return {status:409,body:{error:'Review the current authorization and choose an expiry within 90 days.'}};
        if(input.action==='replace'){
          const current=summary(history,now).find(row=>row.purpose===input.purpose&&row.state==='active');
          const prior=history.find(row=>row.id===current?.contactId);
          if(!prior||prior.id!==input.contactId||prior.version!==input.expectedVersion)
            return {status:409,body:conflict};
          const replacedAt=new Date(Math.floor(now)),newId=randomUUID(),nonce=randomBytes(16).toString('hex');
          // Under the same tenant lock as reveal/revoke, remove old custody and
          // issue fresh consent atomically. Never leave a partial replacement.
          const oldData={...prior.data,revokedAt:replacedAt.toISOString(),revokedBy:actorId,replacedByContactId:newId};
          delete (oldData as Record<string,unknown>).encryptedPhone;
          const [updated]=await tx.update(rows).set({data:oldData,status:'revoked',version:prior.version+1,updatedAt:replacedAt})
            .where(and(scope(tenantId,kind),eq(rows.id,prior.id),eq(rows.version,input.expectedVersion))).returning({id:rows.id});
          if(!updated)throw new Error('Exact contact replacement changed');
          await tx.insert(rows).values({id:newId,tenantId,moduleSlug:slug,itemType:kind,status:'issued',title:'Private purpose contact',
            createdByUserId:actorId,data:{householdId,petId,purpose:input.purpose,consentVerified:true,expiresAt:input.expiresAt,nonce,
              replacesContactId:prior.id,replacedAt:replacedAt.toISOString(),
              encryptedPhone:pack(key!,input.phone,aad(tenantId,householdId,petId,input.purpose,input.expiresAt,nonce))}});
          await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'pet_private_contact_replaced',entityType:kind,
            entityId:newId,metadata:{moduleSlug:slug,purpose:input.purpose,priorContactId:prior.id,priorVersion:prior.version}});
          return {status:201,body:{state:'replaced',contactId:newId,replacesContactId:prior.id}};
        }
        if(state==='active')return {status:409,body:{error:'Review and replace or revoke the current authorization first.'}};
        // Clear expired payloads for this purpose on renewal. Audit metadata remains.
        for(const entry of history.filter(row=>row.data.purpose===input.purpose&&row.status==='issued')){
          const saved={...entry.data};
          delete saved.encryptedPhone;
          await tx.update(rows).set({data:saved,status:'expired',version:entry.version+1,updatedAt:new Date(Math.floor(now))})
            .where(and(scope(tenantId,kind),eq(rows.id,entry.id),eq(rows.version,entry.version)));
        }
        const nonce=randomBytes(16).toString('hex');
        await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:kind,status:'issued',title:'Private purpose contact',
          createdByUserId:actorId,data:{householdId,petId,purpose:input.purpose,consentVerified:true,expiresAt:input.expiresAt,nonce,
            encryptedPhone:pack(key!,input.phone,aad(tenantId,householdId,petId,input.purpose,input.expiresAt,nonce))}});
        return {status:201,body:{state:'recorded'}};
      });
      return reply.code(result.status).send(result.body);
    }catch{request.log.error('Pet visit contact action unavailable');return reply.code(503).send(unavailable);}
  });
}
