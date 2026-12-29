import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseConsignmentMarkdownBatchApply,parseConsignmentMarkdownWithdrawal,withdrawConsignmentMarkdown,parseConsignmentMarkdownBatch,scheduleConsignmentMarkdownBatch} from './consignment-markdowns.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',lane='consignment-markdown-withdrawal-private',kind='markdown_batch_withdrawal_v1',path='/v1/modules/consignment/industry-operations/markdown-batch-withdrawal';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(tenant:string,module=slug)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const conflict=()=>Error('MARKDOWN_BATCH_WITHDRAWAL_CHANGED');
function parse(raw:unknown):Record<string,string|number|boolean|null>&{withdrawalReference:string;reason:string}{
 const r=exact(raw,['batchId','expectedBatchVersion','requestId','effectiveOn','reference','expectedLines','expectedPlanIds','withdrawalReference','reason','reviewed']);
 if(!r||r.reviewed!==true||typeof r.withdrawalReference!=='string'||typeof r.reason!=='string')throw conflict();
 const withdrawalReference=r.withdrawalReference.trim().toUpperCase(),reason=r.reason.trim();
 if(!/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(withdrawalReference)||reason.length<8||reason.length>180||/[\x00-\x1f\x7f]/.test(reason))throw conflict();
 const {withdrawalReference:_,reason:__,...basis}=r;
 return {...parseConsignmentMarkdownBatchApply(basis),withdrawalReference,reason};
}
type Command=ReturnType<typeof parse>;
async function original(tx:Tx,tenant:string,c:Command){
 const [batch]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_batch_plan'),eq(items.id,String(c.batchId)))).limit(1);
 if(!batch||batch.status!=='scheduled'||batch.version!==c.expectedBatchVersion||batch.data.lines!==c.expectedLines||batch.data.planIds!==c.expectedPlanIds||batch.data.effectiveOn!==c.effectiveOn||batch.data.reference!==c.reference)throw conflict();
 const ids=JSON.parse(String(c.expectedPlanIds)) as string[],lines=JSON.parse(String(c.expectedLines)) as Array<Record<string,unknown>>;
 const plans=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_plan'),inArray(items.id,ids)));
 if(plans.length!==ids.length||!ids.every((id,i)=>{const p=plans.find(v=>v.id===id);return p&&p.status==='scheduled'&&p.version===1&&p.createdByUserId===batch.createdByUserId&&Object.entries(lines[i]).every(([k,v])=>p.data[k]===v)&&p.data.reference===String(batch.data.reference)+'/'+(i+1)&&p.data.effectiveOn===batch.data.effectiveOn&&p.data.reason===batch.data.reason;}))throw conflict();
 return ids.map((planId,i)=>parseConsignmentMarkdownWithdrawal({planId,...lines[i],effectiveOn:c.effectiveOn,reference:c.withdrawalReference+'/'+(i+1),reason:c.reason,reviewed:true}));
}
async function read(tx:Tx,tenant:string,user:string,requestId:string,digest?:string){
 const rows=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(!rows.length)return null;
 const r=rows[0];if(rows.length!==1||r.version!==1||r.status!=='recorded'||r.createdByUserId!==user||typeof r.data.command!=='string'||typeof r.data.children!=='string')throw conflict();
 const c=parse({...JSON.parse(r.data.command),reviewed:true}),stored=hash([tenant,user,c]);if(c.requestId!==requestId||r.data.digest!==stored||(digest&&digest!==stored))throw conflict();
 const commands=await original(tx,tenant,c),ids=JSON.parse(r.data.children) as unknown[];
 if(!Array.isArray(ids)||ids.length!==commands.length||!ids.every(uuid)||new Set(ids).size!==ids.length)throw conflict();
 const children=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_withdrawal'),inArray(items.id,ids as string[])));
 if(children.length!==ids.length||!ids.every((id,i)=>{const child=children.find(v=>v.id===id);return child&&child.createdByUserId===user&&child.version===1&&child.status==='withdrawn'&&Object.entries(commands[i]).every(([k,v])=>child.data[k]===v);}))throw conflict();
 return {receiptId:r.id,requestId,batchId:c.batchId,withdrawalReference:c.withdrawalReference,planIds:commands.map(v=>v.planId),withdrawalIds:ids};
}
export function registerConsignmentMarkdownBatchWithdrawal(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id};};
 registerCampaignReschedule(app,manager,lock);
 app.post(path,{preHandler:guards,bodyLimit:8192},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});let c:Command;try{c=parse(r.body);}catch{return reply.code(400).send({error:'Review the exact original markdown batch and enter a distinct withdrawal reference and reason.'});}const {tenant,user}=actor(r),requestId=String(c.requestId),digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await read(tx,tenant,user,requestId,digest);if(prior)return {view:prior,replay:true};const commands=await original(tx,tenant,c),ids=[];for(const command of commands){const child=await withdrawConsignmentMarkdown(tx,{tenantId:tenant,actorId:user},command,conflict,conflict);if(child.replay)throw conflict();ids.push(child.record.id);}await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:kind,status:'recorded',title:'Reviewed original markdown campaign withdrawal',createdByUserId:user,data:{requestId,digest,command:JSON.stringify(c),children:JSON.stringify(ids)}});const view=await read(tx,tenant,user,requestId,digest);if(!view)throw conflict();return {view,replay:false};});return reply.code(result.replay?200:201).send(result.view);}catch{return reply.code(409).send({error:'An original plan, current price, stock revision or withdrawal reference changed. No campaign plan was withdrawn.'});}
 });
 app.get(path+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['requestId']);if(!q||!uuid(q.requestId))return reply.code(400).send({error:'Exact original request required.'});const {tenant,user}=actor(r);try{return await db.transaction(tx=>read(tx,tenant,user,String(q.requestId)),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(404).send({error:'Original campaign withdrawal unavailable.'});}catch{return reply.code(409).send({error:'Original withdrawal evidence cannot be verified.'});}});
}

const replacementKind='markdown_batch_reschedule_v1',replacementPath='/v1/modules/consignment/industry-operations/markdown-batch-reschedule';
type Reschedule={basis:Command;nextEffectiveOn:string;nextReference:string};
function reschedule(raw:unknown):Reschedule{
 const r=exact(raw,['batchId','expectedBatchVersion','requestId','effectiveOn','reference','expectedLines','expectedPlanIds','withdrawalReference','reason','reviewed','nextEffectiveOn','nextReference']);if(!r||typeof r.nextEffectiveOn!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(r.nextEffectiveOn)||!Number.isFinite(Date.parse(r.nextEffectiveOn+'T00:00:00Z'))||new Date(r.nextEffectiveOn+'T00:00:00Z').toISOString().slice(0,10)!==r.nextEffectiveOn||typeof r.nextReference!=='string')throw conflict();
 const {nextEffectiveOn,nextReference:rawRef,...original}=r,basis=parse(original),nextReference=rawRef.trim().toUpperCase();
 if(!/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(nextReference)||nextEffectiveOn===basis.effectiveOn||nextReference===basis.reference||nextReference===basis.withdrawalReference||basis.withdrawalReference===basis.reference)throw conflict();return {basis,nextEffectiveOn,nextReference};
}
async function replacementPlan(tx:Tx,tenant:string,c:Reschedule){
 const [batch]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_batch_plan'),eq(items.id,String(c.basis.batchId)),eq(items.status,'scheduled'))).limit(1);if(!batch||batch.version!==1)throw conflict();
 const data=parseConsignmentMarkdownBatch({effectiveOn:c.nextEffectiveOn,reference:c.nextReference,reason:c.basis.reason,reviewed:true,lines:c.basis.expectedLines,...(typeof batch.data.policy==='string'?{policy:batch.data.policy}:{})});
 return data;
}
const rescheduleHash=(tenant:string,user:string,c:Reschedule)=>hash([tenant,user,c]);
async function readReschedule(tx:Tx,tenant:string,user:string,requestId:string,digest?:string){
 const rows=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,replacementKind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(!rows.length)return null;
 const r=rows[0];if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==user||typeof r.data.command!=='string')throw conflict();
 const stored=JSON.parse(r.data.command) as Reschedule,c=reschedule({...stored.basis,reviewed:true,nextEffectiveOn:stored.nextEffectiveOn,nextReference:stored.nextReference});
 if(c.basis.requestId!==requestId||r.data.digest!==rescheduleHash(tenant,user,c)||digest&&r.data.digest!==digest||!uuid(r.data.newBatchId))throw conflict();
 const commands=await original(tx,tenant,c.basis),withdrawals=JSON.parse(String(r.data.withdrawalIds)) as unknown[],newIds=JSON.parse(String(r.data.newPlanIds)) as unknown[];
 if(!Array.isArray(withdrawals)||withdrawals.length!==commands.length||!withdrawals.every(uuid)||new Set(withdrawals).size!==withdrawals.length||!Array.isArray(newIds)||newIds.length!==commands.length||!newIds.every(uuid)||new Set(newIds).size!==newIds.length)throw conflict();
 const old=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_withdrawal'),inArray(items.id,withdrawals))),newPlans=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_plan'),inArray(items.id,newIds)));
 const [batch]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,r.data.newBatchId),eq(items.itemType,'industry_v1:markdown_batch_plan'))).limit(1),newData=await replacementPlan(tx,tenant,c);
 if(!batch||batch.version!==1||batch.createdByUserId!==user||batch.status!=='scheduled'||batch.data.planIds!==JSON.stringify(newIds)||!Object.entries(newData).every(([k,v])=>batch.data[k]===v)||old.length!==commands.length||newPlans.length!==commands.length)throw conflict();
 const lines=JSON.parse(String(newData.lines)) as Array<Record<string,unknown>>;
 if(!withdrawals.every((id,i)=>{const p=old.find(x=>x.id===id);return p&&p.version===1&&p.status==='withdrawn'&&p.createdByUserId===user&&Object.entries(commands[i]).every(([k,v])=>p.data[k]===v);})||!newIds.every((id,i)=>{const p=newPlans.find(x=>x.id===id);return p&&p.version===1&&p.status==='scheduled'&&p.createdByUserId===user&&p.data.reference===c.nextReference+'/'+(i+1)&&p.data.effectiveOn===c.nextEffectiveOn&&p.data.reason===c.basis.reason&&Object.entries(lines[i]).every(([k,v])=>p.data[k]===v);}))throw conflict();
 return {receiptId:r.id,requestId,batchId:c.basis.batchId,originalPlanIds:commands.map(x=>x.planId),withdrawalIds:withdrawals,newBatchId:batch.id,newPlanIds:newIds,nextEffectiveOn:c.nextEffectiveOn,nextReference:c.nextReference,expectedLines:c.basis.expectedLines};
}
function registerCampaignReschedule(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id};};
 app.get(replacementPath+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['requestId']);if(!q||!uuid(q.requestId))return reply.code(400).send({error:'Exact original request required.'});const {tenant,user}=actor(r);try{return await db.transaction(tx=>readReschedule(tx,tenant,user,String(q.requestId)),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(404).send({error:'Original reschedule unavailable.'});}catch{return reply.code(409).send({error:'Exact original reschedule evidence cannot be verified.'});}});
 app.post(replacementPath,{preHandler:guards,bodyLimit:9000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});let c:Reschedule;try{c=reschedule(r.body);}catch{return reply.code(400).send({error:'Review the original campaign, distinct replacement date and evidence references.'});}
 const {tenant,user}=actor(r),requestId=String(c.basis.requestId),digest=rescheduleHash(tenant,user,c);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await readReschedule(tx,tenant,user,requestId,digest);if(prior)return {status:200,saved:prior};if(c.nextEffectiveOn<=new Date().toISOString().slice(0,10))throw conflict();const commands=await original(tx,tenant,c.basis),newData=await replacementPlan(tx,tenant,c),withdrawalIds=[];
 for(const command of commands){
  const [stock]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:stock_item'),eq(items.id,String(command.stockId)))).limit(1),[plan]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:markdown_plan'),eq(items.id,String(command.planId)))).limit(1);
  if(!stock||!plan||typeof stock.data.sku!=='string'||plan.data.sku!==stock.data.sku)throw conflict();
  const unique=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${stock.data.sku.trim().toUpperCase()}`)).limit(2);if(unique.length!==1||unique[0].id!==stock.id)throw conflict();
  const child=await withdrawConsignmentMarkdown(tx,{tenantId:tenant,actorId:user},command,conflict,conflict);if(child.replay)throw conflict();withdrawalIds.push(child.record.id);
 }
 const replacement=await scheduleConsignmentMarkdownBatch(tx,{tenantId:tenant,actorId:user},newData,conflict);if(replacement.replay)throw conflict();
 await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:replacementKind,status:'recorded',createdByUserId:user,title:'Reviewed campaign rescheduled without price change',data:{requestId,digest,command:JSON.stringify(c),withdrawalIds:JSON.stringify(withdrawalIds),newBatchId:replacement.record.id,newPlanIds:String(replacement.record.data.planIds)}});const saved=await readReschedule(tx,tenant,user,requestId,digest);if(!saved)throw conflict();return {status:201,saved};
 });return reply.code(result.status).send(result.saved);}catch{return reply.code(409).send({error:'Original campaign, current stock, replacement date or references changed. No original withdrawal or replacement plan was recorded.'});}
 });
}
