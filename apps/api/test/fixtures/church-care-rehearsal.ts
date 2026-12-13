import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireTenantMember } from '../../src/lib/tenant-auth.js';

// Dormant CH-16 rehearsal contract. There is intentionally no production adapter,
// generic records bridge, navigation, or registration in the application.
const slug='church-ops';
const base='/v1/modules/'+slug+'/industry-operations/care-rehearsal';
const dispositions=['staff-reviewed','internal-handoff-completed','closed-no-action'] as const;
type Disposition=typeof dispositions[number];
type Actor={tenantId:string;userId:string};
type Consent='granted'|'declined'|'withdrawn';
type Header={
  id:string;tenantId:string;coordinatorId:string;stewardId:string|null;version:number;
  consent:Consent;expiresAt:number|null;
};
type Receipt={code:Disposition;recordedAt:string;version:number};
type Store={
  // The entire callback must run under one transaction with exclusive tenant/case
  // serialization: consent/header is checked before every detail read/write.
  atomic<T>(tenantId:string,work:(tx:CareTransaction)=>Promise<T>):Promise<T>;
};
type CareTransaction={
  careOptInRole(userId:string):Promise<'coordinator'|'steward'|null>;
  header(id:string):Promise<Header|undefined>;
  insert(header:Header):Promise<void>;
  withdraw(header:Header,nextVersion:number):Promise<void>;
  receipt(id:string):Promise<Receipt|undefined>;
  recordReceipt(header:Header,receipt:Receipt):Promise<void>;
};
const uuid=z.string().uuid();
const routeKey=z.object({id:uuid});
const version=z.number().int().positive().max(2_147_483_646);
const intake=z.discriminatedUnion('consent',[
  z.object({consent:z.literal('declined')}).strict(),
  z.object({consent:z.literal('granted'),stewardId:uuid,expiresAt:z.string().datetime()}).strict(),
]);
const mutation=z.discriminatedUnion('action',[
  z.object({action:z.literal('withdraw'),expectedVersion:version}).strict(),
  z.object({action:z.literal('record-internal-disposition'),expectedVersion:version,code:z.enum(dispositions)}).strict(),
]);
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No private intake rehearsal is available to this account.');
const stale=()=>new Refusal(409,'The intake rehearsal changed; refresh before recording a new decision.');
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required rehearsal fields.'});
  throw e;
}
function actor(request:unknown):Actor{
  const {tenantContext,user,authSession}=request as {
    tenantContext:{tenantId:string;membershipRole:string|null};user:{id:string};authSession?:{sessionType:string};
  };
  if(authSession?.sessionType!=='platform'||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
  return {tenantId:tenantContext.tenantId,userId:user.id};
}
function active(header:Header,now:number){
  return header.consent==='granted'&&header.expiresAt!==null&&Number.isFinite(header.expiresAt)&&now<header.expiresAt;
}
function exact(header:Header|undefined,subject:Actor,id:string){
  if(!header||header.id!==id||header.tenantId!==subject.tenantId)throw missing();
  return header;
}
const own=(header:Header,actorId:string,role:'coordinator'|'steward'|null)=>
  (role==='coordinator'&&actorId===header.coordinatorId)||(role==='steward'&&actorId===header.stewardId);

/** Private synthetic harness entry point, never call from the product registry. */
export async function registerDormantChurchCareRehearsal(app:FastifyInstance,options?:{
  syntheticOnly:true;allowTenants:ReadonlySet<string>;store:Store;now?:()=>number;
}){
  if(!options?.syntheticOnly||!options.allowTenants.size||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1')return;
  const {store}=options,now=options.now??Date.now;
  const allowed=new Set(options.allowTenants);
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember],bodyLimit:2048};
  function subject(request:unknown){
    const who=actor(request);
    if(!allowed.has(who.tenantId))throw missing();
    return who;
  }
  app.post(base,opts,async(request,reply)=>{
    try{
      const who=subject(request);
      return await store.atomic(who.tenantId,async tx=>{
        if(await tx.careOptInRole(who.userId)!=='coordinator')throw missing();
        const input=intake.parse(request.body),at=now();
        const expiresAt=input.consent==='granted'?Date.parse(input.expiresAt):null;
        if(input.consent==='granted'){
          // Explicit authorizing window only, not a record-retention promise.
          if(expiresAt===null||!Number.isFinite(expiresAt)||expiresAt<=at||expiresAt-at>72*3_600_000)
            throw new Refusal(409,'Choose an explicit upcoming rehearsal authorization deadline within 72 hours.');
          if(input.stewardId===who.userId||await tx.careOptInRole(input.stewardId)!=='steward')throw missing();
        }
        const id=randomUUID();
        await tx.insert({id,tenantId:who.tenantId,coordinatorId:who.userId,
          stewardId:input.consent==='granted'?input.stewardId:null,version:1,consent:input.consent,expiresAt});
        return reply.code(201).send({id,version:1,consent:input.consent});
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/:id',opts,async(request,reply)=>{
    try{
      const who=subject(request);
      return await store.atomic(who.tenantId,async tx=>{
        const role=await tx.careOptInRole(who.userId);
        if(!role)throw missing();
        const {id}=routeKey.parse(request.params);
        const h=exact(await tx.header(id),who,id);
        if(!own(h,who.userId,role)||!active(h,now()))throw missing();
        const record=await tx.receipt(id);
        return {id,version:h.version,consent:'granted',expiresAt:new Date(h.expiresAt!).toISOString(),
          disposition:record?{code:record.code,version:record.version,recordedAt:record.recordedAt}:null};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/:id/decision',opts,async(request,reply)=>{
    try{
      const who=subject(request);
      return await store.atomic(who.tenantId,async tx=>{
        const role=await tx.careOptInRole(who.userId);
        if(!role)throw missing();
        const {id}=routeKey.parse(request.params);
        const h=exact(await tx.header(id),who,id);
        if(!own(h,who.userId,role))throw missing();
        const intent=mutation.parse(request.body),at=now();
        if(intent.action==='withdraw'){
          if(role!=='coordinator'||h.consent!=='granted')throw missing();
          if(h.version!==intent.expectedVersion)throw stale();
          await tx.withdraw(h,h.version+1);
          return {id,version:h.version+1,consent:'withdrawn'};
        }
        if(role!=='steward'||!active(h,at))throw missing();
        if(h.version!==intent.expectedVersion)throw stale();
        if(await tx.receipt(id))throw new Refusal(409,'A disposition was already recorded. The prior receipt was not overwritten.');
        const receipt={code:intent.code,recordedAt:new Date(at).toISOString(),version:h.version+1};
        await tx.recordReceipt(h,receipt);
        return {id,consent:'granted',disposition:receipt};
      });
    }catch(e){return fail(reply,e);}
  });
}
