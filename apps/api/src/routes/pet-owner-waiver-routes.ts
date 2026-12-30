import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {exactRecipient,verifyCurrentManager,Refusal as OwnerAccessRefusal} from './pet-owner-report-routes.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
const slug='pet-service-manager',grantKind='industry_v1:private_owner_waiver_grant',ackKind='industry_v1:private_owner_waiver_ack';
const agreementGrantKind='industry_v1:private_owner_waiver_agreement_authorization',agreementKind='industry_v1:private_owner_waiver_agreement',agreementWithdrawalKind='industry_v1:private_owner_waiver_agreement_withdrawal';
const id=z.string().uuid(),ver=z.number().int().min(1).max(2147483646),digest=z.string().regex(/^[a-f0-9]{64}$/);
const wire=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(ver);
const pair=z.object({householdId:id,householdVersion:ver,intakeId:id,intakeVersion:ver,waiverId:id,waiverVersion:ver,recipientId:id}).strict();
const query=pair.extend({householdVersion:wire,intakeVersion:wire,waiverVersion:wire}).strict();
const command=z.discriminatedUnion('action',[
 pair.extend({action:z.literal('release'),membershipId:id,accessId:id,sourceDigest:digest,priorGrantId:id.nullable(),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('revoke'),grantId:id,intakeId:id,recipientId:id,expectedVersion:ver,confirmed:z.literal(true)}).strict(),
]);
const ack=z.object({grantId:id,sourceDigest:digest,confirmed:z.literal(true)}).strict();
const instant=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const stored=pair.extend({membershipId:id,accessId:id,sourceDigest:digest,generation:ver,priorGrantId:id.nullable(),
 issuedAt:z.string().refine(instant),expiresAt:z.string().refine(instant),revokedAt:z.string().refine(instant).optional(),revokedBy:id.optional()}).strict();
const receipt=z.object({grantId:id,sourceDigest:digest,membershipId:id,recordedAt:z.string().refine(instant)}).strict();
type Pair=z.infer<typeof pair>;type Stored=z.infer<typeof stored>;
const duration=7*86_400_000;
const scope=(tenant:string,kind:string)=>and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const missing=()=>new OwnerAccessRefusal(404,'The exact household waiver reading is unavailable.');
const conflict=()=>new OwnerAccessRefusal(409,'The selected intake edition, recipient or release changed. Recheck before continuing.');
const services={training:'Private training',classes:'Group classes',in_home:'In-home visits'} as const;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const samePair=(a:Pair,b:Pair)=>a.householdId===b.householdId&&a.householdVersion===b.householdVersion&&a.intakeId===b.intakeId&&
 a.intakeVersion===b.intakeVersion&&a.waiverId===b.waiverId&&a.waiverVersion===b.waiverVersion&&a.recipientId===b.recipientId;
const pairOf=(a:Pair):Pair=>({householdId:a.householdId,householdVersion:a.householdVersion,intakeId:a.intakeId,intakeVersion:a.intakeVersion,waiverId:a.waiverId,waiverVersion:a.waiverVersion,recipientId:a.recipientId});
async function now(tx:Tx){
 const r=await tx.execute<{ms:string}>(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`);
 const ms=Number(r.rows[0]?.ms);if(!Number.isSafeInteger(ms))throw Error('Database clock unavailable');return ms;
}
async function source(tx:Tx,tenant:string,p:Pair){
 const take=async(kind:string,key:string,version:number,status:string)=>(await tx.select().from(items).where(and(scope(tenant,'industry_v1:'+kind),eq(items.id,key),eq(items.version,version),eq(items.status,status))).limit(1))[0];
 const household=await take('household',p.householdId,p.householdVersion,'active');
 const intake=await take('household_intake',p.intakeId,p.intakeVersion,'pending');
 const edition=await take('waiver_edition',p.waiverId,p.waiverVersion,'published');
 if(!household||!intake||!edition||intake.data.householdId!==household.id||intake.data.waiverId!==edition.id||
  !ver.safeParse(edition.data.revision).success||!text(edition.data.terms,6000)||typeof intake.data.service!=='string'||!Object.hasOwn(services,intake.data.service))throw missing();
 const latest=await tx.select().from(items).where(and(scope(tenant,'industry_v1:waiver_edition'),eq(items.status,'published')))
  .orderBy(sql`(${items.data}->>'revision')::int desc`).limit(2);
 if(latest[0]?.id!==edition.id||latest[1]?.data.revision===edition.data.revision)throw missing();
 const ids=z.array(id).min(1).max(12).safeParse(JSON.parse(String(intake.data.petIds)));
 if(!ids.success||new Set(ids.data).size!==ids.data.length)throw missing();
 const pets=[];
 for(const petId of [...ids.data].sort()){
  const [pet]=await tx.select().from(items).where(and(scope(tenant,'industry_v1:pet_profile'),eq(items.id,petId),eq(items.status,'active'))).limit(1);
  if(!pet||pet.data.householdId!==household.id||!text(pet.title,160)||!ver.safeParse(pet.version).success)throw missing();
  pets.push({id:pet.id,version:pet.version,label:pet.title});
 }
 const preview={edition:Number(edition.data.revision),service:services[intake.data.service as keyof typeof services],pets:pets.map(x=>x.label),terms:edition.data.terms as string};
 const sourceDigest=createHash('sha256').update(JSON.stringify([pairOf(p),pets,preview])).digest('hex');
 return {preview,sourceDigest};
}
function parseStored(row:Item):Stored{
 const r=stored.safeParse(row.data);
 if(!r.success||row.deletedAt||!['active','revoked'].includes(row.status)||row.version!==(row.status==='active'?1:2)||
  Date.parse(r.data.expiresAt)-Date.parse(r.data.issuedAt)!==duration||
  (row.status==='revoked'?(!r.data.revokedAt||!r.data.revokedBy||r.data.revokedAt<r.data.issuedAt):!!r.data.revokedAt||!!r.data.revokedBy))throw conflict();
 return r.data;
}
async function history(tx:Tx,tenant:string,intakeId:string){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,grantKind),sql`${items.data}->>'intakeId'=${intakeId}`)).limit(51);
 if(rows.length>50)throw conflict();
 const found=rows.map(row=>({row,d:parseStored(row)})).sort((a,b)=>a.d.generation-b.d.generation);
 if(found.some((g,i)=>g.d.generation!==i+1||g.d.priorGrantId!==(i?found[i-1].row.id:null)))throw conflict();
 return found.at(-1)??null;
}
async function readReceipt(tx:Tx,tenant:string,row:Item,d:Stored){
 const receipts=await tx.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'grantId'=${row.id}`)).limit(2);
 if(!receipts.length)return null;
 const [r]=receipts,p=receipt.safeParse(r.data);
 if(receipts.length!==1||!p.success||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==d.recipientId||
  p.data.sourceDigest!==d.sourceDigest||p.data.membershipId!==d.membershipId||p.data.recordedAt<d.issuedAt||p.data.recordedAt>=d.expiresAt)throw conflict();
 return {id:r.id,recordedAt:p.data.recordedAt};
}
async function currentGrant(tx:Tx,tenant:string,row:Item,who:Awaited<ReturnType<typeof exactRecipient>>,at:number){
 const d=parseStored(row);
 if(row.status!=='active'||d.recipientId!==who.userId||d.membershipId!==who.membershipId||d.accessId!==who.accessId||Date.parse(d.expiresAt)<=at)throw missing();
 const latest=await history(tx,tenant,d.intakeId);if(latest?.row.id!==row.id)throw missing();
 const s=await source(tx,tenant,d);if(s.sourceDigest!==d.sourceDigest)throw conflict();
 const a=await readReceipt(tx,tenant,row,d);
 return {grantId:row.id,sourceDigest:d.sourceDigest,expiresAt:d.expiresAt,preview:s.preview,receipt:a};
}
function signed(request:FastifyRequest,manager:boolean,pilot=true){
 const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
  authSession?:{sessionType:string;moduleId?:string}};
 const c=r.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
  (pilot&&c.tenantId!==process.env.OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID)||(manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
  (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw missing();
 return {tenantId:c.tenantId,userId:r.user.id};
}
async function failure(reply:FastifyReply,request:FastifyRequest,e:unknown){
 if(e instanceof OwnerAccessRefusal)return reply.code(e.status).send({error:e.status===404?'The exact household waiver reading is unavailable.':conflict().message});
 if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact waiver selection and confirmation.'});
 request.log.error('Pet household waiver verification unavailable');
 return reply.code(503).send({error:'The exact waiver reading could not be verified. Reload before retrying.'});
}
export function registerPetOwnerWaiver(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const enabled=process.env.OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED==='1'&&id.safeParse(process.env.OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID).success;
 const agreementEnabled=enabled&&process.env.OPERATOROS_PET_OWNER_WAIVER_AGREEMENT_ENABLED==='1';
 const noCache=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const manager={onRequest:noCache,preHandler:guards,bodyLimit:4096},viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
 function managerActor(r:FastifyRequest,pilot=true){if(!canManage(r))throw missing();return signed(r,true,pilot);}
 async function viewerActor(r:FastifyRequest){const c=await resolveTenantContext(r);if(!c)throw missing();(r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;return signed(r,false);}
 app.get(path+'/admin/availability',manager,async(r,reply)=>{
  try{const a=managerActor(r,false);return {tenantId:a.tenantId,enabled:enabled&&a.tenantId===process.env.OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID};}
  catch(e){return failure(reply,r,e);}
 });
 if(!enabled)return;
 async function managerView(tx:Tx,tenant:string,p:Pair){
  const prior=await history(tx,tenant,p.intakeId),at=await now(tx),base={tenantId:tenant,...pairOf(p)};
  if(prior&&prior.d.recipientId!==p.recipientId&&prior.row.status==='active'&&Date.parse(prior.d.expiresAt)>at)throw conflict();
  const priorInfo=prior&&prior.d.recipientId===p.recipientId?{id:prior.row.id,version:prior.row.version,expiresAt:prior.d.expiresAt,sourceDigest:prior.d.sourceDigest,
   receipt:await readReceipt(tx,tenant,prior.row,prior.d)}:null;
  let who:Awaited<ReturnType<typeof exactRecipient>>,s:Awaited<ReturnType<typeof source>>;
  try{who=await exactRecipient(tx,tenant,p.recipientId);s=await source(tx,tenant,p);}
  catch(e){if(priorInfo&&e instanceof OwnerAccessRefusal)return {...base,state:'stale',grant:priorInfo,canRelease:false};throw e;}
  const view={...base,recipient:{userId:who.userId,membershipId:who.membershipId,accessId:who.accessId,name:who.name,email:who.email},...s,priorGrantId:prior?.row.id??null};
  if(prior&&priorInfo&&prior.row.status==='active'&&Date.parse(prior.d.expiresAt)>at){
   if(!samePair(prior.d,p)||prior.d.membershipId!==who.membershipId||prior.d.accessId!==who.accessId||prior.d.sourceDigest!==s.sourceDigest)
    return {...base,state:'stale',grant:priorInfo,canRelease:false};
   return {...view,state:'released',grant:priorInfo,canRelease:false};
  }
  return {...view,state:priorInfo?(prior?.row.status==='revoked'?'revoked':'expired'):'available',grant:priorInfo,canRelease:true};
 }

 // The reading grant never implies assent. A separate manager-issued
 // authorization permits one explicit signed-account response to the exact
 // current terms and pet cohort. The response is an in-app record, not an
 // externally validated electronic signature or service clearance.
 const agreementPin=z.object({grantId:id,sourceDigest:digest}).strict();
 const agreementAdmin=agreementPin.extend({action:z.enum(['authorize','revoke']),confirmed:z.literal(true)}).strict();
 const agreementResponse=agreementPin.extend({choice:z.enum(['agree','decline','withdraw']),confirmed:z.literal(true)}).strict();
 async function agreementContext(tx:Tx,a:{tenantId:string;userId:string},p:z.infer<typeof agreementPin>,admin:boolean){
  if(!agreementEnabled)throw missing();const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,p.grantId),eq(items.status,'active'))).limit(1).for('share');if(!row)throw missing();const d=parseStored(row),who=await exactRecipient(tx,a.tenantId,d.recipientId);if(!admin&&who.userId!==a.userId)throw missing();const v=await currentGrant(tx,a.tenantId,row,who,await now(tx));if(v.sourceDigest!==p.sourceDigest)throw conflict();
  const termsDigest=createHash('sha256').update(v.preview.terms).digest('hex');
  async function one(kind:string){const rows=await tx.select().from(items).where(and(scope(a.tenantId,kind),sql`${items.data}->>'grantId'=${p.grantId}`)).limit(2).for('share');if(rows.length>1)throw conflict();return rows[0]??null;}
  const auth=await one(agreementGrantKind),response=await one(agreementKind),withdrawal=await one(agreementWithdrawalKind);
  if(auth&&(!['active','revoked'].includes(auth.status)||auth.version!==(auth.status==='active'?1:2)||auth.createdByUserId===d.recipientId||auth.data.sourceDigest!==p.sourceDigest||auth.data.termsDigest!==termsDigest||auth.data.membershipId!==d.membershipId||auth.data.accessId!==d.accessId))throw conflict();
  if(response&&(!auth||!v.receipt||response.status!=='recorded'||response.version!==1||response.createdByUserId!==d.recipientId||response.data.authorizationId!==auth.id||response.data.sourceDigest!==p.sourceDigest||response.data.termsDigest!==termsDigest||response.data.readReceiptId!==v.receipt.id||response.data.membershipId!==d.membershipId||response.data.accessId!==d.accessId||!['agree','decline'].includes(String(response.data.choice))||!instant(response.data.recordedAt)||String(response.data.recordedAt)<v.receipt.recordedAt))throw conflict();
  if(withdrawal&&(!response||response.data.choice!=='agree'||withdrawal.version!==1||withdrawal.status!=='recorded'||withdrawal.createdByUserId!==d.recipientId||withdrawal.data.agreementId!==response.id||withdrawal.data.sourceDigest!==p.sourceDigest||withdrawal.data.termsDigest!==termsDigest||!instant(withdrawal.data.recordedAt)||String(withdrawal.data.recordedAt)<String(response.data.recordedAt)))throw conflict();
  return {d,v,auth,response,withdrawal,termsDigest};
 }
 function agreementView(a:{tenantId:string},p:z.infer<typeof agreementPin>,s:Awaited<ReturnType<typeof agreementContext>>){return {tenantId:a.tenantId,...p,enabled:true,authorization:s.auth?{id:s.auth.id,status:s.auth.status}:null,readAcknowledged:!!s.v.receipt,termsDigest:s.termsDigest,agreement:s.response?{id:s.response.id,choice:s.response.data.choice,recordedAt:s.response.data.recordedAt,withdrawnAt:s.withdrawal?.data.recordedAt??null}:null};}
 for(const admin of [false,true])app.get(path+(admin?'/admin/agreement':'/agreement'),admin?manager:viewer,async(r,reply)=>{try{const a=admin?managerActor(r):await viewerActor(r),p=agreementPin.parse(r.query);if(!agreementEnabled)return {tenantId:a.tenantId,...p,enabled:false};return await db.transaction(async tx=>{await lock(tx,a.tenantId);if(admin)await verifyCurrentManager(tx,a.tenantId,a.userId);return agreementView(a,p,await agreementContext(tx,a,p,admin));});}catch(e){return failure(reply,r,e);}});
 app.post(path+'/admin/agreement',manager,async(r,reply)=>{try{const a=managerActor(r),{action,confirmed:_,...p}=agreementAdmin.parse(r.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const s=await agreementContext(tx,a,p,true);if(action==='authorize'){if(s.auth){if(s.auth.status!=='active')throw conflict();return agreementView(a,p,s);}await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:agreementGrantKind,status:'active',title:'Separate in-app exact waiver agreement authorization',createdByUserId:a.userId,data:{...p,termsDigest:s.termsDigest,membershipId:s.d.membershipId,accessId:s.d.accessId,recordedAt:new Date().toISOString()}});}else{if(!s.auth)throw conflict();if(s.auth.status==='active')await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date()}).where(and(eq(items.id,s.auth.id),eq(items.version,1)));}return agreementView(a,p,await agreementContext(tx,a,p,true));});}catch(e){return failure(reply,r,e);}});
 app.post(path+'/agreement',viewer,async(r,reply)=>{try{const a=await viewerActor(r),{choice,confirmed:_,...p}=agreementResponse.parse(r.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const s=await agreementContext(tx,a,p,false);if(!s.auth||!s.v.receipt)throw missing();if(choice==='withdraw'){if(!s.response||s.response.data.choice!=='agree')throw conflict();if(!s.withdrawal)await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:agreementWithdrawalKind,status:'recorded',title:'In-app agreement withdrawal request',createdByUserId:a.userId,data:{...p,agreementId:s.response.id,termsDigest:s.termsDigest,recordedAt:new Date().toISOString()}});}else{if(s.auth.status!=='active')throw missing();if(s.response){if(s.response.data.choice!==choice)throw conflict();return agreementView(a,p,s);}await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:agreementKind,status:'recorded',title:'Authenticated exact in-app waiver response',createdByUserId:a.userId,data:{...p,authorizationId:s.auth.id,termsDigest:s.termsDigest,readReceiptId:s.v.receipt.id,membershipId:s.d.membershipId,accessId:s.d.accessId,choice,recordedAt:new Date().toISOString()}});}return agreementView(a,p,await agreementContext(tx,a,p,false));});}catch(e){return failure(reply,r,e);}});
 app.get(path+'/admin',manager,async(r,reply)=>{
  try{const a=managerActor(r),p=query.parse(r.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return managerView(tx,a.tenantId,p);
  });}catch(e){return failure(reply,r,e);}
 });
 app.post(path+'/admin',manager,async(r,reply)=>{
  try{const a=managerActor(r),i=command.parse(r.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);
   if(i.action==='revoke'){
    const prior=await history(tx,a.tenantId,i.intakeId);
    if(!prior||prior.row.id!==i.grantId||prior.d.recipientId!==i.recipientId)throw missing();
    if(prior.row.status==='revoked'&&prior.row.version===i.expectedVersion+1)return {grantId:i.grantId,state:'revoked'};
    if(prior.row.status!=='active'||prior.row.version!==i.expectedVersion)throw conflict();
    const revokedAt=new Date(await now(tx)).toISOString();
    await tx.update(items).set({status:'revoked',version:prior.row.version+1,updatedAt:new Date(revokedAt),data:{...prior.row.data,revokedAt,revokedBy:a.userId}}).where(eq(items.id,prior.row.id));
    return {grantId:i.grantId,state:'revoked'};
   }
   if(i.recipientId===a.userId)throw missing();
   const who=await exactRecipient(tx,a.tenantId,i.recipientId),s=await source(tx,a.tenantId,i);
   if(i.membershipId!==who.membershipId||i.accessId!==who.accessId||i.sourceDigest!==s.sourceDigest)throw conflict();
   const prior=await history(tx,a.tenantId,i.intakeId),at=await now(tx);
   if(prior&&prior.row.status==='active'&&Date.parse(prior.d.expiresAt)>at){
    if(prior.d.priorGrantId===i.priorGrantId&&samePair(prior.d,i)&&prior.d.membershipId===who.membershipId&&prior.d.accessId===who.accessId&&prior.d.sourceDigest===s.sourceDigest)
     return {grantId:prior.row.id,state:'released'};
    throw conflict();
   }
   if((prior?.row.id??null)!==i.priorGrantId)throw conflict();
   const related=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${i.recipientId}`)).limit(201);
   if(related.length>200||related.some(row=>{const d=parseStored(row);return Date.parse(d.expiresAt)>at&&d.householdId!==i.householdId;}))throw conflict();
   const [saved]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:grantKind,status:'active',title:'Private household waiver reading authorization',
    createdByUserId:a.userId,data:{...pairOf(i),membershipId:who.membershipId,accessId:who.accessId,sourceDigest:s.sourceDigest,
      generation:(prior?.d.generation??0)+1,priorGrantId:i.priorGrantId,issuedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
   return {grantId:saved.id,state:'released'};
  });}catch(e){return failure(reply,r,e);}
 });
 app.get(path,viewer,async(r,reply)=>{
  try{const a=await viewerActor(r),q=z.object({entry:z.literal('1').optional()}).strict().parse(r.query);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId),at=await now(tx);
   const rows=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(201);
   if(rows.length>200)throw conflict();
   const current=rows.filter(row=>Date.parse(parseStored(row).expiresAt)>at);
   if(new Set(current.map(row=>parseStored(row).householdId)).size>1||new Set(current.map(row=>parseStored(row).intakeId)).size!==current.length)throw conflict();
   const grants=[];
   for(const row of current){
    try{grants.push(await currentGrant(tx,a.tenantId,row,who,at));}
    catch(e){if(!(e instanceof OwnerAccessRefusal))throw e;}
   }
   if(q.entry==='1')return {tenantId:a.tenantId,recipientId:a.userId,active:grants.length,attention:grants.filter(g=>!g.receipt).length,pending:0};
   return {tenantId:a.tenantId,recipientId:a.userId,grants};
  });}catch(e){return failure(reply,r,e);}
 });
 app.post(path+'/acknowledge',viewer,async(r,reply)=>{
  try{const a=await viewerActor(r),i=ack.parse(r.body);return await db.transaction(async tx=>{
   await lock(tx,a.tenantId);const who=await exactRecipient(tx,a.tenantId,a.userId),at=await now(tx);
   const [row]=await tx.select().from(items).where(and(scope(a.tenantId,grantKind),eq(items.id,i.grantId),eq(items.status,'active'),sql`${items.data}->>'recipientId'=${a.userId}`)).limit(1);
   if(!row)throw missing();const view=await currentGrant(tx,a.tenantId,row,who,at);
   if(i.sourceDigest!==view.sourceDigest)throw conflict();if(view.receipt)return view;
   const stamp=await now(tx);if(stamp>=Date.parse(view.expiresAt))throw missing();
   const recordedAt=new Date(stamp).toISOString();
   const [aRow]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:ackKind,status:'recorded',title:'Private authenticated waiver reading acknowledgment',createdByUserId:a.userId,
    data:{grantId:row.id,sourceDigest:view.sourceDigest,membershipId:who.membershipId,recordedAt}}).returning({id:items.id});
   return {...view,receipt:{id:aRow.id,recordedAt}};
  });}catch(e){return failure(reply,r,e);}
 });
}
