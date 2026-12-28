import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {assertPetWorkerNotAbsent} from '../lib/industry/pet-worker-time-off.js';
import {assertClassTrainerSchedule,exactStaffingClass,petClassScope,petClassStaffingKind,petClassStaffingReleaseKind} from '../lib/industry/pet-class-staffing.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const replacementReason=z.enum(['trainer_unavailable','schedule_change','qualification_change']);
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('confirm'),classId:id,classVersion:version,qualificationId:id,qualificationVersion:version}).strict(),
  z.object({action:z.literal('release'),classId:id,classVersion:version,staffingId:id}).strict(),
  z.object({action:z.literal('replace'),classId:id,classVersion:version,staffingId:id,qualificationId:id,
    qualificationVersion:version,reason:replacementReason}).strict(),
]);
const query=z.object({classId:id,classVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const responseKind='industry_v1:private_class_staffing_response';
const responseChoice=z.enum(['acknowledged','unavailable','clarification_needed']);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(x=>Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x);
const responseCommand=z.object({classId:id,classVersion:version,staffingId:id,decision:responseChoice,confirmed:z.literal(true)}).strict();
async function workerMembership(tx:Tx,t:string,worker:string){
  const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${worker} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
  await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${worker} and mod.slug='pet-service-manager' for share of a`);
  const access=await resolveTenantModuleAccess(worker,t,'pet-service-manager');
  return m.rows.length===1&&!access.viaPlatformRole&&access.hasAccess&&['user','manager'].includes(access.accessLevel)?m.rows[0].id:null;
}
async function currentResponse(tx:Tx,t:string,staffingId:string,classId:string,classVersion:number,worker:string,member:string){
  const found=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,responseKind),sql`${rows.data}->>'staffingId'=${staffingId}`)).limit(2).for('share');
  const r=found[0];if(!r)return null;
  if(found.length!==1||r.deletedAt||r.version!==1||r.status!=='recorded'||r.createdByUserId!==worker||r.data.membershipId!==member||r.data.classId!==classId||r.data.classVersion!==classVersion||!responseChoice.safeParse(r.data.decision).success||typeof r.data.recordedAt!=='string'||!Number.isFinite(Date.parse(r.data.recordedAt)))throw new Error('Unverified class assignment response');
  return {decision:responseChoice.parse(r.data.decision),recordedAt:r.data.recordedAt};
}
const missing={error:'Class staffing not found.'},stale={error:'Class staffing changed. Reload the exact occurrence and try again.'};
class CoverageConflict extends Error{}
const conflict=(message:string)=>new CoverageConflict(message);

export function registerPetClassStaffing(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const run=async(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof command>)=>{
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string}};
    if(!canManage(request)||!r.tenantContext?.membershipRole||!r.user?.id)return {status:404,body:missing};
    const {tenantId}=r.tenantContext, actorId=r.user.id;
    return db.transaction(async tx=>{
      await lock(tx,tenantId);
      const [cls]=await tx.select({id:rows.id,status:rows.status,data:rows.data,version:rows.version}).from(rows)
        .where(and(petClassScope(tenantId,'industry_v1:group_class'),eq(rows.id,input.classId))).limit(1);
      if(!cls)return {status:404,body:missing};
      if(cls.version!==input.classVersion||cls.status!=='open')return {status:409,body:stale};
      const slot=exactStaffingClass(cls.data),write='action' in input;
      const base={classId:cls.id,classVersion:cls.version};
      if(!slot)return write?{status:409,body:{error:'Publish a time-zoned class series before confirming its trainer.'}}:
        {status:200,body:{...base,state:'unverified_time'}};
      const [series]=await tx.select({id:rows.id}).from(rows).where(and(petClassScope(tenantId,'industry_v1:class_series'),
        eq(rows.id,String(cls.data.seriesId)),eq(rows.status,'published'))).limit(1);
      if(!series)return {status:409,body:stale};
      const history=await tx.select({id:rows.id,kind:rows.itemType,status:rows.status,data:rows.data,deletedAt:rows.deletedAt}).from(rows)
        .where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'pet-service-manager'),
          inArray(rows.itemType,[petClassStaffingKind,petClassStaffingReleaseKind]),
          sql`${rows.data}->>'classId'=${input.classId}`)).limit(41);
      if(history.length>40||history.some(row=>row.deletedAt||row.data.classVersion!==cls.version))return {status:409,body:stale};
      const claims=history.filter(row=>row.kind===petClassStaffingKind&&row.status==='confirmed');
      const releases=history.filter(row=>row.kind===petClassStaffingReleaseKind&&row.status==='released');
      if(claims.length+releases.length!==history.length||releases.some(row=>!claims.some(claim=>claim.id===row.data.staffingId))||
        new Set(releases.map(row=>row.data.staffingId)).size!==releases.length)return {status:409,body:stale};
      // An atomic replacement must have both directions of its immutable link.
      for(const release of releases){
        const successorId=release.data.replacementStaffingId;
        if(successorId===undefined)continue;
        const successor=claims.find(claim=>claim.id===successorId);
        if(!successor||successor.data.replacesStaffingId!==release.data.staffingId||
          successor.data.replacementReason!==release.data.replacementReason||
          !replacementReason.safeParse(release.data.replacementReason).success)return {status:409,body:stale};
      }
      if(claims.some(claim=>claim.data.replacesStaffingId!==undefined&&!releases.some(release=>
        release.data.replacementStaffingId===claim.id&&release.data.staffingId===claim.data.replacesStaffingId)))
        return {status:409,body:stale};
      const active=claims.filter(row=>!releases.some(release=>release.data.staffingId===row.id));
      if(active.length>1)return {status:409,body:stale};
      const current=active[0],out=(state:string,staffingId:string|null=null,qualificationId:string|null=null)=>({
        ...base,state,staffingId,qualificationId,canReplace:!!staffingId&&slot.start>Date.now(),localDate:slot.date,localTime:slot.localTime,timeZone:slot.timeZone});
      if(!write&&!current)return {status:200,body:out(slot.start<=Date.now()?'past_unconfirmed':'unconfirmed')};
      if(write&&input.action==='release'){
        if(!current){
          if(releases.some(release=>release.data.staffingId===input.staffingId))return {status:200,body:out('unconfirmed')};
          return {status:409,body:stale};
        }
        if(current.id!==input.staffingId||history.length>=40)return {status:409,body:stale};
        await tx.insert(rows).values({tenantId,moduleSlug:'pet-service-manager',itemType:petClassStaffingReleaseKind,status:'released',
          title:'Internal class staffing released',createdByUserId:actorId,data:{classId:input.classId,classVersion:cls.version,
            staffingId:current.id,recordedAt:new Date().toISOString()}});
        return {status:201,body:out('unconfirmed')};
      }
      const replacement=write&&input.action==='replace'?input:null;
      // Exact retry is valid only while its successor is still the current claim.
      const replay=!!replacement&&!!current&&current.data.replacesStaffingId===replacement.staffingId&&
        current.data.qualificationId===replacement.qualificationId&&current.data.qualificationVersion===replacement.qualificationVersion&&
        current.data.replacementReason===replacement.reason;
      if(replacement&&!replay&&(!current||current.id!==replacement.staffingId))return {status:409,body:stale};
      const qualification=write?input.qualificationId:current?.data.qualificationId;
      const qualVersion=write?input.qualificationVersion:current?.data.qualificationVersion;
      if(!id.safeParse(qualification).success||!version.safeParse(qualVersion).success)return {status:409,body:stale};
      if(write&&!replacement&&current&&(current.data.qualificationId!==qualification||current.data.qualificationVersion!==qualVersion))
        return {status:409,body:{error:'Release the current staffing before confirming a different trainer.'}};
      const [pass]=await tx.select({status:rows.status,data:rows.data,version:rows.version}).from(rows).where(and(
        petClassScope(tenantId,'industry_v1:worker_qualification'),eq(rows.id,String(qualification)))).limit(1);
      if(!pass&&write)return {status:404,body:missing};
      const worker=pass?.data.workerId;
      try{
        if(!pass||pass.version!==qualVersion||pass.status!=='qualified'||!id.safeParse(worker).success||typeof worker!=='string'||
          typeof pass.data.effectiveFrom!=='string'||typeof pass.data.validThrough!=='string'||
          pass.data.effectiveFrom>slot.date||pass.data.validThrough<slot.date||!await activePetWorker(tx,tenantId,{id:worker}))
          throw conflict('This qualification no longer covers this class date.');
        if(current&&(!replacement||replay)&&current.data.workerId!==worker)
          throw conflict('The original trainer assignment cannot be verified.');
        if(replacement&&!replay&&current.data.workerId===worker)
          throw conflict('Choose a different qualified trainer for the replacement.');
        await assertPetWorkerNotAbsent(tx,tenantId,worker,slot.date,slot.localTime,slot.duration,conflict);
        await assertClassTrainerSchedule(tx,tenantId,input.classId,worker,slot,conflict);
        if(!write||current&&(!replacement||replay)){
          const member=await workerMembership(tx,tenantId,worker);
          const response=member?await currentResponse(tx,tenantId,current.id,cls.id,cls.version,worker,member).catch(()=>null):null;
          return {status:200,body:{...out('confirmed',current.id,String(qualification)),...(response?{response}:{})}};
        }
        if(slot.start<=Date.now())throw conflict('A class that has already started cannot gain a new staffing confirmation.');
        // Always leave capacity for a later explicit release.
        if(history.length>=(replacement?38:39))return {status:409,body:stale};
        const recordedAt=new Date().toISOString();
        const [saved]=await tx.insert(rows).values({tenantId,moduleSlug:'pet-service-manager',itemType:petClassStaffingKind,status:'confirmed',
          title:'Internal class trainer staffing',createdByUserId:actorId,data:{classId:input.classId,classVersion:cls.version,
            qualificationId:String(qualification),qualificationVersion:Number(qualVersion),workerId:worker,recordedAt,
            ...(replacement?{replacesStaffingId:replacement.staffingId,replacementReason:replacement.reason}:{})}})
          .returning({id:rows.id});
        if(replacement){
          await tx.insert(rows).values({tenantId,moduleSlug:'pet-service-manager',itemType:petClassStaffingReleaseKind,status:'released',
            title:'Internal class staffing replaced',createdByUserId:actorId,data:{classId:input.classId,classVersion:cls.version,
              staffingId:replacement.staffingId,replacementStaffingId:saved.id,replacementReason:replacement.reason,recordedAt}});
        }
        return {status:201,body:out('confirmed',saved.id,String(qualification))};
      }catch(error){
        if(!(error instanceof CoverageConflict))throw error;
        return write?{status:409,body:{error:error.message}}:{status:200,body:out('needs_review',current.id,String(qualification))};
      }
    });
  };
  // A trainer sees only their own currently assigned future occurrences; no roster or household data.
  async function mine(request:FastifyRequest,input:{date:string}|z.infer<typeof responseCommand>){
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string;status?:string;viaPlatformRole?:boolean};user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    const c=r.tenantContext,worker=r.user?.id;
    if(!c||c.viaPlatformRole||c.status!=='active'||!worker||!id.safeParse(worker).success||!r.authTokenFingerprint||!['owner','admin','member'].includes(String(c.membershipRole))||
       (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!=='pet-service-manager')))return {status:404,body:missing};
    return db.transaction(async tx=>{
      const t=c.tenantId;await lock(tx,t);const member=await workerMembership(tx,t,worker);if(!member)return {status:404,body:missing};
      const write='decision' in input;
      const claims=await tx.execute<{id:string;data:Record<string,unknown>;classId:string;classData:Record<string,unknown>;classVersion:number;title:string}>(sql`
        select c.id::text as "classId",c.version as "classVersion",c.data as "classData",c.title,claim.id::text as id,claim.data
        from module_workflow_items claim join module_workflow_items c on c.tenant_id=claim.tenant_id and c.module_slug=claim.module_slug and c.item_type='industry_v1:group_class' and c.id::text=claim.data->>'classId'
        where claim.tenant_id=${t} and claim.module_slug='pet-service-manager' and claim.item_type=${petClassStaffingKind} and claim.status='confirmed' and claim.deleted_at is null
          and claim.data->>'workerId'=${worker} and claim.version=1 and c.status='open' and c.deleted_at is null
          and ${write?sql`c.id::text=${input.classId}`:sql`c.data->>'date'=${input.date}`}
          and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null and rel.data->>'staffingId'=claim.id::text)
        limit 51 for share of claim,c`);
      if(claims.rows.length>50)return {status:409,body:stale};
      const views=[];
      for(const claim of claims.rows){
        const slot=exactStaffingClass(claim.classData);
        if(!slot||slot.start<=Date.now()||claim.data.classVersion!==claim.classVersion)continue;
        const [series]=await tx.select({id:rows.id}).from(rows).where(and(petClassScope(t,'industry_v1:class_series'),eq(rows.id,String(claim.classData.seriesId)),eq(rows.status,'published'))).limit(1).for('share');
        const [q]=await tx.select().from(rows).where(and(petClassScope(t,'industry_v1:worker_qualification'),eq(rows.id,String(claim.data.qualificationId)))).limit(1).for('share');
        if(!series||!q||q.version!==claim.data.qualificationVersion||q.status!=='qualified'||q.data.workerId!==worker||String(q.data.effectiveFrom)>slot.date||String(q.data.validThrough)<slot.date)continue;
        const active=await tx.execute<{id:string}>(sql`select claim.id::text from module_workflow_items claim where claim.tenant_id=${t} and claim.module_slug='pet-service-manager' and claim.item_type=${petClassStaffingKind} and claim.status='confirmed' and claim.deleted_at is null and claim.data->>'classId'=${claim.classId} and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null and rel.data->>'staffingId'=claim.id::text) limit 2`);
        if(active.rows.length!==1||active.rows[0].id!==claim.id)continue;
        try{await assertPetWorkerNotAbsent(tx,t,worker,slot.date,slot.localTime,slot.duration,conflict);await assertClassTrainerSchedule(tx,t,claim.classId,worker,slot,conflict);}catch(e){if(e instanceof CoverageConflict)continue;throw e;}
        let response=await currentResponse(tx,t,claim.id,claim.classId,claim.classVersion,worker,member);
        if(write){
          if(input.classId!==claim.classId||input.classVersion!==claim.classVersion||input.staffingId!==claim.id)continue;
          if(response&&response.decision!==input.decision)return {status:409,body:stale};
          if(!response){
            response={decision:input.decision,recordedAt:new Date().toISOString()};
            await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:responseKind,status:'recorded',title:'Private assigned trainer response',createdByUserId:worker,data:{classId:claim.classId,classVersion:claim.classVersion,staffingId:claim.id,membershipId:member,...response}});
          }
        }
        views.push({classId:claim.classId,classVersion:claim.classVersion,staffingId:claim.id,title:claim.title,date:slot.date,time:slot.localTime,timeZone:slot.timeZone,duration:slot.duration,response});
      }
      if(write&&views.length!==1)return {status:409,body:stale};
      return {status:200,body:{tenantId:t,assignments:views.sort((a,b)=>a.time.localeCompare(b.time))}};
    });
  }
  app.get(path+'/mine',{preHandler:guards},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const p=z.object({date:day}).strict().safeParse(req.query);if(!p.success)return reply.code(400).send({error:'Choose a service date.'});
    try{const result=await mine(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}
  });
  app.post(path+'/mine',{preHandler:guards,bodyLimit:1024},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const p=responseCommand.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Choose your exact current assignment and response.'});
    try{const result=await mine(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}
  });
  app.get(path,{preHandler:guards},async(r,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!canManage(r))return reply.code(404).send(missing);
    const parsed=query.safeParse(r.query);
    if(!parsed.success)return reply.code(400).send({error:'Select the exact open class occurrence.'});
    try{const result=await run(r,parsed.data);return reply.code(result.status).send(result.body);}
    catch{r.log.error('Pet class staffing check unavailable');return reply.code(503).send(stale);}
  });
  app.post(path,{preHandler:guards,bodyLimit:1024},async(r,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!canManage(r))return reply.code(404).send(missing);
    const parsed=command.safeParse(r.body);
    if(!parsed.success)return reply.code(400).send({error:'Select the exact occurrence and trainer action.'});
    try{const result=await run(r,parsed.data);return reply.code(result.status).send(result.body);}
    catch{r.log.error('Pet class staffing action unavailable');return reply.code(503).send(stale);}
  });
}
