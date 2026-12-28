import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,RouteShorthandOptions} from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../schema.js';
import {approvedPetSummaryRevision} from './pet-summary-revision-routes.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Item=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
type Original={row:{id:string};d:{reportDigest:string;recipientId:string;membershipId:string;accessId:string;visitId:string;visitVersion:number;releasedAt:string}};
const slug='pet-service-manager',releaseKind='industry_v1:private_owner_summary_revision_release',ackKind='industry_v1:private_owner_summary_revision_ack';
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),stamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
const exact=z.object({releaseId:id,reportDigest:digest}).strict();
const share=exact.extend({action:z.literal('release'),revisionDigest:digest,confirmed:z.literal(true)}).strict();
const revoke=exact.extend({action:z.literal('withdraw'),revisionDigest:digest,revisionId:id,confirmed:z.literal(true)}).strict();
const command=z.discriminatedUnion('action',[share,revoke]),ack=exact.extend({revisionId:id,revisionDigest:digest,confirmed:z.literal(true)}).strict();
const stored=exact.extend({revisionDigest:digest,proposalId:id,decisionId:id,recipientId:id,membershipId:id,accessId:id,releasedAt:stamp,withdrawnAt:stamp.optional(),withdrawnBy:id.optional()}).strict();
const ackStored=exact.extend({revisionId:id,revisionDigest:digest,membershipId:id,recordedAt:stamp}).strict();
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Options={manager:RouteShorthandOptions;viewer:RouteShorthandOptions;managerActor:(r:FastifyRequest)=>Actor;viewerActor:(r:FastifyRequest)=>Promise<Actor>;
 verifyCurrentManager:(tx:Tx,t:string,u:string)=>Promise<void>;lock:(tx:Tx,t:string)=>Promise<void>;
 currentOriginal:(tx:Tx,t:string,input:z.infer<typeof exact>,actorId?:string)=>Promise<Original>;
 missing:()=>Error;conflict:()=>Error;failure:(reply:FastifyReply,request:FastifyRequest,error:unknown)=>Promise<unknown>};
async function now(tx:Tx){const r=await tx.execute<{at:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);return stamp.parse(r.rows[0]?.at);}
export function registerPetOwnerSummaryRevision(app:FastifyInstance,path:string,o:Options){
 async function approved(tx:Tx,t:string,original:Original){
  const d=original.d,result=await approvedPetSummaryRevision(tx,t,{visitId:d.visitId,visitVersion:d.visitVersion});
  if(!result)return null;
  return {...result,revisionDigest:hash(['owner-summary-release-v1',original.row.id,d.reportDigest,d.recipientId,d.membershipId,d.accessId,result.proposalId,result.decisionId,result.proposalDigest,result.content])};
 }
 async function existing(tx:Tx,t:string,original:Original){
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,releaseKind),sql`${items.data}->>'releaseId'=${original.row.id}`)).limit(2);
  if(!rows.length)return null;
  const r=rows[0],p=stored.safeParse(r.data),d=original.d;
  if(rows.length!==1||r.deletedAt||!p.success||!id.safeParse(r.createdByUserId).success||r.version!==(r.status==='active'?1:2)||!['active','revoked'].includes(r.status)||
   p.data.releaseId!==original.row.id||p.data.reportDigest!==d.reportDigest||p.data.recipientId!==d.recipientId||p.data.membershipId!==d.membershipId||p.data.accessId!==d.accessId||p.data.releasedAt<d.releasedAt||
   (r.status==='active'?p.data.withdrawnAt!==undefined||p.data.withdrawnBy!==undefined:!p.data.withdrawnAt||!p.data.withdrawnBy||p.data.withdrawnAt<p.data.releasedAt))throw o.conflict();
  return {row:r,data:p.data};
 }
 async function view(tx:Tx,t:string,original:Original,r:NonNullable<Awaited<ReturnType<typeof existing>>>,a:NonNullable<Awaited<ReturnType<typeof approved>>>){
  const d=original.d,p=r.data;
  if(r.row.status!=='active'||p.revisionDigest!==a.revisionDigest||p.proposalId!==a.proposalId||p.decisionId!==a.decisionId||p.releasedAt<a.decisionAt)throw o.conflict();
  const rows=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),eq(items.itemType,ackKind),sql`${items.data}->>'revisionId'=${r.row.id}`)).limit(2);
  let receipt:null|{id:string;recordedAt:string}=null;
  if(rows.length){const row=rows[0],p=ackStored.safeParse(row.data);if(rows.length!==1||row.deletedAt||row.version!==1||row.status!=='recorded'||row.createdByUserId!==d.recipientId||!p.success||
   p.data.revisionId!==r.row.id||p.data.releaseId!==original.row.id||p.data.reportDigest!==d.reportDigest||p.data.revisionDigest!==a.revisionDigest||p.data.membershipId!==d.membershipId||p.data.recordedAt<r.data.releasedAt)throw o.conflict();
   receipt={id:row.id,recordedAt:p.data.recordedAt};}
  return {releaseId:original.row.id,reportDigest:d.reportDigest,state:'released' as const,revisionId:r.row.id,revisionDigest:a.revisionDigest,content:a.content,receipt};
 }
 app.get(path+'/admin/summary-revision',o.manager,async(req,reply)=>{try{const actor=o.managerActor(req),p=exact.parse(req.query);
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);
   const original=await o.currentOriginal(tx,actor.tenantId,p),r=await existing(tx,actor.tenantId,original);
   if(r?.row.status==='revoked')return {...p,state:'withdrawn'};
   const a=await approved(tx,actor.tenantId,original);
   if(!a){if(r)throw o.conflict();return {...p,state:'none'};}
   if(r)return view(tx,actor.tenantId,original,r,a);
   return {...p,state:'available',revisionDigest:a.revisionDigest,content:a.content};
  });}catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/admin/summary-revision',o.manager,async(req,reply)=>{try{const actor=o.managerActor(req),p=command.parse(req.body);
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);await o.verifyCurrentManager(tx,actor.tenantId,actor.userId);
   const original=await o.currentOriginal(tx,actor.tenantId,p),r=await existing(tx,actor.tenantId,original),d=original.d;
   if(p.action==='withdraw'){
    if(!r||r.row.id!==p.revisionId||r.data.revisionDigest!==p.revisionDigest)throw o.missing();
    if(r.row.status==='revoked')return {releaseId:p.releaseId,reportDigest:p.reportDigest,state:'withdrawn'};
    await tx.update(items).set({status:'revoked',version:2,updatedAt:new Date(),data:{...r.data,withdrawnAt:await now(tx),withdrawnBy:actor.userId}}).where(eq(items.id,r.row.id));
    await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'pet_owner_summary_revision_withdrawn',entityType:releaseKind,entityId:r.row.id,metadata:{moduleSlug:slug}});
    return {releaseId:p.releaseId,reportDigest:p.reportDigest,state:'withdrawn'};
   }
   const a=await approved(tx,actor.tenantId,original);
   if(!a||p.revisionDigest!==a.revisionDigest||r?.row.status==='revoked')throw o.conflict();
   if(r)return view(tx,actor.tenantId,original,r,a);
   const releasedAt=await now(tx),data={releaseId:p.releaseId,reportDigest:p.reportDigest,revisionDigest:p.revisionDigest,proposalId:a.proposalId,decisionId:a.decisionId,
    recipientId:d.recipientId,membershipId:d.membershipId,accessId:d.accessId,releasedAt};
   const [row]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:releaseKind,title:'Private corrected owner summary release',status:'active',data}).returning();
   await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'pet_owner_summary_revision_released',entityType:releaseKind,entityId:row.id,metadata:{moduleSlug:slug}});
   return view(tx,actor.tenantId,original,{row,data},a);
  });}catch(e){return o.failure(reply,req,e);}});
 app.get(path+'/summary-revision',o.viewer,async(req,reply)=>{try{const actor=await o.viewerActor(req),p=exact.parse(req.query);
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);const original=await o.currentOriginal(tx,actor.tenantId,p,actor.userId),r=await existing(tx,actor.tenantId,original);
   if(!r||r.row.status==='revoked')return {...p,state:'none'};
   const a=await approved(tx,actor.tenantId,original);if(!a)throw o.missing();return view(tx,actor.tenantId,original,r,a);
  });}catch(e){return o.failure(reply,req,e);}});
 app.post(path+'/summary-revision',o.viewer,async(req,reply)=>{try{const actor=await o.viewerActor(req),p=ack.parse(req.body);
  return await db.transaction(async tx=>{await o.lock(tx,actor.tenantId);const original=await o.currentOriginal(tx,actor.tenantId,p,actor.userId),r=await existing(tx,actor.tenantId,original);
   if(!r||r.row.id!==p.revisionId||r.row.status!=='active')throw o.missing();
   const a=await approved(tx,actor.tenantId,original);if(!a)throw o.missing();const current=await view(tx,actor.tenantId,original,r,a);
   if(current.revisionDigest!==p.revisionDigest)throw o.conflict();if(current.receipt)return current;
   await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:ackKind,title:'Private owner corrected summary acknowledgement',status:'recorded',data:{releaseId:p.releaseId,reportDigest:p.reportDigest,revisionId:p.revisionId,revisionDigest:p.revisionDigest,membershipId:original.d.membershipId,recordedAt:await now(tx)}});
   return view(tx,actor.tenantId,original,r,a);
  });}catch(e){return o.failure(reply,req,e);}});
}
