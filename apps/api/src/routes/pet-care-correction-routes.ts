import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items} from '../schema.js';
import {activePetWorker} from '../lib/industry/pet-workers.js';
import {petOwnerCareAddendum} from '../lib/industry/pet-care-owner-addendum.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager',proposalType='industry_v1:private_care_correction',decisionType='industry_v1:private_care_correction_decision';
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,kind),isNull(items.deletedAt));
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646);
const fields=['water','activity','condition'] as const;
type Field=typeof fields[number];
const options:Record<Field,readonly string[]>={
  water:['offered','not_needed','needs_followup'],
  activity:['completed','adapted','not_applicable'],
  condition:['settled','needs_followup','not_observed'],
};
const query=z.object({visitId:id,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version),ownerAddendumProposal:id.optional()}).strict();
const exact={visitId:id,expectedVersion:version};
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('propose'),...exact,field:z.enum(fields),value:z.string().max(22),verified:z.literal(true)}).strict(),
  z.object({action:z.literal('decide'),...exact,proposalId:id,outcome:z.enum(['approved','declined'])}).strict(),
]);
const storedKeys:Record<Field,string>={water:'careWater',activity:'careActivity',condition:'careCondition'};
const notFound={error:'The exact completed care correction was not found.'};
const changed={error:'The care evidence changed or is inconsistent. Refresh before continuing.'};
const finiteChoice=(field:Field,value:unknown):value is string=>typeof value==='string'&&options[field].includes(value);
const observed=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(Date.parse(value)).toISOString()===value;
function signed(request:FastifyRequest){
  const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string};
    authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
  if(!r.tenantContext?.membershipRole||!r.user?.id||!r.authTokenFingerprint||
    (r.authSession?.sessionType!=='platform'&&(r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))return null;
  return {tenantId:r.tenantContext.tenantId,actorId:r.user.id};
}
export function registerPetCareCorrection(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  async function run(request:FastifyRequest,input:z.infer<typeof query>|z.infer<typeof command>){
    const scopeKey=signed(request);
    if(!scopeKey)return {status:404,body:notFound};
    const {tenantId,actorId}=scopeKey,manager=canManage(request);
    return db.transaction(async tx=>{
      await lock(tx,tenantId);
      const [visit]=await tx.select().from(items).where(and(scope(tenantId,'industry_v1:service_booking'),
        eq(items.id,input.visitId),eq(items.version,input.expectedVersion),eq(items.status,'completed'))).limit(1);
      if(!visit)return {status:404,body:notFound};
      const data=visit.data,qualificationId=id.safeParse(data.workerQualificationId);
      const completer=id.safeParse(data.careRecordedBy);
      if(!qualificationId.success||!completer.success||data.actualCompletionWorkerId!==completer.data||
        !observed(data.actualCompletedAt)||!observed(data.careRecordedAt)||typeof data.date!=='string')
        return {status:404,body:notFound};
      const original={water:data.careWater,activity:data.careActivity,condition:data.careCondition};
      if(fields.some(key=>!finiteChoice(key,original[key])))return {status:404,body:notFound};
      const [pass]=await tx.select().from(items).where(and(scope(tenantId,'industry_v1:worker_qualification'),
        eq(items.id,qualificationId.data),sql`${items.data}->>'workerId'=${completer.data}`)).limit(1);
      if(!pass)return {status:404,body:notFound};
      const eligible=pass.status==='qualified'&&typeof pass.data.effectiveFrom==='string'&&typeof pass.data.validThrough==='string'&&
        pass.data.effectiveFrom<=data.date&&pass.data.validThrough>=data.date&&!!await activePetWorker(tx,tenantId,{id:completer.data});
      const worker=eligible&&actorId===completer.data;
      if(!worker&&!manager)return {status:404,body:notFound};
      const receipts=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
        inArray(items.itemType,[proposalType,decisionType]),sql`${items.data}->>'visitId'=${visit.id}`)).limit(3);
      const proposals=receipts.filter(row=>row.itemType===proposalType),decisions=receipts.filter(row=>row.itemType===decisionType);
      const proposal=proposals[0],decision=decisions[0],field=z.enum(fields).safeParse(proposal?.data.field);
      if(proposals.length>1||decisions.length>1||receipts.some(row=>row.deletedAt||row.version!==1||row.data.visitVersion!==visit.version)||
        proposal&&(proposal.status!=='recorded'||proposal.createdByUserId!==completer.data||!field.success||
          proposal.data.original!==original[field.data]||!finiteChoice(field.data,proposal.data.corrected)||
          proposal.data.original===proposal.data.corrected||!observed(proposal.data.recordedAt))||
        decision&&(!proposal||decision.data.proposalId!==proposal.id||decision.createdByUserId===completer.data||
          !['approved','declined'].includes(decision.status)||!observed(decision.data.recordedAt)||
          String(decision.data.recordedAt)<String(proposal.data.recordedAt)))return {status:409,body:changed};
      const canDownload=(d:typeof decision|undefined)=>manager&&data.shareCareChecklist===true&&d?.status==='approved';
      if('ownerAddendumProposal' in input&&input.ownerAddendumProposal){
        if(!canDownload(decision)||!field.success||!proposal||proposal.id!==input.ownerAddendumProposal)
          return {status:404,body:notFound};
        const content=petOwnerCareAddendum(data.date,field.data,proposal.data.original,proposal.data.corrected);
        if(!content)return {status:409,body:changed};
        return {status:200,body:{visitId:visit.id,visitVersion:visit.version,proposalId:proposal.id,content}};
      }
      const view=(p:typeof proposal|undefined,d?:typeof decision)=>({visitVersion:visit.version,original,
        state:d?.status??(p?'pending':'none'),canPropose:worker&&!p,canApprove:manager&&actorId!==completer.data&&eligible&&!!p&&!d,
        canDecline:manager&&actorId!==completer.data&&!!p&&!d,canDownloadOwnerAddendum:canDownload(d),
        proposal:p?{id:p.id,field:p.data.field,original:p.data.original,corrected:p.data.corrected}:null});
      if(!('action' in input))return {status:200,body:view(proposal,decision)};
      const recordedAt=new Date().toISOString();
      if(input.action==='propose'){
        if(!worker)return {status:404,body:notFound};
        if(!finiteChoice(input.field,input.value)||input.value===original[input.field])
          return {status:400,body:{error:'Choose a different allowed observation for this exact field.'}};
        if(proposal){
          if(proposal.data.field===input.field&&proposal.data.corrected===input.value)return {status:200,body:view(proposal,decision)};
          return {status:409,body:changed};
        }
        const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:proposalType,status:'recorded',
          title:'Internal completed care correction',createdByUserId:actorId,data:{visitId:visit.id,visitVersion:visit.version,
            field:input.field,original:original[input.field],corrected:input.value,recordedAt}}).returning();
        return {status:201,body:view(saved)};
      }
      if(!manager||actorId===completer.data||!proposal||proposal.id!==input.proposalId)return {status:404,body:notFound};
      if(decision){
        if(decision.status===input.outcome)return {status:200,body:view(proposal,decision)};
        return {status:409,body:changed};
      }
      if(input.outcome==='approved'&&!eligible)return {status:409,body:{error:'The original completing worker is no longer verified. Do not approve this correction.'}};
      const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:decisionType,status:input.outcome,
        title:'Internal care correction decision',createdByUserId:actorId,data:{visitId:visit.id,visitVersion:visit.version,
          proposalId:proposal.id,recordedAt}}).returning();
      return {status:201,body:view(proposal,saved)};
    });
  }
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const input=query.safeParse(request.query);
    if(!input.success)return reply.code(400).send(notFound);
    try{const response=await run(request,input.data);return reply.code(response.status).send(response.body);}
    catch{request.log.error('Pet care correction unavailable');return reply.code(503).send(changed);}
  });
  app.post(path,{preHandler:guards,bodyLimit:1024},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const input=command.safeParse(request.body);
    if(!input.success)return reply.code(400).send(notFound);
    try{const response=await run(request,input.data);return reply.code(response.status).send(response.body);}
    catch{request.log.error('Pet care correction may not have been recorded');return reply.code(503).send(changed);}
  });
}
