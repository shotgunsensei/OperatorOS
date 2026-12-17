import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as rows} from '../schema.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {petBookedHandoff,petBookedHandoffActor} from '../lib/industry/pet-booked-handoff.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager',receiptKind='industry_v1:private_booked_handoff_ack';
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const query=z.object({visitId:id,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version)}).strict();
const command=z.object({visitId:id,expectedVersion:version,reviewed:z.literal(true)}).strict();
const unavailable={error:'Current booked handoff not found.'};
const changed={error:'Current handoff evidence could not be verified.'};
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,kind),isNull(rows.deletedAt));
const observed=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

export function registerPetBookedHandoff(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  async function run(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof command>){
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string};
      authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    if(!r.tenantContext?.membershipRole||!r.user?.id||!r.authTokenFingerprint||
      (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))
      return {status:404,body:unavailable};
    const {tenantId}=r.tenantContext,actorId=r.user.id,manager=canManage(request),write='reviewed' in input;
    return db.transaction(async tx=>{
      await lock(tx,tenantId);
      const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:service_booking'),eq(rows.id,input.visitId))).limit(1);
      if(!visit)return {status:404,body:unavailable};
      const handoff=petBookedHandoff(visit.data.instruction,visit.status,visit.version,input.expectedVersion);
      const qualificationId=id.safeParse(visit.data.workerQualificationId),date=visit.data.date;
      if(!handoff||!qualificationId.success||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))
        return {status:404,body:unavailable};
      const [qualification]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:worker_qualification'),
        eq(rows.id,qualificationId.data))).limit(1);
      const worker=id.safeParse(qualification?.data.workerId);
      if(!qualification||!worker.success)return {status:404,body:unavailable};
      const today=new Date().toISOString().slice(0,10),from=qualification.data.effectiveFrom,through=qualification.data.validThrough;
      const qualified=qualification.status==='qualified'&&typeof from==='string'&&typeof through==='string'&&
        from<=date&&through>=date&&from<=today&&through>=today&&!!await activePetWorker(tx,tenantId,{id:worker.data});
      if(!petBookedHandoffActor(actorId,worker.data,qualified,manager,write))return {status:404,body:unavailable};
      const digest=createHash('sha256').update(handoff).digest('hex');
      const receipts=await tx.select().from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),eq(rows.itemType,receiptKind),
        sql`${rows.data}->>'visitId'=${visit.id} and ${rows.data}->>'visitVersion'=${String(visit.version)}`)).limit(2);
      const receipt=receipts[0];
      if(receipts.length>1||receipt&&(receipt.deletedAt||receipt.version!==1||receipt.status!=='acknowledged'||
        receipt.createdByUserId!==worker.data||receipt.data.qualificationId!==qualification.id||receipt.data.handoffDigest!==digest||
        !observed(receipt.data.acknowledgedAt)))return {status:409,body:changed};
      const view=(at:string|null)=>({visitId:visit.id,version:visit.version,state:at?'acknowledged':'not_acknowledged',
        acknowledgedAt:at,canAcknowledge:!at&&qualified&&actorId===worker.data});
      if(receipt)return {status:200,body:view(String(receipt.data.acknowledgedAt))};
      if(!write)return {status:200,body:view(null)};
      const acknowledgedAt=new Date().toISOString();
      await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:receiptKind,status:'acknowledged',
        title:'Internal appointment handoff reviewed',createdByUserId:actorId,data:{visitId:visit.id,visitVersion:visit.version,
          qualificationId:qualification.id,handoffDigest:digest,acknowledgedAt}});
      return {status:201,body:view(acknowledgedAt)};
    });
  }
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const parsed=query.safeParse(request.query);
    if(!parsed.success)return reply.code(400).send(unavailable);
    try{const response=await run(request,parsed.data);return reply.code(response.status).send(response.body);}
    catch{request.log.error('Booked Pet handoff check unavailable');return reply.code(503).send(changed);}
  });
  app.post(path,{preHandler:guards,bodyLimit:512},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const parsed=command.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send(unavailable);
    try{const response=await run(request,parsed.data);return reply.code(response.status).send(response.body);}
    catch{request.log.error('Booked Pet handoff acknowledgement unavailable');return reply.code(503).send(changed);}
  });
}
