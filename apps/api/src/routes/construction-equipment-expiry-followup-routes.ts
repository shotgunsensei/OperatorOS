import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from '../lib/industry/construction-equipment-register-integrity.js';
import {ConstructionCloseoutError,isCurrentCloseoutInTransaction} from '../lib/industry/construction-closeout-store.js';

const slug='permit-warranty',type='construction_equipment_expiry_followup_v1';
const path='/v1/modules/permit-warranty/projects/:projectId/equipment-warranty-register/:editionId/expiry-followup';
const id=z.string().uuid().transform(value=>value.toLowerCase()),sha=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
});
const params=z.object({projectId:id,editionId:id}).strict(),empty=z.object({}).strict();
const binding=z.object({expectedEditionSha256:sha,expectedEndsOn:day,expectedSourceSha256:sha});
const base=binding.extend({requestId:id});
const command=z.discriminatedUnion('action',[
  base.extend({action:z.literal('plan'),reviewOn:day}).strict(),
  base.extend({action:z.literal('reviewed'),planId:id}).strict(),
]);
type Scope={tenantId:string;projectId:string;editionId:string;actorId:string};
type Row=typeof items.$inferSelect;
type Input=z.infer<typeof command>;
class Refusal extends Error{constructor(readonly status:403|409,message:string){super(message);}}
const conflict=(message:string)=>new Refusal(409,message);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quiet=(status:number,message:string)=>({status,body:{code:'PERMIT_WARRANTY_EXPIRY_FOLLOWUP_REJECTED',error:message}});
const unseen=()=>quiet(404,'Current equipment edition not found.');
const publicReceipt=(row:Row)=>({id:row.id,action:row.status,recordedAt:row.createdAt.toISOString(),
  ...(row.status==='plan'?{reviewOn:row.data.reviewOn}:{planId:row.data.planId})});

function verifyRows(rows:Row[],bindings:z.infer<typeof binding>,scope:Scope){
  if(rows.length>2)throw conflict('The stored follow-up could not be verified.');
  const records=rows.map(row=>{
    const parsed=command.safeParse({...bindings,requestId:row.data.requestId,action:row.status,
      ...(row.status==='plan'?{reviewOn:row.data.reviewOn}:{planId:row.data.planId})});
    if(!parsed.success||!row.createdByUserId||row.data.editionSha256!==bindings.expectedEditionSha256||
      row.data.endsOn!==bindings.expectedEndsOn||row.data.sourceSha256!==bindings.expectedSourceSha256||
      row.data.inputDigest!==digest([scope.tenantId,scope.projectId,scope.editionId,row.createdByUserId,parsed.data]))
      throw conflict('The stored follow-up could not be verified.');
    return row;
  });
  const plans=records.filter(row=>row.status==='plan'),checks=records.filter(row=>row.status==='reviewed');
  if(plans.length>1||checks.length>1||checks[0]&&(!plans[0]||checks[0].data.planId!==plans[0].id||
    checks[0].createdByUserId!==plans[0].createdByUserId||checks[0].data.requestId===plans[0].data.requestId))
    throw conflict('The stored follow-up history could not be verified.');
  return {plan:plans[0],checked:checks[0]};
}

async function followup(s:Scope,body?:Input){
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
    const local=and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
    const [job]=await tx.select({id:items.id}).from(items).where(and(local,eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
    if(!job)return unseen();
    const editionScope=and(local,eq(items.itemType,constructionEquipmentWarrantyEditionType),sql`${items.data}->>'projectId'=${s.projectId}`);
    const [edition]=await tx.select().from(items).where(and(editionScope,eq(items.id,s.editionId))).limit(1);
    if(!edition||!verifiesConstructionEquipmentEdition(edition.data,edition.createdByUserId))return unseen();
    const bindings=binding.parse({expectedEditionSha256:edition.data.editionSha256,expectedEndsOn:edition.data.endsOn,
      expectedSourceSha256:edition.data.sourceSha256});
    const rows=await tx.select().from(items).where(and(local,eq(items.itemType,type),
      sql`${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'editionId'=${s.editionId}`)).limit(3);
    const {plan,checked}=verifyRows(rows,bindings,s);
    if(body){
      if(body.expectedEditionSha256!==bindings.expectedEditionSha256||body.expectedEndsOn!==bindings.expectedEndsOn||
        body.expectedSourceSha256!==bindings.expectedSourceSha256)
        throw conflict('Reload the exact current stated dates and turnover evidence.');
      const prior=rows.find(row=>row.data.requestId===body.requestId);
      if(prior){
        if(prior.createdByUserId!==s.actorId||
          prior.data.inputDigest!==digest([s.tenantId,s.projectId,s.editionId,s.actorId,body]))
          throw conflict('This request already recorded different expiry follow-up evidence.');
        return {status:200,body:{receipt:publicReceipt(prior),replayed:true}};
      }
    }
    const sameTag=await tx.select().from(items).where(and(editionScope,
      sql`${items.data}->>'assetTag'=${String(edition.data.assetTag)}`)).limit(21);
    if(sameTag.length>20||sameTag.some(row=>!verifiesConstructionEquipmentEdition(row.data,row.createdByUserId)))
      throw conflict('The current equipment edition could not be verified.');
    const heads=sameTag.filter(row=>!sameTag.some(other=>other.data.previousId===row.id));
    const now=new Date(),today=now.toISOString().slice(0,10);
    const current=heads.length===1&&heads[0].id===edition.id&&await isCurrentCloseoutInTransaction(tx,s,
      String(edition.data.sourceId),bindings.expectedSourceSha256);
    if(!current){
      if(body)throw conflict('The asset edition or its verified turnover source was superseded. Reopen the current equipment record.');
      return {status:200,body:{state:'historical'}};
    }
    const remaining=(Date.parse(bindings.expectedEndsOn+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400_000;
    const canPlan=remaining>=0&&remaining<=30&&!plan;
    const canComplete=!!plan&&!checked&&plan.createdByUserId===s.actorId;
    if(!body)return {status:200,body:{state:checked?'reviewed':plan?'planned':'unplanned',canPlan,canComplete,editionId:s.editionId,
      endsOn:bindings.expectedEndsOn,today,editionSha256:bindings.expectedEditionSha256,sourceSha256:bindings.expectedSourceSha256,
      plan:plan?publicReceipt(plan):null,review:checked?publicReceipt(checked):null,
      checkedAfterEnd:!!checked&&checked.createdAt.toISOString().slice(0,10)>bindings.expectedEndsOn}};
    if(body.action==='plan'){
      if(!canPlan||body.reviewOn<today||body.reviewOn>bindings.expectedEndsOn)
        throw conflict('Choose a follow-up date from today through the recorded end date for an eligible current edition.');
    }else{
      if(!plan||plan.id!==body.planId||checked)throw conflict('Reload the exact open review plan before checking the written dates.');
      if(!canComplete)throw new Refusal(403,'The manager who took responsibility must record this check.');
    }
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,itemType:type,moduleSlug:slug,createdByUserId:s.actorId,
      title:body.action==='plan'?'Plan to check stated warranty dates':'Stated warranty dates checked',status:body.action,
      data:{projectId:s.projectId,editionId:s.editionId,editionSha256:bindings.expectedEditionSha256,endsOn:bindings.expectedEndsOn,
        sourceSha256:bindings.expectedSourceSha256,requestId:body.requestId,
        inputDigest:digest([s.tenantId,s.projectId,s.editionId,s.actorId,body]),
        ...(body.action==='plan'?{reviewOn:body.reviewOn}:{planId:body.planId})},createdAt:now,updatedAt:now}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:saved.id,
      action:body.action==='plan'?'permit_equipment_expiry_followup_planned':'permit_equipment_expiry_followup_checked',
      metadata:{projectId:s.projectId,editionId:s.editionId}});
    return {status:201,body:{receipt:publicReceipt(saved),replayed:false}};
  });
}

export function registerConstructionEquipmentExpiryFollowupRoutes(app:FastifyInstance,manager:(request:unknown)=>boolean,
    read:preHandlerHookHandler[],write:preHandlerHookHandler[]){
  const handle=async(r:FastifyRequest)=>{
    const post=r.method==='POST',p=params.safeParse(r.params),input=post?command.safeParse(r.body):undefined;
    if(!manager(r))return post?quiet(403,'A Permit manager must review equipment warranty dates.'):unseen();
    if(!p.success||!empty.safeParse(r.query).success||input?.success===false)return quiet(400,'Check the exact edition, recorded dates and follow-up.');
    const signed=r as FastifyRequest&{tenantContext:{tenantId:string};user:{id:string}};
    try{return await followup({...p.data,tenantId:signed.tenantContext.tenantId,actorId:signed.user.id},input?.data);}
    catch(e){if(e instanceof Refusal)return quiet(e.status,e.message);
      if(e instanceof ConstructionCloseoutError)return e.code==='PROJECT_NOT_FOUND'?unseen():quiet(409,e.message);
      throw e;}
  };
  app.get(path,{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');
    const result=await handle(r);return reply.code(result.status).send(result.body);});
  app.post(path,{preHandler:write,bodyLimit:2048},async(r,reply)=>{reply.header('Cache-Control','private, no-store');
    const result=await handle(r);return reply.code(result.status).send(result.body);});
}
