import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {constructionEquipmentWarrantyEditionType,verifiesConstructionEquipmentEdition} from '../lib/industry/construction-equipment-register-integrity.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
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
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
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

const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
async function followup(s:Scope,body?:Input){
  return db.transaction(async tx=>{await lock(tx,s.tenantId);return followupInTransaction(tx,s,body);});
}
async function followupInTransaction(tx:Tx,s:Scope,body?:Input){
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
}

const workbenchPath='/v1/modules/permit-warranty/equipment-warranty-expiry-workbench';
const cursorQuery=z.union([empty,z.object({afterDue:day,afterId:id}).strict()]);
type Cursor={afterDue:string;afterId:string};
type Candidate={editionId:string;projectId:string;jobTitle:string;assetTag:string;equipment:string;due:string};
type WorkRow=Candidate&{state:'planned'|'unplanned';endsOn:string;editionSha256:string;sourceSha256:string};
const workbenchValue=z.object({state:z.enum(['unplanned','planned']),editionSha256:sha,sourceSha256:sha,endsOn:day,
  canPlan:z.boolean(),canComplete:z.boolean(),plan:z.object({reviewOn:day}).nullable()});
/** Read only actionable current editions using the same exact current check as the per-asset action. */
async function expiryWorkbench(tenantId:string,actorId:string,cursor?:Cursor){
  return db.transaction(async tx=>{
    await lock(tx,tenantId);
    const today=new Date().toISOString().slice(0,10);
    const through=new Date(Date.parse(today+'T00:00:00Z')+30*86400_000).toISOString().slice(0,10);
    // Bound candidate heads and revalidate native edition, turnover and plan before exposing labels.
    const {rows:candidates}=await tx.execute<Candidate>(sql`
      WITH candidates AS (
        SELECT e.id::text AS "editionId",j.id::text AS "projectId",j.title AS "jobTitle",
          e.data->>'assetTag' AS "assetTag",e.data->>'equipment' AS equipment,
          COALESCE(p.data->>'reviewOn',e.data->>'endsOn') AS due
        FROM module_workflow_items e
        JOIN module_workflow_items j ON j.id::text=e.data->>'projectId' AND j.tenant_id=e.tenant_id AND j.module_slug=e.module_slug
          AND j.item_type='industry_v1:project' AND j.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT fp.id,fp.data,fp.created_by_user_id FROM module_workflow_items fp
          WHERE fp.tenant_id=e.tenant_id AND fp.module_slug=e.module_slug AND fp.item_type=${type}
            AND fp.deleted_at IS NULL AND fp.status='plan' AND fp.data->>'projectId'=j.id::text AND fp.data->>'editionId'=e.id::text
          ORDER BY fp.id LIMIT 1
        ) p ON true
        WHERE e.tenant_id=${tenantId} AND e.module_slug=${slug} AND e.item_type=${constructionEquipmentWarrantyEditionType} AND e.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM module_workflow_items successor WHERE successor.tenant_id=e.tenant_id AND successor.module_slug=e.module_slug
            AND successor.item_type=e.item_type AND successor.deleted_at IS NULL AND successor.data->>'projectId'=j.id::text AND successor.data->>'previousId'=e.id::text)
          AND ((p.id IS NULL AND e.data->>'endsOn' BETWEEN ${today} AND ${through})
            OR (p.created_by_user_id=${actorId} AND NOT EXISTS (
              SELECT 1 FROM module_workflow_items reviewed WHERE reviewed.tenant_id=e.tenant_id AND reviewed.module_slug=e.module_slug
                AND reviewed.item_type=${type} AND reviewed.deleted_at IS NULL AND reviewed.status='reviewed'
                AND reviewed.data->>'editionId'=e.id::text AND reviewed.data->>'projectId'=j.id::text)))
      )
      SELECT * FROM candidates WHERE due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND (${cursor?.afterDue??null}::text IS NULL OR (due,"editionId")>(${cursor?.afterDue??null}::text,${cursor?.afterId??null}::text))
      ORDER BY due,"editionId" LIMIT 21`);
    const scanned=candidates.slice(0,20),rows:WorkRow[]=[];
    let withheld=0;
    for(const candidate of scanned){
      try{
        const result=await followupInTransaction(tx,{tenantId,actorId,projectId:candidate.projectId,editionId:candidate.editionId});
        const parsed=workbenchValue.safeParse(result.body);
        if(result.status!==200||!parsed.success){withheld++;continue;}
        const value=parsed.data;
        if(!((value.state==='unplanned'&&value.canPlan&&candidate.due===value.endsOn)||
            (value.state==='planned'&&value.canComplete&&candidate.due===value.plan?.reviewOn))){withheld++;continue;}
        if(!day.safeParse(candidate.due).success||typeof candidate.assetTag!=='string'||typeof candidate.equipment!=='string'){withheld++;continue;}
        rows.push({...candidate,state:value.state,endsOn:value.endsOn,editionSha256:value.editionSha256,sourceSha256:value.sourceSha256});
      }catch(error){
        if(error instanceof Refusal||error instanceof ConstructionCloseoutError){withheld++;continue;}
        throw error;
      }
    }
    const last=scanned.at(-1);
    return {today,rows,withheld,next:candidates.length>20&&last?{due:last.due,id:last.editionId}:null};
  });
}

// Manage actual written date follow-ups as a reviewed native group, not warranty coverage.
const groupType='construction_equipment_expiry_group_v1';
const groupSelection=params.extend(binding.shape).strict();
const groupInput=z.object({requestId:id,selected:z.array(groupSelection).min(2).max(12),commands:z.array(params.extend({command}).strict()).min(2).max(12)}).strict();
type GroupSelection=z.infer<typeof groupSelection>;type GroupInput=z.infer<typeof groupInput>;
const groupRows=(tenantId:string,requestId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,groupType),isNull(items.deletedAt),sql`${items.data}->>'requestId'=${requestId}`);
async function verifyGroupManager(tx:Tx,tenantId:string,actorId:string){
 const members=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${tenantId} AND m.user_id=${actorId} AND m.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
 if(members.rows.length!==1)throw new Refusal(403,'Current tenant manager required.');
 const a=await resolveTenantModuleAccess(actorId,tenantId,slug,{requireTenantGrants:true});if(!a.hasAccess||a.viaPlatformRole||!(a.accessLevel==='manager'||a.accessLevel==='user'&&['owner','admin'].includes(members.rows[0].role)))throw new Refusal(403,'Current tenant manager required.');
}
async function expiryGroupFacts(tx:Tx,tenantId:string,actorId:string,selected:GroupSelection[]){
 if(selected.length<2||selected.length>12||new Set(selected.map(x=>x.editionId)).size!==selected.length)throw conflict('Choose two to twelve distinct current equipment editions.');
 const facts=[];for(const r of selected){const s={tenantId,actorId,projectId:r.projectId,editionId:r.editionId},native=await followupInTransaction(tx,s),parsed=workbenchValue.extend({today:day,plan:z.object({id,reviewOn:day}).nullable()}).safeParse(native.body);
  if(native.status!==200||!parsed.success)throw conflict('One exact current asset or date follow-up is unavailable.');const v=parsed.data;
  if(v.editionSha256!==r.expectedEditionSha256||v.sourceSha256!==r.expectedSourceSha256||v.endsOn!==r.expectedEndsOn||(!v.canPlan&&!v.canComplete))throw conflict('One current asset date or plan changed. Review the entire group again.');
  const [edition]=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,constructionEquipmentWarrantyEditionType),eq(items.id,r.editionId),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${r.projectId}`)).limit(1);
  if(!edition||!verifiesConstructionEquipmentEdition(edition.data,edition.createdByUserId)||!day.safeParse(edition.data.startsOn).success)throw conflict('One written equipment edition could not be verified.');
  facts.push({...r,title:edition.title,assetTag:String(edition.data.assetTag),startsOn:String(edition.data.startsOn),warrantyReference:String(edition.data.warrantyReference),today:v.today,state:v.state,plan:v.plan,canPlan:v.canPlan,canComplete:v.canComplete});
 }
 return {facts,sha256:digest(facts)};
}
async function reviewExpiryGroup(tenantId:string,actorId:string,selected:GroupSelection[]){return db.transaction(async tx=>{await lock(tx,tenantId);await verifyGroupManager(tx,tenantId,actorId);return expiryGroupFacts(tx,tenantId,actorId,selected);});}
function expiryGroupReceipt(row:Row,actorId:string,requestId:string,binding?:string){const p=row.data.payload;if(row.createdByUserId!==actorId||row.data.requestId!==requestId||(binding&&row.data.binding!==binding)||typeof p!=='string'||createHash('sha256').update(p).digest('hex')!==row.data.sha256)throw conflict('Original exact group receipt unavailable.');let r;try{r=JSON.parse(p);}catch{throw conflict('Original exact group receipt unavailable.');}if(r.requestId!==requestId||r.binding!==row.data.binding||!Array.isArray(r.results))throw conflict('Original exact group receipt unavailable.');return {...r,id:row.id};}
async function readExpiryGroup(tenantId:string,actorId:string,requestId:string){return db.transaction(async tx=>{await lock(tx,tenantId);await verifyGroupManager(tx,tenantId,actorId);const rows=await tx.select().from(items).where(groupRows(tenantId,requestId)).limit(2);if(rows.length!==1)throw conflict('Original exact group receipt unavailable.');return {receipt:expiryGroupReceipt(rows[0],actorId,requestId)};});}
async function applyExpiryGroup(tenantId:string,actorId:string,input:GroupInput,expectedSha256:string){return db.transaction(async tx=>{
 await lock(tx,tenantId);await verifyGroupManager(tx,tenantId,actorId);const groupBinding=digest({input,expectedSha256}),prior=await tx.select().from(items).where(groupRows(tenantId,input.requestId)).limit(2);
 if(prior.length){if(prior.length!==1)throw conflict('Original exact group receipt unavailable.');return {receipt:expiryGroupReceipt(prior[0],actorId,input.requestId,groupBinding),replayed:true};}
 if(input.commands.length!==input.selected.length||new Set(input.commands.map(x=>x.command.requestId)).size!==input.commands.length||input.commands.some((x,i)=>x.projectId!==input.selected[i].projectId||x.editionId!==input.selected[i].editionId||x.command.expectedEditionSha256!==input.selected[i].expectedEditionSha256||x.command.expectedSourceSha256!==input.selected[i].expectedSourceSha256||x.command.expectedEndsOn!==input.selected[i].expectedEndsOn))throw conflict('Each exact selected date check needs its own current action.');
 const review=await expiryGroupFacts(tx,tenantId,actorId,input.selected);if(review.sha256!==expectedSha256)throw conflict('Exact written dates, sources or plans changed. No actions recorded.');
 const results=[];for(const [i,x] of input.commands.entries()){const f=review.facts[i];if(x.command.action==='plan'?!f.canPlan:!f.canComplete||f.plan?.id!==x.command.planId)throw conflict('This exact action is no longer available.');
  const native=await followupInTransaction(tx,{tenantId,actorId,projectId:x.projectId,editionId:x.editionId},x.command);if(native.status!==201||!('receipt' in native.body)||!native.body.receipt||native.body.replayed)throw conflict('A prior or changed native action cannot be included in a new group.');
  results.push({projectId:x.projectId,editionId:x.editionId,requestId:x.command.requestId,expectedEditionSha256:f.expectedEditionSha256,expectedSourceSha256:f.expectedSourceSha256,endsOn:f.expectedEndsOn,receipt:native.body.receipt});
 }
 const receipt={requestId:input.requestId,binding:groupBinding,expectedSha256,results,coverageDecided:false},payload=JSON.stringify(receipt);
 const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:groupType,title:'Actual internal equipment date follow-ups',status:'recorded',createdByUserId:actorId,data:{requestId:input.requestId,binding:groupBinding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();return {receipt:{...receipt,id:row.id},replayed:false};
});}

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
  const groupPath=workbenchPath+'/group';
  const groupActor=(r:FastifyRequest)=>r as FastifyRequest&{tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
  const groupError=(e:unknown)=>e instanceof Refusal?quiet(e.status,e.message):e instanceof ConstructionCloseoutError?quiet(e.code==='PROJECT_NOT_FOUND'?404:409,e.message):quiet(503,'Exact internal equipment date actions could not be confirmed.');
  const groupAllowed=(r:FastifyRequest)=>manager(r)&&!groupActor(r).tenantContext.viaPlatformRole;
  app.post(groupPath+'/review',{preHandler:read,bodyLimit:16384},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!groupAllowed(r))return reply.code(404).send(unseen().body);const b=z.object({selected:z.array(groupSelection).min(2).max(12)}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return reply.code(400).send(quiet(400,'Check exact group selections.').body);const a=groupActor(r);try{return await reviewExpiryGroup(a.tenantContext.tenantId,a.user.id,b.data.selected);}catch(e){const q=groupError(e);return reply.code(q.status).send(q.body);}});
  app.post(groupPath+'/apply',{preHandler:write,bodyLimit:32768},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!groupAllowed(r))return reply.code(404).send(unseen().body);const b=z.object({input:groupInput,expectedSha256:sha,confirmedWrittenDates:z.literal(true)}).strict().safeParse(r.body);if(!b.success||!empty.safeParse(r.query).success)return reply.code(400).send(quiet(400,'Check actual written date review.').body);const a=groupActor(r);try{const result=await applyExpiryGroup(a.tenantContext.tenantId,a.user.id,b.data.input,b.data.expectedSha256);return reply.code(result.replayed?200:201).send(result);}catch(e){const q=groupError(e);return reply.code(q.status).send(q.body);}});
  app.get(groupPath+'/receipts/:requestId',{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!groupAllowed(r))return reply.code(404).send(unseen().body);const p=z.object({requestId:id}).strict().safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return reply.code(400).send(quiet(400,'Check original group receipt.').body);const a=groupActor(r);try{return await readExpiryGroup(a.tenantContext.tenantId,a.user.id,p.data.requestId);}catch(e){const q=groupError(e);return reply.code(q.status).send(q.body);}});
  app.get(workbenchPath,{preHandler:read},async(r,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!manager(r)){const denied=unseen();return reply.code(denied.status).send(denied.body);}
    const query=cursorQuery.safeParse(r.query);
    if(!query.success){const denied=quiet(400,'Check the date-check page cursor.');return reply.code(denied.status).send(denied.body);}
    const {tenantContext:{tenantId},user:{id:actorId}}=r as FastifyRequest&{tenantContext:{tenantId:string};user:{id:string}};
    try{return reply.send(await expiryWorkbench(tenantId,actorId,'afterDue' in query.data?query.data as Cursor:undefined));}
    catch{return reply.code(409).send({code:'PERMIT_WARRANTY_EXPIRY_WORKBENCH_UNAVAILABLE',error:'Current date checks could not be verified. Refresh or reopen individual job records.'});}
  });
  app.get(path,{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');
    const result=await handle(r);return reply.code(result.status).send(result.body);});
  app.post(path,{preHandler:write,bodyLimit:2048},async(r,reply)=>{reply.header('Cache-Control','private, no-store');
    const result=await handle(r);return reply.code(result.status).send(result.body);});
}
