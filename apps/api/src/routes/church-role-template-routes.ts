import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {churchContract} from '../lib/industry/church.js';
import {churchVolunteerWindow} from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/role-template',kind='church_role_template_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2147483646);
const reviewInput=z.object({sourceId:uuid,sourceVersion:version,targetId:uuid,targetVersion:version}).strict();
const command=reviewInput.extend({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,
  selected:z.array(uuid).min(1).max(24).refine(v=>new Set(v).size===v.length),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No exact service role template is available.');
const stale=()=>new Refusal(409,'The source, target, or roles changed. Refresh before copying the plan.');
const find=async(tx:Tx,t:string,k:string,id:string)=>(await tx.select().from(items).where(and(...churchScope(t,k),eq(items.id,id))).limit(1))[0];

async function review(tx:Tx,a:Actor,membershipId:string,input:z.infer<typeof reviewInput>){
  const source=await find(tx,a.tenantId,'service',input.sourceId),target=await find(tx,a.tenantId,'service',input.targetId);
  if(!source||!target)throw missing();
  if(source.version!==input.sourceVersion||target.version!==input.targetVersion||!['planned','completed'].includes(source.status)||
    target.status!=='planned'||String(source.data.date)>=String(target.data.date))throw stale();
  const campusId=target.data.recurringCampusId,seriesId=target.data.recurringSeriesId;
  if(typeof campusId!=='string'||typeof seriesId!=='string'||!target.data.recurringVersionId||
    source.data.recurringCampusId!==campusId||source.data.recurringSeriesId!==seriesId||!source.data.recurringVersionId)
    throw new Refusal(409,'Choose an earlier service from the same materialized campus series.');
  const campus=await find(tx,a.tenantId,'church_campus',campusId);
  const window=campus?.status==='active'&&typeof campus.data.timeZone==='string'?churchVolunteerWindow(target.data,campus.data.timeZone):null;
  if(!campus||!window?.knownZone||!window.duration||window.instant<=Date.now())throw new Refusal(409,'The target requires a verified future campus staffing window.');
  const [existing]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'coverage'),
    sql`${items.data}->>'serviceId'=${target.id}`)).limit(1);
  if(existing)throw new Refusal(409,'The target already contains a staffing plan. Review it instead of copying another.');
  const roles=await tx.select().from(items).where(and(...churchScope(a.tenantId,'coverage'),inArray(items.status,['open','assigned','confirmed']),
    sql`${items.data}->>'serviceId'=${source.id}`)).orderBy(asc(items.title),asc(items.id)).limit(101);
  if(roles.length>100)throw new Refusal(409,'This source has more than 100 roles. Create the target staffing plan individually.');
  const candidates=roles.map(row=>{
    if(row.title.trim().length<2||row.title.length>160)throw stale();
    const qualificationCode=String(row.data.qualificationCode??'');
    try{churchContract.coverage.parse({serviceId:target.id,assignment:'',volunteerId:'',handoff:'',qualificationCode});}catch{throw stale();}
    return {id:row.id,version:row.version,title:row.title,qualificationCode};
  });
  const facts={sourceId:source.id,sourceVersion:source.version,sourceTitle:source.title,sourceDate:String(source.data.date),
    targetId:target.id,targetVersion:target.version,targetTitle:target.title,targetDate:String(target.data.date),
    targetTime:String(target.data.time),campus:campus.title,campusVersion:campus.version,roles:candidates};
  return {...facts,digest:sha([a.tenantId,a.userId,membershipId,facts])};
}
export function registerChurchRoleTemplateRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async(_r:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function actor(r:unknown):Actor{
    const req=r as {tenantContext:{tenantId:string;viaPlatformRole?:boolean};user:{id:string};authTokenFingerprint?:string};
    if(!hasManagerAccess(r)||req.tenantContext.viaPlatformRole||!req.authTokenFingerprint)throw missing();
    return {tenantId:req.tenantContext.tenantId,userId:req.user.id};
  }
  async function transaction<T>(a:Actor,fn:(tx:Tx,membershipId:string)=>Promise<T>){
    return db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+a.tenantId+':'+slug},0))`);
      const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(tenantUsers.userId,users.id)).where(and(
        eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),
        eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
      if(members.length!==1)throw missing();return fn(tx,members[0].id);
    });
  }
  function fail(reply:FastifyReply,e:unknown){
    if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
    if(e instanceof z.ZodError)return reply.code(400).send({error:'Select exact source and target service revisions and roles.'});
    throw e;
  }
  const result=(row:typeof items.$inferSelect)=>({receiptId:row.id,requestId:row.data.requestId,targetId:row.data.targetId,
    sourceId:row.data.sourceId,roles:JSON.parse(String(row.data.roles)) as {sourceRoleId:string;roleId:string;title:string;qualificationCode:string}[]});
  app.post(base+'/review',opts,async(req,reply)=>{try{
    const a=actor(req),input=reviewInput.parse(req.body);return await transaction(a,(tx,m)=>review(tx,a,m,input));
  }catch(e){return fail(reply,e);}});
  app.post(base+'/confirm',opts,async(req,reply)=>{try{
    const a=actor(req),input=command.parse(req.body),fingerprint=sha({...input,selected:[...input.selected].sort()});
    const saved=await transaction(a,async(tx,membershipId)=>{
      const [prior]=await tx.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.createdByUserId,a.userId),
        sql`${items.data}->>'requestId'=${input.requestId}`)).limit(1);
      if(prior){if(prior.data.fingerprint!==fingerprint||prior.data.membershipId!==membershipId)throw stale();return {created:false,receipt:result(prior)};}
      const current=await review(tx,a,membershipId,input);
      if(current.digest!==input.digest)throw stale();
      const selected=current.roles.filter(r=>input.selected.includes(r.id));
      if(selected.length!==input.selected.length)throw stale();
      const created=[];
      for(const role of selected){
        const data=churchContract.coverage.parse({serviceId:input.targetId,assignment:'',volunteerId:'',handoff:'',qualificationCode:role.qualificationCode});
        churchContract.coverage.validateState({status:'open',data},undefined);
        const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:coverage',
          title:role.title,status:'open',data}).returning();
        await tx.insert(activityFeed).values({tenantId:a.tenantId,userId:a.userId,action:slug+'_industry_created',entityType:row.itemType,
          entityId:row.id,metadata:{moduleSlug:slug,status:'open'}});
        created.push({sourceRoleId:role.id,roleId:row.id,title:row.title,qualificationCode:role.qualificationCode});
      }
      const [receipt]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+kind,
        title:'Service role plan copied',status:'recorded',data:{requestId:input.requestId,membershipId,fingerprint,sourceId:input.sourceId,
          targetId:input.targetId,roles:JSON.stringify(created)}}).returning();
      return {created:true,receipt:result(receipt)};
    });
    return reply.code(saved.created?201:200).send(saved.receipt);
  }catch(e){return fail(reply,e);}});
  app.get(base+'/receipt/:requestId',opts,async(req,reply)=>{try{
    const a=actor(req),{requestId}=z.object({requestId:uuid}).strict().parse(req.params);
    return await transaction(a,async(tx,membershipId)=>{
      const [row]=await tx.select().from(items).where(and(...churchScope(a.tenantId,kind),eq(items.createdByUserId,a.userId),
        sql`${items.data}->>'requestId'=${requestId}`,sql`${items.data}->>'membershipId'=${membershipId}`)).limit(1);
      if(!row)throw missing();return result(row);
    });
  }catch(e){return fail(reply,e);}});
}
