import {completedCareFollowThrough,followThroughCommand,followThroughQuery,type FollowThroughInput} from './pet-care-followthrough-routes.js';
import {Refusal,verifyCurrentManager} from './pet-owner-report-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import type {TenantContext} from '../lib/tenant-auth.js';
import {activityFeed} from '../schema.js';
import {registerPetCareCorrection} from './pet-care-correction-routes.js';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager';
const opened='industry_v1:private_completed_care_open', acknowledged='industry_v1:private_completed_care_ack';
const byType=(tenantId:string,itemType:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,itemType),isNull(rows.deletedAt));
const visitId=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const query=z.object({visitId,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('open'),visitId,expectedVersion:version}).strict(),
  z.object({action:z.literal('acknowledge'),visitId,expectedVersion:version,handoffId:z.string().uuid()}).strict(),
]);
const missing={error:'Completed care handoff not found.'};
const conflict={error:'This exact handoff changed or could not be verified. Reload it before continuing.'};
function signed(request:FastifyRequest){
  const r=request as FastifyRequest & {tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string};
    authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  if(!r.tenantContext?.membershipRole||!r.user?.id||typeof r.authTokenFingerprint!=='string'||
    (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))return null;
  return {tenantId:r.tenantContext.tenantId,actorId:r.user.id};
}
function timestamp(val:unknown){
  if(typeof val!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(val)||!Number.isFinite(Date.parse(val)))return null;
  return new Date(val).toISOString()===val?val:null;
}

export function registerPetCompletedCareHandoff(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    managerAllowed:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  registerPetCareCorrection(app,path+'/correction',guards,managerAllowed,lock);
  async function run(request:FastifyRequest,input:z.infer<typeof command>|z.infer<typeof query>|FollowThroughInput,followThrough=false){
    const identity=signed(request);
    if(!identity)return {status:404,body:missing};
    const manager=managerAllowed(request);
    return db.transaction(async tx=>{
      await lock(tx,identity.tenantId);
      return execute(tx,identity,manager,input,followThrough);
    });
  }
  async function execute(tx:Tx,identity:{tenantId:string;actorId:string},manager:boolean,
    input:z.infer<typeof command>|z.infer<typeof query>|FollowThroughInput,followThrough=false){
      const {tenantId,actorId}=identity,write='action' in input;
      const [visit]=await tx.select({data:rows.data,status:rows.status,version:rows.version}).from(rows)
        .where(and(byType(tenantId,'industry_v1:service_booking'),eq(rows.id,input.visitId))).limit(1);
      if(!visit||visit.status!=='completed'||visit.version!==input.expectedVersion)return {status:404,body:missing};
      const data=visit.data, qualificationId=z.string().uuid().safeParse(data.workerQualificationId);
      const completedAt=timestamp(data.actualCompletedAt),attestedAt=timestamp(data.careRecordedAt);
      const observation=data.careWater==='needs_followup'&&data.careCondition==='needs_followup'?'water_and_condition':
        data.careWater==='needs_followup'?'water':data.careCondition==='needs_followup'?'condition':null;
      const date=typeof data.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.date)?data.date:null;
      if(!date||!qualificationId.success||!completedAt||!attestedAt||!observation||data.careRecordedBy!==data.actualCompletionWorkerId)
        return {status:404,body:missing};
      const [qualification]=await tx.select({data:rows.data,status:rows.status}).from(rows).where(and(
        byType(tenantId,'industry_v1:worker_qualification'),eq(rows.id,qualificationId.data))).limit(1);
      const assigned=qualification?.data.workerId;
      if(typeof assigned!=='string'||!z.string().uuid().safeParse(assigned).success||assigned!==data.careRecordedBy)
        return {status:404,body:missing};
      const today=new Date().toISOString().slice(0,10),effective=qualification.data.effectiveFrom,valid=qualification.data.validThrough;
      const eligible=qualification.status==='qualified'&&typeof effective==='string'&&typeof valid==='string'&&
        effective<=date&&valid>=date&&effective<=today&&valid>=today&&!!await activePetWorker(tx,tenantId,{id:assigned});
      const assignedActor=eligible&&actorId===assigned;
      if(!manager&&!assignedActor)return {status:404,body:missing};
      const receipts=await tx.select({id:rows.id,status:rows.status,kind:rows.itemType,data:rows.data,actor:rows.createdByUserId,deletedAt:rows.deletedAt})
        .from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),inArray(rows.itemType,[opened,acknowledged]),
        sql`${rows.data}->>'visitId'=${input.visitId}`)).limit(3);
      const handoffs=receipts.filter(row=>row.kind===opened),acks=receipts.filter(row=>row.kind===acknowledged);
      const handoff=handoffs[0],ack=acks[0];
      if(receipts.some(row=>row.deletedAt)||handoffs.length>1||acks.length>1||(!handoff&&ack)||handoff&&(handoff.status!=='opened'||
          handoff.data.visitVersion!==visit.version||handoff.data.qualificationId!==qualificationId.data||
          handoff.data.observation!==observation||handoff.actor===assigned||!timestamp(handoff.data.recordedAt))||
          ack&&(ack.status!=='acknowledged'||ack.data.handoffId!==handoff?.id||ack.data.visitVersion!==visit.version||
            ack.actor!==assigned||!timestamp(ack.data.recordedAt)||String(ack.data.recordedAt)<String(handoff?.data.recordedAt)))return {status:409,body:conflict};
      if(followThrough){
        if(!handoff||!ack)return {status:404,body:missing};
        const acknowledgedAt=timestamp(ack.data.recordedAt);
        if(!acknowledgedAt)return {status:409,body:conflict};
        return completedCareFollowThrough(tx,{tenantId,actorId,manager,assigned,eligible,assignedActor,visitId:input.visitId,
          visitVersion:visit.version,date,observation,qualificationId:qualificationId.data,handoffId:handoff.id,ackId:ack.id,acknowledgedAt},input as FollowThroughInput);
      }
      const pack=(id:string|null,reviewedAt:string|null)=>({visitId:input.visitId,visitVersion:visit.version,date,observation,
        state:reviewedAt?'acknowledged':id?'awaiting_worker':'not_opened',handoffId:id,acknowledgedAt:reviewedAt,
        canOpen:!id&&manager&&eligible&&actorId!==assigned,canAcknowledge:!!id&&!reviewedAt&&assignedActor});
      if(!write)return {status:200,body:pack(handoff?.id??null,timestamp(ack?.data.recordedAt))};
      const recordedAt=new Date().toISOString();
      if(input.action==='open'){
        if(!manager||!eligible||actorId===assigned)return {status:404,body:missing};
        if(handoff)return {status:200,body:pack(handoff.id,timestamp(ack?.data.recordedAt))};
        const [saved]=await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:opened,status:'opened',
          title:'Internal completed care handoff',createdByUserId:actorId,data:{visitId:input.visitId,visitVersion:visit.version,
            qualificationId:qualificationId.data,observation,recordedAt}}).returning({id:rows.id});
        return {status:201,body:pack(saved.id,null)};
      }
      if(input.action!=='acknowledge'||!assignedActor||!handoff||handoff.id!==input.handoffId)return {status:404,body:missing};
      if(ack)return {status:200,body:pack(handoff.id,timestamp(ack.data.recordedAt))};
      await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:acknowledged,status:'acknowledged',
        title:'Internal completed care acknowledgment',createdByUserId:actorId,data:{visitId:input.visitId,visitVersion:visit.version,
          handoffId:handoff.id,recordedAt}});
      return {status:201,body:pack(handoff.id,recordedAt)};
  }

  function registerQueue(){
    const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s);
    const interval=z.object({from:day,through:day}).strict();
    const source=z.object({visitId,visitVersion:version,date:day,observation:z.enum(['water','condition','water_and_condition'])}).strict();
    const view=source.extend({state:z.enum(['not_opened','awaiting_worker','acknowledged']),handoffId:z.string().uuid().nullable(),acknowledgedAt:z.string().datetime().nullable(),canOpen:z.boolean(),canAcknowledge:z.boolean()});
    const requestSchema=interval.extend({commandId:z.string().uuid(),selected:z.array(source).min(1).max(12),confirmed:z.literal(true)}).strict();
    const savedSchema=interval.extend({commandId:z.string().uuid(),selectedJson:z.string().max(7500),handoffsJson:z.string().max(7500),recordedAt:z.string().datetime()}).strict();
    const pair=source.extend({handoffId:z.string().uuid()}).strict();
    const receiptType='industry_v1:private_completed_care_queue_batch';
    const changed=()=>new Refusal(409,'The exact completed-care selection changed. Reopen the queue before preparing another batch.');
    const absent=()=>new Refusal(404,'Current completed-care queue authorization unavailable.');
    const opts={preHandler:guards,bodyLimit:12000,onRequest:async(_r:FastifyRequest,reply:import('fastify').FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
    type Actor={tenantId:string;actorId:string;manager:boolean};
    function actor(request:FastifyRequest):Actor{
      const r=request as FastifyRequest&{tenantContext?:TenantContext},i=signed(request),c=r.tenantContext;
      if(!i||!c||c.status!=='active'||c.viaPlatformRole||!['owner','admin','member'].includes(String(c.membershipRole)))throw absent();
      return {...i,manager:managerAllowed(request)};
    }
    async function authority(tx:Tx,a:Actor){
      await lock(tx,a.tenantId);
      if(a.manager){await verifyCurrentManager(tx,a.tenantId,a.actorId);return;}
      await workerAuthority(tx,a.tenantId,a.actorId);
    }
    async function workerAuthority(tx:Tx,t:string,u:string){
      const m=await tx.execute<{id:string}>(sql`select m.id from tenant_users m join users u on u.id=m.user_id where m.tenant_id=${t} and m.user_id=${u} and m.role in ('owner','admin','member') and u.status='active' and u.deleted_at is null and u.platform_role='user' for share of m,u`);
      await tx.execute(sql`select a.id from tenant_user_module_access a join modules mod on mod.id=a.module_id where a.tenant_id=${t} and a.user_id=${u} and mod.slug=${slug} for share of a`);
      const access=await resolveTenantModuleAccess(u,t,slug);
      if(m.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!['user','manager'].includes(access.accessLevel))throw absent();
    }
    function range(p:z.infer<typeof interval>){
      if(p.from>p.through||(Date.parse(p.through)-Date.parse(p.from))/86400000>13)throw new Refusal(400,'Choose a range of 1-14 completed service dates.');
    }
    function fail(reply:import('fastify').FastifyReply,e:unknown){
      return e instanceof Refusal?reply.code(e.status).send({error:e.message}):e instanceof z.ZodError?reply.code(400).send({error:'Choose exact completed dates and confirm selected care concerns.'}):reply.code(503).send({error:'Care queue unavailable. Reopen exact records before another write.'});
    }
    async function inspect(tx:Tx,a:Actor,p:{visitId:string;expectedVersion:number}){
      const result=await execute(tx,a,a.manager,p);
      if(result.status!==200)return null;
      const v=view.safeParse(result.body);if(!v.success)throw changed();return v.data;
    }
    async function receipt(tx:Tx,a:Actor,commandId:string,expected?:z.infer<typeof requestSchema>){
      const results=await tx.select().from(rows).where(and(byType(a.tenantId,receiptType),sql`${rows.data}->>'commandId'=${commandId}`)).limit(2).for('share');
      if(!results.length)return null;
      const [r]=results,d=savedSchema.safeParse(r.data);
      if(results.length!==1||!d.success||r.status!=='recorded'||r.version!==1||r.createdByUserId!==a.actorId)throw changed();
      const selected=z.array(source).min(1).max(12).parse(JSON.parse(d.data.selectedJson)),handoffs=z.array(pair).min(1).max(12).parse(JSON.parse(d.data.handoffsJson));
      if(selected.length!==handoffs.length||new Set(selected.map(x=>x.visitId)).size!==selected.length||
       selected.some((x,i)=>Object.keys(x).some(k=>x[k as keyof typeof x]!==handoffs[i][k as keyof typeof x]))||
       (expected&&(d.data.from!==expected.from||d.data.through!==expected.through||JSON.stringify(selected)!==JSON.stringify(expected.selected))))throw changed();
      for(const x of handoffs){const now=await inspect(tx,a,{visitId:x.visitId,expectedVersion:x.visitVersion});if(!now||now.handoffId!==x.handoffId||now.date!==x.date||now.observation!==x.observation||now.state==='not_opened')throw changed();}
      return {commandId:d.data.commandId,from:d.data.from,through:d.data.through,recordedAt:d.data.recordedAt,receiptId:r.id,handoffs};
    }
    app.get(path+'/queue',opts,async(req,reply)=>{try{const a=actor(req),p=interval.parse(req.query);range(p);
      return await db.transaction(async tx=>{await authority(tx,a);
        const visits=await tx.select({id:rows.id,version:rows.version}).from(rows).where(and(byType(a.tenantId,'industry_v1:service_booking'),eq(rows.status,'completed'),
         sql`${rows.data}->>'date' between ${p.from} and ${p.through} and (${rows.data}->>'careWater'='needs_followup' or ${rows.data}->>'careCondition'='needs_followup')`,
         !a.manager?sql`${rows.data}->>'careRecordedBy'=${a.actorId}`:undefined)).orderBy(sql`${rows.data}->>'date'`,rows.id).limit(101);
        if(visits.length>100)throw new Refusal(409,'More than 100 recorded concerns in this range; choose fewer days.');
        const entries=[];let excluded=0;
        for(const v of visits){const result=await inspect(tx,a,{visitId:v.id,expectedVersion:v.version});if(result)entries.push(result);else excluded++;}
        return {tenantId:a.tenantId,...p,entries,excluded};
      });
    }catch(e){return fail(reply,e);}});
    app.get(path+'/queue/receipt',opts,async(req,reply)=>{try{const a=actor(req),p=z.object({commandId:z.string().uuid()}).strict().parse(req.query);if(!a.manager)throw absent();
      return await db.transaction(async tx=>{await authority(tx,a);return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId)};});
    }catch(e){return fail(reply,e);}});
    app.post(path+'/queue/open',opts,async(req,reply)=>{try{const a=actor(req),p=requestSchema.parse(req.body);if(!a.manager)throw absent();range(p);
      if(new Set(p.selected.map(x=>x.visitId)).size!==p.selected.length||p.selected.some(x=>x.date<p.from||x.date>p.through))throw changed();
      return await db.transaction(async tx=>{await authority(tx,a);
        const old=await receipt(tx,a,p.commandId,p);if(old)return {tenantId:a.tenantId,receipt:old};
        // Confirm every exact visit and current worker access before any opening.
        for(const x of p.selected){
          const [visit]=await tx.select({data:rows.data}).from(rows).where(and(byType(a.tenantId,'industry_v1:service_booking'),eq(rows.id,x.visitId),eq(rows.version,x.visitVersion))).limit(1).for('share');
          if(!visit||typeof visit.data.careRecordedBy!=='string')throw changed();
          await workerAuthority(tx,a.tenantId,visit.data.careRecordedBy);
          const now=await inspect(tx,a,{visitId:x.visitId,expectedVersion:x.visitVersion});
          if(!now||!now.canOpen||now.state!=='not_opened'||now.date!==x.date||now.observation!==x.observation)throw changed();
        }
        const handoffs=[];
        for(const x of p.selected){const result=await execute(tx,a,true,{action:'open',visitId:x.visitId,expectedVersion:x.visitVersion});
          const v=view.safeParse(result.body);if(result.status!==201||!v.success||v.data.state!=='awaiting_worker'||!v.data.handoffId||v.data.date!==x.date||v.data.observation!==x.observation)throw changed();
          handoffs.push({...x,handoffId:v.data.handoffId});
        }
        const data=savedSchema.parse({commandId:p.commandId,from:p.from,through:p.through,selectedJson:JSON.stringify(p.selected),handoffsJson:JSON.stringify(handoffs),recordedAt:new Date().toISOString()});
        const [r]=await tx.insert(rows).values({tenantId:a.tenantId,moduleSlug:slug,itemType:receiptType,status:'recorded',title:'Private care queue batch',createdByUserId:a.actorId,data}).returning();
        await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.actorId,action:'pet_completed_care_queue_opened',entityType:receiptType,entityId:r.id,metadata:{moduleSlug:slug,count:handoffs.length}});
        return {tenantId:a.tenantId,receipt:await receipt(tx,a,p.commandId,p)};
      });
    }catch(e){return fail(reply,e);}});
  }
  registerQueue();
  app.get(path+'/follow-through',{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const p=followThroughQuery.safeParse(request.query);
    if(!p.success)return reply.code(400).send({error:'Select the exact acknowledged care handoff.'});
    try{const r=await run(request,p.data,true);return reply.code(r.status).send(r.body);}
    catch(e){if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});request.log.error('Pet care follow-through read unavailable');return reply.code(503).send(conflict);}
  });
  app.post(path+'/follow-through',{preHandler:guards,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const p=followThroughCommand.safeParse(request.body);
    if(!p.success)return reply.code(400).send({error:'Confirm the exact internal action and applicable checklist outcomes.'});
    try{const r=await run(request,p.data,true);return reply.code(r.status).send(r.body);}
    catch(e){if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});request.log.error('Pet care follow-through command unavailable');return reply.code(503).send(conflict);}
  });
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const parsed=query.safeParse(request.query);
    if(!parsed.success)return reply.code(400).send({error:'Select an exact completed visit.'});
    try{const result=await run(request,parsed.data);return reply.code(result.status).send(result.body);}
    catch{request.log.error('Pet completed care handoff read unavailable');return reply.code(503).send(conflict);}
  });
  app.post(path,{preHandler:guards,bodyLimit:1024},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const parsed=command.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Select an exact completed visit and handoff action.'});
    try{const result=await run(request,parsed.data);return reply.code(result.status).send(result.body);}
    catch{request.log.error('Pet completed care handoff command unavailable');return reply.code(503).send(conflict);}
  });
}
