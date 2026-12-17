import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',type='construction_inspection_schedule_move_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/inspections/:inspectionId/schedule-moves';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),params=z.object({projectId:uuid,inspectionId:uuid}).strict(),empty=z.object({}).strict();
const validDay=(v:unknown):v is string=>{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;
};
const day=z.string().refine(validDay),version=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const command=z.object({requestId:uuid,expectedVersion:version,expectedPermitVersion:version,expectedDate:day,
  expectedAuthorityAttemptId:uuid.nullable(),newDate:day,reason:z.string().trim().min(6).max(750)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;inspectionId:string;actorId:string};
class Conflict extends Error{}
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_INSPECTION_MOVE_REJECTED',error});
const missing=(reply:FastifyReply)=>reject(reply,404,'In-scope inspection or history not found.');
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const rowsScope=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function load(tx:Tx,s:Scope){
  const shared=rowsScope(s);
  const [inspection]=await tx.select().from(items).where(and(shared,eq(items.itemType,'industry_v1:inspection'),eq(items.id,s.inspectionId))).limit(1);
  if(!inspection||typeof inspection.data.permitId!=='string')return null;
  const [permit]=await tx.select().from(items).where(and(shared,eq(items.itemType,'industry_v1:permit'),eq(items.id,inspection.data.permitId),
    sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
  const [job]=await tx.select({id:items.id}).from(items).where(and(shared,eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
  if(!permit||!job||!validDay(inspection.data.date))return null;
  const history=await tx.select().from(items).where(and(shared,eq(items.itemType,type),
    sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'inspectionId'=${s.inspectionId}`))
    .orderBy(desc(sql`(${items.data}->>'inspectionVersionAfter')::integer`),desc(items.id)).limit(51);
  if(history.length>50)throw new Conflict('This inspection exceeds the immutable schedule history limit.');
  const [attempt]=await tx.select().from(items).where(and(shared,eq(items.itemType,'industry_v1:inspection_attempt'),
    sql`${items.data}->>'inspectionId'=${s.inspectionId}`,sql`${items.data}->>'reference'<>''`))
    .orderBy(desc(sql`${items.data}->>'occurred'`),desc(items.createdAt),desc(items.id)).limit(1);
  const authorityRecord=attempt?{id:attempt.id,version:attempt.version,date:String(attempt.data.occurred),
    reference:String(attempt.data.reference),outcome:String(attempt.data.outcome)}:null;
  const canMove=inspection.status==='scheduled'&&!(authorityRecord?.outcome==='passed'&&authorityRecord.date>=inspection.data.date);
  return {inspection,permit,history,date:inspection.data.date,authorityRecord,canMove};
}
function moveView(row:Row){
  const {payload,sha256}=row.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||digest(payload)!==sha256)throw new Conflict('The recorded move could not be verified.');
  const m=JSON.parse(payload);
  if(m?.actorId!==row.createdByUserId||m?.projectId!==row.data.projectId||m?.inspectionId!==row.data.inspectionId||
    m?.inspectionVersionAfter!==row.data.inspectionVersionAfter||m?.authorityBookingRecorded!==false)
    throw new Conflict('The recorded move could not be verified.');
  return {...m,id:row.id,sha256,movedAt:row.createdAt.toISOString()};
}
const instant=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);
const preflight=z.object({assigneeId:uuid,expectedVersion:version,expectedPermitVersion:version,expectedDate:day,
  expectedAuthorityAttemptId:uuid.nullable(),expectedAuthorityAttemptVersion:version.nullable(),
  windows:z.array(z.object({startsAt:instant,endsAt:instant}).strict()).min(1).max(2)}).strict();
async function compareInspectionWindows(tx:Tx,s:Scope,c:z.output<typeof preflight>){
  const current=await load(tx,s);if(!current)return null;
  const {inspection,permit,date,authorityRecord,canMove}=current;
  if(!canMove||inspection.version!==c.expectedVersion||permit.version!==c.expectedPermitVersion||date!==c.expectedDate||
    (authorityRecord?.id??null)!==c.expectedAuthorityAttemptId||(authorityRecord?.version??null)!==c.expectedAuthorityAttemptVersion)
    throw new Conflict('The inspection date, permit or authority record changed. Reload and compare again.');
  const active=await tx.execute(sql`SELECT 1 FROM tenant_users roster JOIN users worker ON worker.id=roster.user_id
    WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${c.assigneeId} AND roster.role<>'viewer'
    AND worker.status='active' AND worker.deleted_at IS NULL`);
  if(!active.rows.length)throw new Conflict('Choose an active Permit worker.');
  const now=new Date();
  for(const w of c.windows){
    const duration=Date.parse(w.endsAt)-Date.parse(w.startsAt);
    if(w.startsAt<now.toISOString()||duration<=0||duration>16*3600000||w.startsAt.slice(0,10)!==w.endsAt.slice(0,10))
      throw new Conflict('Enter future UTC windows on a single day lasting at most 16 hours.');
  }
  if(c.windows.length===2&&c.windows[0].startsAt===c.windows[1].startsAt&&c.windows[0].endsAt===c.windows[1].endsAt)
    throw new Conflict('Enter distinct alternative windows.');
  const rows=await tx.select({type:items.itemType,data:items.data}).from(items).where(and(rowsScope(s),
    sql`${items.data}->>'assigneeId'=${c.assigneeId}`,
    sql`((${items.itemType}='construction_crew_dispatch_v1' AND ${items.status} IN ('scheduled','acknowledged')) OR
      (${items.itemType}='construction_warranty_service_v1' AND ${items.status} IN ('assigned','arrived','proof_submitted')))`)).limit(301);
  const limited=rows.length>300;
  return {checkedAt:now.toISOString(),currentDate:date,authorityBookingVerified:false,holdsCreated:0,
    scope:{projectId:s.projectId,inspectionId:inspection.id,assigneeId:c.assigneeId,
      inspectionVersion:inspection.version,permitVersion:permit.version,
      authorityAttemptId:authorityRecord?.id??null,authorityAttemptVersion:authorityRecord?.version??null},
    windows:c.windows.map(w=>{
      let crew=0,warranty=0,unknown=limited;
      for(const row of rows.slice(0,300)){
        const start=instant.safeParse(row.data.startsAt),end=instant.safeParse(row.data.endsAt);
        if(!start.success||!end.success||start.data>=end.data){unknown=true;continue;}
        if(start.data<w.endsAt&&end.data>w.startsAt){if(row.type==='construction_crew_dispatch_v1')crew++;else warranty++;}
      }
      return {...w,crew,warranty,unknown,status:crew||warranty?'overlap':unknown?'unknown':'no_recorded_overlap'};
    })};
}
export function registerConstructionInspectionScheduleMoves(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  app.post(url+'/compare',{onRequest:noStore,preHandler:read,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return missing(reply);
    const p=params.safeParse(r.params),b=preflight.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Check the worker and exact alternative windows.');
    const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    const s={...p.data,tenantId,actorId};
    try{
      if(!await db.transaction(tx=>load(tx,s)))return missing(reply);
      const access=await resolveTenantModuleAccess(b.data.assigneeId,tenantId,slug);
      if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))return reject(reply,409,'Choose an eligible Permit worker.');
      const data=await db.transaction(async tx=>{await lock(tx,s);return compareInspectionWindows(tx,s,b.data);});
      return data?reply.send(data):missing(reply);
    }catch(e){return e instanceof Conflict?reject(reply,409,e.message):reject(reply,500,'Inspection windows could not be compared.');}
  });
  for(const method of ['GET','POST'] as const)app.route({method,url,onRequest:noStore,preHandler:method==='GET'?read:write,
    ...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
      if(!manager(r))return method==='GET'?missing(reply):reject(reply,403,'A Permit manager must move an inspection.');
      const p=params.safeParse(r.params),b=method==='POST'?command.safeParse(r.body):null;
      if(!p.success||!empty.safeParse(r.query).success||b?.success===false)return reject(reply,400,'Check the exact inspection dates and add a reason.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
      const s={...p.data,tenantId,actorId};
      try{
        const data=await db.transaction(async tx=>{
          await lock(tx,s);
          const current=await load(tx,s);if(!current)return null;
          const {inspection,permit,history,date,authorityRecord,canMove}=current;
          if(!b)return {current:{id:inspection.id,version:inspection.version,date,permitVersion:permit.version,status:inspection.status,authorityRecord,canMove},
            history:history.map(moveView)};
          const input=b.data,inputSha256=digest(JSON.stringify(input));
          const replay=history.find(row=>row.data.requestId===input.requestId);
          if(replay){
            if(replay.createdByUserId!==actorId||replay.data.inputSha256!==inputSha256)throw new Conflict('This request already recorded a different move.');
            return {move:moveView(replay),replayed:true};
          }
          if(!canMove)throw new Conflict('Only a still-scheduled inspection without a recorded pass for this slot can be moved.');
          if(inspection.version!==input.expectedVersion||permit.version!==input.expectedPermitVersion||date!==input.expectedDate||
            (authorityRecord?.id??null)!==input.expectedAuthorityAttemptId)
            throw new Conflict('The exact date, permit or authority reference changed. Reload before moving this slot.');
          if(input.newDate===date||input.newDate<new Date().toISOString().slice(0,10))
            throw new Conflict('Choose a different current or future internal date.');
          if(history.length>=50)throw new Conflict('This inspection reached its immutable move limit.');
          const at=new Date();
          const [moved]=await tx.update(items).set({data:{...inspection.data,date:input.newDate},version:inspection.version+1,updatedAt:at})
            .where(and(rowsScope(s),eq(items.id,inspection.id),eq(items.itemType,'industry_v1:inspection'),eq(items.status,'scheduled'),eq(items.version,inspection.version))).returning();
          if(!moved)throw new Conflict('The current scheduling record changed.');
          const prior=history[0]?moveView(history[0]):undefined;
          const binding={projectId:s.projectId,inspectionId:s.inspectionId,inspectionVersionAfter:moved.version};
          const payload=JSON.stringify({...binding,inspectionVersionBefore:inspection.version,permitId:permit.id,permitVersion:permit.version,
            actorId,originalDate:date,newDate:input.newDate,reason:input.reason,authorityRecord,
            authorityBookingRecorded:false,previousMoveId:prior?.id??null,previousMoveSha256:prior?.sha256??null});
          const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:type,createdByUserId:actorId,status:'recorded',
            title:'Internal inspection date moved',data:{...binding,requestId:input.requestId,inputSha256,payload,sha256:digest(payload)},createdAt:at,updatedAt:at}).returning();
          await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:type,entityId:saved.id,action:'permit_inspection_internal_date_moved',
            metadata:{projectId:s.projectId,inspectionId:s.inspectionId,version:moved.version}});
          return {move:moveView(saved),replayed:false};
        });
        return data?reply.code('replayed'in data&&!data.replayed?201:200).send(data):missing(reply);
      }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
    }});
}
