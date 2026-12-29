import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentCsvCell} from './consignment-stock-csv.js';
import {consignmentReportWindow} from './consignment-stock-report.js';
import {BATCH_CONDITIONS} from './consignment-batch-intake.js';
import {parseOwnedMovement} from './consignment-owned-movement.js';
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
/** Follow every original physical event and its author audit, including the
 * ordered predecessor and exact old/new state. No physical presence is inferred. */
async function ownedCustodyDocument(tx:Parameters<Parameters<typeof db.transaction>[0]>[0],tenantId:string,stockId:string,version:number){
 const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
 const [stock]=await tx.select().from(items).where(and(...lane,eq(items.id,stockId),eq(items.itemType,'industry_v1:owned_stock_item'))).limit(1);
 if(!stock)return {status:404 as const};
 try{
  if(stock.version!==version||version>201||typeof stock.data.ownedIntakeId!=='string'||!uuid.test(stock.data.ownedIntakeId))throw Error('SOURCE');
  const source=await ownedDocument(tx,tenantId,stock.data.ownedIntakeId);
  if(source.status!==200)throw Error('SOURCE');
  const original=source.body.items.find(line=>line.id===stock.id);
  if(!original)throw Error('SOURCE');
  const events=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:owned_stock_movement'),sql`${items.data}->>'stockId'=${stock.id}`)).limit(201);
  if(events.length!==version-1)throw Error('SOURCE');
  const audits=events.length?await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityType,'industry_v1:owned_stock_movement'),eq(activityFeed.action,'consignment_owned_stock_action_recorded'),inArray(activityFeed.entityId,events.map(e=>e.id)))):[];
  if(audits.length!==events.length)throw Error('SOURCE');
  let previousId:string|null=null,state='received',bin=original.binCode,condition=original.condition;
  const history=[];
  for(let i=0;i<events.length;i++){
   const next=events.filter(e=>e.data.expectedVersion===i+1);
   if(next.length!==1)throw Error('SOURCE');
   const event=next[0],d=event.data;
   const command=parseOwnedMovement({stockId:d.stockId,intakeId:d.intakeId,expectedVersion:d.expectedVersion,expectedStatus:d.expectedStatus,expectedBin:d.expectedBin,expectedCondition:d.expectedCondition,action:d.action,destination:d.destination,condition:d.condition,reference:d.reference,reason:d.reason,verified:true});
   const nextState=d.action==='quarantine'?'quarantined':d.action==='release'?'received':d.action==='retire'?'retired':state;
   const audit=audits.filter(a=>a.entityId===event.id);
   if(event.status!=='recorded'||event.version!==1||event.createdByUserId===null||!Object.entries(command).every(([k,v])=>d[k]===v)||d.intakeId!==source.body.receiptId||d.sku!==original.sku||d.expectedStatus!==state||d.expectedBin!==bin||d.expectedCondition!==condition||d.previousMovementId!==previousId||d.newVersion!==i+2||d.newStatus!==nextState||typeof d.recordedOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(d.recordedOn)||new Date(d.recordedOn).toISOString().slice(0,10)!==d.recordedOn||audit.length!==1||audit[0].userId!==event.createdByUserId||audit[0].metadata?.stockId!==stock.id||audit[0].metadata?.intakeId!==source.body.receiptId||audit[0].metadata?.action!==d.action||audit[0].metadata?.newVersion!==i+2)throw Error('SOURCE');
   if(typeof d.destination!=='string'||typeof d.condition!=='string')throw Error('SOURCE');
   history.push({id:event.id,revision:i+2,reference:d.reference,action:d.action,fromBin:bin,fromCondition:condition,fromStatus:state,bin:d.destination,condition:d.condition,status:nextState,recordedOn:d.recordedOn});
   previousId=event.id;state=nextState;bin=d.destination;condition=d.condition;
  }
  if(stock.status!==state||stock.data.binCode!==bin||stock.data.condition!==condition||(stock.data.lastOwnedMovementId??null)!==previousId)throw Error('SOURCE');
  return {status:200 as const,body:{format:'consignment-owned-custody-v1',stockId,version,sku:original.sku,intakeId:source.body.receiptId,acquisitionReference:source.body.reference,acquiredOn:source.body.acquiredOn,originalBin:original.binCode,originalCondition:original.condition,status:state,bin,condition,history}};
 }catch{return {status:409 as const};}
}
export function registerConsignmentIntakeReceipt(app:FastifyInstance,isManager:(r:unknown)=>boolean){
 // Shop-owned acquisition aging is an operational stock review, never a
 // consignor payable, valuation, or sell-through estimate.
 for(const download of [false,true])app.get('/v1/modules/consignment/industry-operations/owned-stock-worklist'+(download?'.csv':''),{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');
  if(!isManager(request))return reply.code(403).send({error:'Owned stock worklists require manager access.'});
  const q=(request.query??{}) as Record<string,unknown>,today=new Date().toISOString().slice(0,10),range=Object.keys(q).length===(download?3:2)&&Object.keys(q).every(k=>['from','through','digest'].includes(k))?consignmentReportWindow(q.from,q.through,today):null;
  if(!range||(download?typeof q.digest!=='string'||!/^[a-f0-9]{64}$/.test(q.digest):q.digest!==undefined))return reply.code(400).send({error:'Choose a recorded acquisition period and exact reviewed worklist digest.'});
  const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
  const result=await db.transaction(async tx=>{
   const rows=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:owned_stock_item'),isNull(items.deletedAt),sql`${items.data}->>'acquiredOn' >= ${range.start}`,sql`${items.data}->>'acquiredOn' <= ${range.end}`)).orderBy(asc(sql`${items.data}->>'acquiredOn'`),asc(items.id)).limit(101);
   if(rows.length>100)return null;
   const lines=[];
   for(const row of rows){
    const sku=typeof row.data.sku==='string'?row.data.sku:'',duplicates=sku?await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),isNull(items.deletedAt),sql`upper(btrim(${items.data}->>'sku'))=${sku.trim().toUpperCase()}`)).limit(2):[];
    const proof=duplicates.length===1&&duplicates[0].id===row.id?await ownedCustodyDocument(tx,tenantId,row.id,row.version):null,base={id:row.id,version:row.version,sku,title:row.title};
    if(proof?.status!==200||proof.body.acquiredOn!==row.data.acquiredOn||typeof proof.body.acquiredOn!=='string'||proof.body.acquiredOn<range.start||proof.body.acquiredOn>range.end){lines.push({...base,verified:false,acquiredOn:null,ageDays:null,stage:null,bin:null,condition:null,lastEventOn:null});continue;}
    const d=proof.body,acquiredOn=String(d.acquiredOn),ageDays=Math.round((Date.parse(today)-Date.parse(acquiredOn))/86400000);
    lines.push({...base,verified:true,acquiredOn,ageDays,stage:d.status,bin:d.bin,condition:d.condition,lastEventOn:d.history.at(-1)?.recordedOn??null});
   }
   const counts={received:lines.filter(l=>l.verified&&l.stage==='received').length,quarantined:lines.filter(l=>l.verified&&l.stage==='quarantined').length,retired:lines.filter(l=>l.verified&&l.stage==='retired').length,unresolved:lines.filter(l=>!l.verified).length,active90:lines.filter(l=>l.verified&&l.stage==='received'&&Number(l.ageDays)>=90).length};
   const digest=createHash('sha256').update(JSON.stringify([tenantId,today,range,counts,lines])).digest('hex');
   return {asOf:today,range,counts,lines,digest};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  if(!result)return reply.code(409).send({error:'More than 100 recorded acquisitions match. Choose a smaller acquisition period; no partial worklist is produced.'});
  if(!download)return result;
  if(q.digest!==result.digest)return reply.code(409).send({error:'The current owned-stock worklist changed. Review the exact records again before exporting.'});
  const header=['snapshot_utc','stock_id','revision','sku','title','acquired_utc','age_days','recorded_state','recorded_bin','condition','last_movement_utc','custody_proof'];
  const csv=[header.map(consignmentCsvCell).join(','),...result.lines.map(l=>[result.asOf,l.id,l.version,l.sku,l.title,l.acquiredOn,l.ageDays,l.stage,l.bin,l.condition,l.lastEventOn,l.verified?'verified retained history':'unresolved custody'].map(consignmentCsvCell).join(','))].join('\r\n')+'\r\n';
  return reply.header('Content-Disposition','attachment; filename="owned-stock-worklist.csv"').type('text/csv; charset=utf-8').send(csv);
 });

 app.get('/v1/modules/consignment/industry-operations/owned-custody-document/:stockId',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');if(!isManager(request))return reply.code(403).send({error:'Custody documents require existing manager access.'});
  const {stockId}=request.params as {stockId:string},q=(request.query??{}) as Record<string,unknown>;
  if(!uuid.test(stockId)||Object.keys(q).length!==1||typeof q.version!=='string'||!/^\d{1,10}$/.test(q.version)||Number(q.version)<1||Number(q.version)>2147483647)return reply.code(400).send({error:'Choose the exact current owned stock revision.'});
  const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
  const result=await db.transaction(tx=>ownedCustodyDocument(tx,tenantId,stockId,Number(q.version)),{isolationLevel:'repeatable read',accessMode:'read only'});
  return result.status===200?result.body:reply.code(result.status).send({error:'The complete original physical movement chain cannot be verified at this revision. No document was prepared.'});
 });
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
