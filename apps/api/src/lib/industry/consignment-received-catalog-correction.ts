import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentContract} from './consignment.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',privateLane='consignment-catalog-correction-private',kind='catalog_received_correction_v1',path='/v1/modules/consignment/industry-operations/received-catalog-correction';
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_RECEIVED_CATALOG_CORRECTION==='1';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=99_999_999;
const text=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const scope=(tenantId:string,module=slug)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const hash=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
type Command={stockId:string;version:number;sku:string;originalTitle:string;originalAskingCents:number;title:string;askingCents:number;reference:string;reason:string};
const fields=['stockId','version','sku','originalTitle','originalAskingCents','title','askingCents','reference','reason'];
function parse(v:unknown):Command|null{const c=exact(v,fields);if(!c||!id(c.stockId)||typeof c.version!=='number'||!Number.isSafeInteger(c.version)||c.version<1||c.version>=2147483647||!text(c.sku,1,48)||!text(c.originalTitle,1,200)||!cents(c.originalAskingCents)||!text(c.title,1,160)||!cents(c.askingCents)||!text(c.reference,3,80)||!text(c.reason,10,160)||c.originalTitle===c.title&&c.originalAskingCents===c.askingCents)return null;return Object.fromEntries(fields.map(k=>[k,c[k]])) as Command;}
function view(row:typeof items.$inferSelect,tenant:string,user:string){try{const command=parse(JSON.parse(String(row.data.command)));if(!command||row.createdByUserId!==user||row.status!=='recorded'||row.version!==1||row.data.digest!==hash([tenant,user,command])||row.data.newVersion!==command.version+1)return null;return {receiptId:row.id,stockId:command.stockId,sku:command.sku,priorVersion:command.version,newVersion:command.version+1,title:command.title,askingCents:command.askingCents,reference:command.reference};}catch{return null;}}
const batchKind='catalog_received_correction_batch_v1';
async function correct(tx:Tx,tenant:string,user:string,c:Command,digest:string){
 const rows=await tx.select().from(items).where(and(...scope(tenant),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))=${c.sku.toUpperCase()}`)).limit(2);const stock=rows[0];if(rows.length!==1||!stock||stock.itemType!=='industry_v1:stock_item'||stock.id!==c.stockId||stock.version!==c.version||stock.status!=='received'||stock.title!==c.originalTitle||stock.data.sku!==c.sku||stock.data.askingPriceCents!==c.originalAskingCents||stock.data.batchIntakeId||stock.data.intakeSplitExceptionId||stock.data.binTransferId||stock.data.holdBy||stock.data.checkoutReceiptId||stock.data.saleCents!==null)throw Error('EXACT_CATALOG');
 const data={...stock.data,askingPriceCents:c.askingCents},validated=consignmentContract.stock_item.parse(data);consignmentContract.stock_item.validateState({status:'received',data:validated},stock);
 const [updated]=await tx.update(items).set({title:c.title,data,version:stock.version+1,updatedAt:new Date()}).where(and(...scope(tenant),eq(items.itemType,stock.itemType),eq(items.id,stock.id),eq(items.version,stock.version))).returning({id:items.id});if(!updated)throw Error('EXACT_CATALOG');
 const [receipt]=await tx.insert(items).values({tenantId:tenant,moduleSlug:privateLane,itemType:kind,status:'recorded',title:'Reviewed receiving catalog correction',createdByUserId:user,data:{command:JSON.stringify(c),digest,reference:c.reference,newVersion:stock.version+1}}).returning();await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_received_catalog_corrected',entityType:stock.itemType,entityId:stock.id,metadata:{moduleSlug:slug,version:stock.version+1,receiptId:receipt.id}});const v=view(receipt,tenant,user);if(!v)throw Error('EXACT_CATALOG'); return v;
}
type Batch={reference:string;reason:string;lines:Command[]};
function parseBatch(raw:unknown):Batch|null{
 const b=exact(raw,['reference','reason','lines','reviewed']);
 if(!b||b.reviewed!==true||!text(b.reference,3,65)||!text(b.reason,10,160)||!Array.isArray(b.lines)||b.lines.length<2||b.lines.length>8)return null;
 const reference=b.reference,reason=b.reason,lines:Command[]=[];
 for(const [i,rawLine] of b.lines.entries()){const line=exact(rawLine,fields.filter(k=>k!=='reference'&&k!=='reason'));if(!line)return null;const parsed=parse({...line,reference:reference+'/TAG-'+(i+1),reason});if(!parsed)return null;lines.push(parsed);}
 if(new Set(lines.map(l=>l.stockId)).size!==lines.length||new Set(lines.map(l=>l.sku.trim().toUpperCase())).size!==lines.length)return null;
 return {reference,reason,lines};
}
async function batchView(tx:Tx,tenant:string,user:string,row:typeof items.$inferSelect){
 try{
  const b=JSON.parse(String(row.data.command)) as Batch,ids=JSON.parse(String(row.data.children));
  if(row.createdByUserId!==user||row.status!=='recorded'||row.version!==1||row.data.digest!==hash([tenant,user,b])||!Array.isArray(b.lines)||b.lines.length<2||b.lines.length>8||!Array.isArray(ids)||ids.length!==b.lines.length||!ids.every(id)||new Set(ids).size!==ids.length)return null;
  const children=await tx.select().from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,kind),inArray(items.id,ids)));
  const lines=b.lines.map((c,i)=>{const child=children.find(x=>x.id===ids[i]);return child&&child.data.digest===hash([tenant,user,c])?view(child,tenant,user):null;});
  return lines.every(Boolean)?{receiptId:row.id,reference:b.reference,lines}:null;
 }catch{return null;}
}
export function registerConsignmentReceivedCatalogCorrection(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id};};
 app.get(path+'/readiness',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});return {writeEnabled:enabled()};});
 app.get(path+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['reference']);if(!q||!text(q.reference,3,80))return reply.code(400).send({error:'Use exact correction reference.'});const {tenant,user}=actor(r),rows=await db.select().from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,kind),sql`lower(${items.data}->>'reference')=lower(${q.reference})`)).limit(2);const result=rows.length===1?view(rows[0],tenant,user):null;return result??reply.code(404).send({error:'Exact original correction unavailable.'});});
 app.get(path+'/batch-receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['reference']);if(!q||!text(q.reference,3,65))return reply.code(400).send({error:'Use exact batch correction reference.'});const {tenant,user}=actor(r),result=await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,batchKind),sql`lower(${items.data}->>'reference')=lower(${q.reference})`)).limit(2);return rows.length===1?batchView(tx,tenant,user,rows[0]):null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Original batch unavailable.'});});
 app.post(path+'/batch',{preHandler:guards,bodyLimit:12000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const b=parseBatch(r.body);if(!b)return reply.code(400).send({error:'Review two to eight unique original receiving tags and corrected catalog values.'});const {tenant,user}=actor(r),digest=hash([tenant,user,b]);
  try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await tx.select().from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,batchKind),sql`lower(${items.data}->>'reference')=lower(${b.reference})`)).limit(2);if(prior.length){const saved=prior.length===1&&prior[0].data.digest===digest?await batchView(tx,tenant,user,prior[0]):null;if(!saved)throw Error('EXACT_CATALOG');return {status:200,body:saved};}
   if(!enabled())throw Error('EXACT_CATALOG');
   const children:string[]=[];for(const c of b.lines){const priorChild=await tx.select({id:items.id}).from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,kind),sql`lower(${items.data}->>'reference')=lower(${c.reference})`)).limit(1);if(priorChild.length)throw Error('EXACT_CATALOG');const v=await correct(tx,tenant,user,c,hash([tenant,user,c]));children.push(v.receiptId);}
   const [receipt]=await tx.insert(items).values({tenantId:tenant,moduleSlug:privateLane,itemType:batchKind,status:'recorded',title:'Reviewed receiving catalog work batch',createdByUserId:user,data:{command:JSON.stringify(b),digest,reference:b.reference,children:JSON.stringify(children)}}).returning();const v=await batchView(tx,tenant,user,receipt);if(!v)throw Error('EXACT_CATALOG');return {status:201,body:v};
  });return reply.code(result.status).send(result.body);}catch{return reply.code(409).send({error:'One original receiving record, evidence or reference changed, or corrections are disabled. No new batch was recorded.'});}
 });
 app.post(path,{preHandler:guards,bodyLimit:3000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const body=exact(r.body,['correction','reviewed']),c=body?.reviewed===true?parse(body.correction):null;if(!c)return reply.code(400).send({error:'Review exact original receiving catalog title, price and correction evidence.'});const {tenant,user}=actor(r),digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const existing=await tx.select().from(items).where(and(...scope(tenant,privateLane),eq(items.itemType,kind),sql`lower(${items.data}->>'reference')=lower(${c.reference})`)).limit(2);if(existing.length){const v=existing.length===1&&existing[0].data.digest===digest?view(existing[0],tenant,user):null;if(!v)throw Error('EXACT_CATALOG');return {status:200,body:v};}if(!enabled())throw Error('EXACT_CATALOG');
 const v=await correct(tx,tenant,user,c,digest);return {status:201,body:v};});return reply.code(result.status).send(result.body);}catch{return reply.code(409).send({error:'Original receiving stock, price, title or evidence changed, or correction is disabled. No new correction was recorded.'});}
 });
}
