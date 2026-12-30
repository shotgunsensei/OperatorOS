import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,inArray,sql} from 'drizzle-orm';
import {consignmentCheckoutPricing} from '@operatoros/sdk/consignment-checkout-pricing';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {readConsignmentCheckoutLines,validateRecordedConsignmentTender} from './consignment.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='consignment',lane='consignment-return-finance-private',kind='return_finance_case_v1',path='/v1/modules/consignment/industry-operations/return-finance-cases';
const scope=(tenant:string,module=slug)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const int=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const text=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_RETURN_FINANCE_CASE==='1';
type Pin={stockId:string;stockVersion:number;receiptId:string;receiptVersion:number};
type Source=Pin&{sku:string;consignorId:string;saleOn:string;proceedsCents:number;reasons:string[];statementId:string|null;statementVersion:number|null;digest:string};
function pin(v:unknown):Pin|null{const p=exact(v,['stockId','stockVersion','receiptId','receiptVersion']);return p&&uuid(p.stockId)&&uuid(p.receiptId)&&int(p.stockVersion,1,2147483646)&&int(p.receiptVersion,1,2147483646)?{stockId:p.stockId,stockVersion:p.stockVersion,receiptId:p.receiptId,receiptVersion:p.receiptVersion}:null;}
async function source(tx:Tx,tenant:string,p:Pin):Promise<Source|null>{
 try{
  const [stock]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,p.stockId),eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled']))).limit(1);
  const [cart]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,p.receiptId),eq(items.itemType,'industry_v1:recorded_cart'),eq(items.status,'recorded'))).limit(1);
  if(!stock||!cart||stock.version!==p.stockVersion||cart.version!==p.receiptVersion||cart.version!==1||stock.data.checkoutReceiptId!==cart.id||stock.data.checkoutTenderRef!==cart.data.tenderReference||!uuid(stock.data.consignorId)||!day(stock.data.saleDate)||stock.data.saleDate!==cart.data.recordedOn||!text(stock.data.sku,1,48)||!int(stock.data.saleCents,1,99999999)||!int(cart.data.externalTaxCents,0,99999999))return null;
  const {sku,consignorId,saleDate:saleOn,saleCents:proceedsCents}=stock.data;
  const tags=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=upper(btrim(${sku}))`)).limit(2);
  if(tags.length!==1||tags[0].id!==stock.id)return null;
  if(typeof cart.data.receiptLines!=='string'||cart.data.receiptLines.length>6000)return null;
  const lines=JSON.parse(cart.data.receiptLines);if(!Array.isArray(lines)||lines.length<1||lines.length>8||lines.length!==cart.data.itemCount||new Set(lines.map(l=>l?.id)).size!==lines.length)return null;
  const requested=readConsignmentCheckoutLines(cart.data.itemRefs),pricing=consignmentCheckoutPricing(requested,cart.data.pricingReview);
  if(pricing.netLines.length!==lines.length||lines.some(l=>!l||!uuid(l.id)||!text(l.sku,1,48)||!int(l.proceedsCents,1,99999999)||!pricing.netLines.some(r=>r.id===l.id&&r.proceedsCents===l.proceedsCents))||pricing.proceedsCents!==cart.data.proceedsCents||pricing.taxCents!==undefined&&pricing.taxCents!==cart.data.externalTaxCents)return null;
  validateRecordedConsignmentTender(cart.data,pricing.proceedsCents);
  const line=lines.find(l=>l.id===stock.id);if(!line||line.sku!==sku||line.proceedsCents!==proceedsCents)return null;
  const statements=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed'),sql`${items.data}->>'consignorId'=${consignorId} AND ${items.data}->>'periodStart' <= ${saleOn} AND ${items.data}->>'periodThrough' >= ${saleOn}`)).limit(2);
  if(statements.length>1||statements.some(r=>r.version!==1||!day(r.data.periodStart)||!day(r.data.periodThrough)))return null;
  const statement=statements[0],reasons=[];
  if(cart.data.externalTaxCents!==0)reasons.push('taxed_checkout');
  if(typeof cart.data.drawerShiftId==='string')reasons.push('drawer_linked');
  if(stock.status==='settled')reasons.push('settled_stock');
  if(statement)reasons.push('closed_sale_period');
  if(!reasons.length)return null;
  const basis={stockId:p.stockId,stockVersion:p.stockVersion,receiptId:p.receiptId,receiptVersion:p.receiptVersion,sku,consignorId,saleOn,proceedsCents,reasons,statementId:statement?.id??null,statementVersion:statement?.version??null};
  return {...basis,digest:hash([tenant,basis,stock.status,cart.data.receiptLines,cart.data.recordedTenderCents,statement?.data??null])};
 }catch{return null;}
}
function parseSource(v:unknown):Source|null{
 const p=exact(v,['stockId','stockVersion','receiptId','receiptVersion','sku','consignorId','saleOn','proceedsCents','reasons','statementId','statementVersion','digest']);
 if(!p||!pin({stockId:p.stockId,stockVersion:p.stockVersion,receiptId:p.receiptId,receiptVersion:p.receiptVersion})||!text(p.sku,1,48)||!uuid(p.consignorId)||!day(p.saleOn)||!int(p.proceedsCents,1,99999999)||!digest(p.digest)||!Array.isArray(p.reasons)||p.reasons.length<1||p.reasons.length>4||new Set(p.reasons).size!==p.reasons.length||p.reasons.some(r=>!['taxed_checkout','drawer_linked','settled_stock','closed_sale_period'].includes(String(r)))||!(p.statementId===null&&p.statementVersion===null||uuid(p.statementId)&&p.statementVersion===1))return null;
 return p as Source;
}
type Open={commandId:string;source:Source;finding:'customer_requested_review'|'physical_tag_presented'|'external_refund_evidence_reported';observedOn:string;reference:string;reviewed:true};
function parseOpen(v:unknown):Open|null{const p=exact(v,['commandId','source','finding','observedOn','reference','reviewed']),s=p&&parseSource(p.source);if(!p||!s||!uuid(p.commandId)||!uuid(p.reference)||!day(p.observedOn)||p.observedOn<s.saleOn||!['customer_requested_review','physical_tag_presented','external_refund_evidence_reported'].includes(String(p.finding))||p.reviewed!==true)return null;return {commandId:p.commandId,source:s,finding:p.finding as Open['finding'],observedOn:p.observedOn,reference:p.reference,reviewed:true};}
const outcome=(v:unknown):v is 'finance_followup_required'|'not_a_return_request'=>v==='finance_followup_required'||v==='not_a_return_request';
type Decision={caseId:string;version:number;sourceDigest:string;reference:string;outcome:'finance_followup_required'|'not_a_return_request';reviewed:true};
function parseDecision(v:unknown):Decision|null{const p=exact(v,['caseId','version','sourceDigest','reference','outcome','reviewed']);if(!p||!uuid(p.caseId)||p.version!==1||!digest(p.sourceDigest)||!uuid(p.reference)||!outcome(p.outcome)||p.reviewed!==true)return null;return {caseId:p.caseId,version:1,sourceDigest:p.sourceDigest,reference:p.reference,outcome:p.outcome,reviewed:true};}
async function readCase(tx:Tx,t:string,row:Row){
 try{
  const c=parseOpen(JSON.parse(String(row.data.command))),d=row.data;
  if(!c||!uuid(row.createdByUserId)||d.commandId!==c.commandId||d.stockId!==c.source.stockId||d.receiptId!==c.source.receiptId||d.digest!==hash([t,row.createdByUserId,c])||!['open','reviewed'].includes(row.status)||row.version!==(row.status==='open'?1:2))return null;
  const events=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityId,row.id),eq(activityFeed.entityType,kind),eq(activityFeed.action,'consignment_return_finance_case_opened'))).limit(2);
  if(events.length!==1||events[0].userId!==row.createdByUserId||events[0].metadata?.digest!==d.digest)return null;
  let decision=null;
  if(row.status==='reviewed'){const decisionCommand=parseDecision(JSON.parse(String(d.decision)));if(!decisionCommand||decisionCommand.caseId!==row.id||decisionCommand.sourceDigest!==c.source.digest||!uuid(d.reviewerId)||row.createdByUserId===d.reviewerId||d.decisionDigest!==hash([t,d.reviewerId,decisionCommand]))return null;
   const reviews=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityId,row.id),eq(activityFeed.entityType,kind),eq(activityFeed.action,'consignment_return_finance_case_reviewed'))).limit(2);if(reviews.length!==1||reviews[0].userId!==d.reviewerId||reviews[0].metadata?.digest!==d.decisionDigest)return null;
   decision={outcome:decisionCommand.outcome,reference:decisionCommand.reference,reviewerId:d.reviewerId};
  }else if(d.decision!==undefined||d.reviewerId!==undefined||d.decisionDigest!==undefined)return null;
  const fresh=await source(tx,t,c.source);
  return {id:row.id,version:row.version,state:row.status,createdBy:row.createdByUserId,command:c,decision,sourceCurrent:fresh?.digest===c.source.digest};
 }catch{return null;}
}
/** Integrated counter-to-finance work queue. It records an actual observed request,
 * never a refund, tax reversal, physical custody acceptance, payable adjustment or payment. */
export function registerConsignmentReturnFinanceCase(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {t:a.tenantContext.tenantId,u:a.user.id};};
 app.post(path+'/prepare',{preHandler:write,bodyLimit:800},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const p=pin(r.body),{t}=actor(r);if(!p)return reply.code(400).send({error:'Choose the exact original stock and checkout revisions.'});
  const result=await db.transaction(tx=>source(tx,t,p),{isolationLevel:'repeatable read',accessMode:'read only'});
  return result?{source:result,writeEnabled:enabled()}:reply.code(409).send({error:'No exact finance-only return source is available. Use the applicable native return or recheck the source.'});
 });
 app.post(path,{preHandler:write,bodyLimit:3000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const c=parseOpen(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Confirm the exact original receipt line, observation and private reference.'});
  try{const result=await db.transaction(async tx=>{
   await lock(tx,t);const existing=await tx.select().from(items).where(and(...scope(t,lane),eq(items.itemType,kind),sql`(${items.data}->>'commandId'=${c.commandId} OR (${items.data}->>'stockId'=${c.source.stockId} AND ${items.data}->>'receiptId'=${c.source.receiptId}) OR ${items.data}->>'reference'=${c.reference})`)).limit(2);
   const d=hash([t,u,c]);if(existing.length){const row=existing[0],old=existing.length===1&&row.createdByUserId===u&&row.data.digest===d?await readCase(tx,t,row):null;return old?{status:200 as const,view:old}:null;}
   const fresh=await source(tx,t,c.source);if(!enabled()||!fresh||fresh.digest!==c.source.digest||c.observedOn>new Date().toISOString().slice(0,10))return null;
   const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:lane,itemType:kind,status:'open',createdByUserId:u,title:'Finance-only return request',data:{commandId:c.commandId,stockId:c.source.stockId,receiptId:c.source.receiptId,reference:c.reference,command:JSON.stringify(c),digest:d}}).returning();
   await tx.insert(activityFeed).values({tenantId:t,userId:u,action:'consignment_return_finance_case_opened',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug,digest:d}});
   const view=await readCase(tx,t,row);if(!view)throw Error('CASE_NOT_CONFIRMED');return {status:201 as const,view};
  });return result?reply.code(result.status).send(result.view):reply.code(409).send({error:'Original source changed, the case already exists, or finance case intake is not enabled.'});}
  catch{return reply.code(503).send({error:'Original case not confirmed; keep its reference for read-only recovery.'});}
 });
 app.get(path+'/own-receipt',{preHandler:read},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const q=exact(r.query,['commandId']),{t,u}=actor(r);if(!q||!uuid(q.commandId))return reply.code(400).send({error:'Choose the original command.'});
  const result=await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...scope(t,lane),eq(items.itemType,kind),eq(items.createdByUserId,u),sql`${items.data}->>'commandId'=${q.commandId}`)).limit(2);return rows.length===1?readCase(tx,t,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original case not found.'});
 });
 app.get(path,{preHandler:read},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['state','offset']),{t}=actor(r);
  if(!q||!['open','reviewed'].includes(String(q.state))||typeof q.offset!=='string'||! /^(?:0|[1-9][0-9]{0,4})$/.test(q.offset)||Number(q.offset)%25!==0)return reply.code(400).send({error:'Choose a current case queue page.'});
  const result=await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...scope(t,lane),eq(items.itemType,kind),eq(items.status,String(q.state)))).orderBy(items.createdAt,items.id).limit(26).offset(Number(q.offset));const cases=[];for(const row of rows.slice(0,25)){const view=await readCase(tx,t,row);if(!view)return null;cases.push(view);}return {cases,writeEnabled:enabled(),state:q.state,offset:Number(q.offset),nextOffset:rows.length>25?Number(q.offset)+25:null};},{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(409).send({error:'Case evidence cannot be verified. No partial case page is displayed.'});
 });
 app.post(path+'/review',{preHandler:write,bodyLimit:1000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const c=parseDecision(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Confirm the original case and independent review decision.'});
  try{const result=await db.transaction(async tx=>{await lock(tx,t);const [row]=await tx.select().from(items).where(and(...scope(t,lane),eq(items.id,c.caseId),eq(items.itemType,kind))).limit(1);if(!row||row.createdByUserId===u)return null;
   const view=await readCase(tx,t,row),d=hash([t,u,c]);if(!view||view.command.source.digest!==c.sourceDigest)return null;
   if(row.status==='reviewed')return row.data.reviewerId===u&&row.data.decisionDigest===d?{status:200 as const,view}:null;
   const duplicate=await tx.select({id:items.id}).from(items).where(and(...scope(t,lane),eq(items.itemType,kind),sql`(${items.data}->>'reference'=${c.reference} OR ${items.data}->>'decisionReference'=${c.reference})`)).limit(1);
   if(!enabled()||row.version!==c.version||view.sourceCurrent!==true||duplicate.length)return null;
   const [saved]=await tx.update(items).set({status:'reviewed',version:2,updatedAt:new Date(),data:{...row.data,reviewerId:u,decision:JSON.stringify(c),decisionDigest:d,decisionReference:c.reference}}).where(and(...scope(t,lane),eq(items.id,row.id),eq(items.itemType,kind),eq(items.status,'open'),eq(items.version,1))).returning();
   if(!saved)throw Error('CASE_REVIEW_NOT_CONFIRMED');
   await tx.insert(activityFeed).values({tenantId:t,userId:u,action:'consignment_return_finance_case_reviewed',entityType:kind,entityId:row.id,metadata:{moduleSlug:slug,digest:d}});
   const checked=await readCase(tx,t,saved);if(!checked)throw Error('CASE_REVIEW_NOT_CONFIRMED');return {status:201 as const,view:checked};
  });return result?reply.code(result.status).send(result.view):reply.code(409).send({error:'Independent reviewer, source revision, case status or unique review reference changed.'});}
  catch{return reply.code(503).send({error:'Review not confirmed. Reopen the exact original case instead of repeating the decision.'});}
 });
}
