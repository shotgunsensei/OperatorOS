import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {isPropertyPeriodEvidenceMounted} from '../lib/industry/property-period-evidence-capability.js';
import {propertyPeriodEvidenceService} from '../lib/industry/property-period-evidence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/journal-draft-rehearsal/:unitId/:packetId/:fund';
const namespace='hoa-private-journal-rehearsal';
const draftKind='synthetic_journal_draft_v1',decisionKind='synthetic_journal_review_v1';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().uuid().transform(v=>v.toLowerCase());
const fund=z.enum(['operating','reserve']);
const selection=z.object({unitId:uuid,packetId:uuid,fund}).strict();
type Selection=z.infer<typeof selection>;
const selectionQuery=z.object({packetReviewHash:digest}).strict(), empty=z.object({}).strict();
const lines=z.array(z.object({side:z.enum(['debit','credit']),
  account:z.enum(['OP-CASH','OP-REPAIRS','OP-UTILITIES','RS-CASH','RS-CAPITAL','RS-REPAIRS']),
  cents:z.number().int().min(1).max(999_999_999),
}).strict()).min(2).max(12);
const prepare=selectionQuery.extend({draftOnly:z.literal(true),lines}).strict();
const decision=z.enum(['accepted','returned']);
const review=selectionQuery.extend({draftDigest:digest,decision,reviewedOnly:z.literal(true)}).strict();
const draftShape=selection.extend({packetReviewHash:digest,lines,digest}).strict();
const reviewShape=z.object({draftId:uuid,draftDigest:digest,decision,digest}).strict();
type Nominal={id:string;created_by_user_id:string;data:unknown};
type Lines=z.infer<typeof lines>;
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const forbidden=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(fields:unknown[])=>createHash('sha256').update(JSON.stringify(fields)).digest('hex');
function stableId(fields:unknown[]){
  // Namespace and tenant/unit/packet slots are part of the ID. A primary-key
  // conflict cannot create a second draft or review even during a retry.
  const h=hash(fields);return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
function drafts(value:Lines,bucket:Selection['fund']){
  const prefix=bucket==='operating'?'OP-':'RS-';
  if(new Set(value.map(x=>x.account)).size!==value.length||value.some(x=>!x.account.startsWith(prefix)))return null;
  const normalized=[...value].sort((a,b)=>a.side.localeCompare(b.side)||a.account.localeCompare(b.account));
  const debit=normalized.reduce((n,x)=>n+(x.side==='debit'?x.cents:0),0);
  const credit=normalized.reduce((n,x)=>n+(x.side==='credit'?x.cents:0),0);
  if(debit<=0||debit!==credit)return null;
  return {lines:normalized,debitCents:debit,creditCents:credit};
}
const tag=(tenant:string,keys:Selection,basis:string,author:string,body:Lines)=>hash([
  'hoa-synthetic-journal-draft',tenant,keys.unitId,keys.packetId,keys.fund,basis,author,
  body.map(l=>[l.side,l.account,l.cents]),
]);
async function find(db:PoolClient,tenant:string,kind:string,id:string){
  return (await db.query<Nominal>(`SELECT id,created_by_user_id,data FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND deleted_at IS NULL AND status='recorded'`,
  [tenant,namespace,kind,id])).rows[0];
}
async function put(db:PoolClient,actor:PropertyActor,kind:string,id:string,data:unknown){
  const result=await db.query<Nominal>(`INSERT INTO module_workflow_items
    (id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data)
    VALUES ($1,$2,$3,$4,'Synthetic non-posting HOA journal record','recorded',$5,$6::jsonb)
    ON CONFLICT DO NOTHING RETURNING id,created_by_user_id,data`,[id,actor.tenantId,namespace,kind,actor.userId,JSON.stringify(data)]);
  if(!result.rows[0])throw conflict();
  return result.rows[0];
}
async function docView(db:PoolClient,actor:PropertyActor,keys:Selection,basis:string,row:Nominal){
  const p=draftShape.safeParse(row.data);
  if(!p.success)throw conflict();
  const d=p.data,normalized=drafts(d.lines,keys.fund);
  if(!normalized||d.unitId!==keys.unitId||d.packetId!==keys.packetId||d.fund!==keys.fund||d.packetReviewHash!==basis||
    d.digest!==tag(actor.tenantId,keys,basis,row.created_by_user_id,normalized.lines))throw conflict();
  const approval=await find(db,actor.tenantId,decisionKind,stableId([decisionKind,actor.tenantId,row.id]));
  if(approval){
    const checked=reviewShape.safeParse(approval.data);
    if(!checked.success||approval.created_by_user_id===row.created_by_user_id||checked.data.draftId!==row.id||
      checked.data.draftDigest!==d.digest||checked.data.digest!==hash([
        decisionKind,actor.tenantId,row.id,d.digest,checked.data.decision,approval.created_by_user_id]))throw conflict();
    return {...normalized,id:row.id,fund:keys.fund,digest:d.digest,status:checked.data.decision,noPostingOrBalances:true as const};
  }
  return {...normalized,id:row.id,fund:keys.fund,digest:d.digest,status:'draft' as const,noPostingOrBalances:true as const};
}
function actorFor(request:FastifyRequest,fixtureTenant:string):PropertyActor{
  const r=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  if(!r.tenantContext||r.tenantContext.tenantId!==fixtureTenant||r.tenantContext.viaPlatformRole)throw missing();
  if(r.hoaPortalOnly||!(r.tenantModuleAccessLevel==='manager'||r.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(r.tenantContext.membershipRole??'')))throw forbidden();
  return {tenantId:fixtureTenant,userId:r.user.id,manager:true};
}
function fail(reply:FastifyReply,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Choose one balanced same-fund draft with valid work fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({error:'An eligible different manager must do this review.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({error:'The reviewed source or journal draft changed.'});
    return reply.code(404).send({error:'Current reviewed journal evidence unavailable.'});
  }
  return reply.code(503).send({error:'The private journal rehearsal could not be confirmed.'});
}

/** Intentionally unmounted by standard startup; synthetic test fixture only. */
export async function mountPropertyJournalRehearsal(app:FastifyInstance,tenantId:string,env:NodeJS.ProcessEnv){
  const tenant=uuid.safeParse(tenantId);
  if(!tenant.success||process.env.NODE_ENV!=='test'||env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||!isPropertyPeriodEvidenceMounted(app))return false;
  try{
    const target=new URL(databasePool.options.connectionString??''),label=target.pathname.slice(1);
    if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
      target.search||target.hash||!/^operatoros_hoa_journal_test_[a-z0-9_]+$/.test(label))return false;
    const proof=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1 AND
      (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[label]);
    if(proof.rows[0]?.safe!==true)return false;
  }catch{return false;}
  const evidence=propertyPeriodEvidenceService(databasePool);
  const opts={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal'),requireTenantModuleWriteAccess],bodyLimit:4096};
  const draftId=(keys:Selection)=>stableId([draftKind,tenant.data,keys.unitId,keys.packetId,keys.fund]);
  app.get(base,opts,async(request,reply)=>{
    try{
      const keys=selection.parse(request.params),input=selectionQuery.parse(request.query),actor=actorFor(request,tenant.data);
      return await evidence.withCurrentReviewedDraftBasis(actor,keys.unitId,keys.packetId,input.packetReviewHash,async db=>{
        const draft=await find(db,actor.tenantId,draftKind,draftId(keys));
        if(!draft)throw missing();
        return docView(db,actor,keys,input.packetReviewHash,draft);
      });
    }catch(error){return fail(reply,error);}
  });
  app.put(base,opts,async(request,reply)=>{
    try{
      const keys=selection.parse(request.params),input=prepare.parse(request.body),actor=actorFor(request,tenant.data);
      empty.parse(request.query);
      const checked=drafts(input.lines,keys.fund);
      if(!checked)return reply.code(400).send({error:'Use distinct accounts in one fund and balance both sides in integer cents.'});
      const result=await evidence.withCurrentReviewedDraftBasis(actor,keys.unitId,keys.packetId,input.packetReviewHash,async db=>{
        const id=draftId(keys),proposed=tag(actor.tenantId,keys,input.packetReviewHash,actor.userId,checked.lines);
        const prior=await find(db,actor.tenantId,draftKind,id);
        if(prior){
          const view=await docView(db,actor,keys,input.packetReviewHash,prior);
          if(prior.created_by_user_id!==actor.userId||view.digest!==proposed)throw conflict();
          return {created:false,view};
        }
        const row=await put(db,actor,draftKind,id,{...keys,packetReviewHash:input.packetReviewHash,lines:checked.lines,digest:proposed});
        return {created:true,view:await docView(db,actor,keys,input.packetReviewHash,row)};
      });
      return reply.code(result.created?201:200).send(result.view);
    }catch(error){return fail(reply,error);}
  });
  app.put(base+'/review',opts,async(request,reply)=>{
    try{
      const keys=selection.parse(request.params),input=review.parse(request.body),actor=actorFor(request,tenant.data);
      empty.parse(request.query);
      const result=await evidence.withCurrentReviewedDraftBasis(actor,keys.unitId,keys.packetId,input.packetReviewHash,async db=>{
        const draft=await find(db,actor.tenantId,draftKind,draftId(keys));
        if(!draft)throw missing();
        if(draft.created_by_user_id===actor.userId)throw forbidden();
        const before=await docView(db,actor,keys,input.packetReviewHash,draft);
        if(before.digest!==input.draftDigest)throw conflict();
        const id=stableId([decisionKind,actor.tenantId,draft.id]),existing=await find(db,actor.tenantId,decisionKind,id);
        if(existing){
          if(existing.created_by_user_id!==actor.userId||before.status!==input.decision)throw conflict();
          return {created:false,view:before};
        }
        await put(db,actor,decisionKind,id,{draftId:draft.id,draftDigest:before.digest,decision:input.decision,
          digest:hash([decisionKind,actor.tenantId,draft.id,before.digest,input.decision,actor.userId])});
        return {created:true,view:await docView(db,actor,keys,input.packetReviewHash,draft)};
      });
      return reply.code(result.created?201:200).send(result.view);
    }catch(error){return fail(reply,error);}
  });
  return true;
}
