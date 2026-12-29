import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {parseConsignmentMarkdownBatchApply,parseConsignmentMarkdownWithdrawal,withdrawConsignmentMarkdown} from './consignment-markdowns.js';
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
 app.post(path,{preHandler:guards,bodyLimit:8192},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});let c:Command;try{c=parse(r.body);}catch{return reply.code(400).send({error:'Review the exact original markdown batch and enter a distinct withdrawal reference and reason.'});}const {tenant,user}=actor(r),requestId=String(c.requestId),digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await read(tx,tenant,user,requestId,digest);if(prior)return {view:prior,replay:true};const commands=await original(tx,tenant,c),ids=[];for(const command of commands){const child=await withdrawConsignmentMarkdown(tx,{tenantId:tenant,actorId:user},command,conflict,conflict);if(child.replay)throw conflict();ids.push(child.record.id);}await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:kind,status:'recorded',title:'Reviewed original markdown campaign withdrawal',createdByUserId:user,data:{requestId,digest,command:JSON.stringify(c),children:JSON.stringify(ids)}});const view=await read(tx,tenant,user,requestId,digest);if(!view)throw conflict();return {view,replay:false};});return reply.code(result.replay?200:201).send(result.view);}catch{return reply.code(409).send({error:'An original plan, current price, stock revision or withdrawal reference changed. No campaign plan was withdrawn.'});}
 });
 app.get(path+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['requestId']);if(!q||!uuid(q.requestId))return reply.code(400).send({error:'Exact original request required.'});const {tenant,user}=actor(r);try{return await db.transaction(tx=>read(tx,tenant,user,String(q.requestId)),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(404).send({error:'Original campaign withdrawal unavailable.'});}catch{return reply.code(409).send({error:'Original withdrawal evidence cannot be verified.'});}});
}
