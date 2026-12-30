import type {FastifyInstance,FastifyRequest,FastifyReply,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../schema.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import type {TenantContext} from '../lib/tenant-auth.js';

const slug='pet-service-manager',kind='industry_v1:private_recurring_renewal_policy',id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const source=z.object({packageId:id,packageVersion:version}).strict();
const command=source.extend({expectedPolicyId:id.nullable(),expectedPolicyVersion:version.nullable(),action:z.enum(['pause','cancel','resume','restart']),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const scope=(t:string,k:string)=>and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const denied=()=>new Refusal(404,'Exact renewal policy is unavailable.'),conflict=()=>new Refusal(409,'Renewal policy or package changed. Refresh and review again.');
export function registerPetRenewalPolicy(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],canManage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const opts={preHandler:guards,bodyLimit:2048,onRequest:async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
 function actor(req:FastifyRequest){const r=req as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;if(!canManage(req)||!c||c.viaPlatformRole||c.status!=='active'||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))throw denied();return {tenantId:c.tenantId,userId:r.user.id};}
 const fail=(reply:FastifyReply,e:unknown)=>e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose an exact package and policy action.'}):reply.code(503).send({error:'Renewal policy could not be verified.'});
 async function inspect(tx:Tx,t:string,p:z.infer<typeof source>){
  const [pack]=await tx.select().from(items).where(and(scope(t,'industry_v1:visit_package'),eq(items.id,p.packageId),eq(items.version,p.packageVersion),eq(items.status,'issued'))).limit(1).for('share');
  if(!pack||!id.safeParse(pack.data.petId).success||!['training','walking','in_home'].includes(String(pack.data.serviceType))||typeof pack.data.validThrough!=='string')throw denied();
  const [pet]=await tx.select().from(items).where(and(scope(t,'industry_v1:pet_profile'),eq(items.id,String(pack.data.petId)),eq(items.status,'active'))).limit(1).for('share');if(!pet)throw denied();
  const rows=await tx.select().from(items).where(and(scope(t,kind),sql`${items.data}->>'petId'=${pet.id} AND ${items.data}->>'serviceType'=${String(pack.data.serviceType)}`)).limit(2).for('update');
  if(rows.length>1||rows[0]&&!['active','paused','cancelled'].includes(rows[0].status))throw conflict();return {pack,pet,policy:rows[0]};
 }
 function view(t:string,i:Awaited<ReturnType<typeof inspect>>){return {tenantId:t,packageId:i.pack.id,packageVersion:i.pack.version,petLabel:i.pet.title,serviceType:i.pack.data.serviceType,policyId:i.policy?.id??null,policyVersion:i.policy?.version??null,status:i.policy?.status??'not_configured'};}
 app.get(path,opts,async(req,reply)=>{try{const a=actor(req),p=source.extend({packageVersion:z.coerce.number().int().min(1).max(2147483646)}).parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);return view(a.tenantId,await inspect(tx,a.tenantId,p));});}catch(e){return fail(reply,e);}});
 app.post(path,opts,async(req,reply)=>{try{const a=actor(req),p=command.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.userId);const i=await inspect(tx,a.tenantId,p),old=i.policy?.status??'not_configured';if((i.policy?.id??null)!==p.expectedPolicyId||(i.policy?.version??null)!==p.expectedPolicyVersion)throw conflict();
  const transitions:Record<string,Record<string,string>>={not_configured:{pause:'paused',cancel:'cancelled'},active:{pause:'paused',cancel:'cancelled'},paused:{cancel:'cancelled',resume:'active'},cancelled:{restart:'active'}};
  const status=transitions[old]?.[p.action];if(!status)throw conflict();const data={petId:i.pet.id,serviceType:String(i.pack.data.serviceType),lastSourcePackageId:i.pack.id,lastSourcePackageVersion:i.pack.version,changedAt:new Date().toISOString()};
  const [policy]=i.policy?await tx.update(items).set({status,data,version:sql`${items.version}+1`,updatedAt:new Date()}).where(and(scope(a.tenantId,kind),eq(items.id,i.policy.id),eq(items.version,i.policy.version))).returning():await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:kind,title:'Recurring renewal policy',status,data,createdByUserId:a.userId}).returning();
  if(!policy)throw conflict();await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,entityType:kind,entityId:policy.id,action:'pet_recurring_renewal_policy_'+p.action,metadata:{moduleSlug:slug,from:old,to:status,version:policy.version,sourcePackageId:i.pack.id}});return view(a.tenantId,{...i,policy});
 });}catch(e){return fail(reply,e);}});
}
