import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {BATCH_CONDITIONS} from './consignment-batch-intake.js';
import {ownedIntakeBasisMatches,parseConsignmentOwnedIntake,type OwnedIntakeLine} from './consignment-owned-intake.js';

const slug='consignment';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const safeSku=/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/;
type Row={id:string;version:number;data:Record<string,unknown>};
export function projectIntakeReceipt(row:Row){
 const {receivedOn,itemCount,receiptRows,requestedRows}=row.data;
 if(!uuid.test(row.id)||!Number.isSafeInteger(row.version)||row.version<1||
   typeof receivedOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(receivedOn)||
   !Number.isFinite(Date.parse(receivedOn))||new Date(receivedOn).toISOString().slice(0,10)!==receivedOn||
   typeof itemCount!=='number'||!Number.isInteger(itemCount)||itemCount<1||itemCount>8||
   typeof receiptRows!=='string'||receiptRows.length>6000||typeof requestedRows!=='string'||requestedRows.length>6000)return null;
 try{
   const sealed=JSON.parse(receiptRows),requested=JSON.parse(requestedRows);
   if(!Array.isArray(sealed)||!Array.isArray(requested)||sealed.length!==itemCount||requested.length!==itemCount)return null;
   const ids=new Set<string>(),skus=new Set<string>();
   const lines=[];
   for(let index=0;index<sealed.length;index++){
     const line=sealed[index],original=requested[index];
     if(!line||!original||typeof line.id!=='string'||!uuid.test(line.id)||ids.has(line.id)||
       typeof line.sku!=='string'||!safeSku.test(line.sku)||skus.has(line.sku)||
       typeof line.askingCents!=='number'||!Number.isSafeInteger(line.askingCents)||line.askingCents<1||line.askingCents>99_999_999||
       !BATCH_CONDITIONS.some(condition=>condition===line.condition)||
       ['sku','askingCents','condition','title','category'].some(key=>line[key]!==original[key])||
       typeof line.title!=='string'||typeof line.category!=='string')return null;
     ids.add(line.id);skus.add(line.sku);
     lines.push({sku:line.sku as string,askingCents:line.askingCents as number,condition:line.condition as typeof BATCH_CONDITIONS[number]});
   }
   return {format:'consignment-intake-receipt-v1',receiptId:row.id,receiptVersion:row.version,receivedOn,itemCount,items:lines};
 }catch{return null;}
}
/** Historical shop-owned acquisition receipt: exact immutable request,
 * original owned children and original actor audit, not current inventory or
 * an accounting/settlement document. Later legitimate custody moves are OK. */
async function ownedDocument(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],tenantId:string,receiptId:string){
 const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
 const [row]=await tx.select().from(items).where(and(...lane,eq(items.id,receiptId),eq(items.itemType,'industry_v1:owned_intake'))).limit(1);
 if(!row)return {status:404 as const};const d=row.data;
 try{
  if(row.version!==1||row.status!=='recorded'||d.ownership!=='shop_owned'||typeof d.receivedOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(d.receivedOn)||new Date(d.receivedOn).toISOString().slice(0,10)!==d.receivedOn||String(d.acquiredOn)>d.receivedOn||typeof d.requestedRows!=='string'||typeof d.receiptRows!=='string'||d.receiptRows.length>5000)throw Error('SOURCE');
  const original=parseConsignmentOwnedIntake({reference:d.reference,acquiredOn:d.acquiredOn,ownershipBasis:d.ownershipBasis,rows:d.requestedRows,verified:true});
  if(!Object.entries(original).every(([k,v])=>d[k]===v))throw Error('SOURCE');
  const requested=JSON.parse(String(original.requestedRows)) as OwnedIntakeLine[],sealed=JSON.parse(d.receiptRows) as (OwnedIntakeLine&{id:string})[];
  if(!Array.isArray(sealed)||sealed.length!==requested.length||sealed.length!==d.itemCount||new Set(sealed.map(l=>l.id)).size!==sealed.length||!sealed.every((line,i)=>line&&uuid.test(line.id)&&Object.keys(line).length===7&&Object.entries(requested[i]).every(([k,v])=>line[k as keyof OwnedIntakeLine]===v)))throw Error('SOURCE');
  const stock=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:owned_stock_item'),inArray(items.id,sealed.map(l=>l.id))));
  if(stock.length!==sealed.length||!sealed.every(line=>{const child=stock.find(s=>s.id===line.id);return child&&child.createdByUserId===row.createdByUserId&&ownedIntakeBasisMatches(child,row.id,d,line);}))throw Error('SOURCE');
  const audit=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,row.id),eq(activityFeed.entityType,row.itemType),eq(activityFeed.action,'consignment_owned_intake_recorded'),eq(activityFeed.userId,row.createdByUserId))).limit(2);
  if(audit.length!==1||audit[0].metadata?.ownership!=='shop_owned'||JSON.stringify(audit[0].metadata?.itemIds)!==JSON.stringify(sealed.map(l=>l.id)))throw Error('SOURCE');
  return {status:200 as const,body:{format:'consignment-owned-acquisition-v1',receiptId:row.id,receiptVersion:1,reference:d.reference,acquiredOn:d.acquiredOn,receivedOn:d.receivedOn,ownershipBasis:d.ownershipBasis,itemCount:sealed.length,items:sealed.map((l,i)=>({id:l.id,...requested[i]}))}};
 }catch{return {status:409 as const};}
}
export function registerConsignmentIntakeReceipt(app:FastifyInstance,isManager:(r:unknown)=>boolean){
 app.get('/v1/modules/consignment/industry-operations/owned-intake-receipt/:receiptId',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');if(!isManager(request))return reply.code(403).send({error:'Acquisition receipts require existing manager access.'});
  const {receiptId}=request.params as {receiptId:string},q=(request.query??{}) as Record<string,unknown>;
  if(!uuid.test(receiptId)||Object.keys(q).length!==1||q.version!=='1')return reply.code(400).send({error:'Choose the original acquisition receipt revision.'});
  const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
  const result=await db.transaction(tx=>ownedDocument(tx,tenantId,receiptId),{isolationLevel:'repeatable read',accessMode:'read only'});
  return result.status===200?result.body:reply.code(result.status).send({error:'Exact original shop-owned acquisition evidence is unavailable. No document was prepared.'});
 });
 app.get('/v1/modules/consignment/industry-operations/intake-receipt/:receiptId',
   {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
     reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');
     if(!isManager(request))return reply.code(403).send({error:'Intake receipts require manager access.'});
     const {receiptId}=request.params as {receiptId:string};
     const query=(request.query??{}) as Record<string,unknown>;
     if(!uuid.test(receiptId)||Object.keys(query).length!==1||typeof query.version!=='string'||
       !/^[1-9]\d{0,9}$/.test(query.version)||Number(query.version)>2147483647)
       return reply.code(400).send({error:'Choose one original intake receipt and version.'});
     const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
     const [row]=await db.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(
       eq(items.id,receiptId),eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt),
       eq(items.status,'recorded'),eq(items.itemType,'industry_v1:batch_intake'),
     )).limit(1);
     if(!row)return reply.code(404).send({error:'Original batch intake receipt not found.'});
     const document=row.version===Number(query.version)?projectIntakeReceipt(row):null;
     if(!document)return reply.code(409).send({error:'Original intake evidence is incomplete or changed. Nothing was downloaded.'});
     return document;
   });
}
