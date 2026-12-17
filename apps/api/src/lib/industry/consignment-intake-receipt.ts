import type {FastifyInstance} from 'fastify';
import {and,eq,isNull} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {BATCH_CONDITIONS} from './consignment-batch-intake.js';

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
export function registerConsignmentIntakeReceipt(app:FastifyInstance,isManager:(r:unknown)=>boolean){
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
