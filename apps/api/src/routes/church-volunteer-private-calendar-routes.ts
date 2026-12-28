import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql,inArray} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {requireTenantMember} from '../lib/tenant-auth.js';
import {churchVolunteerCalendarAttachment} from '../lib/industry/church-volunteer-calendar.js';
import {enforceChurchScheduling} from '../lib/industry/church-scheduling-integrity.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self/calendar-subscription',grantKind='private_church_calendar_subscription_v1';
const id=z.string().uuid(),version=z.number().int().positive().max(2147483646),timestamp=z.string().datetime(),period=z.union([z.literal(7),z.literal(30)]);
const issue=z.object({action:z.literal('enable'),requestId:id,days:period,confirmed:z.literal(true)}).strict();
const revoke=z.object({action:z.literal('revoke'),requestId:id,grantId:id,expectedVersion:version,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[issue,revoke]);
const grantSchema=z.object({requestId:id,days:period,userId:id,volunteerId:id,linkId:id,membershipId:id,issuedAt:timestamp,expiresAt:timestamp,revokeRequestId:id.optional(),revokedAt:timestamp.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;type Actor={tenantId:string;userId:string};type Identity={volunteerId:string;linkId:string;membershipId:string};type Grant=z.infer<typeof grantSchema>;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No current private calendar subscription is available.');
const invalid=(m:string)=>new Refusal(409,m);
const scope=(t:string,k:string)=>[eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt)];
const native=(t:string,k:string)=>scope(t,'industry_v1:'+k);
const lock=(tx:Tx,t:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+t+':'+slug},0))`);
const field=(key:string)=>sql<string>`(${items.data}->>${key})`;
const enabled=(tenant:string,env:NodeJS.ProcessEnv)=>env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_ENABLED==='1'&&id.safeParse(env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_TENANT_ID).success&&tenant===env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_TENANT_ID;
function validated(row:Row,actor:Actor,ident:Identity):Grant{
 const data=grantSchema.parse(row.data);
 if(row.createdByUserId!==actor.userId||data.userId!==actor.userId||data.volunteerId!==ident.volunteerId||data.linkId!==ident.linkId||data.membershipId!==ident.membershipId)throw missing();
 if(Date.parse(data.expiresAt)-Date.parse(data.issuedAt)!==data.days*86400000||row.status!==(data.revokedAt?'revoked':'active')||!!data.revokedAt!==!!data.revokeRequestId||row.version!==(data.revokedAt?2:1))throw invalid('Subscription evidence needs review.');return data;
}
const publicGrant=(row:Row,d:Grant,now:number)=>({id:row.id,version:row.version,requestId:d.requestId,days:d.days,issuedAt:d.issuedAt,expiresAt:d.expiresAt,status:d.revokedAt?'revoked':Date.parse(d.expiresAt)<=now?'expired':'active',...(d.revokedAt?{revokedAt:d.revokedAt,revokeRequestId:d.revokeRequestId}:{})});
async function clock(tx:Tx){const r=await tx.execute<{now:string}>(sql`select clock_timestamp()::text as now`);const n=Date.parse(r.rows[0].now);if(!Number.isFinite(n))throw invalid('Calendar clock unavailable.');return n;}
async function active(tx:Tx,a:Actor,ident:Identity,now:number){
 const rows=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.createdByUserId,a.userId),eq(items.status,'active'),eq(field('membershipId'),ident.membershipId),eq(field('linkId'),ident.linkId),eq(field('volunteerId'),ident.volunteerId),sql`${field('expiresAt')}>${new Date(now).toISOString()}`)).limit(2);
 if(rows.length>1)throw invalid('Multiple current subscription records need review.');return rows[0]?{row:rows[0],data:validated(rows[0],a,ident)}:null;
}
async function events(tx:Tx,a:Actor,ident:Identity,now:number){
 const coverage=await tx.select().from(items).where(and(...native(a.tenantId,'coverage'),eq(items.status,'confirmed'),eq(field('volunteerId'),ident.volunteerId))).limit(201);
 if(coverage.length>200)throw invalid('Too many confirmed assignments to verify your calendar. Ask the coordinator to review.');
 const result:{uid:string;startUtc:string;endUtc:string;sequence:number;ics:string}[]=[];let withheld=0;
 if(!coverage.length)return {events:result,withheld};
 const services=await tx.select().from(items).where(and(...native(a.tenantId,'service'),eq(items.status,'planned'),inArray(items.id,coverage.map(c=>String(c.data.serviceId)))));
 for(const c of coverage){
  const service=services.find(s=>s.id===c.data.serviceId);if(!service){withheld++;continue;}
  const accepted=await tx.select({at:items.createdAt}).from(items).where(and(...native(a.tenantId,'volunteer_self_receipt'),eq(items.createdByUserId,a.userId),eq(items.status,'recorded'),eq(field('coverageId'),c.id),eq(field('volunteerId'),ident.volunteerId),eq(field('identityLinkId'),ident.linkId),eq(field('membershipId'),ident.membershipId),eq(field('response'),'accept'),eq(field('coverageVersion'),String(c.version-1)),eq(field('serviceVersion'),String(service.version)))).limit(2);
  if(accepted.length!==1||typeof service.data.recurringCampusId!=='string'||typeof service.data.durationMinutes!=='string'){withheld++;continue;}
  const [campus]=await tx.select().from(items).where(and(...native(a.tenantId,'church_campus'),eq(items.id,service.data.recurringCampusId),eq(items.status,'active'))).limit(1);
  if(typeof campus?.data.timeZone!=='string'){withheld++;continue;}
  try{await enforceChurchScheduling({tx,tenantId:a.tenantId,slug,kind:'coverage',current:{...c,status:'assigned'},next:{status:'confirmed',data:c.data},badState:invalid,notFound:missing});}catch(e){if(e instanceof Refusal){withheld++;continue;}throw e;}
  let file:string;try{file=churchVolunteerCalendarAttachment({tenantId:a.tenantId,coverageId:c.id,date:String(service.data.date),time:String(service.data.time),durationMinutes:service.data.durationMinutes,timeZone:campus.data.timeZone,serviceVersion:service.version,acceptedAt:accepted[0].at});}catch{withheld++;continue;}
  const lines=file.split('\r\n'),read=(prefix:string)=>lines.find(s=>s.startsWith(prefix))?.slice(prefix.length)??'',iso=(x:string)=>x.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,'$1-$2-$3T$4:$5:$6Z');
  const startUtc=iso(read('DTSTART:')),endUtc=iso(read('DTEND:'));
  if(!Number.isFinite(Date.parse(startUtc))||!Number.isFinite(Date.parse(endUtc)))throw invalid('Calendar window unavailable.');
  if(Date.parse(endUtc)<=now)continue;
  if(Date.parse(startUtc)>now+90*86400000)continue;
  result.push({uid:read('UID:'),startUtc,endUtc,sequence:service.version,ics:lines.slice(lines.indexOf('BEGIN:VEVENT'),lines.indexOf('END:VEVENT')+1).join('\r\n')});
 }
 result.sort((a,b)=>a.startUtc.localeCompare(b.startUtc)||a.uid.localeCompare(b.uid));return {events:result,withheld};
}
/** Signed, account-bound pull feed only. No public bearer tokens or external calendar credentials. */
export function registerChurchPrivateCalendarSubscription(app:FastifyInstance,linkedIdentity:(tx:Tx,a:Actor)=>Promise<Identity|null>,env=process.env){
 if(env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_ENABLED!=='1'||!id.safeParse(env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_TENANT_ID).success)return;
 const opts={onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');r.header('X-Content-Type-Options','nosniff');},preHandler:[requireTenantMember],bodyLimit:4096};
 async function actor(req:FastifyRequest):Promise<Actor>{const r=req as FastifyRequest&{tenantContext:{tenantId:string;viaPlatformRole?:boolean;status:string};user:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  if(!r.authTokenFingerprint||!r.user?.id||!r.tenantContext||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!enabled(r.tenantContext.tenantId,env)||!(r.authSession?.sessionType==='platform'||r.authSession?.sessionType==='module'&&r.authSession.moduleId===slug)||!await tenantHasModuleEntitlement(r.tenantContext.tenantId,slug))throw missing();return {tenantId:r.tenantContext.tenantId,userId:r.user.id};}
 async function scoped<T>(req:FastifyRequest,fn:(tx:Tx,a:Actor,ident:Identity,now:number)=>Promise<T>){const a=await actor(req);return db.transaction(async tx=>{await lock(tx,a.tenantId);const ident=await linkedIdentity(tx,a);if(!ident)throw missing();return fn(tx,a,ident,await clock(tx));});}
 function fail(r:FastifyReply,e:unknown){if(e instanceof Refusal)return r.code(e.status).send({error:e.message});if(e instanceof z.ZodError)return r.code(400).send({error:'Check the exact subscription request.'});return r.code(503).send({error:'Private calendar could not be verified.'});}
 app.get(base,opts,async(req,r)=>{try{return await scoped(req,async(tx,a,i,n)=>{const g=await active(tx,a,i,n);return {enabled:true,tenantId:a.tenantId,actorId:a.userId,grant:g?publicGrant(g.row,g.data,n):null};});}catch(e){return fail(r,e);}});
 app.post(base,opts,async(req,r)=>{try{const cmd=command.parse(req.body);return await scoped(req,async(tx,a,i,n)=>{
  const prior=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.createdByUserId,a.userId),sql`(${field('requestId')}=${cmd.requestId} OR ${field('revokeRequestId')}=${cmd.requestId})`)).limit(2);
  if(prior.length>1)throw invalid('The subscription command reference is ambiguous.');if(prior[0]){const d=validated(prior[0],a,i);if(cmd.action==='enable'?d.requestId!==cmd.requestId||d.days!==cmd.days:d.revokeRequestId!==cmd.requestId||prior[0].id!==cmd.grantId||prior[0].version!==cmd.expectedVersion+1)throw invalid('This reference was already used for a different command.');return {grant:publicGrant(prior[0],d,n)};}
  const g=await active(tx,a,i,n);
  if(cmd.action==='enable'){
   if(g)throw invalid('A calendar subscription is already active. Revoke it before making a new one.');
   const d=grantSchema.parse({requestId:cmd.requestId,days:cmd.days,userId:a.userId,...i,issuedAt:new Date(n).toISOString(),expiresAt:new Date(n+cmd.days*86400000).toISOString()});
   const [row]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:grantKind,title:'Private volunteer calendar subscription',data:d,createdByUserId:a.userId,status:'active'}).returning();return {grant:publicGrant(row,d,n)};
  }
  if(!g||g.row.id!==cmd.grantId||g.row.version!==cmd.expectedVersion)throw invalid('The active subscription changed. Refresh the calendar status.');
  const d=grantSchema.parse({...g.data,revokeRequestId:cmd.requestId,revokedAt:new Date(n).toISOString()});const [row]=await tx.update(items).set({status:'revoked',data:d,version:g.row.version+1,updatedAt:new Date(n)}).where(and(...scope(a.tenantId,grantKind),eq(items.id,g.row.id),eq(items.version,g.row.version))).returning();if(!row)throw invalid('Subscription changed.');return {grant:publicGrant(row,d,n)};
 });}catch(e){return fail(r,e);}});
 app.get(base+'/receipt/:requestId',opts,async(req,r)=>{try{const {requestId}=z.object({requestId:id}).parse(req.params);return await scoped(req,async(tx,a,i,n)=>{const rows=await tx.select().from(items).where(and(...scope(a.tenantId,grantKind),eq(items.createdByUserId,a.userId),sql`(${field('requestId')}=${requestId} OR ${field('revokeRequestId')}=${requestId})`)).limit(2);if(rows.length!==1)throw missing();const d=validated(rows[0],a,i);return {grant:publicGrant(rows[0],d,n)};});}catch(e){return fail(r,e);}});
 app.get(base+'/feed/:grantId',opts,async(req,r)=>{try{const {grantId}=z.object({grantId:id}).parse(req.params),query=z.object({format:z.enum(['json','ics']).default('json')}).strict().parse(req.query);
  const data=await scoped(req,async(tx,a,i,n)=>{const g=await active(tx,a,i,n);if(!g||g.row.id!==grantId)throw missing();const view=await events(tx,a,i,n);if(await clock(tx)>=Date.parse(g.data.expiresAt))throw missing();return {enabled:true,tenantId:a.tenantId,actorId:a.userId,grant:publicGrant(g.row,g.data,n),checkedAt:new Date(n).toISOString(),...view};});
  if(query.format==='ics'){const file=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//OperatorOS//Private Church Volunteer Calendar//EN','CALSCALE:GREGORIAN',...data.events.map(e=>e.ics),'END:VCALENDAR',''].join('\r\n');return r.type('text/calendar; charset=utf-8').header('Content-Disposition','attachment; filename="private-volunteer-schedule.ics"').send(file);}
  return {...data,events:data.events.map(({ics:_,...e})=>e)};
 }catch(e){return fail(r,e);}});
}
