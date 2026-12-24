import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {getHomeownerStageDocumentCandidates} from '../lib/industry/construction-closeout-store.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';

const slug='permit-warranty',type='construction_homeowner_schedule_draft_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/homeowner-schedule-stage';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),version=z.number().int().positive().max(2_147_483_647);
const path=z.object({projectId:uuid}).strict(),empty=z.object({}).strict();
const label=z.string().trim().min(3).max(80).regex(/^[\p{L}\p{N} .,'’()&/+-]+$/u);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const docSelection=z.object({id:uuid,sourceVersion:version,sha256:digest,label}).strict();
const docRequest=z.object({packetId:uuid,packetSha256:digest,selections:z.array(docSelection).min(1).max(8)}).strict();
const command=z.object({requestId:uuid,expectedProjectVersion:version,previousDraftId:uuid.nullable(),confirmed:z.literal(true),
  entries:z.array(z.object({milestoneId:uuid,expectedVersion:version,label,selectionPrompt:label.nullable()}).strict()).min(1).max(12),documents:docRequest.optional()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string};
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&
  new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
class StageError extends Error{constructor(readonly status:404|409,message:string){super(message);}}
const missing=()=>new StageError(404,'Project or selected schedule source not found.');
const changed=()=>new StageError(409,'The project, milestone, or previous draft changed. Reload and review before staging.');
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
async function job(tx:Tx,s:Scope){
  const [row]=await tx.select().from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!row)throw missing();return row;
}
async function milestone(tx:Tx,s:Scope,id:string){
  const [row]=await tx.select().from(items).where(and(base(s),eq(items.id,id),eq(items.itemType,'industry_v1:crew_milestone'),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  return row;
}
type Source={id:string;version:number;state:string;start:string;due:string};
type Display={label:string;selectionPrompt:string|null;plannedStart:string;plannedThrough:string};
type Facts={projectId:string;projectVersion:number;actorId:string;previousDraftId:string|null;previousSha256:string|null;
  sources:Source[];display:Display[];documents?:z.output<typeof docRequest>;released:false};
function view(r:Row){
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||sha(payload)!==sha256)throw new StageError(409,'The stored schedule preview could not be verified.');
  const saved=JSON.parse(payload) as Facts;
  if(saved.projectId!==r.data.projectId||saved.actorId!==r.createdByUserId||saved.released!==false)
    throw new StageError(409,'The stored schedule preview could not be verified.');
  return {id:r.id,sha256,stagedAt:r.createdAt.toISOString(),...saved};
}
const displayDocs=(docs:Facts['documents'])=>docs?.selections.map(s=>({label:s.label,availability:'reference_only' as const}))??[];
function docsExact(docs:NonNullable<Facts['documents']>,packet:Awaited<ReturnType<typeof getHomeownerStageDocumentCandidates>>){
  return packet?.id===docs.packetId&&packet.digest===docs.packetSha256&&new Set(docs.selections.map(d=>d.id)).size===docs.selections.length&&
    docs.selections.every(d=>packet.entries.some(p=>p.id===d.id&&p.sourceVersion===d.sourceVersion&&p.sha256===d.sha256));
}
function snapshot(r:Row):Source|null{
  const {start,due}=r.data;
  return ['scheduled','in_progress','complete'].includes(r.status)&&day(start)&&day(due)&&start<=due?
    {id:r.id,version:r.version,state:r.status,start,due}:null;
}
async function drafts(tx:Tx,s:Scope){
  const rows=await tx.select().from(items).where(and(base(s),eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId}`))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(21);
  if(rows.length>20)throw new StageError(409,'This job reached the supported schedule preview history limit.');
  return rows;
}
export function registerConstructionHomeownerScheduleStage(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_HOMEOWNER_STAGE_REJECTED',error});
  for(const method of ['GET','POST'] as const)app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
      if(!manager(r))return reject(reply,404,'Project or schedule preview not found.');
      const p=path.safeParse(r.params),b=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||b?.success===false||!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact reviewed schedule preview.');
      const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const s={projectId:p.data.projectId,tenantId:a.tenantContext.tenantId,actorId:a.user.id};
      try{
        const result=await db.transaction(async tx=>{
          await lock(tx,s);
          const project=await job(tx,s),rows=await drafts(tx,s),head=rows[0]?view(rows[0]):null;
          if(!b){
            const packet=await getHomeownerStageDocumentCandidates(tx,s);
            let current=!!head&&head.projectVersion===project.version;
            if(head&&current)for(const was of head.sources){
              const source=await milestone(tx,s,was.id);
              if(!source||hash(snapshot(source))!==hash(was)){current=false;break;}
            }
            if(head?.documents&&current&&!docsExact(head.documents,packet))current=false;
            const metadata=rows.map(view).map(v=>({id:v.id,sha256:v.sha256,stagedAt:v.stagedAt}));
            return {current:current&&head?{id:head.id,sha256:head.sha256,stagedAt:head.stagedAt,display:head.display,documents:displayDocs(head.documents),released:false}:null,
              history:metadata,documentCandidates:packet,status:!head?'not_staged':current?'staged_internal':'historical'};
          }
          const c=b.data,inputSha256=hash(c);
          const prior=rows.find(row=>row.data.requestId===c.requestId);
          if(prior){
            if(prior.createdByUserId!==s.actorId||prior.data.inputSha256!==inputSha256)throw changed();
            const v=view(prior);return {draft:{id:v.id,sha256:v.sha256,display:v.display,documents:displayDocs(v.documents),released:false},replayed:true};
          }
          if(project.version!==c.expectedProjectVersion||(head?.id??null)!==c.previousDraftId||rows.length>=20)throw changed();
          const unique=new Set<string>(),sources:Source[]=[],display:Display[]=[];
          for(const e of c.entries){
            if(unique.has(e.milestoneId))throw changed();
            unique.add(e.milestoneId);
            const source=await milestone(tx,s,e.milestoneId);if(!source)throw missing();
            const dates=snapshot(source);if(!dates||dates.version!==e.expectedVersion)throw changed();
            sources.push(dates);display.push({label:e.label,selectionPrompt:e.selectionPrompt,plannedStart:dates.start,plannedThrough:dates.due});
          }
          if(c.documents&&!docsExact(c.documents,await getHomeownerStageDocumentCandidates(tx,s)))throw changed();
          if(head&&hash(head.documents??null)===hash(c.documents??null)&&hash(head.sources)===hash(sources)&&hash(head.display)===hash(display)&&head.projectVersion===project.version)
            throw new StageError(409,'That exact internal preview is already staged.');
          const facts:Facts={projectId:s.projectId,projectVersion:project.version,actorId:s.actorId,previousDraftId:head?.id??null,
            previousSha256:head?.sha256??null,sources,display,...(c.documents?{documents:c.documents}:{}),released:false};
          const payload=JSON.stringify(facts);
          const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
            title:'Internal homeowner schedule preview',status:'staged',createdByUserId:s.actorId,
            data:{projectId:s.projectId,requestId:c.requestId,inputSha256,payload,sha256:sha(payload)}}).returning();
          await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:saved.id,
            action:'permit_homeowner_schedule_staged_internally',metadata:{projectId:s.projectId,projectVersion:project.version}});
          return {draft:{id:saved.id,sha256:sha(payload),display,documents:displayDocs(c.documents),released:false},replayed:false};
        });
        return reply.code('replayed'in result&&!result.replayed?201:200).send(result);
      }catch(e){return e instanceof StageError?reject(reply,e.status,e.message):reject(reply,500,'The exact schedule preview could not be verified.');}
    }});
}

const releaseType='industry_v1:private_homeowner_schedule_release';
const pilot=process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_PILOT_TENANT_ID;
const duration=7*86400000;
const grantPath=url+'/release';
const ownerPath='/v1/modules/'+slug+'/homeowner-schedules';
const recipientQuery=z.object({recipientId:uuid}).strict();
const instant=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const grantSchema=z.object({projectId:uuid,recipientId:uuid,membershipId:uuid,accessId:uuid,draftId:uuid,draftSha256:digest,
  generation:version,priorGrantId:uuid.nullable(),issuedAt:instant,expiresAt:instant,revokedAt:instant.optional(),revokedBy:uuid.optional()}).strict();
type Grant=z.infer<typeof grantSchema>;
const changeGrant=z.discriminatedUnion('action',[
  z.object({action:z.literal('release'),recipientId:uuid,membershipId:uuid,accessId:uuid,draftId:uuid,draftSha256:digest,
    priorGrantId:uuid.nullable(),confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),recipientId:uuid,grantId:uuid,expectedVersion:version,confirmed:z.literal(true)}).strict(),
]);
const previewSchema=z.object({
 display:z.array(z.object({label,selectionPrompt:label.nullable(),plannedStart:z.string().refine(day),plannedThrough:z.string().refine(day)})
    .strict().refine(d=>d.plannedStart<=d.plannedThrough)).min(1).max(12),
 documents:z.array(z.object({label,availability:z.literal('reference_only')}).strict()).max(8),
}).strict();
const unavailable=()=>new StageError(404,'The exact homeowner schedule is unavailable.');
const releaseChanged=()=>new StageError(409,'The reviewed schedule, recipient or authorization changed. Recheck before continuing.');
function exactGrant(row:Row):Grant{
 const p=grantSchema.safeParse(row.data);
 if(!p.success||row.deletedAt||!['active','revoked'].includes(row.status)||row.version!==(row.status==='active'?1:2)||
    Date.parse(p.data.expiresAt)-Date.parse(p.data.issuedAt)!==duration||
    (row.status==='revoked'?(!p.data.revokedAt||!p.data.revokedBy||p.data.revokedAt<p.data.issuedAt):!!p.data.revokedAt||!!p.data.revokedBy))throw releaseChanged();
 return p.data;
}
async function clock(tx:Tx){
 const q=await tx.execute<{ms:string}>(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`);
 const ms=Number(q.rows[0]?.ms);if(!Number.isSafeInteger(ms))throw Error('Database clock unavailable');return ms;
}
async function history(tx:Tx,s:Scope){
 const rows=await tx.select().from(items).where(and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,releaseType),
   sql`${items.data}->>'projectId'=${s.projectId}`)).limit(51);
 if(rows.length>50)throw releaseChanged();
 const list=rows.map(row=>({row,d:exactGrant(row)})).sort((a,b)=>a.d.generation-b.d.generation);
 if(list.some((g,i)=>g.d.generation!==i+1||g.d.priorGrantId!==(i?list[i-1].row.id:null)||
  (i>0&&Date.parse(list[i-1].d.expiresAt)>Date.parse(g.d.issuedAt)&&
    (list[i-1].row.status!=='revoked'||Date.parse(list[i-1].d.revokedAt!)>Date.parse(g.d.issuedAt)))))throw releaseChanged();
 return list.at(-1)??null;
}
async function currentPreview(tx:Tx,s:Scope){
 const project=await job(tx,s),rows=await drafts(tx,s),head=rows[0]?view(rows[0]):null;
 if(!head||rows[0]?.status!=='staged'||rows[0]?.version!==1||head.projectVersion!==project.version||
    !Array.isArray(head.sources)||!Array.isArray(head.display)||head.sources.length!==head.display.length||head.sources.length<1||head.sources.length>12)throw unavailable();
 const seen=new Set<string>();
 for(const [index,was] of head.sources.entries()){
  if(!uuid.safeParse(was.id).success||seen.has(was.id))throw releaseChanged();seen.add(was.id);
  const source=await milestone(tx,s,was.id);
  if(!source||hash(snapshot(source))!==hash(was)||head.display[index]?.plannedStart!==was.start||head.display[index]?.plannedThrough!==was.due)throw unavailable();
 }
 if(head.documents&&(!docRequest.safeParse(head.documents).success||!docsExact(head.documents,await getHomeownerStageDocumentCandidates(tx,s))))throw unavailable();
 const preview=previewSchema.safeParse({display:head.display,documents:displayDocs(head.documents)});
 if(!preview.success)throw releaseChanged();
 return {draftId:head.id,draftSha256:head.sha256,preview:preview.data};
}
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
async function exactRecipient(tx:Tx,tenantId:string,userId:string){
 const q=await tx.execute<Recipient>(sql`
   SELECT u.id AS "userId", m.id AS "membershipId", a.id AS "accessId", u.name,u.email
   FROM tenant_users m JOIN users u ON u.id=m.user_id
   JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
   JOIN modules mod ON mod.id=a.module_id JOIN tenants t ON t.id=m.tenant_id
   WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role='viewer'
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
      AND mod.status IN ('live','active','beta') AND t.status='active'
   FOR SHARE OF m,u,a,mod,t
 `);
 if(q.rows.length!==1)throw unavailable();
 const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
 if(decision.hasAccess||decision.reason!=='explicit_deny'||decision.viaPlatformRole||!await tenantHasModuleEntitlement(tenantId,slug))throw unavailable();
 return q.rows[0];
}
async function exactManager(tx:Tx,s:Scope){
 const q=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
 WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member')
 AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
 if(q.rows.length!==1)throw unavailable();
 await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
 WHERE a.tenant_id=${s.tenantId} AND a.user_id=${s.actorId} AND m.slug=${slug} FOR SHARE OF a`);
 const decision=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug);
 if(!decision.hasAccess||decision.viaPlatformRole||!(decision.accessLevel==='manager'||decision.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw unavailable();
}
function actor(r:FastifyRequest,manager:boolean,pilotRequired=true){
 const a=r as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
 const c=a.tenantContext;
 if(!c||c.status!=='active'||c.viaPlatformRole||!c.membershipRole||!a.user?.id||!uuid.safeParse(a.user.id).success||!a.authTokenFingerprint||
  (pilotRequired&&c.tenantId!==pilot)||(manager?!['owner','admin','member'].includes(c.membershipRole):c.membershipRole!=='viewer')||
  (a.authSession?.sessionType!=='platform'&&(!manager||a.authSession?.sessionType!=='module'||a.authSession.moduleId!==slug)))throw unavailable();
 return {tenantId:c.tenantId,actorId:a.user.id};
}
async function reviewGrant(tx:Tx,s:Scope,recipientId:string){
 await job(tx,s);
 const prior=await history(tx,s),at=await clock(tx);
 const active=!!prior&&prior.row.status==='active'&&Date.parse(prior.d.expiresAt)>at;
 if(active&&prior.d.recipientId!==recipientId)throw releaseChanged();
 const info=prior&&prior.d.recipientId===recipientId?{id:prior.row.id,version:prior.row.version,expiresAt:prior.d.expiresAt,draftId:prior.d.draftId,draftSha256:prior.d.draftSha256}:null;
 const basic={tenantId:s.tenantId,projectId:s.projectId,recipientId,grant:info};
 let who:Recipient,facts:Awaited<ReturnType<typeof currentPreview>>;
 try{who=await exactRecipient(tx,s.tenantId,recipientId);facts=await currentPreview(tx,s);}
 catch(e){if(info&&e instanceof StageError)return {...basic,state:'stale',canRelease:false};throw e;}
 const base={...basic,...facts,recipient:who,priorGrantId:prior?.row.id??null};
 if(active){
   const g=prior.d;
   if(g.membershipId!==who.membershipId||g.accessId!==who.accessId||g.draftId!==facts.draftId||g.draftSha256!==facts.draftSha256)
    return {...basic,state:'stale',canRelease:false};
   return {...base,state:'released',canRelease:false};
 }
 return {...base,state:info?(prior?.row.status==='revoked'?'revoked':'expired'):'available',canRelease:true};
}
export function registerConstructionHomeownerPortal(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const enabled=process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED==='1'&&uuid.safeParse(pilot).success;
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
 const failure=(r:FastifyRequest,reply:FastifyReply,e:unknown)=>{
  if(e instanceof StageError)return reply.code(e.status).send({error:e.status===404?unavailable().message:releaseChanged().message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact homeowner schedule selection.'});
  r.log.error('Private homeowner schedule verification unavailable');
  return reply.code(503).send({error:'The exact homeowner schedule could not be verified. Reload before continuing.'});
 };
 const managerScope=(r:FastifyRequest,requirePilot=true)=>{
  if(!manager(r))throw unavailable();
  return {...actor(r,true,requirePilot),...path.parse(r.params)};
 };
 app.get(grantPath+'/availability',{onRequest:noStore,preHandler:read},async(r,reply)=>{
  try{const s=managerScope(r,false);empty.parse(r.query);return {tenantId:s.tenantId,projectId:s.projectId,enabled:enabled&&s.tenantId===pilot};}
  catch(e){return failure(r,reply,e);}
 });
 if(!enabled)return;
 app.get(grantPath,{onRequest:noStore,preHandler:read},async(r,reply)=>{
  try{const s=managerScope(r),q=recipientQuery.parse(r.query);return await db.transaction(async tx=>{
   await lock(tx,s);await exactManager(tx,s);return reviewGrant(tx,s,q.recipientId);
  });}catch(e){return failure(r,reply,e);}
 });
 app.post(grantPath,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
  try{const s=managerScope(r),i=changeGrant.parse(r.body);empty.parse(r.query);return await db.transaction(async tx=>{
   await lock(tx,s);await exactManager(tx,s);await job(tx,s);
   const prior=await history(tx,s),at=await clock(tx);
   if(i.action==='revoke'){
    if(!prior||prior.row.id!==i.grantId||prior.d.recipientId!==i.recipientId)throw unavailable();
    if(prior.row.status==='revoked'&&prior.row.version===i.expectedVersion+1)return {grantId:i.grantId,state:'revoked'};
    if(prior.row.status!=='active'||prior.row.version!==i.expectedVersion)throw releaseChanged();
    const revokedAt=new Date(at).toISOString();
    await tx.update(items).set({status:'revoked',version:prior.row.version+1,updatedAt:new Date(at),
      data:{...prior.row.data,revokedAt,revokedBy:s.actorId}}).where(eq(items.id,prior.row.id));
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:releaseType,entityId:prior.row.id,
      action:'permit_homeowner_schedule_revoked',metadata:{projectId:s.projectId}});
    return {grantId:i.grantId,state:'revoked'};
   }
   if(i.recipientId===s.actorId)throw unavailable();
   const who=await exactRecipient(tx,s.tenantId,i.recipientId),facts=await currentPreview(tx,s);
   if(who.membershipId!==i.membershipId||who.accessId!==i.accessId||facts.draftId!==i.draftId||facts.draftSha256!==i.draftSha256)throw releaseChanged();
   if(prior&&prior.row.status==='active'&&Date.parse(prior.d.expiresAt)>at){
    const g=prior.d;
    if(g.priorGrantId===i.priorGrantId&&g.recipientId===i.recipientId&&g.membershipId===i.membershipId&&g.accessId===i.accessId&&
       g.draftId===i.draftId&&g.draftSha256===i.draftSha256)return {grantId:prior.row.id,state:'released'};
    throw releaseChanged();
   }
   if((prior?.row.id??null)!==i.priorGrantId||(prior?.d.generation??0)>=50)throw releaseChanged();
   const [g]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:releaseType,title:'Private homeowner schedule authorization',
    status:'active',createdByUserId:s.actorId,data:{projectId:s.projectId,recipientId:i.recipientId,membershipId:i.membershipId,accessId:i.accessId,
      draftId:i.draftId,draftSha256:i.draftSha256,generation:(prior?.d.generation??0)+1,priorGrantId:i.priorGrantId,
      issuedAt:new Date(at).toISOString(),expiresAt:new Date(at+duration).toISOString()}}).returning({id:items.id});
   await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:releaseType,entityId:g.id,
     action:'permit_homeowner_schedule_released',metadata:{projectId:s.projectId}});
   return {grantId:g.id,state:'released'};
  });}catch(e){return failure(r,reply,e);}
 });
 app.get(ownerPath,{onRequest:noStore,preHandler:[authenticate]},async(r,reply)=>{
  try{
   empty.parse(r.query);
   const c=await resolveTenantContext(r);if(!c)throw unavailable();
   (r as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=c;
   const a=actor(r,false);
   return await db.transaction(async tx=>{
    const s={...a,projectId:''};await lock(tx,s);const who=await exactRecipient(tx,a.tenantId,a.actorId),at=await clock(tx);
    const rows=await tx.select().from(items).where(and(eq(items.tenantId,a.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,releaseType),
     eq(items.status,'active'),isNull(items.deletedAt),sql`${items.data}->>'recipientId'=${a.actorId}`)).limit(201);
    if(rows.length>200)throw releaseChanged();
    const grants=[];
    for(const row of rows){
     const g=exactGrant(row);if(g.membershipId!==who.membershipId||g.accessId!==who.accessId||Date.parse(g.expiresAt)<=at)continue;
     const scope={...a,projectId:g.projectId};
     try{
      if((await history(tx,scope))?.row.id!==row.id)continue;
      const f=await currentPreview(tx,scope);
      if(f.draftId!==g.draftId||f.draftSha256!==g.draftSha256)continue;
      grants.push({grantId:row.id,expiresAt:g.expiresAt,preview:f.preview});
     }catch(e){if(!(e instanceof StageError))throw e;}
    }
    return {tenantId:a.tenantId,recipientId:a.actorId,grants};
   });
  }catch(e){return failure(r,reply,e);}
 });
}
