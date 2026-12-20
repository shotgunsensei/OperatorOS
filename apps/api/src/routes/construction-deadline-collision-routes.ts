import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',type='construction_deadline_collision_review_v1',base='/v1/modules/'+slug+'/deadline-collisions';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const isDay=(value:string)=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value;
};
const day=z.string().refine(isDay),query=z.object({asOf:day}).strict(),path=z.object({due:day}).strict(),empty=z.object({}).strict();
const review=z.object({requestId:uuid,previousReviewId:uuid.nullable(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),
  decision:z.enum(['triage_plan_recorded','exception_open']),note:z.string().trim().min(6).max(750)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Deadline={id:string;kind:'inspection_correction'|'warranty';projectId:string;jobTitle:string;title:string;status:string;due:string;
  version:number;failureId:string|null;failureVersion:number|null;inspectionId:string|null;inspectionVersion:number|null;
  sourceReference:string|null;assigneeId:string|null};
class Conflict extends Error{}
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_DEADLINE_COLLISION_REJECTED',error});
const missing=(reply:FastifyReply)=>reject(reply,404,'Mixed deadline review not found.');
const scope=(r:FastifyRequest)=>{
  const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:a.tenantContext.tenantId,actorId:a.user.id};
};
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
function through(asOf:string){
  const iso=new Date(Date.parse(asOf+'T00:00:00Z')+7*86_400_000).toISOString().slice(0,10);
  if(!isDay(iso))throw new Conflict('Choose a review date within the supported calendar range.');
  return iso;
}
async function source(tx:Tx,tenantId:string,{due,through}:{due?:string;through?:string}){
  const loaded=await tx.execute<Deadline>(sql`
    WITH visible AS (
      SELECT id,title,version,status,item_type,data FROM module_workflow_items
      WHERE tenant_id=${tenantId} AND module_slug=${slug} AND deleted_at IS NULL
    ), deadlines AS (
      SELECT correction.id,'inspection_correction'::text AS kind,job.id AS "projectId",job.title AS "jobTitle",
        failure.title,correction.status,correction.version,correction.data->>'due' AS due,
        failure.id AS "failureId",failure.version AS "failureVersion",inspection.id AS "inspectionId",
        inspection.version AS "inspectionVersion",failure.data->>'reference' AS "sourceReference",correction.data->>'assigneeId' AS "assigneeId"
      FROM visible correction
      JOIN visible failure ON failure.id::text=correction.data->>'failureId' AND failure.item_type='industry_v1:inspection_attempt'
        AND failure.data->>'outcome'='corrections_required' AND failure.data->>'correctionDue'=correction.data->>'due'
      JOIN visible inspection ON inspection.id::text=failure.data->>'inspectionId' AND inspection.item_type='industry_v1:inspection'
      JOIN visible permit ON permit.id::text=inspection.data->>'permitId' AND permit.item_type='industry_v1:permit'
      JOIN visible job ON job.id::text=permit.data->>'projectId' AND job.id::text=correction.data->>'projectId' AND job.item_type='industry_v1:project'
      WHERE correction.item_type='construction_inspection_correction_v1' AND correction.status IN ('assigned','submitted')
      UNION ALL
      SELECT claim.id,'warranty'::text,job.id,job.title,claim.title,claim.status,claim.version,claim.data->>'due',
        NULL,NULL,NULL,NULL,NULL,NULL
      FROM visible claim JOIN visible job ON job.id::text=claim.data->>'projectId' AND job.item_type='industry_v1:project'
      WHERE claim.item_type='industry_v1:warranty' AND claim.status IN ('reported','scheduled')
    ), mixed AS (
      SELECT due FROM deadlines WHERE due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        ${due?sql`AND due=${due}`:sql`AND due<=${through}`}
      GROUP BY due HAVING count(DISTINCT kind)=2
    )
    SELECT deadlines.* FROM deadlines JOIN mixed USING(due) ORDER BY due,kind,id LIMIT 301`);
  if(loaded.rows.length>300)throw new Conflict('The exact mixed-deadline queue exceeds the review limit.');
  const grouped=new Map<string,Deadline[]>();
  for(const row of loaded.rows){
    if(!isDay(row.due))throw new Conflict('A source date is invalid. Review the original deadline record.');
    grouped.set(row.due,[...(grouped.get(row.due)??[]),row]);
  }
  return [...grouped].map(([due,rows])=>({
    due,jobCount:new Set(rows.map(row=>row.projectId)).size,
    sha256:digest({tenantId,due,rows:rows.map(({jobTitle:_,title:__,...frozen})=>frozen)}),
    deadlines:rows.map(({assigneeId:_,failureId:__,failureVersion:___,inspectionVersion:____,...row})=>row),
  }));
}
const rowScope=(tenantId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
async function getReviews(tx:Tx,tenantId:string,dayLimit:{exact?:string;through?:string}){
  const rows=await tx.select().from(items).where(and(rowScope(tenantId),
    dayLimit.exact?sql`${items.data}->>'due'=${dayLimit.exact}`:sql`${items.data}->>'due'<=${dayLimit.through}`))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(301);
  if(rows.length>300)throw new Conflict('The exact mixed-deadline review history exceeds the supported limit.');
  return rows;
}
function receipt(r:Item){
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||createHash('sha256').update(payload).digest('hex')!==sha256)
    throw new Conflict('A historical mixed-deadline review could not be verified.');
  const data=JSON.parse(payload);
  if(data?.actorId!==r.createdByUserId||data?.due!==r.data.due||typeof data?.sourceSha256!=='string')
    throw new Conflict('A historical mixed-deadline review could not be verified.');
  return {...data,id:r.id,reviewedAt:r.createdAt.toISOString()};
}
const followType='construction_deadline_follow_through_v1';
const followScope=(tenantId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,followType),isNull(items.deletedAt));
const decisionPath=z.object({id:uuid}).strict();
const handoff=z.object({requestId:uuid,reviewId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),correctionId:uuid,
  expectedCorrectionVersion:z.number().int().positive(),instruction:z.string().trim().min(6).max(300)}).strict();
const transition=z.object({action:z.enum(['acknowledge','return','resolve']),expectedVersion:z.number().int().positive(),
  note:z.string().trim().min(6).max(300)}).strict();
async function activeAssigned(tx:Tx,tenantId:string,actorId:string){
  const r=await tx.execute(sql`SELECT 1 FROM tenant_users roster JOIN users actor ON actor.id=roster.user_id
    WHERE roster.tenant_id=${tenantId} AND roster.user_id=${actorId} AND roster.role<>'viewer' AND actor.status='active' AND actor.deleted_at IS NULL`);
  return r.rows.length>0;
}
async function exactCurrent(tx:Tx,tenantId:string,row:Item){
  const due=String(row.data.due),[group]=await source(tx,tenantId,{due}),[recent]=await getReviews(tx,tenantId,{exact:due});
  return Boolean(group&&group.sha256===row.data.sourceSha256&&recent?.id===row.data.reviewId&&
    group.deadlines.some(m=>m.kind==='inspection_correction'&&m.id===row.data.correctionId&&m.version===row.data.correctionVersion));
}
function followView(row:Item,current:boolean){
  const {due,projectId,correctionId,correctionVersion,instruction,workerNote,managerNote}=row.data;
  return {id:row.id,version:row.version,due,projectId,correctionId,correctionVersion,instruction,workerNote:workerNote??null,
    managerNote:managerNote??null,status:row.status,current};
}
export function registerConstructionDeadlineCollisions(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  app.get(base,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return missing(reply);
    const q=query.safeParse(r.query);if(!q.success)return reject(reply,400,'Enter a valid review date.');
    const {tenantId}=scope(r),{asOf}=q.data;
    try{
      const end=through(asOf);
      return reply.send(await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const groups=await source(tx,tenantId,{through:end}),rows=await getReviews(tx,tenantId,{through:end});
        const follow=await tx.select().from(items).where(and(followScope(tenantId),sql`${items.data}->>'due'<=${end}`))
          .orderBy(desc(items.createdAt),desc(items.id)).limit(101);
        if(follow.length>100)throw new Conflict('The exact follow-through history exceeds the supported review limit.');
        const grouped=new Map<string,ReturnType<typeof receipt>[]>();
        for(const row of rows){const key=String(row.data.due);grouped.set(key,[...(grouped.get(key)??[]),receipt(row)]);}
        const active=new Set(groups.map(g=>g.due));
        return {asOf,through:end,groups:groups.map(g=>{
          const history=grouped.get(g.due)??[];
          return {...g,current:history[0]?.sourceSha256===g.sha256?history[0]:null,history,followThrough:follow.filter(f=>f.data.due===g.due).map(f=>followView(f,f.data.sourceSha256===g.sha256&&f.data.reviewId===history[0]?.id))};
        }),historical:[...grouped].filter(([due])=>!active.has(due)).map(([due,reviews])=>({due,reviews}))};
      }));
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
  const guarded=(reply:FastifyReply,e:unknown)=>e instanceof Conflict?reject(reply,409,e.message):
    reject(reply,500,'The exact internal handoff could not be verified.');
  app.get(base+'/follow-through/inbox',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!empty.safeParse(r.query).success)return reject(reply,400,'Check the internal follow-through request.');
    const {tenantId,actorId}=scope(r);
    try{return reply.send(await db.transaction(async tx=>{
      await lock(tx,tenantId);
      if(!await activeAssigned(tx,tenantId,actorId))return {tasks:[]};
      const assigned=await tx.select().from(items).where(and(followScope(tenantId),sql`${items.data}->>'assigneeId'=${actorId}`))
        .orderBy(desc(items.createdAt),desc(items.id)).limit(21);
      if(assigned.length>20)throw new Conflict('The exact assignment inbox exceeds the supported review limit.');
      const tasks=[];
      for(const row of assigned){
        const current=await exactCurrent(tx,tenantId,row),task=followView(row,current);
        tasks.push(current?task:{...task,projectId:null,correctionId:null,instruction:null,workerNote:null,managerNote:null});
      }
      return {tasks};
    }));}catch(e){return guarded(reply,e);}
  });
  app.post(base+'/:due/follow-through',{onRequest:noStore,preHandler:write,bodyLimit:2048},async(r,reply)=>{
    if(!manager(r))return missing(reply);
    const p=path.safeParse(r.params),b=handoff.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact current correction and follow-through instruction.');
    const {tenantId,actorId}=scope(r),{due}=p.data,c=b.data;
    try{
      const prepared=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [group]=await source(tx,tenantId,{due});
        const target=group?.deadlines.find(d=>d.id===c.correctionId&&d.kind==='inspection_correction');
        if(!target)return null;
        const [worker]=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
          eq(items.itemType,'construction_inspection_correction_v1'),eq(items.id,c.correctionId),isNull(items.deletedAt))).limit(1);
        return typeof worker?.data.assigneeId==='string'?{assigneeId:worker.data.assigneeId}:null;
      });
      if(!prepared)return missing(reply);
      const assigneeId=prepared.assigneeId,access=await resolveTenantModuleAccess(assigneeId,tenantId,slug);
      if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))throw new Conflict('The correction assignee is not currently eligible.');
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const key=digest({due,c});
        const [retry]=await tx.select().from(items).where(and(followScope(tenantId),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
        if(retry){
          if(retry.createdByUserId!==actorId||retry.data.inputSha256!==key)throw new Conflict('This request already recorded a different handoff.');
          return {task:followView(retry,await exactCurrent(tx,tenantId,retry)),requestId:retry.data.requestId,
            reviewId:retry.data.reviewId,sourceSha256:retry.data.sourceSha256,replayed:true};
        }
        const [group]=await source(tx,tenantId,{due});
        const [currentReview]=await getReviews(tx,tenantId,{exact:due});
        const target=group?.deadlines.find(d=>d.id===c.correctionId&&d.kind==='inspection_correction');
        if(!group||!target)return null;
        if(group.sha256!==c.expectedSha256||currentReview?.id!==c.reviewId||receipt(currentReview).sourceSha256!==group.sha256||
          target.version!==c.expectedCorrectionVersion||assigneeId===actorId)
          throw new Conflict('The exact current review or correction versions changed, or the worker is also the assigning manager.');
        const [worker]=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
          eq(items.itemType,'construction_inspection_correction_v1'),eq(items.id,c.correctionId),isNull(items.deletedAt),
          sql`${items.data}->>'assigneeId'=${assigneeId}`)).limit(1);
        if(!worker||!await activeAssigned(tx,tenantId,assigneeId))throw new Conflict('The exact correction assignment changed.');
        const prior=await tx.select({id:items.id}).from(items).where(and(followScope(tenantId),sql`${items.data}->>'reviewId'=${c.reviewId}`,
          sql`${items.data}->>'correctionId'=${c.correctionId}`)).limit(1);
        if(prior.length)throw new Conflict('This correction already has an internal handoff for the exact review.');
        const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:followType,title:'Internal deadline follow-through',
          status:'assigned',createdByUserId:actorId,data:{due,projectId:target.projectId,correctionId:c.correctionId,correctionVersion:target.version,
            reviewId:c.reviewId,assigneeId,sourceSha256:group.sha256,instruction:c.instruction,requestId:c.requestId,inputSha256:key}}).returning();
        await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:followType,entityId:saved.id,
          action:'permit_deadline_follow_through_assigned',metadata:{projectId:target.projectId,correctionId:c.correctionId,version:saved.version}});
        return {task:followView(saved,true),requestId:saved.data.requestId,reviewId:saved.data.reviewId,
          sourceSha256:saved.data.sourceSha256,replayed:false};
      });
      return result?reply.code(result.replayed?200:201).send(result):missing(reply);
    }catch(e){return guarded(reply,e);}
  });
  app.patch(base+'/follow-through/:id',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const p=decisionPath.safeParse(r.params),b=transition.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact internal response.');
    const {tenantId,actorId}=scope(r),c=b.data,isManager=manager(r);
    try{
      const updated=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [row]=await tx.select().from(items).where(and(followScope(tenantId),eq(items.id,p.data.id))).limit(1);
        if(!row||!await activeAssigned(tx,tenantId,actorId))return null;
        const worker=row.data.assigneeId===actorId;
        if(c.action==='resolve'?!isManager||worker:!worker)return null;
        const current=await exactCurrent(tx,tenantId,row),inputSha=digest(c);
        if(current&&row.data.lastAction===inputSha&&row.data.lastBy===actorId)return followView(row,current);
        if(!current||row.version!==c.expectedVersion)throw new Conflict('The source or exact handoff version changed. Ask the manager to review the current dates.');
        if(c.action==='resolve'?!['acknowledged','returned'].includes(row.status):row.status!=='assigned')
          throw new Conflict('This handoff is not awaiting that response.');
        const status=c.action==='resolve'?'resolved':c.action==='acknowledge'?'acknowledged':'returned',at=new Date();
        const data={...row.data,lastAction:inputSha,lastBy:actorId,...(worker?
          {workerNote:c.note,workerResponse:status,workerAt:at.toISOString(),workerBy:actorId}:
          {managerNote:c.note,managerAt:at.toISOString(),managerBy:actorId})};
        const [saved]=await tx.update(items).set({status,data,version:row.version+1,updatedAt:at})
          .where(and(followScope(tenantId),eq(items.id,row.id),eq(items.version,row.version))).returning();
        if(!saved)throw new Conflict('This exact handoff changed.');
        await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:followType,entityId:saved.id,
          action:'permit_deadline_follow_through_'+status,metadata:{version:saved.version}});
        return followView(saved,true);
      });
      return updated?reply.send({task:updated}):missing(reply);
    }catch(e){return guarded(reply,e);}
  });
  app.post(base+'/:due/review',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return missing(reply);
    const p=path.safeParse(r.params),body=review.safeParse(r.body);
    if(!p.success||!body.success||!empty.safeParse(r.query).success)return reject(reply,400,'Review the exact deadline group and enter an internal triage note.');
    const {tenantId,actorId}=scope(r),{due}=p.data,input=body.data;
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const rows=await getReviews(tx,tenantId,{exact:due}),inputSha256=digest({due,input});
        const retry=rows.find(row=>row.data.requestId===input.requestId);
        if(retry){
          if(retry.createdByUserId!==actorId||retry.data.inputSha256!==inputSha256)throw new Conflict('This request already recorded different details.');
          return {review:receipt(retry),replayed:true};
        }
        const [group]=await source(tx,tenantId,{due});
        if(!group)return null;
        if(group.sha256!==input.expectedSha256||(rows[0]?.id??null)!==input.previousReviewId)
          throw new Conflict('The exact conflicts or prior review changed. Reload and confirm the recorded dates again.');
        if(rows.length>=300)throw new Conflict('The immutable review limit for this date was reached.');
        const prior=rows[0]?receipt(rows[0]):undefined;
        if(prior?.sourceSha256===group.sha256&&prior?.note===input.note&&prior?.decision===input.decision)
          throw new Conflict('This exact review is already recorded.');
        const payload=JSON.stringify({due,actorId,sourceSha256:group.sha256,previousReviewId:rows[0]?.id??null,
          previousSha256:rows[0]?.data.sha256??null,decision:input.decision,note:input.note,deadlines:group.deadlines});
        if(Buffer.byteLength(payload,'utf8')>98_304)throw new Conflict('The group is too large for one immutable review.');
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:type,title:'Internal mixed deadline review',status:'recorded',
          createdByUserId:actorId,data:{due,requestId:input.requestId,inputSha256,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
        await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:type,entityId:row.id,
          action:'permit_mixed_deadline_reviewed',metadata:{due,decision:input.decision,sourceCount:group.deadlines.length}});
        return {review:receipt(row),replayed:false};
      });
      if(!result)return missing(reply);
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
}
