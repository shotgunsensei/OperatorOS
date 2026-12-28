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
const dayCommand=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),selection:z.array(z.object({visitId:id,expectedVersion:version}).strict()).min(2).max(12),reviewed:z.boolean()}).strict().refine(d=>new Set(d.selection.map(s=>s.visitId)).size===d.selection.length&&Number.isFinite(Date.parse(d.date+'T00:00:00Z'))&&new Date(d.date+'T00:00:00Z').toISOString().slice(0,10)===d.date);
const unavailable={error:'Current booked handoff not found.'};
const changed={error:'Current handoff evidence could not be verified.'};
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,kind),isNull(rows.deletedAt));
const observed=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

export function registerPetBookedHandoff(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  async function runInTransaction(tx:Tx,request:FastifyRequest,input:{visitId:string;expectedVersion:number;reviewed?:boolean},exactDate?:string){
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string};
      authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
    if(!r.tenantContext?.membershipRole||!r.user?.id||!r.authTokenFingerprint||
      (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))
      return {status:404,body:unavailable};
    const {tenantId}=r.tenantContext,actorId=r.user.id,manager=exactDate===undefined&&canManage(request),write=input.reviewed===true;
      const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:service_booking'),eq(rows.id,input.visitId))).limit(1);
      if(!visit)return {status:404,body:unavailable};
      const handoff=petBookedHandoff(visit.data.instruction,visit.status,visit.version,input.expectedVersion);
      const qualificationId=id.safeParse(visit.data.workerQualificationId),date=visit.data.date;
      if(!handoff||!qualificationId.success||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||(exactDate!==undefined&&date!==exactDate))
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
  }
  async function run(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof command>){
    const tenant=(request as FastifyRequest&{tenantContext?:{tenantId:string}}).tenantContext?.tenantId;
    if(!tenant)return {status:404,body:unavailable};
    return db.transaction(async tx=>{await lock(tx,tenant);return runInTransaction(tx,request,input);});
  }
  // All exact daily handoffs use the same existing per-visit authorization and receipt under one lock.
  app.post(path+'/day',{preHandler:guards,bodyLimit:4096},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const parsed=dayCommand.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send(unavailable);
    const tenant=(request as FastifyRequest&{tenantContext?:{tenantId:string}}).tenantContext?.tenantId;
    if(!tenant)return reply.code(404).send(unavailable);
    const input=parsed.data;
    class Refusal extends Error{constructor(readonly status:number){super('Exact daily handoff refused');}}
    try{const result=await db.transaction(async tx=>{
      await lock(tx,tenant);const entries=[];let created=false;
      for(const line of input.selection){const r=await runInTransaction(tx,request,{...line,reviewed:input.reviewed},input.date);
        if(r.status!==200&&r.status!==201)throw new Refusal(r.status);entries.push(r.body);created||=r.status===201;}
      return {status:created?201:200,body:{date:input.date,entries}};
    });return reply.code(result.status).send(result.body);}
    catch(e){if(e instanceof Refusal)return reply.code(e.status).send(changed);request.log.error('Booked Pet daily handoff unavailable');return reply.code(503).send(changed);}
  });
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
