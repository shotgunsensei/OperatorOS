import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {constructionContract} from '../lib/industry/construction.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',deadlineType='construction_jurisdiction_deadline_v1',reviewType='construction_jurisdiction_deadline_review_v1',renewalType='construction_permit_renewal_preparation_v1';
const base='/v1/modules/'+slug,project='/projects/:projectId/jurisdiction-deadlines';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const empty=z.object({}).strict(),params=z.object({projectId:uuid}).strict();
const reviewParams=params.extend({deadlineId:uuid});
const version=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
});
const edit=z.object({requestId:uuid,sourceId:uuid,sourceVersion:version,permitVersion:version,previousId:uuid.nullable(),
  deadline:day,reference:z.string().trim().min(2).max(200),
  purpose:z.enum(['permit_response','permit_expiration','inspection_response','inspection_follow_up'])}).strict();
const renewalCommand=z.object({requestId:uuid,sourceVersion:version,permitVersion:version,deadlineSha256:z.string().regex(/^[a-f0-9]{64}$/),reviewId:uuid,title:z.string().trim().min(2).max(160),nextDate:day,note:z.string().trim().min(4).max(300),confirmedInternalPreparation:z.literal(true)}).strict();
const command=z.object({requestId:uuid,sourceVersion:version,permitVersion:version,previousReviewId:uuid.nullable(),
  deadlineSha256:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['acknowledged','escalated']),note:z.string().trim().min(4).max(750)}).strict();
type Row=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Source={sourceId:string;sourceVersion:number;sourceTitle:string;sourceStatus:string;sourceKind:'permit'|'inspection';permitId:string;permitVersion:number;jobId:string;jobTitle:string};
const limit=1000;
class Conflict extends Error{}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fields=['projectId','sourceId','sourceVersion','sourceKind','permitId','permitVersion','purpose','deadline','reference','previousId'] as const;
const deadlineHash=(d:Row['data'])=>hash(Object.fromEntries(fields.map(key=>[key,d[key]])));
const same=(tenantId:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const noStore=async (_r:FastifyRequest,res:FastifyReply)=>{res.header('Cache-Control','private, no-store');};
const reject=(res:FastifyReply,status:number,error:string)=>res.code(status).send({code:'PERMIT_JURISDICTION_DEADLINE_REJECTED',error});
const missing=(res:FastifyReply)=>reject(res,404,'Jurisdiction deadline or associated job record not found.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
function expose(r:Row){
  if(r.itemType===deadlineType&&(deadlineHash(r.data)!==r.data.sha256||r.data.recorderId!==r.createdByUserId))
    throw new Conflict('A jurisdiction deadline could not be verified.');
  if(r.itemType===reviewType&&r.data.reviewerId!==r.createdByUserId)throw new Conflict('A jurisdiction review could not be verified.');
  const {requestId:_,inputSha256:__,...data}=r.data;
  return {id:r.id,recordedAt:r.createdAt.toISOString(),data};
}
function sameSource(data:Row['data'],s:Source){
  return data.sourceId===s.sourceId&&data.sourceKind===s.sourceKind&&data.sourceVersion===s.sourceVersion&&
    data.permitId===s.permitId&&data.permitVersion===s.permitVersion&&data.projectId===s.jobId;
}
async function sources(tx:Tx,tenantId:string,sourceIds:string[],projectId?:string){
  if(!sourceIds.length)return [];
  const ids=sql.join(sourceIds.map(id=>sql`${id}::varchar(36)`),sql`,`);
  const result=await tx.execute<Source>(sql`
    SELECT source.id AS "sourceId",source.version AS "sourceVersion",source.title AS "sourceTitle",source.status AS "sourceStatus",
      substring(source.item_type from 13) AS "sourceKind", permit.id AS "permitId",permit.version AS "permitVersion",
      job.id AS "jobId",job.title AS "jobTitle"
    FROM module_workflow_items source
    JOIN module_workflow_items permit ON permit.id::text=CASE WHEN source.item_type='industry_v1:permit' THEN source.id::text ELSE source.data->>'permitId' END
    JOIN module_workflow_items job ON job.id::text=permit.data->>'projectId'
    WHERE source.id IN (${ids}) AND source.tenant_id=${tenantId} AND source.module_slug=${slug}
      AND source.item_type IN ('industry_v1:permit','industry_v1:inspection') AND source.deleted_at IS NULL
      AND permit.tenant_id=source.tenant_id AND permit.module_slug=source.module_slug AND permit.item_type='industry_v1:permit' AND permit.deleted_at IS NULL
      AND job.tenant_id=source.tenant_id AND job.module_slug=source.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
      ${projectId?sql`AND job.id=${projectId}`:sql``}`);
  return result.rows;
}
async function entries(tx:Tx,tenantId:string,projectId?:string){
  const all=await tx.select().from(items).where(and(same(tenantId),inArray(items.itemType,[deadlineType,reviewType]),
    projectId?sql`${items.data}->>'projectId'=${projectId}`:undefined)).orderBy(desc(items.createdAt),desc(items.id)).limit(limit+1);
  if(all.length>limit)throw new Conflict('Jurisdiction history exceeds the supported exact queue limit.');
  return all;
}
function audit(tx:Tx,tenantId:string,actorId:string,row:Row,action:string){
  return tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:row.itemType,entityId:row.id,
    action,metadata:{projectId:row.data.projectId,sourceId:row.data.sourceId}});
}
function replay(rows:Row[],requestId:string,inputSha256:string,actorId:string){
  const previous=rows.find(row=>row.data.requestId===requestId);
  if(previous&&(previous.data.inputSha256!==inputSha256||previous.createdByUserId!==actorId))
    throw new Conflict('This request already recorded different details.');
  return previous;
}
async function renewalManager(tx:Tx,tenantId:string,actorId:string){
 const member=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${tenantId} AND roster.user_id=${actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const access=await resolveTenantModuleAccess(actorId,tenantId,slug,{requireTenantGrants:true});return member.rows.length===1&&access.hasAccess&&!access.viaPlatformRole&&(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(member.rows[0].role));
}
function renewalReceipt(row:Row,actorId:string){
 const raw=row.data.payload;if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==row.data.sha256||row.version!==1)throw new Conflict('Stored renewal preparation could not be verified.');
 const f=JSON.parse(raw);if(f.actorId!==row.createdByUserId||f.projectId!==row.data.projectId||f.originalPermitId!==row.data.originalPermitId||f.requestId!==row.data.requestId||f.status!=='pending')throw new Conflict('Stored renewal preparation could not be verified.');
 const {requestId,...rest}=f;return {id:row.id,...rest,requestId:f.actorId===actorId?requestId:null};
}
export function registerConstructionJurisdictionDeadlines(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const actor=(r:FastifyRequest)=>{const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:a.tenantContext.tenantId,actorId:a.user.id};};
  app.get(base+'/jurisdiction-deadlines',{onRequest:noStore,preHandler:read},async(r,res)=>{
    if(!empty.safeParse(r.query).success)return reject(res,400,'Check the jurisdiction queue request.');
    if(!manager(r))return missing(res);
    const {tenantId,actorId}=actor(r);
    try{
      const rows=await db.transaction(async tx=>{
        const all=await entries(tx,tenantId);
        const canRenew=await renewalManager(tx,tenantId,actorId);
        const renewals=canRenew?await tx.select().from(items).where(and(same(tenantId),eq(items.itemType,renewalType))).limit(limit+1):[];if(renewals.length>limit)throw new Conflict('Renewal preparation capacity exceeded.');
        const grouped=new Map<string,Row[]>(),reviews=new Map<string,Row[]>();
        for(const row of all){
          if(row.itemType===deadlineType){
            const key=String(row.data.sourceId)+':'+String(row.data.purpose);grouped.set(key,[...(grouped.get(key)??[]),row]);
          }else{
            const key=String(row.data.deadlineId);reviews.set(key,[...(reviews.get(key)??[]),row]);
          }
        }
        const ids=[...new Set([...grouped.values()].map(editions=>String(editions[0].data.sourceId)))];
        const index=new Map((await sources(tx,tenantId,ids)).map(source=>[source.sourceId,source]));
        return [...grouped.values()].flatMap(editions=>{
          const first=editions[0],source=index.get(String(first.data.sourceId));
          if(!source||source.jobId!==first.data.projectId)return [];
          const current=sameSource(first.data,source),latestReview=reviews.get(first.id)?.[0];
          const stage=!current?'source_changed':latestReview?.data.decision??'unreviewed';
          const renewal=first.data.purpose==='permit_expiration'?renewals.filter(r=>r.data.originalPermitId===source.permitId&&r.data.projectId===source.jobId):[];if(renewal.length>1)throw new Conflict('Stored renewal preparation could not be verified.');
          return [{source,stage,edition:expose(first),latestReview:current&&latestReview?expose(latestReview):null,canPrepareRenewal:canRenew&&!renewal.length&&current&&source.sourceKind==='permit'&&source.sourceStatus==='issued'&&first.data.purpose==='permit_expiration'&&!!latestReview,renewal:renewal[0]?renewalReceipt(renewal[0],actorId):null,
            history:editions.map(edition=>({edition:expose(edition),reviews:(reviews.get(edition.id)??[]).map(expose)}))}];
        }).sort((a,b)=>String(a.edition.data.deadline).localeCompare(String(b.edition.data.deadline))||a.edition.id.localeCompare(b.edition.id));
      });
      return res.send({rows});
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
  app.post(base+project,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,res)=>{
    const path=params.safeParse(r.params),body=edit.safeParse(r.body);
    if(!path.success||!body.success||!empty.safeParse(r.query).success)return reject(res,400,'Enter the actual stated date and notice reference.');
    if(!manager(r))return reject(res,403,'Only a Permit manager can record jurisdiction deadlines.');
    const {tenantId,actorId}=actor(r),{projectId}=path.data,input=body.data;
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [source]=await sources(tx,tenantId,[input.sourceId],projectId);
        if(!source)return null;
        if(!input.purpose.startsWith(source.sourceKind+'_'))throw new Conflict('Choose a deadline purpose for this record type.');
        const all=await entries(tx,tenantId,projectId),inputSha256=hash({op:'record',projectId,input});
        const prior=replay(all,input.requestId,inputSha256,actorId);
        if(prior)return {deadline:expose(prior),replayed:true};
        if(input.sourceVersion!==source.sourceVersion||input.permitVersion!==source.permitVersion)
          throw new Conflict('Reload the permit or inspection and verify the stated date again.');
        const head=all.find(row=>row.itemType===deadlineType&&row.data.sourceId===source.sourceId&&row.data.purpose===input.purpose);
        if((head?.id??null)!==input.previousId)throw new Conflict('Reload the current deadline edition before recording a correction.');
        if(head&&sameSource(head.data,source)&&head.data.deadline===input.deadline&&head.data.reference===input.reference)
          throw new Conflict('The exact date and notice reference are already on file.');
        if(all.length>=limit)throw new Conflict('This job reached the jurisdiction history limit.');
        const data={...input,projectId,sourceKind:source.sourceKind,permitId:source.permitId,recorderId:actorId,inputSha256};
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:deadlineType,createdByUserId:actorId,
          title:'Recorded jurisdiction deadline',status:'recorded',data:{...data,sha256:deadlineHash(data)}}).returning();
        await audit(tx,tenantId,actorId,row,'permit_jurisdiction_deadline_recorded');
        return {deadline:expose(row),replayed:false};
      });
      if(!result)return missing(res);
      return res.code(result.replayed?200:201).send(result);
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
  app.post(base+project+'/:deadlineId/review',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,res)=>{
    const path=reviewParams.safeParse(r.params),body=command.safeParse(r.body);
    if(!path.success||!body.success||!empty.safeParse(r.query).success)return reject(res,400,'Review the exact current deadline and enter an internal note.');
    if(!manager(r))return reject(res,403,'Only a Permit manager can review jurisdiction deadlines.');
    const {tenantId,actorId}=actor(r),{projectId,deadlineId}=path.data,input=body.data;
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const all=await entries(tx,tenantId,projectId);
        const deadline=all.find(row=>row.itemType===deadlineType&&row.id===deadlineId);
        if(!deadline)return null;
        const [source]=await sources(tx,tenantId,[String(deadline.data.sourceId)],projectId);
        if(!source)return null;
        const inputSha256=hash({op:'review',projectId,deadlineId,input});
        const prior=replay(all,input.requestId,inputSha256,actorId);
        if(prior)return {review:expose(prior),replayed:true};
        const head=all.find(row=>row.itemType===deadlineType&&row.data.sourceId===source.sourceId&&row.data.purpose===deadline.data.purpose);
        if(!head||head.id!==deadlineId||!sameSource(deadline.data,source)||
          deadlineHash(deadline.data)!==input.deadlineSha256||deadline.data.sha256!==input.deadlineSha256||
          input.sourceVersion!==source.sourceVersion||input.permitVersion!==source.permitVersion)
          throw new Conflict('The recorded date or its permit or inspection changed. Verify the current edition.');
        const last=all.find(row=>row.itemType===reviewType&&row.data.deadlineId===deadlineId);
        if((last?.id??null)!==input.previousReviewId||
          (last&&!(last.data.decision==='acknowledged'&&input.decision==='escalated')))
          throw new Conflict('Reload the current review. Escalation is the only follow-up to an acknowledgment.');
        if(all.length>=limit)throw new Conflict('This job reached the jurisdiction history limit.');
        const [row]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:reviewType,createdByUserId:actorId,
          title:'Internal jurisdiction deadline review',status:'recorded',
          data:{...input,projectId,sourceId:source.sourceId,deadlineId,reviewerId:actorId,inputSha256}}).returning();
        await audit(tx,tenantId,actorId,row,'permit_jurisdiction_deadline_'+input.decision);
        return {review:expose(row),replayed:false};
      });
      if(!result)return missing(res);
      return res.code(result.replayed?200:201).send(result);
    }catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Jurisdiction deadline operation unavailable');return reject(res,503,'The jurisdiction deadline desk is temporarily unavailable.');}
  });
  app.get(base+project+'/:deadlineId/renewal-receipts/:requestId',{onRequest:noStore,preHandler:read},async(r,res)=>{
    const p=reviewParams.extend({requestId:uuid}).safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return reject(res,400,'Check exact original renewal request.');if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return missing(res);
    const {tenantId,actorId}=actor(r),{projectId,deadlineId,requestId}=p.data;
    try{const result=await db.transaction(async tx=>{await lock(tx,tenantId);if(!await renewalManager(tx,tenantId,actorId))return null;const rows=await tx.select().from(items).where(and(same(tenantId),eq(items.itemType,renewalType),eq(items.createdByUserId,actorId),sql`${items.data}->>'projectId'=${projectId}`,sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(rows.length!==1)return null;const receipt=renewalReceipt(rows[0],actorId);return receipt.deadlineId===deadlineId?{receipt}:null;});return result??missing(res);}catch(e){if(e instanceof Conflict)return reject(res,409,e.message);throw e;}
  });
  app.post(base+project+'/:deadlineId/prepare-renewal',{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,res)=>{
    const p=reviewParams.safeParse(r.params),b=renewalCommand.safeParse(r.body);if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(res,400,'Check actual internal renewal preparation.');
    if(!manager(r)||(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole)return missing(res);
    const {tenantId,actorId}=actor(r),{projectId,deadlineId}=p.data,c=b.data,binding=hash({projectId,deadlineId,input:c});
    try{const result=await db.transaction(async tx=>{
      await lock(tx,tenantId);if(!await renewalManager(tx,tenantId,actorId))return null;
      const prior=await tx.select().from(items).where(and(same(tenantId),eq(items.itemType,renewalType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==actorId||prior[0].data.projectId!==projectId||prior[0].data.inputSha256!==binding)throw new Conflict('This original renewal preparation request changed.');return {receipt:renewalReceipt(prior[0],actorId),replayed:true};}
      const all=await entries(tx,tenantId,projectId),deadline=all.find(r=>r.itemType===deadlineType&&r.id===deadlineId);
      if(!deadline||deadline.data.purpose!=='permit_expiration'||deadlineHash(deadline.data)!==c.deadlineSha256||deadline.data.sha256!==c.deadlineSha256)throw new Conflict('Choose a current actually recorded permit expiration.');
      const [source]=await sources(tx,tenantId,[String(deadline.data.sourceId)],projectId);
      if(!source||source.sourceKind!=='permit'||source.sourceStatus!=='issued'||!sameSource(deadline.data,source)||source.sourceVersion!==c.sourceVersion||source.permitVersion!==c.permitVersion)throw new Conflict('The exact original issued permit or expiration changed.');
      const head=all.find(r=>r.itemType===deadlineType&&r.data.sourceId===source.sourceId&&r.data.purpose==='permit_expiration'),review=all.find(r=>r.itemType===reviewType&&r.data.deadlineId===deadlineId);
      if(head?.id!==deadlineId||review?.id!==c.reviewId||review.data.deadlineSha256!==c.deadlineSha256||review.data.sourceVersion!==c.sourceVersion||review.data.permitVersion!==c.permitVersion||!['acknowledged','escalated'].includes(String(review.data.decision)))throw new Conflict('Review the exact current expiration edition before preparation.');expose(deadline);expose(review);
      const exists=await tx.select({id:items.id}).from(items).where(and(same(tenantId),eq(items.itemType,renewalType),sql`${items.data}->>'originalPermitId'=${source.permitId}`)).limit(1);if(exists.length)throw new Conflict('Renewal preparation already exists for this original permit.');
      const [original]=await tx.select().from(items).where(and(same(tenantId),eq(items.itemType,'industry_v1:permit'),eq(items.id,source.permitId),eq(items.status,'issued'),eq(items.version,c.permitVersion))).limit(1);
      if(!original||typeof original.data.number!=='string'||!original.data.number.trim()||typeof original.data.authority!=='string'||c.nextDate<new Date().toISOString().slice(0,10))throw new Conflict('Use the currently issued permit and an actual internal follow-up date today or later.');
      const memo=['Internal renewal preparation for existing permit '+original.data.number+'; recorded expiration '+String(deadline.data.deadline)+'.',c.note].join('\n');
      const contract=constructionContract.permit;let data:ReturnType<typeof contract.parse>;try{data=contract.parse({projectId,authority:original.data.authority,number:'',nextDate:c.nextDate,note:memo});contract.validateState({status:'pending',data});}catch{throw new Conflict('Check internal renewal draft details.');}
      const [made]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:'industry_v1:permit',status:'pending',title:c.title,createdByUserId:actorId,data}).returning();
      const facts={projectId,actorId,requestId:c.requestId,deadlineId,deadlineSha256:c.deadlineSha256,reviewId:c.reviewId,originalPermitId:original.id,originalPermitVersion:original.version,renewalPermitId:made.id,title:c.title,version:made.version,nextDate:c.nextDate,note:c.note,status:'pending'},payload=JSON.stringify(facts);
      const [saved]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:renewalType,status:'recorded',title:'Native internal permit renewal preparation',createdByUserId:actorId,data:{projectId,requestId:c.requestId,originalPermitId:original.id,inputSha256:binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
      await audit(tx,tenantId,actorId,saved,'permit_renewal_preparation_created');await tx.insert(activityFeed).values({tenantId,userId:actorId,entityType:made.itemType,entityId:made.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'pending'}});
      return {receipt:renewalReceipt(saved,actorId),replayed:false};
    });if(!result)return missing(res);return res.code(result.replayed?200:201).send(result);}catch(e){if(e instanceof Conflict)return reject(res,409,e.message);r.log.error('Internal renewal preparation unavailable');return reject(res,503,'Internal renewal preparation could not be confirmed.');}
  });

}
