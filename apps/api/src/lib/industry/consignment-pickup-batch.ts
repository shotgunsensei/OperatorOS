import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentContract,validateConsignmentCustodyDates} from './consignment.js';
import {custodyQueueFacts} from './consignment-pickup-queue.js';
import {freezeConsignmentCustodyTerms,readFrozenCustodyTerms} from './consignment-custody-terms.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='consignment',lane='consignment-pickup-batch-private',kind='pickup_batch_receipt_v1',donationKind='donation_batch_receipt_v1',path='/v1/modules/consignment/industry-operations/pickup-batch';
const scope=(tenant:string,module:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const object=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const tagKey=(s:string)=>s.trim().toUpperCase();
const bounded=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
type Line={id:string;version:number;sku:string};
type Command={requestId:string;consignorId:string;bin:string|null;bins?:Record<string,string>;handoffOn:string;handoffReference:string;handoffRecipient:string;selection:Line[];donationAuthorization?:string};
export const consignmentDonationBatchEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_DONATION_BATCH==='1';
const binPattern=/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/;
const lineBin=(c:Command,id:string)=>c.bins?.[id]??c.bin;
type Evidence=Line&{bin?:string;noticeOn:string;due:string;termsId:string;binTransferId:string;title:string;expiresOn?:string;noticeReference?:string;termsReference?:string};
function parse(raw:unknown,allowSingle=false,multi=false):Command|null{
 const donation=!!raw&&typeof raw==='object'&&Object.hasOwn(raw,'donationAuthorization');
 if(!object(raw,['requestId','consignorId',multi?'bins':'bin','handoffOn','handoffReference','handoffRecipient','selection',...(donation?['donationAuthorization']:[])])||!uuid(raw.requestId)||!uuid(raw.consignorId)||(!multi&&(typeof raw.bin!=='string'||!binPattern.test(raw.bin)))||typeof raw.handoffOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(raw.handoffOn)||!bounded(raw.handoffReference,90)||!bounded(raw.handoffRecipient,80)||!Array.isArray(raw.selection)||raw.selection.length<(allowSingle&&!donation?1:2)||raw.selection.length>8)return null;
 if(donation&&(multi||!bounded(raw.donationAuthorization,90)))return null;
 const selection:Line[]=[];
 for(const line of raw.selection){if(!object(line,['id','version','sku'])||!uuid(line.id)||typeof line.version!=='number'||!Number.isSafeInteger(line.version)||line.version<1||line.version>2147483646||!bounded(line.sku,48))return null;selection.push({id:line.id,version:line.version,sku:line.sku});}
 if(new Set(selection.map(x=>x.id)).size!==selection.length||new Set(selection.map(x=>tagKey(x.sku))).size!==selection.length)return null;
 const base={requestId:raw.requestId,consignorId:raw.consignorId,handoffOn:raw.handoffOn,handoffReference:raw.handoffReference,handoffRecipient:raw.handoffRecipient,selection};if(multi){const b=raw.bins;if(!object(b,selection.map(l=>l.id))||!Object.values(b).every(v=>typeof v==='string'&&binPattern.test(v))||new Set(Object.values(b)).size<2)return null;const bins=Object.fromEntries(selection.map(l=>[l.id,String(b[l.id])]));return {requestId:base.requestId,consignorId:base.consignorId,bin:null,...{bins},handoffOn:base.handoffOn,handoffReference:base.handoffReference,handoffRecipient:base.handoffRecipient,selection};}return {requestId:base.requestId,consignorId:base.consignorId,bin:String(raw.bin),handoffOn:base.handoffOn,handoffReference:base.handoffReference,handoffRecipient:base.handoffRecipient,selection,...(donation?{donationAuthorization:String(raw.donationAuthorization)}:{})};
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const seal=(tenant:string,actor:string,command:Command,evidence:Evidence[],previewDigest:string)=>hash({tenant,actor,command,evidence,previewDigest});
function receiptView(row:Row,tenant:string,actor:string){
 if(row.status!=='recorded'||row.version!==1||row.createdByUserId!==actor||typeof row.data.command!=='string'||typeof row.data.evidence!=='string'||typeof row.data.previewDigest!=='string')return null;
 try{const raw=JSON.parse(row.data.command),multi=!!raw&&Object.hasOwn(raw,'bins');if(multi&&raw.bin!==null)return null;const {bin:_,...multiWire}=raw;const command=parse(multi?multiWire:raw,true,multi),evidence=JSON.parse(row.data.evidence) as Evidence[];
 if(!command||row.itemType!==(command.donationAuthorization?donationKind:kind)||row.data.requestId!==command.requestId||!Array.isArray(evidence)||evidence.length!==command.selection.length||evidence.some((line,i)=>line.id!==command.selection[i].id||line.version!==command.selection[i].version||line.sku!==command.selection[i].sku||command.bins&&line.bin!==lineBin(command,line.id))||row.data.seal!==seal(tenant,actor,command,evidence,row.data.previewDigest))return null;
 return {tenantId:tenant,receiptId:row.id,requestId:command.requestId,consignorId:command.consignorId,bin:command.bin,...(command.bins?{bins:command.bins}:{}),handoffOn:command.handoffOn,previewDigest:row.data.previewDigest,...(command.donationAuthorization?{disposition:'donated',donationAuthorization:command.donationAuthorization}:{}),lines:evidence.map(line=>({...line,resultingVersion:line.version+1}))};
 }catch{return null;}
}
async function sources(tx:Tx,tenant:string,actor:string,command:Command){
 const native=scope(tenant,slug),today=new Date().toISOString().slice(0,10);
 const [party]=await tx.select({id:items.id}).from(items).where(and(...native,eq(items.itemType,'industry_v1:consignor'),eq(items.id,command.consignorId))).limit(1);
 if(!party)return null;
 const key=sql<string>`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))`;
 const rows=await tx.select().from(items).where(and(...native,inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),inArray(key,command.selection.map(x=>tagKey(x.sku))))).limit(command.selection.length+1);
 if(rows.length!==command.selection.length)return null;
 const used=await tx.select({id:items.id}).from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['picked_up','donated']),sql`lower(${items.data}->>'handoffReference')=lower(${command.handoffReference})`)).limit(1);
 if(used.length)return null;
 const evidence:Evidence[]=[],updates:Array<{stock:Row;data:ReturnType<typeof consignmentContract.stock_item.parse>}>=[];
 for(const line of command.selection){
  const matches=rows.filter(r=>typeof r.data.sku==='string'&&tagKey(r.data.sku)===tagKey(line.sku)),stock=matches[0];
  if(matches.length!==1||stock.itemType!=='industry_v1:stock_item'||stock.id!==line.id||stock.data.sku!==line.sku||stock.data.consignorId!==command.consignorId||stock.data.binCode!==lineBin(command,line.id)||!uuid(stock.data.binTransferId)||!uuid(stock.data.custodyTermsId))return null;
  const facts=custodyQueueFacts(stock,line.version,today);if(!facts)return null;
  const [movement]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:bin_transfer'),eq(items.id,stock.data.binTransferId),eq(items.status,'recorded'))).limit(1);
  const [terms]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:custody_terms'),eq(items.id,stock.data.custodyTermsId),eq(items.status,'recorded'))).limit(1);
  if(!movement||movement.data.stockId!==stock.id||movement.data.sku!==stock.data.sku||movement.data.destination!==lineBin(command,line.id)||!terms||terms.data.consignorId!==command.consignorId)return null;
  try{const frozen=readFrozenCustodyTerms(stock.data.custodyTermsId,stock.data.custodyTermsSnapshot);
   if(terms.version!==1||movement.version!==1||freezeConsignmentCustodyTerms(terms.id,terms.data,frozen.intakeOn)!==stock.data.custodyTermsSnapshot)return null;
   if(command.donationAuthorization&&(!frozen.donationAllowed||command.handoffOn<frozen.expiresOn||typeof terms.data.sourceReference!=='string'||command.donationAuthorization.toUpperCase()===terms.data.sourceReference.toUpperCase()||typeof stock.data.noticeReference!=='string'))return null;
   const data=consignmentContract.stock_item.parse({...stock.data,handoffOn:command.handoffOn,handoffReference:command.handoffReference,handoffRecipient:command.handoffRecipient,...(command.donationAuthorization?{donationAuthorization:command.donationAuthorization}:{})});
   const next={status:command.donationAuthorization?'donated':'picked_up',data};validateConsignmentCustodyDates(next,today);consignmentContract.stock_item.validateState(next,stock);
   evidence.push({...line,...(command.bins?{bin:lineBin(command,line.id)!}:{}),noticeOn:facts.noticeOn,due:facts.due,termsId:stock.data.custodyTermsId,binTransferId:stock.data.binTransferId,title:stock.title,...(command.donationAuthorization?{expiresOn:frozen.expiresOn,noticeReference:String(stock.data.noticeReference),termsReference:String(terms.data.sourceReference)}:{})});updates.push({stock,data});
  }catch{return null;}
 }
 const previewDigest=hash({tenant,actor,command,evidence,stocks:updates.map(x=>x.stock.data)});
 return {evidence,updates,previewDigest};
}
const actor=(request:unknown)=>{const r=request as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:r.tenantContext.tenantId,actorId:r.user.id};};
export function registerConsignmentPickupBatch(app:FastifyInstance,isManager:(r:unknown)=>boolean,lock:(tx:Tx,tenant:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 const fail={error:'The exact pickup evidence changed or could not be verified. No batch was recorded.'};
 // Real customer-at-counter retrieval: complete, same-consignor current
 // withdrawn stock, with retained original notice, terms and location proof.
 app.get('/v1/modules/consignment/industry-operations/pickup-retrieval/:consignorId',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Manager access required.'});
  const {tenant}=actor(request),{consignorId}=request.params as {consignorId:string},q=(request.query??{}) as Record<string,unknown>;
  if(!uuid(consignorId)||Object.keys(q).length!==1||typeof q.version!=='string'||!/^\d{1,10}$/.test(q.version)||Number(q.version)<1||Number(q.version)>2147483647)return reply.code(400).send({error:'Choose the exact current consignor reference.'});
  const result=await db.transaction(async tx=>{
   const native=scope(tenant,slug),today=new Date().toISOString().slice(0,10),[party]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:consignor'),eq(items.id,consignorId),eq(items.version,Number(q.version)))).limit(1);
   if(!party||party.status!=='active'||!bounded(party.data.reference,80))return null;
   const stock=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),eq(items.status,'withdrawn'),sql`${items.data}->>'consignorId'=${consignorId}`)).orderBy(asc(items.id)).limit(51);
   if(stock.length>50)return null;const lines=[];
   for(const row of stock){
    const sku=typeof row.data.sku==='string'?row.data.sku:'',base={id:row.id,version:row.version,title:row.title,sku},facts=custodyQueueFacts(row,row.version,today),tags=sku?await tx.select({id:items.id}).from(items).where(and(...native,inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${tagKey(sku)}`)).limit(2):[];
    let state:'ready'|'unassigned'|'unresolved'='unresolved',location:string|null=null;
    if(facts&&tags.length===1&&tags[0].id===row.id&&uuid(row.data.custodyTermsId)){
     const [terms]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:custody_terms'),eq(items.id,row.data.custodyTermsId),eq(items.status,'recorded'))).limit(1);
     try{
      const frozen=readFrozenCustodyTerms(row.data.custodyTermsId,row.data.custodyTermsSnapshot);
      if(!terms||terms.version!==1||terms.data.consignorId!==consignorId||freezeConsignmentCustodyTerms(terms.id,terms.data,frozen.intakeOn)!==row.data.custodyTermsSnapshot)throw Error('SOURCE');
      if(row.data.binCode==null&&row.data.binTransferId==null){
       const [past]=await tx.select({id:items.id}).from(items).where(and(...native,eq(items.itemType,'industry_v1:bin_transfer'),sql`${items.data}->>'stockId'=${row.id}`)).limit(1);
       if(!past)state='unassigned';
      }else if(typeof row.data.binCode==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(row.data.binCode)&&uuid(row.data.binTransferId)){
       const [m]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:bin_transfer'),eq(items.id,row.data.binTransferId),eq(items.status,'recorded'))).limit(1);
       if(m&&m.version===1&&m.data.stockId===row.id&&m.data.sku===sku&&m.data.destination===row.data.binCode&&(m.data.stageAtMove==='withdrawn'&&m.data.newVersion===row.version||['received','on_floor'].includes(String(m.data.stageAtMove))&&m.data.newVersion===row.version-1)){state='ready';location=row.data.binCode;}
      }
     }catch{/* Withhold unresolved source facts. */}
    }
    lines.push({...base,state,bin:location,pickupDueOn:state==='unresolved'?null:facts?.due??null,noticeOn:state==='unresolved'?null:facts?.noticeOn??null});
   }
   lines.sort((a,b)=>(a.bin??'~').localeCompare(b.bin??'~')||a.sku.localeCompare(b.sku)||a.id.localeCompare(b.id));
   const body={consignorId,consignorVersion:party.version,consignorTitle:party.title,consignorReference:party.data.reference,asOf:today,lines};
   return {...body,digest:hash([tenant,body])};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(409).send({error:'Current consignor changed or more than 50 outstanding tags require individual retrieval review. No incomplete checklist was prepared.'});
 });

 app.get(path,{preHandler:guards},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Pickup confirmation requires a manager.'});
  const {tenant,actorId}=actor(request),q=request.query;
  if(object(q,['stockId','stockVersion'])){
   const stockId=q.stockId,stockVersion=typeof q.stockVersion==='string'&&/^\d{1,10}$/.test(q.stockVersion)?Number(q.stockVersion):0;
   if(!uuid(stockId)||!Number.isSafeInteger(stockVersion)||stockVersion<2||stockVersion>2147483647)return reply.code(400).send({error:'Scan the exact recorded custody item.'});
   const found=await db.transaction(async tx=>{
    const [stock]=await tx.select().from(items).where(and(...scope(tenant,slug),eq(items.itemType,'industry_v1:stock_item'),eq(items.id,stockId),eq(items.version,stockVersion),inArray(items.status,['picked_up','donated']))).limit(1);
    if(!stock)return null;
    const events=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.userId,actorId),eq(activityFeed.entityType,'industry_v1:stock_item'),eq(activityFeed.entityId,stockId),eq(activityFeed.action,'consignment_industry_updated'),sql`${activityFeed.metadata}->>'version'=${String(stockVersion)}`,sql`${activityFeed.metadata}->>'status'=${stock.status}`,sql`${activityFeed.metadata}->>'pickupBatchReceiptId' IS NOT NULL`)).limit(2);
    const receiptId=events.length===1?events[0].metadata?.pickupBatchReceiptId:null;
    if(!uuid(receiptId))return null;
    const [row]=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.id,receiptId),inArray(items.itemType,[kind,donationKind]))).limit(1);
    const view=row?receiptView(row,tenant,actorId):null;
    return view&&view.consignorId===stock.data.consignorId&&(view.bins?.[stockId]??view.bin)===stock.data.binCode&&view.handoffOn===stock.data.handoffOn&&((view.disposition==='donated')===(stock.status==='donated'))&&view.lines.filter(line=>line.id===stockId&&line.sku===stock.data.sku&&line.resultingVersion===stockVersion).length===1?view:null;
   },{isolationLevel:'repeatable read',accessMode:'read only'});
   return found??reply.code(404).send({error:'Exact receipt not available. This check did not change stock.'});
  }
  if(!object(q,['requestId'])||!uuid(q.requestId))return reply.code(400).send({error:'Enter the exact original request.'});
  const rows=await db.select().from(items).where(and(...scope(tenant,lane),inArray(items.itemType,[kind,donationKind]),sql`${items.data}->>'requestId'=${q.requestId}`)).limit(2);
  const view=rows.length===1?receiptView(rows[0],tenant,actorId):null;return view??reply.code(404).send({error:'Exact receipt not available. This check did not change stock.'});
 });
 for(const mode of ['batch','single','multi'] as const){const single=mode==='single',multi=mode==='multi';const operation=multi?path.replace(/-batch$/,'-multi-bin'):single?path.replace(/-batch$/,'-single'):path;
 app.post(operation+'/preview',{preHandler:guards,bodyLimit:6000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Pickup confirmation requires a manager.'});
  const {tenant,actorId}=actor(request),command=parse(request.body,single,multi);if(!command||single&&(command.selection.length!==1||command.donationAuthorization))return reply.code(400).send({error:single?'Choose one exact undonated pickup in its named bin.':'Choose two to eight exact pickups in the same named bin.'});
  if(command.donationAuthorization&&!consignmentDonationBatchEnabled())return reply.code(409).send({error:'Reviewed donation batches are not enabled.'});
  const basis=await db.transaction(async tx=>{await lock(tx,tenant);return sources(tx,tenant,actorId,command);});
  return basis?{tenantId:tenant,requestId:command.requestId,consignorId:command.consignorId,bin:command.bin,...(command.bins?{bins:command.bins}:{}),...(command.donationAuthorization?{disposition:'donated',donationAuthorization:command.donationAuthorization}:{}),lines:basis.evidence,previewDigest:basis.previewDigest}:reply.code(409).send(fail);
 });
 app.post(operation,{preHandler:guards,bodyLimit:7000},async(request,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!isManager(request))return reply.code(403).send({error:'Pickup confirmation requires a manager.'});
  const {tenant,actorId}=actor(request),raw=request.body;
  if(!object(raw,['command','previewDigest','confirmed'])||raw.confirmed!==true||typeof raw.previewDigest!=='string'||! /^[a-f0-9]{64}$/.test(raw.previewDigest))return reply.code(400).send({error:'Review the exact physical handback before confirmation.'});
  const command=parse(raw.command,single,multi),previewDigest=raw.previewDigest;if(!command||single&&(command.selection.length!==1||command.donationAuthorization))return reply.code(400).send({error:'Invalid pickup batch.'});
  const result=await db.transaction(async tx=>{
   await lock(tx,tenant);
   const prior=await tx.select().from(items).where(and(...scope(tenant,lane),inArray(items.itemType,[kind,donationKind]),sql`${items.data}->>'requestId'=${command.requestId}`)).limit(2);
   if(prior.length){const view=prior.length===1?receiptView(prior[0],tenant,actorId):null;return view&&prior[0].data.command===JSON.stringify(command)&&prior[0].data.previewDigest===previewDigest?{status:200 as const,view}:{status:409 as const};}
   if(command.donationAuthorization&&!consignmentDonationBatchEnabled())return {status:409 as const};
   const status=command.donationAuthorization?'donated':'picked_up',receiptKind=command.donationAuthorization?donationKind:kind;
   const basis=await sources(tx,tenant,actorId,command);if(!basis||basis.previewDigest!==previewDigest)return {status:409 as const};
   for(const {stock,data} of basis.updates){const [updated]=await tx.update(items).set({status,data,version:stock.version+1,updatedAt:new Date()}).where(and(...scope(tenant,slug),eq(items.itemType,'industry_v1:stock_item'),eq(items.id,stock.id),eq(items.status,'withdrawn'),eq(items.version,stock.version))).returning({id:items.id});if(!updated)throw new Error('Atomic pickup conflict');}
   const [receipt]=await tx.insert(items).values({tenantId:tenant,createdByUserId:actorId,moduleSlug:lane,itemType:receiptKind,status:'recorded',title:command.donationAuthorization?'Reviewed donation batch':'Reviewed pickup batch',data:{requestId:command.requestId,command:JSON.stringify(command),evidence:JSON.stringify(basis.evidence),seal:seal(tenant,actorId,command,basis.evidence,previewDigest),previewDigest}}).returning();
   await tx.insert(activityFeed).values([...basis.updates.map(({stock})=>({tenantId:tenant,userId:actorId,action:'consignment_industry_updated',entityType:stock.itemType,entityId:stock.id,metadata:{moduleSlug:slug,from:'withdrawn',status,version:stock.version+1,pickupBatchReceiptId:receipt.id}})),{tenantId:tenant,userId:actorId,action:command.donationAuthorization?'consignment_donation_batch_recorded':'consignment_pickup_batch_recorded',entityType:receiptKind,entityId:receipt.id,metadata:{moduleSlug:slug,count:basis.updates.length}}]);
   const view=receiptView(receipt,tenant,actorId);if(!view)throw new Error('Invalid pickup receipt');return {status:201 as const,view};
  });return 'view' in result?reply.code(result.status).send(result.view):reply.code(result.status).send(fail);
 }); }
}
