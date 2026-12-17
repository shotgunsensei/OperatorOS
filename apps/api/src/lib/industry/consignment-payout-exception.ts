import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,asc,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {prepareConsignmentPayoutLines} from './consignment.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const native='consignment',privateLane='consignment-payout-exception-private';
const packetType='closed_payout_exception_v1',confirmationType='closed_payout_exception_confirmation_v1',cap=500;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
export type PayoutExceptionReason='not_latest_statement'|'corrections_present'|'history_limit'|'above_worksheet_limit'|
  'non_positive_close'|'no_unpaid_originals'|'unpaid_history_mismatch';
export function payoutExceptionReasons({latest,closing,corrected,overflow,open}:{
  latest:boolean;closing:number;corrected:boolean;overflow:boolean;open:Parameters<typeof prepareConsignmentPayoutLines>[0];
}):PayoutExceptionReason[]{
  if(!latest)return ['not_latest_statement'];
  const reasons:PayoutExceptionReason[]=[];
  if(corrected)reasons.push('corrections_present');
  if(overflow)return [...reasons,'history_limit'];
  if(open.length>24)reasons.push('above_worksheet_limit');
  if(closing<=0)reasons.push('non_positive_close');
  if(!open.length)reasons.push('no_unpaid_originals');
  if(closing>0&&open.length&&open.length<=24){
    try{prepareConsignmentPayoutLines(open,closing);}catch{reasons.push('unpaid_history_mismatch');}
  }
  return reasons;
}
export function mayConfirmPayoutException(initiator:string,reviewer:string,pinned:string,current:string){
  return initiator!==reviewer&&pinned===current;
}
const lane=(tenantId:string,moduleSlug:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
const fault=(status:400|404|409,error:string)=>({ok:false as const,status,error});
async function evidence(tx:Tx,tenantId:string,statementId:string,statementVersion:number){
  const scope=lane(tenantId,native);
  const archived=[...scope,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
  const [source]=await tx.select().from(items).where(and(...archived,eq(items.id,statementId))).limit(1);
  if(!source)return fault(404,'Original closed statement not found.');
  const {sourceDigest,closingCents,consignorId,periodThrough,month}=source.data;
  if(source.version!==statementVersion||!digest(sourceDigest)||typeof closingCents!=='number'||!Number.isSafeInteger(closingCents)||
    !id(consignorId)||typeof month!=='string'||!/^\d{4}-\d{2}$/.test(month)||
    typeof periodThrough!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(periodThrough)||
    periodThrough>=new Date().toISOString().slice(0,10))return fault(409,'The exact historical statement is incomplete or changed.');
  const who=sql`${items.data}->>'consignorId' = ${consignorId}`;
  const [latest]=await tx.select({id:items.id}).from(items).where(and(...archived,who))
    .orderBy(desc(sql`${items.data}->>'periodThrough'`),asc(items.id)).limit(1);
  // Same source populations as current worksheet; cap only limits this review.
  const open=await tx.select({id:items.id,status:items.status,version:items.version,data:items.data}).from(items)
    .where(and(...scope,who,eq(items.itemType,'industry_v1:stock_item'),eq(items.status,'sold'),
      sql`${items.data}->>'saleDate' <= ${periodThrough}`)).orderBy(asc(items.id)).limit(cap+1);
  const corrections=await tx.select({id:items.id,version:items.version}).from(items)
    .where(and(...scope,who,eq(items.itemType,'industry_v1:period_adjustment'),
      sql`${items.data}->>'effectiveOn' <= ${periodThrough}`)).orderBy(asc(items.id)).limit(cap+1);
  const prior=await tx.select({id:items.id,version:items.version}).from(items)
    .where(and(...scope,who,eq(items.itemType,'industry_v1:recorded_batch_payout'),eq(items.status,'recorded'),
      sql`${items.data}->>'statementId' = ${statementId}`)).orderBy(asc(items.id)).limit(cap+1);
  const incomplete=[open,corrections,prior].some(rows=>rows.length>cap);
  const reasons=payoutExceptionReasons({latest:latest?.id===statementId,closing:closingCents,corrected:corrections.length>0,
    overflow:open.length>cap,open});
  const fingerprint=createHash('sha256').update(JSON.stringify({statementId,statementVersion,sourceDigest,closingCents,
    latest:latest?.id,periodThrough,open:open.map(r=>[r.id,r.version,r.data.saleCents,r.data.consignorShareBps]),
    corrections,prior,reasons,incomplete})).digest('hex');
  return {ok:true as const,witness:{month,periodThrough,statementId,statementVersion,fingerprint,reasons,incomplete,
    retainedUnpaidCandidates:open.length,correctionSources:corrections.length,recordedBatchWitnesses:prior.length}};
}
function requestActor(request:unknown){
  const req=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
}
type PacketRows={packet:typeof items.$inferSelect;confirmation:typeof items.$inferSelect|undefined};
async function currentPacket(tx:Tx,tenantId:string,statementId:string):Promise<PacketRows|null>{
  const [packet]=await tx.select().from(items).where(and(...lane(tenantId,privateLane),eq(items.itemType,packetType),
    sql`${items.data}->>'statementId' = ${statementId}`)).orderBy(desc(items.createdAt),desc(items.id)).limit(1);
  if(!packet)return null;
  const [confirmation]=await tx.select().from(items).where(and(...lane(tenantId,privateLane),eq(items.itemType,confirmationType),
    sql`${items.data}->>'packetId' = ${packet.id}`)).limit(1);
  return {packet,confirmation};
}
function packetView(value:NonNullable<Awaited<ReturnType<typeof currentPacket>>>,actorId:string,fingerprint:string){
  const {packet,confirmation}=value;
  return {id:packet.id,preparedOn:packet.data.preparedOn,fingerprint:packet.data.fingerprint,
    isCurrent:packet.data.fingerprint===fingerprint,canConfirm:!confirmation&&packet.createdByUserId!==actorId&&packet.data.fingerprint===fingerprint,
    confirmation:confirmation?{id:confirmation.id,confirmedOn:confirmation.data.confirmedOn}:null};
}
export function registerConsignmentPayoutException(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,
  lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const guards=[requireTenantMember,requireTenantModuleAccess(native)];
  const path='/v1/modules/consignment/industry-operations/payout-exceptions/:id';
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Payout exception review requires manager access.'});
    const {id:statementId}=request.params as {id:string};
    const q=(request.query??{}) as Record<string,unknown>,v=Number(q.version);
    if(!id(statementId))return reply.code(404).send({error:'Original closed statement not found.'});
    if(Object.keys(q).length!==1||typeof q.version!=='string'||!/^[1-9][0-9]{0,9}$/.test(q.version)||!version(v))
      return reply.code(400).send({error:'Choose the exact original statement version.'});
    const {tenantId,actorId}=requestActor(request);
    const result=await db.transaction(async tx=>{
      const basis=await evidence(tx,tenantId,statementId,v);
      if(!basis.ok)return basis;
      const prior=await currentPacket(tx,tenantId,statementId);
      return {ok:true as const,value:{witness:basis.witness,packet:prior?packetView(prior,actorId,basis.witness.fingerprint):null}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});return result.value;
  });
  app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Payout exception review requires manager access.'});
    const {id:statementId}=request.params as {id:string},raw=request.body;
    if(!id(statementId))return reply.code(404).send({error:'Original closed statement not found.'});
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==5)
      return reply.code(400).send({error:'Review the exact current exception evidence.'});
    const {action,statementVersion,fingerprint,packetId,reviewed}=raw as Record<string,unknown>;
    if((action!=='prepare'&&action!=='confirm')||!version(statementVersion)||!digest(fingerprint)||reviewed!==true||
      (action==='prepare'?packetId!==null:!id(packetId)))return reply.code(400).send({error:'Review the exact current exception evidence.'});
    const {tenantId,actorId}=requestActor(request);
    const result=await db.transaction(async tx=>{
      await lock(tx,tenantId);
      const basis=await evidence(tx,tenantId,statementId,statementVersion);
      if(!basis.ok)return basis;
      const witness=basis.witness,prior=await currentPacket(tx,tenantId,statementId);
      if(fingerprint!==witness.fingerprint||!witness.reasons.length)
        return fault(409,'Evidence changed or the standard worksheet is now eligible. Reload this review.');
      const on=new Date().toISOString().slice(0,10);
      if(action==='prepare'){
        if(prior?.packet.data.fingerprint===fingerprint){
          if(prior.packet.createdByUserId!==actorId)return fault(409,'Another manager prepared this exact packet. Reload to review it.');
          return {ok:true as const,packet:packetView(prior,actorId,fingerprint),replay:true};
        }
        const [packet]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:privateLane,itemType:packetType,
          title:'Internal payout worksheet exception',status:'recorded',data:{...witness,reasons:JSON.stringify(witness.reasons),preparedOn:on}}).returning();
        return {ok:true as const,packet:packetView({packet,confirmation:undefined},actorId,fingerprint),replay:false};
      }
      if(!prior||prior.packet.id!==packetId||!mayConfirmPayoutException(prior.packet.createdByUserId,actorId,
        String(prior.packet.data.fingerprint),fingerprint))return fault(409,'A different manager must review the exact current packet.');
      if(prior.confirmation){
        if(prior.confirmation.createdByUserId!==actorId)return fault(409,'This packet already has a confirming manager.');
        return {ok:true as const,packet:packetView(prior,actorId,fingerprint),replay:true};
      }
      const [confirmation]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:privateLane,itemType:confirmationType,
        title:'Independent payout exception confirmation',status:'recorded',data:{packetId:prior.packet.id,fingerprint,statementId,
          confirmedOn:on,financeFollowUpRequired:true}}).returning();
      await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_payout_exception_confirmed',
        entityType:confirmationType,entityId:confirmation.id,metadata:{moduleSlug:privateLane,packetId:prior.packet.id}});
      return {ok:true as const,packet:packetView({packet:prior.packet,confirmation},actorId,fingerprint),replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send(result.packet);
  });
}
