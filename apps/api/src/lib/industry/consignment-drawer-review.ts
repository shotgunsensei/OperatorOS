import type {FastifyInstance} from 'fastify';
import {and,desc,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {cashDropFacts,verifyClosedCashDrop} from './consignment-native-cash-drop.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='consignment',closeType='industry_v1:cash_shift_close',reviewType='industry_v1:cash_drawer_discrepancy_review';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=4_500_099_954_999;
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const day=(v:unknown)=>{
  if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))return null;
  const d=new Date(v+'T00:00:00Z');
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v?v:null;
};
export function parseDrawerDiscrepancyReview(raw:unknown){
  const fields=['closeId','expectedVersion','expectedCents','countedCents','varianceCents','receiptDigest','outcome','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))return null;
  const r=raw as Record<string,unknown>;
  if(!isId(r.closeId)||!version(r.expectedVersion)||!amount(r.expectedCents)||!amount(r.countedCents)||
    r.varianceCents!==r.countedCents-r.expectedCents||r.varianceCents===0||!digest(r.receiptDigest)||
    typeof r.outcome!=='string'||!['counting_evidence','documentation_gap','unexplained'].includes(r.outcome)||
    typeof r.reference!=='string'||typeof r.reason!=='string'||r.reviewed!==true)return null;
  const reference=r.reference.trim().toUpperCase(),reason=r.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)return null;
  return {closeId:r.closeId,expectedVersion:r.expectedVersion,expectedCents:r.expectedCents,countedCents:r.countedCents,
    varianceCents:r.countedCents-r.expectedCents,receiptDigest:r.receiptDigest,outcome:r.outcome,reference,reason};
}
export function readDrawerDiscrepancy(row:{id:string;version:number;createdByUserId:string;data:Data}){
  const d=row.data,shiftOn=day(d.shiftOn),closedOn=day(d.closedOn),drop=cashDropFacts(d);
  if(!drop||!isId(row.id)||!isId(row.createdByUserId)||!version(row.version)||!isId(d.shiftId)||!digest(d.receiptDigest)||!shiftOn||!closedOn||
    closedOn<shiftOn||!amount(d.openingCents)||!amount(d.recordedCashCents)||!amount(d.expectedCents)||!amount(d.countedCents)||
    d.expectedCents!==d.openingCents+d.recordedCashCents-drop.cashDropCents||d.varianceCents!==d.countedCents-d.expectedCents||d.varianceCents===0||
    typeof d.receiptCount!=='number'||!Number.isSafeInteger(d.receiptCount)||d.receiptCount<0||d.receiptCount>5000)return null;
  return {id:row.id,version:row.version,cashierId:row.createdByUserId,shiftId:d.shiftId,shiftOn,closedOn,expectedCents:d.expectedCents,
    countedCents:d.countedCents,varianceCents:d.countedCents-d.expectedCents,receiptCount:d.receiptCount,receiptDigest:d.receiptDigest,
    note:typeof d.note==='string'?d.note:null};
}
type Source=NonNullable<ReturnType<typeof readDrawerDiscrepancy>>;
type Command=NonNullable<ReturnType<typeof parseDrawerDiscrepancyReview>>;
export function matchesDrawerDiscrepancy(command:Command,source:Source,reviewerId:string){
  return reviewerId!==source.cashierId&&command.closeId===source.id&&command.expectedVersion===source.version&&
    command.expectedCents===source.expectedCents&&command.countedCents===source.countedCents&&
    command.varianceCents===source.varianceCents&&command.receiptDigest===source.receiptDigest;
}
const scope=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const actor=(request:unknown)=>{
  const req=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
};
const fault=(status:404|409,error:string)=>({ok:false as const,status,error});
export function registerConsignmentDrawerReview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,
  lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)];
  const path='/v1/modules/consignment/industry-operations/drawer-discrepancies',pageSize=25;
  app.get(path,{preHandler:read},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Drawer discrepancy review requires manager access.'});
    const q=(request.query??{}) as Record<string,unknown>,offset=q.offset??'0';
    if(Object.hasOwn(q,'closeId')){
      if(Object.keys(q).sort().join(',')!=='closeId,digest,version'||!isId(q.closeId)||typeof q.version!=='string'||! /^[1-9][0-9]{0,9}$/.test(q.version)||!version(Number(q.version))||!digest(q.digest))return reply.code(400).send({error:'Choose the exact original sealed close revision and digest.'});
      const {tenantId,actorId}=actor(request),closeId=q.closeId,expectedVersion=Number(q.version),expectedDigest=q.digest;
      const result=await db.transaction(async tx=>{
        const lane=scope(tenantId);
        const [row]=await tx.select().from(items).where(and(...lane,eq(items.id,closeId),eq(items.itemType,closeType),eq(items.status,'closed'))).limit(1);
        const closed=row&&await verifyClosedCashDrop(tx,tenantId,row)?readDrawerDiscrepancy(row):null;
        if(!closed||closed.version!==expectedVersion||closed.receiptDigest!==expectedDigest)return null;
        const reviews=await tx.select().from(items).where(and(...lane,eq(items.itemType,reviewType),sql`${items.data}->>'closeId'=${closeId}`)).limit(2);
        if(reviews.length>1)return null;
        const review=reviews[0];
        if(review&&(review.status!=='reviewed'||review.version!==1||review.createdByUserId!==review.data.reviewerId||review.data.cashierId!==closed.cashierId||
          review.createdByUserId===closed.cashierId||review.data.closeId!==closed.id||review.data.expectedVersion!==closed.version||review.data.expectedCents!==closed.expectedCents||review.data.countedCents!==closed.countedCents||review.data.varianceCents!==closed.varianceCents||review.data.receiptDigest!==closed.receiptDigest||!day(review.data.reviewedOn)||!parseDrawerDiscrepancyReview({closeId:review.data.closeId,expectedVersion:review.data.expectedVersion,expectedCents:review.data.expectedCents,countedCents:review.data.countedCents,varianceCents:review.data.varianceCents,receiptDigest:review.data.receiptDigest,outcome:review.data.outcome,reference:review.data.reference,reason:review.data.reason,reviewed:true})))return null;
        return {id:closed.id,closed,review:review?{id:review.id,...review.data}:null,canReview:!review&&closed.cashierId!==actorId};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      return result??reply.code(409).send({error:'The exact original discrepancy or retained review could not be verified.'});
    }

    if(Object.keys(q).some(key=>key!=='offset')||typeof offset!=='string'||!/^(?:0|[1-9][0-9]{0,4})$/.test(offset)||
      Number(offset)%pageSize!==0)return reply.code(400).send({error:'Choose a valid discrepancy page.'});
    const {tenantId,actorId}=actor(request);
    return db.transaction(async tx=>{
      const lane=scope(tenantId);
      const raw=await tx.select().from(items).where(and(...lane,eq(items.itemType,closeType),eq(items.status,'closed'),
        sql`coalesce(${items.data}->>'varianceCents','missing') <> '0'`))
        .orderBy(desc(items.createdAt),desc(items.id)).limit(pageSize+1).offset(Number(offset));
      const page=raw.slice(0,pageSize),ids=page.map(row=>row.id);
      const reviews=ids.length?await tx.select({id:items.id,data:items.data}).from(items).where(and(...lane,
        eq(items.itemType,reviewType),inArray(sql<string>`${items.data}->>'closeId'`,ids))):[];
      return {records:await Promise.all(page.map(async row=>{
        const closed=await verifyClosedCashDrop(tx,tenantId,row)?readDrawerDiscrepancy(row):null;
        const review=reviews.find(item=>item.data.closeId===row.id);
        return {id:row.id,closed,review:review?{id:review.id,...review.data}:null,canReview:Boolean(closed&&!review&&closed.cashierId!==actorId)};
      })),nextOffset:raw.length>pageSize?Number(offset)+pageSize:null};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.post(path,{preHandler:[...read,requireTenantModuleWriteAccess],bodyLimit:4096},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Drawer discrepancy review requires manager access.'});
    const command=parseDrawerDiscrepancyReview(request.body);
    if(!command)return reply.code(400).send({error:'Verify exact closed totals, original receipt digest, outcome and evidence reference.'});
    const {tenantId,actorId}=actor(request);
    const result=await db.transaction(async tx=>{
      await lock(tx,tenantId);
      const lane=scope(tenantId);
      const [row]=await tx.select().from(items).where(and(...lane,eq(items.id,command.closeId),eq(items.itemType,closeType),eq(items.status,'closed'))).limit(1);
      if(!row)return fault(404,'Original closed drawer not found.');
      const source=await verifyClosedCashDrop(tx,tenantId,row)?readDrawerDiscrepancy(row):null;
      if(!source)return fault(409,'The original close is balanced or its discrepancy evidence is incomplete.');
      if(source.cashierId===actorId)return fault(409,'A different manager must review this cashier count.');
      if(!matchesDrawerDiscrepancy(command,source,actorId))return fault(409,'The closed drawer amounts, version or receipt digest did not match.');
      const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,reviewType),or(
        sql`${items.data}->>'closeId' = ${command.closeId}`,sql`${items.data}->>'reference' = ${command.reference}`,
      ))).limit(2);
      if(prior.length){
        if(prior.length===1&&prior[0].createdByUserId===actorId&&Object.entries(command).every(([key,value])=>prior[0].data[key]===value))
          return {ok:true as const,review:{id:prior[0].id,...prior[0].data},replay:true};
        return fault(409,'This close or evidence reference already has a recorded review.');
      }
      const [saved]=await tx.insert(items).values({
        tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:reviewType,status:'reviewed',title:'Manager-reviewed drawer variance',
        data:{...command,cashierId:source.cashierId,reviewerId:actorId,reviewedOn:new Date().toISOString().slice(0,10)},
      }).returning({id:items.id,data:items.data});
      await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_cash_drawer_discrepancy_reviewed',
        entityType:reviewType,entityId:saved.id,metadata:{moduleSlug:slug,closeId:command.closeId,varianceCents:command.varianceCents,outcome:command.outcome}});
      return {ok:true as const,review:{id:saved.id,...saved.data},replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send(result.review);
  });
}
