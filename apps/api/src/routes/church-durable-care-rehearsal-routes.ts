import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool,db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,tenants,users } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';


const slug='church-ops',path='/v1/modules/'+slug+'/industry-operations/private-adult-care-rehearsal';
const privateNamespace='church-private-care-rehearsal';
const churchScope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,privateNamespace),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const transferKind='church_care_rehearsal_transfer';
const headerKind='church_care_rehearsal_invite',decisionKind='church_care_rehearsal_disposition',witnessKind='church_care_rehearsal_witness';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646),key=z.object({id:uuid});
const ids=z.array(uuid).min(1).max(20);
const configSchema=z.object({syntheticOnly:z.literal(true),tenantId:uuid,coordinatorIds:ids,adultIds:ids,stewardIds:ids,witnessIds:ids}).strict();
const invite=z.object({adultId:uuid,stewardId:uuid,witnessId:uuid,consentExpiresAt:z.string().datetime(),eraseAt:z.string().datetime()}).strict();
const consent=z.discriminatedUnion('decision',[
  z.object({expectedVersion:version,decision:z.literal('grant'),stewardId:uuid,witnessId:uuid,explicitSharing:z.literal(true)}).strict(),
  z.object({expectedVersion:version,decision:z.enum(['decline','withdraw'])}).strict(),
]);
const transfer=z.object({expectedVersion:version,replacementStewardId:uuid,reason:z.enum(['staff-unavailable','role-reassigned'])}).strict();
const transferChoice=z.discriminatedUnion('decision',[
  z.object({expectedVersion:version,transferId:uuid,decision:z.literal('grant'),replacementStewardId:uuid,
    witnessId:uuid,explicitSharing:z.literal(true)}).strict(),
  z.object({expectedVersion:version,transferId:uuid,decision:z.literal('decline')}).strict(),
]);
const asUuid=(value:unknown)=>uuid.parse(value);
const close=z.object({expectedVersion:version,code:z.enum(['internal-handoff-finished','staff-review-finished','closed-no-action'])}).strict();
const verify=z.object({expectedVersion:version,dispositionId:uuid,decision:z.enum(['accept','return-for-review']),confirmed:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Role='coordinator'|'adult'|'steward'|'witness';
type Actor={userId:string;tenantId:string;role:Role};
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No private rehearsal envelope is available.');
const changed=()=>new Refusal(409,'The exact private rehearsal version changed.');
const invalid=(message:string)=>new Refusal(409,message);
const field=(key:'inviteId'|'eraseEpoch')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug},0))`);
async function currentMembers(tx:Tx,tenantId:string,userIds:string[]){
  const [tenant]=await tx.select({status:tenants.status}).from(tenants).where(eq(tenants.id,tenantId)).limit(1).for('share');
  if(tenant?.status!=='active')throw missing();
  const rows=await tx.select({id:tenantUsers.userId,membershipId:tenantUsers.id,tokenVersion:users.tokenVersion}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
    .where(and(eq(tenantUsers.tenantId,tenantId),inArray(tenantUsers.userId,userIds),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).for('share');
  if(rows.length!==new Set(userIds).size||new Set(rows.map(row=>row.id)).size!==rows.length)throw missing();
  return new Map(rows.map(row=>[row.id,row]));
}
async function readHeader(tx:Tx,who:Actor,id:string,when:number){
  const [h]=await tx.select().from(items).where(and(...churchScope(who.tenantId,headerKind),eq(items.id,id))).limit(1);
  if(!h||!Number.isFinite(when)||typeof h.data.eraseEpoch!=='number'||when>=h.data.eraseEpoch)throw missing();
  const principal=who.role==='adult'?h.data.adultId:who.role==='steward'?h.data.stewardId:who.role==='witness'?h.data.witnessId:null;
  if(principal!==who.userId)throw missing();
  const membership=await currentMembers(tx,who.tenantId,[who.userId]);
  const pin=who.role==='adult'?h.data.adultMembershipId:who.role==='steward'?h.data.stewardMembershipId:h.data.witnessMembershipId;
  if(!pin||membership.get(who.userId)?.membershipId!==pin)throw missing();
  return h;
}
const allowed=(h:Row,when:number)=>h.data.consent==='granted'&&h.status!=='transfer-awaiting-consent'&&typeof h.data.consentEpoch==='number'&&when<h.data.consentEpoch;
// Consent is one exact adult-and-recipients authorization, not permission inferred from the requester alone.
async function currentConsentBasis(tx:Tx,who:Actor,h:Row,replacement?:{id:string;membership:unknown}) {
  const adult=asUuid(h.data.adultId),steward=replacement?.id??asUuid(h.data.stewardId),witness=asUuid(h.data.witnessId);
  const members=await currentMembers(tx,who.tenantId,[adult,steward,witness]);
  const self=members.get(adult),care=members.get(steward),review=members.get(witness);
  if(!self||!care||!review||self.membershipId!==h.data.adultMembershipId||
    care.membershipId!==(replacement?replacement.membership:h.data.stewardMembershipId)||review.membershipId!==h.data.witnessMembershipId)
    throw missing();
  return {adultConsentToken:self.tokenVersion,stewardConsentToken:care.tokenVersion,witnessConsentToken:review.tokenVersion};
}
async function requireCurrentConsent(tx:Tx,who:Actor,h:Row,when:number){
  if(!allowed(h,when))throw missing();
  const basis=await currentConsentBasis(tx,who,h);
  if(basis.adultConsentToken!==h.data.adultConsentToken||basis.stewardConsentToken!==h.data.stewardConsentToken||
    basis.witnessConsentToken!==h.data.witnessConsentToken)throw missing();
}

const identity=(h:Row)=>({id:h.id,version:h.version,consent:h.data.consent,consentExpiresAt:new Date(Number(h.data.consentEpoch)).toISOString()});
async function update(tx:Tx,who:Actor,prior:Row,status:string,data:Row['data']){
  const [next]=await tx.update(items).set({status,data,version:prior.version+1,updatedAt:new Date()}).where(and(
    ...churchScope(who.tenantId,headerKind),eq(items.id,prior.id),eq(items.version,prior.version),
  )).returning();
  if(!next)throw changed();
  return next;
}
async function currentDisposition(tx:Tx,who:Actor,h:Row){
  const id=h.data.activeDispositionId;
  if(typeof id!=='string'||!id)return null;
  const [row]=await tx.select().from(items).where(and(...churchScope(who.tenantId,decisionKind),eq(field('inviteId'),h.id),eq(items.id,id))).limit(1);
  if(!row)throw changed();
  const [witness]=await tx.select().from(items).where(and(...churchScope(who.tenantId,witnessKind),eq(field('inviteId'),h.id),
    sql`(${items.data} ->> 'dispositionId')=${row.id}`)).limit(1);
  return {id:row.id,code:row.data.code,state:witness?.status??'awaiting-witness',recordedAt:row.createdAt,
    witness:witness?{id:witness.id,decision:witness.status,recordedAt:witness.createdAt}:null};
}
function refuse(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the approved rehearsal fields.'});
  return reply.code(503).send({error:'The private rehearsal is unavailable.'});
}

/** No production registration. Independently prove the pool's captured DB is
 * a synthetic named loopback target before registering even in a fixture.
 */
export async function registerChurchDurableCareRehearsal(app:FastifyInstance,raw:unknown,environment=process.env,now=Date.now){
  if(environment.PARITY_DATABASE_IS_DISPOSABLE!=='1')return;
  const checked=configSchema.safeParse(raw);
  if(!checked.success)return;
  const config=checked.data;
  const cohorts=new Map<string,Role>();
  for(const [role,members] of [['coordinator',config.coordinatorIds],['adult',config.adultIds],['steward',config.stewardIds],['witness',config.witnessIds]] as const)
    for(const id of members){if(cohorts.has(id))return;cohorts.set(id,role);}
  try{
    const target=new URL(databasePool.options.connectionString??''),name=target.pathname.slice(1);
    if(!['postgres:','postgresql:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||
      target.search||target.hash||!/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(name))return;
    const proof=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1
      AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[name]);
    if(proof.rows[0]?.safe!==true)return;
  }catch{return;}
  function actor(request:unknown,wanted?:Role):Actor{
    const {tenantContext,user,authSession}=request as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean};
      user:{id:string};authSession?:{sessionType:string}};
    const role=cohorts.get(user.id);
    if(!role||(wanted&&role!==wanted)||tenantContext.tenantId!==config.tenantId||tenantContext.viaPlatformRole||
      authSession?.sessionType!=='platform'||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id,role};
  }
  const opts={preHandler:[requireTenantMember],bodyLimit:4096,
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  app.post(path+'/invite',opts,async(request,reply)=>{
    try{
      const who=actor(request,'coordinator'),input=invite.parse(request.body);
      if(cohorts.get(input.adultId)!=='adult'||cohorts.get(input.stewardId)!=='steward'||cohorts.get(input.witnessId)!=='witness')throw missing();
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const members=await currentMembers(tx,who.tenantId,[who.userId,input.adultId,input.stewardId,input.witnessId]);
        const at=now(),consentEpoch=Date.parse(input.consentExpiresAt),eraseEpoch=Date.parse(input.eraseAt);
        if(!Number.isFinite(at)||!Number.isFinite(consentEpoch)||!Number.isFinite(eraseEpoch)||
          !(at<consentEpoch&&consentEpoch<eraseEpoch&&eraseEpoch-at<=72*3_600_000))
          throw invalid('Specify a review deadline before the synthetic erase deadline, both within 72 hours.');
        const open=await tx.select({id:items.id}).from(items).where(and(...churchScope(who.tenantId,headerKind),
          sql`(${field('eraseEpoch')})::bigint > ${at}`)).limit(100);
        if(open.length>=100)throw invalid('This synthetic care rehearsal is at capacity.');
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:privateNamespace,
          itemType:'industry_v1:'+headerKind,title:'Synthetic private adult invitation',status:'invited',
          data:{adultId:input.adultId,stewardId:input.stewardId,witnessId:input.witnessId,consent:'invited',consentEpoch,eraseEpoch,
            adultMembershipId:members.get(input.adultId)!.membershipId,stewardMembershipId:members.get(input.stewardId)!.membershipId,
            witnessMembershipId:members.get(input.witnessId)!.membershipId,coordinatorMembershipId:members.get(who.userId)!.membershipId}}).returning();
        return reply.code(201).send({envelope:identity(saved)});
      });
    }catch(e){return refuse(reply,e);}
  });
  app.get(path+'/:id',opts,async(request,reply)=>{
    try{
      const who=actor(request),{id}=key.parse(request.params);
      if(who.role==='coordinator')throw missing();
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const at=now(),h=await readHeader(tx,who,id,at);
        if(who.role==='adult')return {envelope:{...identity(h),sharing:{
          stewardId:h.data.stewardId,witnessId:h.data.witnessId,
          pendingTransfer:h.status==='transfer-awaiting-consent'?{id:h.data.pendingTransferId,stewardId:h.data.pendingStewardId}:null,
        }}};
        await requireCurrentConsent(tx,who,h,at);
        const disposition=await currentDisposition(tx,who,h);
        return {envelope:{...identity(h),status:h.status,disposition}};
      });
    }catch(e){return refuse(reply,e);}
  });
  app.post(path+'/:id/consent',opts,async(request,reply)=>{
    try{
      const who=actor(request,'adult'),{id}=key.parse(request.params),input=consent.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await currentMembers(tx,who.tenantId,[who.userId]);
        const at=now(),h=await readHeader(tx,who,id,at);
        if(h.version!==input.expectedVersion)throw changed();
        if(input.decision==='withdraw'?h.data.consent!=='granted':h.data.consent!=='invited'||at>=Number(h.data.consentEpoch))throw changed();
        if(input.decision==='grant'&&(input.stewardId!==h.data.stewardId||input.witnessId!==h.data.witnessId))throw changed();
        const choice=input.decision==='grant'?'granted':input.decision==='decline'?'declined':'withdrawn';
        const basis=choice==='granted'?await currentConsentBasis(tx,who,h):{};
        const saved=await update(tx,who,h,choice==='granted'?'assigned':choice,{...h.data,consent:choice,...basis});
        return {envelope:identity(saved)};
      });
    }catch(e){return refuse(reply,e);}
  });
  // The coordinator can stop old sharing but never choose sharing on the adult's behalf.
  app.post(path+'/:id/transfer',opts,async(request,reply)=>{
    try{
      const who=actor(request,'coordinator'),{id}=key.parse(request.params),input=transfer.parse(request.body);
      if(cohorts.get(input.replacementStewardId)!=='steward')throw missing();
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const [h]=await tx.select().from(items).where(and(...churchScope(who.tenantId,headerKind),eq(items.id,id),
          eq(items.createdByUserId,who.userId))).limit(1);
        const at=now();
        if(!h||typeof h.data.eraseEpoch!=='number'||at>=h.data.eraseEpoch||!allowed(h,at))throw missing();
        if(h.version!==input.expectedVersion||!['assigned','returned','awaiting-witness'].includes(h.status)||
          h.data.stewardId===input.replacementStewardId)throw changed();
        if(Number(h.data.transferCount??0)>=3)throw invalid('This rehearsal reached its transfer limit.');
        const adult=asUuid(h.data.adultId),witness=asUuid(h.data.witnessId);
        const members=await currentMembers(tx,who.tenantId,[who.userId,adult,witness,input.replacementStewardId]);
        if(members.get(who.userId)?.membershipId!==h.data.coordinatorMembershipId||members.get(adult)?.membershipId!==h.data.adultMembershipId||
          members.get(witness)?.membershipId!==h.data.witnessMembershipId)throw missing();
        const [event]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:privateNamespace,
          itemType:'industry_v1:'+transferKind,title:'Synthetic private sharing transition',status:'proposed',
          createdByUserId:who.userId,data:{inviteId:h.id,eraseEpoch:h.data.eraseEpoch,basedOnVersion:h.version,
            reason:input.reason,replacementStewardId:input.replacementStewardId}}).returning();
        const next=await update(tx,who,h,'transfer-awaiting-consent',{...h.data,activeDispositionId:null,
          pendingTransferId:event.id,pendingStewardId:input.replacementStewardId,
          pendingMembershipId:members.get(input.replacementStewardId)!.membershipId,transferCount:Number(h.data.transferCount??0)+1});
        return reply.code(201).send({transferId:event.id,version:next.version,state:'awaiting-adult-consent'});
      });
    }catch(e){return refuse(reply,e);}
  });
  app.post(path+'/:id/transfer-consent',opts,async(request,reply)=>{
    try{
      const who=actor(request,'adult'),{id}=key.parse(request.params),input=transferChoice.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await currentMembers(tx,who.tenantId,[who.userId]);
        const at=now(),h=await readHeader(tx,who,id,at);
        if(h.data.consent!=='granted'||typeof h.data.consentEpoch!=='number'||at>=h.data.consentEpoch)throw missing();
        if(h.version!==input.expectedVersion||h.status!=='transfer-awaiting-consent'||h.data.pendingTransferId!==input.transferId)throw changed();
        const pending=asUuid(h.data.pendingStewardId),witness=asUuid(h.data.witnessId);
        let basis:Row['data']={};
        if(input.decision==='grant'){
          if(input.replacementStewardId!==pending||input.witnessId!==witness)throw changed();
          basis=await currentConsentBasis(tx,who,h,{id:pending,membership:h.data.pendingMembershipId});
        }
        const [event]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:privateNamespace,
          itemType:'industry_v1:'+transferKind,title:'Synthetic private sharing transition',status:input.decision,
          createdByUserId:who.userId,data:{inviteId:h.id,proposalId:input.transferId,eraseEpoch:h.data.eraseEpoch,
            basedOnVersion:h.version}}).returning();
        const accepted=input.decision==='grant';
        const next=await update(tx,who,h,accepted?'assigned':'declined',{...h.data,
          ...(accepted?{...basis,stewardId:pending,stewardMembershipId:h.data.pendingMembershipId}:{consent:'declined'}),
          pendingTransferId:null,pendingStewardId:null,pendingMembershipId:null});
        return {envelope:identity(next),receiptId:event.id,state:accepted?'new-steward':'sharing-ended'};
      });
    }catch(e){return refuse(reply,e);}
  });
  app.post(path+'/:id/resolve',opts,async(request,reply)=>{
    try{
      const who=actor(request,'steward'),{id}=key.parse(request.params),input=close.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await currentMembers(tx,who.tenantId,[who.userId]);
        const at=now(),h=await readHeader(tx,who,id,at);
        await requireCurrentConsent(tx,who,h,at);
        if(h.version!==input.expectedVersion||!['assigned','returned'].includes(h.status))throw changed();
        if(Number(h.data.dispositionCount??0)>=10)throw invalid('This rehearsal reached its review history limit.');
        const [disposition]=await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:privateNamespace,
          itemType:'industry_v1:'+decisionKind,title:'Synthetic private disposition',status:'proposed',
          data:{inviteId:h.id,code:input.code,eraseEpoch:h.data.eraseEpoch,basedOnVersion:h.version}}).returning();
        const next=await update(tx,who,h,'awaiting-witness',{...h.data,activeDispositionId:disposition.id,dispositionCount:Number(h.data.dispositionCount??0)+1});
        return reply.code(201).send({envelope:{...identity(next),status:next.status,disposition:await currentDisposition(tx,who,next)}});
      });
    }catch(e){return refuse(reply,e);}
  });
  app.post(path+'/:id/witness',opts,async(request,reply)=>{
    try{
      const who=actor(request,'witness'),{id}=key.parse(request.params),input=verify.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await currentMembers(tx,who.tenantId,[who.userId]);
        const at=now(),h=await readHeader(tx,who,id,at);
        await requireCurrentConsent(tx,who,h,at);
        if(h.version!==input.expectedVersion||h.status!=='awaiting-witness'||h.data.activeDispositionId!==input.dispositionId)throw changed();
        const disposition=await currentDisposition(tx,who,h);
        if(!disposition||disposition.witness)throw changed();
        const decision=input.decision==='accept'?'closed':'returned';
        await tx.insert(items).values({tenantId:who.tenantId,createdByUserId:who.userId,moduleSlug:privateNamespace,
          itemType:'industry_v1:'+witnessKind,title:'Independent synthetic disposition witness',status:decision,
          data:{inviteId:h.id,dispositionId:disposition.id,eraseEpoch:h.data.eraseEpoch,reviewedVersion:h.version}});
        const next=await update(tx,who,h,decision,h.data);
        return {envelope:{...identity(next),status:next.status,disposition:await currentDisposition(tx,who,next)}};
      });
    }catch(e){return refuse(reply,e);}
  });

  // Fixture-only maintenance entry. No public URL, timer, live retention, backups or data.
  return {async purgeExpired(){
    return await db.transaction(async tx=>{
      await lock(tx,config.tenantId);
      const [result]=await tx.execute<{removed:number}>(sql`WITH removed AS (
        DELETE FROM ${items} WHERE ${items.tenantId}=${config.tenantId} AND ${items.moduleSlug}=${privateNamespace}
          AND ${items.itemType} IN (${'industry_v1:'+headerKind},${'industry_v1:'+decisionKind},${'industry_v1:'+witnessKind},${'industry_v1:'+transferKind})
          AND (${field('eraseEpoch')})::bigint <= ${now()} RETURNING 1)
        SELECT count(*)::int AS removed FROM removed`).then(result=>result.rows);
      return result.removed;
    });
  }};
}
