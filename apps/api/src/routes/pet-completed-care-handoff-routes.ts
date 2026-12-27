import {completedCareFollowThrough,followThroughCommand,followThroughQuery,type FollowThroughInput} from './pet-care-followthrough-routes.js';
import {Refusal} from './pet-owner-report-routes.js';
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
    const {tenantId,actorId}=identity,manager=managerAllowed(request),write='action' in input;
    return db.transaction(async tx=>{
      // Serialize against ordinary Pet writes, including qualification and source changes.
      await lock(tx,tenantId);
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
    });
  }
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
