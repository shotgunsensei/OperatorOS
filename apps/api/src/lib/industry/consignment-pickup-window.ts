import type {FastifyInstance} from 'fastify';
import {and,asc,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {readFrozenCustodyTerms} from './consignment-custody-terms.js';
import {custodyQueueFacts} from './consignment-pickup-queue.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Stock={id:string;title:string;version:number;status:string;data:Data};
type Review={id:string;data:Data};
type Pick={id:string;version:number;previousReviewId:string|null};
type Window={start:string;through:string};
const slug='consignment',stockType='industry_v1:stock_item',queueType='industry_v1:pickup_queue_review',receiptType='industry_v1:pickup_window_receipt';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id=(value:unknown):value is string=>typeof value==='string'&&uuid.test(value);
const fail=(status:400|404|409,error:string)=>({ok:false as const,status,error});
const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const day=(v:unknown)=>{
  if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))return null;
  const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v?v:null;
};
const plus=(now:Date,days:number)=>new Date(+now+days*86_400_000).toISOString().slice(0,10);
export function openPickupWindow(through:unknown,now:Date):Window|null{
  const end=day(through),start=plus(now,1);
  return end&&end>=start&&end<=plus(now,30)?{start,through:end}:null;
}
export function describePickupWindowItem(stock:Stock,latest:Review|undefined,today:string){
  const facts=custodyQueueFacts(stock,stock.version,today);
  let terms:null|{id:string;intakeOn:string;expiresOn:string;minimumNoticeDays:number}=null;
  try{
    if(id(stock.data.custodyTermsId)){
      const {intakeOn,expiresOn,minimumNoticeDays}=readFrozenCustodyTerms(stock.data.custodyTermsId,stock.data.custodyTermsSnapshot);
      terms={id:stock.data.custodyTermsId,intakeOn,expiresOn,minimumNoticeDays};
    }
  }catch{/* Missing/malformed terms stay explicitly unresolved. */}
  const exactReview=latest&&id(latest.id)?{id:latest.id,nextCheckOn:day(latest.data.nextCheckOn),
    outcome:typeof latest.data.outcome==='string'&&['awaiting_pickup','verify_documents','escalate_review'].includes(latest.data.outcome)?latest.data.outcome:null}:null;
  return {id:stock.id,title:stock.title,sku:typeof stock.data.sku==='string'?stock.data.sku:null,version:stock.version,stage:stock.status,
    noticeOn:day(stock.data.noticeSentOn),pickupDueOn:day(stock.data.pickupDueOn),terms,latest:exactReview,
    caseState:!facts?'incomplete_notice_evidence':!terms?'frozen_terms_unavailable':'awaiting_handoff'};
}
export function parsePickupWindowReview(raw:unknown){
  const fields=['start','through','cases','reference','reason','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))return null;
  const r=raw as Record<string,unknown>,start=day(r.start),through=day(r.through);
  if(!start||!through||through<start||!Array.isArray(r.cases)||!r.cases.length||r.cases.length>8||
    typeof r.reference!=='string'||typeof r.reason!=='string'||r.reviewed!==true)return null;
  const reference=r.reference.trim().toUpperCase(),reason=r.reason.trim();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<8||reason.length>240)return null;
  const seen=new Set<string>(),cases:Pick[]=[];
  for(const entry of r.cases){
    if(!Array.isArray(entry)||entry.length!==3||!id(entry[0])||!Number.isSafeInteger(entry[1])||entry[1]<1||entry[1]>2147483647||
      (entry[2]!==null&&!id(entry[2]))||seen.has(entry[0]))return null;
    seen.add(entry[0]);cases.push({id:entry[0],version:entry[1],previousReviewId:entry[2]});
  }
  return {start,through,reference,reason,cases:cases.sort((a,b)=>a.id.localeCompare(b.id))};
}
export function matchesPickupWindowCase(request:Pick,row:ReturnType<typeof describePickupWindowItem>,window:Window){
  return request.id===row.id&&request.version===row.version&&row.stage==='withdrawn'&&
    row.pickupDueOn!==null&&row.pickupDueOn>=window.start&&row.pickupDueOn<=window.through&&request.previousReviewId===(row.latest?.id??null);
}
async function readQueue(tx:Tx,tenantId:string,window:Window,limit:number,ids?:string[]){
  const rows=await tx.select({id:items.id,title:items.title,version:items.version,status:items.status,data:items.data})
    .from(items).where(and(...lane(tenantId),eq(items.itemType,stockType),eq(items.status,'withdrawn'),
      sql`${items.data}->>'pickupDueOn' >= ${window.start} AND ${items.data}->>'pickupDueOn' <= ${window.through}`,
      ids?inArray(items.id,ids):undefined))
    .orderBy(asc(sql`${items.data}->>'pickupDueOn'`),asc(items.id)).limit(limit+1);
  if(rows.length>limit)return null;
  const reviews=rows.length?await tx.select({id:items.id,data:items.data}).from(items).where(and(
    ...lane(tenantId),eq(items.itemType,queueType),eq(items.status,'recorded'),inArray(sql<string>`${items.data}->>'stockId'`,rows.map(row=>row.id)),
  )).orderBy(desc(sql`(${items.data}->>'reviewNumber')::integer`),desc(items.id)).limit(5001):[];
  if(reviews.length>5000)return null;
  const latest=new Map<string,Review>();
  for(const row of reviews){const key=String(row.data.stockId);if(!latest.has(key))latest.set(key,row);}
  return {rows,latest};
}
const actor=(request:unknown)=>{
  const r=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:r.tenantContext.tenantId,actorId:r.user.id};
};
export function registerConsignmentPickupWorklist(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,
  lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const path='/v1/modules/consignment/industry-operations/pickup-worklist';
  const reads=[requireTenantMember,requireTenantModuleAccess(slug)];
  app.get(path,{preHandler:reads},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'The pre-deadline work list requires manager access.'});
    const query=(request.query??{}) as Record<string,unknown>,now=new Date();
    const window=openPickupWindow(query.through,now);
    if(!window||Object.keys(query).some(key=>key!=='through'))return reply.code(400).send({error:'Choose a UTC end date from tomorrow through the next 30 days.'});
    const {tenantId}=actor(request);
    const found=await db.transaction(async tx=>{
      const data=await readQueue(tx,tenantId,window,200);
      if(!data)return null;
      const receipts=await tx.select({id:items.id,data:items.data}).from(items).where(and(...lane(tenantId),
        eq(items.itemType,receiptType),eq(items.status,'recorded'))).orderBy(desc(items.createdAt),desc(items.id)).limit(10);
      return {window,cases:data.rows.map(row=>describePickupWindowItem(row,data.latest.get(row.id),plus(now,0))),
        recentReceipts:receipts.map(row=>({id:row.id,...row.data}))};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!found)return reply.code(409).send({error:'This date window has too much history to prove. Narrow it; no partial work list was returned.'});
    return found;
  });
  app.post(path,{preHandler:[...reads,requireTenantModuleWriteAccess],bodyLimit:4096},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'The pre-deadline work list requires manager access.'});
    const data=parsePickupWindowReview(request.body);
    if(!data)return reply.code(400).send({error:'Choose exact reviewed cases and a reference for the current work list.'});
    const {tenantId,actorId}=actor(request);
    const result=await db.transaction(async tx=>{
      await lock(tx,tenantId);
      const [prior]=await tx.select().from(items).where(and(...lane(tenantId),eq(items.itemType,receiptType),
        sql`${items.data}->>'reference' = ${data.reference}`)).limit(1);
      const command={start:data.start,through:data.through,reference:data.reference,reason:data.reason,sourceCases:JSON.stringify(data.cases)};
      if(prior){
        if(prior.createdByUserId===actorId&&Object.entries(command).every(([key,value])=>prior.data[key]===value))
          return {ok:true as const,receipt:{id:prior.id,...prior.data},replay:true};
        return fail(409,'That work-list review reference was already used.');
      }
      const now=new Date(),window=openPickupWindow(data.through,now);
      if(!window||window.start!==data.start)return fail(409,'The UTC date window changed. Open the current work list again.');
      const observed=await readQueue(tx,tenantId,window,8,data.cases.map(row=>row.id));
      if(!observed||observed.rows.length!==data.cases.length)return fail(409,'At least one reviewed case is no longer an outstanding pickup in this window.');
      const sealed=observed.rows.map(row=>describePickupWindowItem(row,observed.latest.get(row.id),plus(now,0)));
      if(!data.cases.every(request=>sealed.some(row=>matchesPickupWindowCase(request,row,window))))
        return fail(409,'A stock version or latest internal review changed. Reload before sealing this review.');
      const [receipt]=await tx.insert(items).values({
        tenantId,createdByUserId:actorId,moduleSlug:slug,itemType:receiptType,status:'recorded',title:'Reviewed pickup work list',
        data:{...command,reviewedOn:plus(now,0),caseCount:sealed.length,snapshot:JSON.stringify(sealed)},
      }).returning({id:items.id,data:items.data});
      await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_pickup_window_review_recorded',
        entityType:receiptType,entityId:receipt.id,metadata:{moduleSlug:slug,from:window.start,through:window.through,caseIds:sealed.map(row=>row.id)}});
      return {ok:true as const,receipt:{id:receipt.id,...receipt.data},replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send(result.receipt);
  });
}
