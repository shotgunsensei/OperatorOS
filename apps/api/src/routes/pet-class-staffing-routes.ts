import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {readPetClassReadiness} from '../lib/industry/pet-class-readiness.js';
import {verifyCurrentManager} from './pet-owner-report-routes.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {assertPetWorkerNotAbsent} from '../lib/industry/pet-worker-time-off.js';
import {assertClassTrainerSchedule,exactStaffingClass,hasCurrentPetClassStaffingLineage,petClassScope,petClassStaffingKind,petClassStaffingReleaseKind} from '../lib/industry/pet-class-staffing.js';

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
const responseBatch=z.object({date:day,selection:z.array(responseCommand.omit({confirmed:true})).min(2).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.classId)).size===p.selection.length&&new Set(p.selection.map(x=>x.staffingId)).size===p.selection.length);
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
  async function runInTransaction(tx:Tx,tenantId:string,actorId:string,input:z.infer<typeof query>|z.infer<typeof command>,preview=false){
      const [cls]=await tx.select({id:rows.id,status:rows.status,data:rows.data,version:rows.version}).from(rows)
        .where(and(petClassScope(tenantId,'industry_v1:group_class'),eq(rows.id,input.classId))).limit(1);
      if(!cls)return {status:404,body:missing};
      if(cls.version!==input.classVersion||cls.status!=='open')return {status:409,body:stale};
      const slot=exactStaffingClass(cls.data),write='action' in input;
      const base={classId:cls.id,classVersion:cls.version};
      if(!slot)return write?{status:409,body:{error:'Schedule a class with a verified time zone before confirming its trainer.'}}:
        {status:200,body:{...base,state:'unverified_time'}};
      if(!await hasCurrentPetClassStaffingLineage(tx,tenantId,cls.data))return {status:409,body:stale};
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
        if(preview)return {status:200,body:out('replacement_verified',current.id,String(qualification))};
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
  }
  const run=async(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof command>)=>{
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string}};
    if(!canManage(request)||!r.tenantContext?.membershipRole||!r.user?.id)return {status:404,body:missing};
    const {tenantId}=r.tenantContext, actorId=r.user.id;
    return db.transaction(async tx=>{
      await lock(tx,tenantId);await verifyCurrentManager(tx,tenantId,actorId);
      return runInTransaction(tx,tenantId,actorId,input);
    });
  };
  const replacementBatchPin=z.object({date:day,sourceQualificationId:id,replacementQualificationId:id,replacementQualificationVersion:version,reason:replacementReason}).strict();
  const selectedClass=z.object({classId:id,classVersion:version,staffingId:id}).strict();
  const replacementBatchCommand=replacementBatchPin.extend({commandId:id,selection:z.array(selectedClass).min(2).max(12),confirmed:z.literal(true)}).strict();
  const replacementEntry=selectedClass.extend({replacementStaffingId:id}).strict();
  const batchReceiptKind='industry_v1:private_class_staffing_day_replacement';
  const batchStored=replacementBatchPin.extend({commandId:id,entriesJson:z.string().max(5000),recordedAt:z.string().datetime()}).strict();
  type BatchPin=z.infer<typeof replacementBatchPin>;type BatchCommand=z.infer<typeof replacementBatchCommand>;
  function managerActor(request:FastifyRequest){const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string;status?:string;viaPlatformRole?:boolean};user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};const c=r.tenantContext;
    if(!canManage(request)||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole))||!r.user||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!=='pet-service-manager')))return null;return {tenantId:c.tenantId,actorId:r.user.id};}
  async function batchReceipt(tx:Tx,t:string,actor:string,key:string,expected?:BatchCommand){
    const all=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,batchReceiptKind),sql`${rows.data}->>'commandId'=${key}`)).limit(2);
    if(!all.length)return null;const r=all[0],parsed=batchStored.safeParse(r.data);
    if(all.length!==1||r.deletedAt||r.status!=='recorded'||r.version!==1||r.createdByUserId!==actor||!parsed.success)throw conflict('Exact actor-bound staffing cohort receipt unavailable.');
    const {entriesJson,...facts}=parsed.data,entries=z.array(replacementEntry).min(2).max(12).parse(JSON.parse(entriesJson));
    if(new Set(entries.map(e=>e.classId)).size!==entries.length||new Set(entries.map(e=>e.replacementStaffingId)).size!==entries.length||expected&&(Object.entries(expected).some(([k,v])=>k!=='selection'&&k!=='confirmed'&&facts[k as keyof typeof facts]!==v)||JSON.stringify(entries.map(({classId,classVersion,staffingId})=>({classId,classVersion,staffingId})))!==JSON.stringify(expected.selection)))throw conflict('Exact staffing cohort command changed.');
    for(const e of entries){
      const claims=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,petClassStaffingKind),inArray(rows.id,[e.staffingId,e.replacementStaffingId]))).limit(3);
      const first=claims.find(x=>x.id===e.staffingId),next=claims.find(x=>x.id===e.replacementStaffingId);
      const release=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,petClassStaffingReleaseKind),sql`${rows.data}->>'staffingId'=${e.staffingId}`)).limit(2);
      if(claims.length!==2||claims.some(x=>x.deletedAt||x.status!=='confirmed'||x.version!==1||x.data.classId!==e.classId||x.data.classVersion!==e.classVersion)||!first||!next||first.data.qualificationId!==facts.sourceQualificationId||next.createdByUserId!==actor||next.data.qualificationId!==facts.replacementQualificationId||next.data.qualificationVersion!==facts.replacementQualificationVersion||next.data.replacesStaffingId!==first.id||next.data.replacementReason!==facts.reason||release.length!==1||release[0].deletedAt||release[0].version!==1||release[0].status!=='released'||release[0].createdByUserId!==actor||release[0].data.replacementStaffingId!==next.id||release[0].data.replacementReason!==facts.reason)throw conflict('Original or replacement staffing history no longer verifies.');
    }
    return {...facts,receiptId:r.id,entries};
  }
  async function inspectReplacementDay(tx:Tx,t:string,actor:string,p:BatchPin){
    if(p.sourceQualificationId===p.replacementQualificationId)throw conflict('Choose a different trainer qualification.');
    const matches=await tx.execute<{classId:string;classVersion:number;staffingId:string;title:string;data:Record<string,unknown>}>(sql`
      select cls.id::text as "classId",cls.version as "classVersion",claim.id::text as "staffingId",cls.title,cls.data
      from module_workflow_items claim join module_workflow_items cls on cls.tenant_id=claim.tenant_id and cls.module_slug=claim.module_slug and cls.id::text=claim.data->>'classId'
      where claim.tenant_id=${t} and claim.module_slug='pet-service-manager' and claim.item_type=${petClassStaffingKind} and claim.status='confirmed' and claim.deleted_at is null
      and claim.data->>'qualificationId'=${p.sourceQualificationId} and cls.item_type='industry_v1:group_class' and cls.status='open' and cls.deleted_at is null and cls.data->>'date'=${p.date}
      and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null and rel.data->>'staffingId'=claim.id::text)
      order by cls.data->>'startTime',cls.id limit 41`);
    if(matches.rows.length>40||new Set(matches.rows.map(x=>x.classId)).size!==matches.rows.length)throw conflict('Day staffing evidence is ambiguous or exceeds bounded desk.');
    const entries:{classId:string;classVersion:number;staffingId:string;title:string;localTime:string;timeZone:string;duration:number;verified:boolean}[]=[];
    for(const x of matches.rows){
      const slot=exactStaffingClass(x.data);if(!slot||slot.start<=Date.now())continue;
      const result=await runInTransaction(tx,t,actor,{action:'replace',classId:x.classId,classVersion:x.classVersion,staffingId:x.staffingId,qualificationId:p.replacementQualificationId,qualificationVersion:p.replacementQualificationVersion,reason:p.reason},true);
      entries.push({classId:x.classId,classVersion:x.classVersion,staffingId:x.staffingId,title:x.title,localTime:slot.localTime,timeZone:slot.timeZone,duration:slot.duration,verified:result.status===200&&'state' in result.body&&result.body.state==='replacement_verified'});
    }
    return entries;
  }
  app.post(path+'/replace-day/preview',{preHandler:guards,bodyLimit:4096},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const a=managerActor(req),p=replacementBatchPin.safeParse(req.body);if(!a)return reply.code(404).send(missing);if(!p.success)return reply.code(400).send(stale);
    try{return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.actorId);return {tenantId:a.tenantId,...p.data,entries:await inspectReplacementDay(tx,a.tenantId,a.actorId,p.data)};});}catch(e){return reply.code(409).send(e instanceof CoverageConflict?{error:e.message}:stale);}
  });
  app.post(path+'/replace-day',{preHandler:guards,bodyLimit:8192},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const a=managerActor(req),parsed=replacementBatchCommand.safeParse(req.body);if(!a)return reply.code(404).send(missing);if(!parsed.success)return reply.code(400).send(stale);
    try{return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.actorId);const p=parsed.data,{commandId,selection,confirmed,...pin}=p;void confirmed;
      const prior=await batchReceipt(tx,a.tenantId,a.actorId,commandId,p);if(prior)return {tenantId:a.tenantId,receipt:prior};
      if(new Set(selection.map(x=>x.classId)).size!==selection.length||new Set(selection.map(x=>x.staffingId)).size!==selection.length)throw conflict('Choose distinct exact class assignments.');
      const candidates=await inspectReplacementDay(tx,a.tenantId,a.actorId,pin);
      if(selection.some(x=>!candidates.some(c=>c.verified&&c.classId===x.classId&&c.classVersion===x.classVersion&&c.staffingId===x.staffingId)))throw conflict('The exact selected class assignments or replacement schedule changed.');
      const entries:z.infer<typeof replacementEntry>[]=[];
      for(const x of selection){const result=await runInTransaction(tx,a.tenantId,a.actorId,{...x,action:'replace',qualificationId:p.replacementQualificationId,qualificationVersion:p.replacementQualificationVersion,reason:p.reason});
        if(result.status!==201||!('staffingId' in result.body)||!id.safeParse(result.body.staffingId).success)throw conflict('Combined replacement conflicts; no assignments were changed.');
        entries.push({...x,replacementStaffingId:String(result.body.staffingId)});}
      await tx.insert(rows).values({tenantId:a.tenantId,moduleSlug:'pet-service-manager',itemType:batchReceiptKind,status:'recorded',title:'Private day trainer replacement receipt',createdByUserId:a.actorId,data:batchStored.parse({...pin,commandId,entriesJson:JSON.stringify(entries),recordedAt:new Date().toISOString()})});
      const receipt=await batchReceipt(tx,a.tenantId,a.actorId,commandId,p);if(!receipt)throw conflict('Exact staffing receipt unavailable.');return {tenantId:a.tenantId,receipt};
    });}catch(e){return reply.code(409).send(e instanceof CoverageConflict?{error:e.message}:stale);}
  });
  app.get(path+'/replace-day/receipt',{preHandler:guards},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const a=managerActor(req),p=z.object({commandId:id}).strict().safeParse(req.query);if(!a)return reply.code(404).send(missing);if(!p.success)return reply.code(400).send(stale);
    try{return await db.transaction(async tx=>{await lock(tx,a.tenantId);await verifyCurrentManager(tx,a.tenantId,a.actorId);return {tenantId:a.tenantId,receipt:await batchReceipt(tx,a.tenantId,a.actorId,p.data.commandId)};});}catch(e){return reply.code(409).send(e instanceof CoverageConflict?{error:e.message}:stale);}
  });
  // A trainer sees their own upcoming and in-progress occurrences; no roster or household data.
  async function mine(request:FastifyRequest,input:{date:string}|z.infer<typeof responseCommand>|z.infer<typeof responseBatch>){
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string;status?:string;viaPlatformRole?:boolean};user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    const c=r.tenantContext,worker=r.user?.id;
    if(!c||c.viaPlatformRole||c.status!=='active'||!worker||!id.safeParse(worker).success||!r.authTokenFingerprint||!['owner','admin','member'].includes(String(c.membershipRole))||
       (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!=='pet-service-manager')))return {status:404,body:missing};
    return db.transaction(async tx=>{
      const t=c.tenantId;await lock(tx,t);const member=await workerMembership(tx,t,worker);if(!member)return {status:404,body:missing};
      const batch='selection' in input,write='decision' in input||batch;
      const selected=batch?input.selection:'decision' in input?[input]:[];
      const claims=await tx.execute<{id:string;data:Record<string,unknown>;classId:string;classData:Record<string,unknown>;classVersion:number;title:string}>(sql`
        select c.id::text as "classId",c.version as "classVersion",c.data as "classData",c.title,claim.id::text as id,claim.data
        from module_workflow_items claim join module_workflow_items c on c.tenant_id=claim.tenant_id and c.module_slug=claim.module_slug and c.item_type='industry_v1:group_class' and c.id::text=claim.data->>'classId'
        where claim.tenant_id=${t} and claim.module_slug='pet-service-manager' and claim.item_type=${petClassStaffingKind} and claim.status='confirmed' and claim.deleted_at is null
          and claim.data->>'workerId'=${worker} and claim.version=1 and c.status='open' and c.deleted_at is null
          and ${'decision' in input?sql`c.id::text=${input.classId}`:sql`c.data->>'date'=${input.date}`}
          and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null and rel.data->>'staffingId'=claim.id::text)
        limit 51 for share of claim,c`);
      if(claims.rows.length>50)return {status:409,body:stale};
      const views=[];
      const staged:{classId:string;classVersion:number;staffingId:string;decision:z.infer<typeof responseChoice>}[]=[];
      for(const claim of claims.rows){
        const selection=selected.find(x=>x.classId===claim.classId&&x.classVersion===claim.classVersion&&x.staffingId===claim.id);
        if(write&&!selection)continue;
        const slot=exactStaffingClass(claim.classData);
        const now=Date.now();
        if(!slot||slot.end<=now||write&&slot.start<=now||claim.data.classVersion!==claim.classVersion)continue;
        if(!await hasCurrentPetClassStaffingLineage(tx,t,claim.classData))continue;
        const [q]=await tx.select().from(rows).where(and(petClassScope(t,'industry_v1:worker_qualification'),eq(rows.id,String(claim.data.qualificationId)))).limit(1).for('share');
        if(!q||q.version!==claim.data.qualificationVersion||q.status!=='qualified'||q.data.workerId!==worker||String(q.data.effectiveFrom)>slot.date||String(q.data.validThrough)<slot.date)continue;
        const active=await tx.execute<{id:string}>(sql`select claim.id::text from module_workflow_items claim where claim.tenant_id=${t} and claim.module_slug='pet-service-manager' and claim.item_type=${petClassStaffingKind} and claim.status='confirmed' and claim.deleted_at is null and claim.data->>'classId'=${claim.classId} and not exists(select 1 from module_workflow_items rel where rel.tenant_id=claim.tenant_id and rel.module_slug=claim.module_slug and rel.item_type=${petClassStaffingReleaseKind} and rel.status='released' and rel.deleted_at is null and rel.data->>'staffingId'=claim.id::text) limit 2`);
        if(active.rows.length!==1||active.rows[0].id!==claim.id)continue;
        try{await assertPetWorkerNotAbsent(tx,t,worker,slot.date,slot.localTime,slot.duration,conflict);await assertClassTrainerSchedule(tx,t,claim.classId,worker,slot,conflict);}catch(e){if(e instanceof CoverageConflict)continue;throw e;}
        let response=await currentResponse(tx,t,claim.id,claim.classId,claim.classVersion,worker,member);
        if(selection){
          if(response&&response.decision!==selection.decision)return {status:409,body:stale};
          if(!response)staged.push(selection);
        }
        views.push({classId:claim.classId,classVersion:claim.classVersion,staffingId:claim.id,title:claim.title,date:slot.date,time:slot.localTime,timeZone:slot.timeZone,duration:slot.duration,response,responseOpen:slot.start>now,arrivalWindow:now>=slot.start-30*60_000&&now<slot.end});
      }
      if(write&&views.length!==selected.length)return {status:409,body:stale};
      // Refuse mixed previously answered and new classes; never partially apply a stale workday review.
      if(batch&&staged.length!==0&&staged.length!==selected.length)return {status:409,body:stale};
      for(const choice of staged){
        const response={decision:choice.decision,recordedAt:new Date().toISOString()};
        await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:responseKind,status:'recorded',title:'Private assigned trainer response',createdByUserId:worker,data:{classId:choice.classId,classVersion:choice.classVersion,staffingId:choice.staffingId,membershipId:member,...response}});
        const view=views.find(x=>x.staffingId===choice.staffingId)!;view.response=response;
      }
      return {status:200,body:{tenantId:t,assignments:views.sort((a,b)=>a.time.localeCompare(b.time))}};
    });
  }
  // Physical arrival is independent of attended/no-show disposition or seat issuance.
  const checkInKind='industry_v1:private_class_reservation_arrival',departureKind='industry_v1:private_class_reservation_departure';
  const checkInCommand=z.object({classId:id,classVersion:version,staffingId:id,reservationId:id,reservationVersion:version,departureArrivalId:id.optional(),confirmed:z.literal(true)}).strict();
  const operationKind='industry_v1:private_class_activity_observation';
  const activityAction=z.enum(['started','paused','resumed','finished','ended_early']),activityReason=z.enum(['operational_limit','environment_unsuitable','rest_needed','staff_safety']);
  const activityCommand=z.object({classId:id,classVersion:version,staffingId:id,commandId:id,previousId:id.nullable(),activity:activityAction,reason:activityReason.optional(),confirmed:z.literal(true)}).strict().refine(p=>(p.activity==='paused'||p.activity==='ended_early')===!!p.reason);
  const activityRecord=z.object({classId:id,classVersion:version,staffingId:id,membershipId:id,commandId:id,previousId:id.nullable(),activity:activityAction,reason:activityReason.optional(),ordinal:z.number().int().min(1).max(12),recordedAt:z.string().datetime()}).strict().refine(p=>(p.activity==='paused'||p.activity==='ended_early')===!!p.reason);
  type Activity=z.infer<typeof activityAction>;type ClassActivity='not_started'|'running'|'paused'|'finished'|'ended_early';
  const activityChoices=(state:ClassActivity):Activity[]=>state==='not_started'?['started','ended_early']:state==='running'?['paused','finished','ended_early']:state==='paused'?['resumed','finished','ended_early']:[];
  const nextActivity=(state:ClassActivity,a:Activity):ClassActivity=>{if(!activityChoices(state).includes(a))throw conflict('Current actual class activity changed.');return a==='started'||a==='resumed'?'running':a;};
  const arrivalCohortKind='industry_v1:private_class_arrival_cohort';
  const cohortCommand=z.object({classId:id,classVersion:version,staffingId:id,commandId:id,selection:z.array(z.object({reservationId:id,reservationVersion:version}).strict()).min(2).max(12),confirmed:z.literal(true)}).strict().refine(p=>new Set(p.selection.map(x=>x.reservationId)).size===p.selection.length);
  async function checkIn(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof checkInCommand>|z.infer<typeof cohortCommand>|z.infer<typeof activityCommand>,recover=false){
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string;status?:string;viaPlatformRole?:boolean};user?:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    const c=r.tenantContext,actor=r.user?.id,manager=canManage(request);
    if(!c||c.viaPlatformRole||c.status!=='active'||!actor||!id.safeParse(actor).success||!r.authTokenFingerprint||!['owner','admin','member'].includes(String(c.membershipRole))||(r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!=='pet-service-manager')))return {status:404,body:missing};
    const t=c.tenantId,write='reservationId' in input||'selection' in input||'activity' in input;
    return db.transaction(async tx=>{
      await lock(tx,t);if(manager)await verifyCurrentManager(tx,t,actor);
      const [cls]=await tx.select().from(rows).where(and(petClassScope(t,'industry_v1:group_class'),eq(rows.id,input.classId),eq(rows.version,input.classVersion),eq(rows.status,'open'))).limit(1).for('share');
      const slot=cls&&exactStaffingClass(cls.data);if(!cls||!slot)return {status:404,body:missing};
      if(!await hasCurrentPetClassStaffingLineage(tx,t,cls.data))return {status:409,body:stale};
      const history=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),inArray(rows.itemType,[petClassStaffingKind,petClassStaffingReleaseKind]),sql`${rows.data}->>'classId'=${cls.id}`)).limit(41).for('share');
      if(history.length>40||history.some(x=>x.deletedAt||x.version!==1||x.data.classVersion!==cls.version))return {status:409,body:stale};
      const claims=history.filter(x=>x.itemType===petClassStaffingKind&&x.status==='confirmed'),released=history.filter(x=>x.itemType===petClassStaffingReleaseKind&&x.status==='released');
      if(claims.length+released.length!==history.length||released.some(x=>!claims.some(y=>y.id===x.data.staffingId))||new Set(released.map(x=>x.data.staffingId)).size!==released.length)return {status:409,body:stale};
      for(const rel of released){if(rel.data.replacementStaffingId!==undefined&&!claims.some(x=>x.id===rel.data.replacementStaffingId&&x.data.replacesStaffingId===rel.data.staffingId&&x.data.replacementReason===rel.data.replacementReason&&replacementReason.safeParse(rel.data.replacementReason).success))return {status:409,body:stale};}
      if(claims.some(x=>x.data.replacesStaffingId!==undefined&&!released.some(y=>y.data.replacementStaffingId===x.id&&y.data.staffingId===x.data.replacesStaffingId)))return {status:409,body:stale};
      const active=claims.filter(x=>!released.some(y=>y.data.staffingId===x.id));
      if(active.length!==1||typeof active[0].data.workerId!=='string')return {status:409,body:stale};
      const claim=active[0],worker=String(claim.data.workerId);if(!manager&&actor!==worker||write&&actor!==worker)return {status:404,body:missing};
      const member=await workerMembership(tx,t,worker);
      const [q]=await tx.select().from(rows).where(and(petClassScope(t,'industry_v1:worker_qualification'),eq(rows.id,String(claim.data.qualificationId)),eq(rows.status,'qualified'))).limit(1).for('share');
      if(!member||!q||q.data.workerId!==worker||q.version!==claim.data.qualificationVersion||String(q.data.effectiveFrom)>slot.date||String(q.data.validThrough)<slot.date)return {status:409,body:stale};
      try{await assertPetWorkerNotAbsent(tx,t,worker,slot.date,slot.localTime,slot.duration,conflict);await assertClassTrainerSchedule(tx,t,cls.id,worker,slot,conflict);}catch(e){if(e instanceof CoverageConflict)return {status:409,body:stale};throw e;}
      const response=await currentResponse(tx,t,claim.id,cls.id,cls.version,worker,member);
      const now=Date.now(),within=now>=slot.start-30*60_000&&now<slot.end;
      const readiness=await readPetClassReadiness(tx,t,cls.id,cls.version);if(readiness.state!=='checked')return {status:409,body:stale};
      const witness=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,checkInKind),sql`${rows.data}->>'classId'=${cls.id}`)).limit(41).for('share');
      if(witness.length>40||witness.some(x=>x.deletedAt||x.status!=='recorded'||x.version!==1||x.data.classVersion!==cls.version||!id.safeParse(x.data.reservationId).success||typeof x.data.recordedAt!=='string'||!Number.isFinite(Date.parse(x.data.recordedAt))||!claims.some(y=>y.id===x.data.staffingId&&y.data.workerId===x.createdByUserId)||!id.safeParse(x.data.membershipId).success))return {status:409,body:stale};
      const keys=witness.map(x=>String(x.data.reservationId)+':'+String(x.data.reservationVersion));if(new Set(keys).size!==keys.length)return {status:409,body:stale};
      const departures=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,departureKind),sql`${rows.data}->>'classId'=${cls.id}`)).limit(41).for('share');
      if(departures.length>40||new Set(departures.map(x=>x.data.arrivalId)).size!==departures.length||departures.some(x=>{const a=witness.find(w=>w.id===x.data.arrivalId);return !a||x.deletedAt||x.version!==1||x.status!=='recorded'||x.createdByUserId!==a.createdByUserId||x.data.classVersion!==cls.version||x.data.reservationId!==a.data.reservationId||x.data.reservationVersion!==a.data.reservationVersion||x.data.staffingId!==a.data.staffingId||x.data.membershipId!==a.data.membershipId||typeof x.data.recordedAt!=='string'||!Number.isFinite(Date.parse(x.data.recordedAt))||Date.parse(x.data.recordedAt)<Math.max(slot.start,Date.parse(String(a.data.recordedAt)))||Date.parse(x.data.recordedAt)>=slot.end;}))return {status:409,body:stale};
      const activityRows=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,operationKind),sql`${rows.data}->>'classId'=${cls.id}`)).limit(13).for('share');
      if(activityRows.length>12)throw conflict('Class activity evidence exceeds the bounded history.');
      const observed=activityRows.map(row=>({row,data:activityRecord.parse(row.data)})).sort((a,b)=>a.data.ordinal-b.data.ordinal);
      let activityState:ClassActivity='not_started',head:string|null=null,lastAt=slot.start;
      const activityEvents:{id:string;commandId:string;activity:Activity;reason?:z.infer<typeof activityReason>;recordedAt:string}[]=[];
      for(const {row,data:d} of observed){
       const original=claims.find(c=>c.id===d.staffingId);if(!original||row.deletedAt||row.version!==1||row.status!=='recorded'||row.createdByUserId!==original.data.workerId||d.classVersion!==cls.version||d.ordinal!==activityEvents.length+1||d.previousId!==head||Date.parse(d.recordedAt)<lastAt||Date.parse(d.recordedAt)>=slot.end||Date.parse(d.recordedAt)>now||activityEvents.some(e=>e.commandId===d.commandId))throw conflict('Class activity history cannot be verified.');
       const originalResponse=await currentResponse(tx,t,original.id,cls.id,cls.version,String(original.data.workerId),d.membershipId);
       if(originalResponse?.decision!=='acknowledged'||Date.parse(originalResponse.recordedAt)>Date.parse(d.recordedAt))throw conflict('Class activity acknowledgement unavailable.');
       activityState=nextActivity(activityState,d.activity);head=row.id;lastAt=Date.parse(d.recordedAt);activityEvents.push({id:row.id,commandId:d.commandId,activity:d.activity,recordedAt:d.recordedAt,...(d.reason?{reason:d.reason}:{})});
      }
      const canRecordActivity=()=>actor===worker&&now>=slot.start&&now<slot.end&&response?.decision==='acknowledged'&&activityEvents.length<12&&observed.every(e=>e.data.staffingId===claim.id&&e.data.membershipId===member);
      const view=()=>({tenantId:t,classId:cls.id,classVersion:cls.version,staffingId:claim.id,withinCheckInWindow:within,trainerAcknowledged:response?.decision==='acknowledged',...(activityEvents.length||canRecordActivity()?{activityState,activityEvents,availableActivity:canRecordActivity()?activityChoices(activityState):[]}:{}),entries:readiness.entries.map(e=>{
        const prior=witness.find(x=>x.data.reservationId===e.reservationId&&x.data.reservationVersion===e.reservationVersion);
        const departure=departures.find(x=>x.data.arrivalId===prior?.id);
        return {...e,...(departure?{departure:{id:departure.id,recordedAt:String(departure.data.recordedAt)}}:{}),canRecordDeparture:actor===worker&&now>=slot.start&&now<slot.end&&response?.decision==='acknowledged'&&!!prior&&prior.createdByUserId===actor&&prior.data.staffingId===claim.id&&prior.data.membershipId===member&&!departure,arrival:prior?{id:prior.id,recordedAt:String(prior.data.recordedAt)}:null,canRecord:actor===worker&&within&&response?.decision==='acknowledged'&&e.verdict==='checks_passed'&&!prior};
      })});
      if('activity' in input){
       if(input.staffingId!==claim.id)return {status:409,body:stale};
       const old=observed.find(e=>e.data.commandId===input.commandId);
       if(old){if(old.row.createdByUserId!==actor||old.data.staffingId!==claim.id||old.data.membershipId!==member||old.data.previousId!==input.previousId||old.data.activity!==input.activity||old.data.reason!==input.reason)return {status:409,body:stale};return {status:200,body:view()};}
       if(!canRecordActivity()||input.previousId!==head||!activityChoices(activityState).includes(input.activity))return {status:409,body:stale};
       const recordedAt=new Date(now).toISOString(),[saved]=await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:operationKind,status:'recorded',title:'Internal observed class activity',createdByUserId:actor,data:activityRecord.parse({classId:cls.id,classVersion:cls.version,staffingId:claim.id,membershipId:member,commandId:input.commandId,previousId:head,ordinal:activityEvents.length+1,activity:input.activity,...(input.reason?{reason:input.reason}:{}),recordedAt})}).returning();
       if(!saved)throw conflict('Observed class activity could not be retained.');activityState=nextActivity(activityState,input.activity);activityEvents.push({id:saved.id,commandId:input.commandId,activity:input.activity,...(input.reason?{reason:input.reason}:{}),recordedAt});return {status:201,body:view()};
      }
      if('selection' in input){
        if(input.staffingId!==claim.id)return {status:409,body:stale};
        const selections=[...input.selection].sort((a,b)=>a.reservationId.localeCompare(b.reservationId));
        const digest=createHash('sha256').update(JSON.stringify(['pet-class-arrival-cohort-v1',t,worker,member,cls.id,cls.version,claim.id,input.commandId,selections])).digest('hex');
        const retained=await tx.select().from(rows).where(and(eq(rows.tenantId,t),eq(rows.moduleSlug,'pet-service-manager'),eq(rows.itemType,arrivalCohortKind),sql`${rows.data}->>'commandId'=${input.commandId}`)).limit(2).for('share');
        const exact=selections.map(pin=>view().entries.find(e=>e.reservationId===pin.reservationId&&e.reservationVersion===pin.reservationVersion));
        if(exact.some(e=>!e))return {status:409,body:stale};
        if(retained.length||recover){
          const marker=retained[0];
          if(retained.length!==1||!marker||marker.deletedAt||marker.version!==1||marker.status!=='recorded'||marker.createdByUserId!==actor||
             marker.data.digest!==digest||marker.data.membershipId!==member||marker.data.staffingId!==claim.id||
             exact.some(e=>{const old=witness.find(x=>x.id===e?.arrival?.id);return !old||old.createdByUserId!==actor||old.data.staffingId!==claim.id||old.data.membershipId!==member||old.data.recordedAt!==marker.data.recordedAt;}))return {status:409,body:stale};
          return {status:200,body:{...view(),commandId:input.commandId}};
        }
        if(exact.some(e=>!e?.canRecord)||witness.length+exact.length>40)return {status:409,body:stale};
        const recordedAt=new Date(now).toISOString();
        for(const e of exact){
          const [saved]=await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:checkInKind,status:'recorded',title:'Internal class arrival observed',createdByUserId:actor,data:{classId:cls.id,classVersion:cls.version,staffingId:claim.id,membershipId:member,reservationId:e!.reservationId,reservationVersion:e!.reservationVersion,recordedAt}}).returning();
          if(!saved)throw conflict('Could not retain exact observed arrival.');witness.push(saved);
        }
        await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:arrivalCohortKind,status:'recorded',title:'Internal exact class arrival cohort',createdByUserId:actor,data:{classId:cls.id,classVersion:cls.version,staffingId:claim.id,membershipId:member,commandId:input.commandId,digest,recordedAt}});
        return {status:201,body:{...view(),commandId:input.commandId}};
      }
      if('reservationId' in input){
        if(input.staffingId!==claim.id)return {status:409,body:stale};
        const e=view().entries.find(x=>x.reservationId===input.reservationId&&x.reservationVersion===input.reservationVersion);if(!e)return {status:409,body:stale};
        if(input.departureArrivalId){
          if(e.arrival?.id!==input.departureArrivalId)return {status:409,body:stale};
          const original=witness.find(x=>x.id===input.departureArrivalId);
          if(!original||original.createdByUserId!==actor||original.data.staffingId!==claim.id||original.data.membershipId!==member)return {status:409,body:stale};
          if(e.departure)return {status:200,body:view()};
          if(!e.canRecordDeparture||departures.length>=40)return {status:409,body:stale};
          const [saved]=await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:departureKind,status:'recorded',title:'Internal early class departure observed',createdByUserId:actor,data:{classId:cls.id,classVersion:cls.version,staffingId:claim.id,membershipId:member,reservationId:e.reservationId,reservationVersion:e.reservationVersion,arrivalId:original.id,recordedAt:new Date(now).toISOString()}}).returning();
          if(!saved)throw conflict('Could not retain observed departure.');departures.push(saved);return {status:201,body:view()};
        }
        if(e.arrival){const old=witness.find(x=>x.id===e.arrival!.id);if(old?.createdByUserId!==actor||old.data.staffingId!==claim.id||old.data.membershipId!==member)return {status:409,body:stale};return {status:200,body:view()};}
        if(!e.canRecord||witness.length>=40)return {status:409,body:stale};
        const [saved]=await tx.insert(rows).values({tenantId:t,moduleSlug:'pet-service-manager',itemType:checkInKind,status:'recorded',title:'Internal class arrival observed',createdByUserId:actor,data:{classId:cls.id,classVersion:cls.version,staffingId:claim.id,membershipId:member,reservationId:e.reservationId,reservationVersion:e.reservationVersion,recordedAt:new Date(now).toISOString()}}).returning();
        witness.push(saved);
      }
      return {status:200,body:view()};
    });
  }
  app.post(path+'/activity',{preHandler:guards,bodyLimit:1024},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=activityCommand.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Confirm the exact observed class activity.'});try{const result=await checkIn(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
  app.post(path+'/check-in-cohort',{preHandler:guards,bodyLimit:8192},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=cohortCommand.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Confirm each exact observed arrival.'});try{const result=await checkIn(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
  app.post(path+'/check-in-cohort/recover',{preHandler:guards,bodyLimit:8192},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=cohortCommand.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Choose the original exact arrival cohort.'});try{const result=await checkIn(req,p.data,true);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
  app.get(path+'/check-in',{preHandler:guards},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=query.safeParse(req.query);if(!p.success)return reply.code(400).send({error:'Choose the exact class.'});try{const result=await checkIn(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
  app.post(path+'/check-in',{preHandler:guards,bodyLimit:1024},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=checkInCommand.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Confirm the exact observed reservation arrival.'});try{const result=await checkIn(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
  app.post(path+'/mine/respond-day',{preHandler:guards,bodyLimit:8192},async(req,reply)=>{reply.header('Cache-Control','private, no-store');const p=responseBatch.safeParse(req.body);if(!p.success)return reply.code(400).send({error:'Choose each exact class coverage response.'});try{const result=await mine(req,p.data);return reply.code(result.status).send(result.body);}catch{return reply.code(409).send(stale);}});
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
