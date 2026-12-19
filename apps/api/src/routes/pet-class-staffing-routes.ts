import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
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
        if(!write||current&&(!replacement||replay))return {status:200,body:out('confirmed',current.id,String(qualification))};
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
