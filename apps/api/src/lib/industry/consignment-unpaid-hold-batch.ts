import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {applyConsignmentStockHold,consignmentContract} from './consignment.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
const slug='consignment',stockType='industry_v1:stock_item',receiptType='consignment_unpaid_hold_batch_v1',path='/v1/modules/consignment/industry-operations/unpaid-hold-batch';
const scope=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const integer=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=max;
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Pin={id:string;version:number;sku:string;askingCents:number;title:string};
type HeldPin=Pin&{holdUntil:string};
type Command={requestId:string;selection:Pin[];reviewed:true;existing?:HeldPin[];replace?:HeldPin;confirmedNoTender?:true;confirmedPhysical?:true};
function parsePin(raw:unknown,held:true):HeldPin|null;
function parsePin(raw:unknown,held?:false):Pin|null;
function parsePin(raw:unknown,held=false):Pin|HeldPin|null{
 const p=exact(raw,['id','version','sku','askingCents','title',...(held?['holdUntil']:[])]);
 if(!p||!uuid(p.id)||!integer(p.version,held?2147483647:2147483646)||!integer(p.askingCents,99_999_999)||typeof p.sku!=='string'||!p.sku.trim()||p.sku.length>48||typeof p.title!=='string'||!p.title.trim()||p.title.length>200)return null;
 const base={id:p.id,version:p.version,sku:p.sku,askingCents:p.askingCents,title:p.title};
 if(!held)return base;
 if(typeof p.holdUntil!=='string'||!Number.isFinite(Date.parse(p.holdUntil))||new Date(p.holdUntil).toISOString()!==p.holdUntil)return null;
 return {...base,holdUntil:p.holdUntil};
}
function parse(v:unknown):Command|null{
 const append=!!v&&typeof v==='object'&&Object.hasOwn(v,'existing'),swap=!!v&&typeof v==='object'&&Object.hasOwn(v,'replace'),c=exact(v,['requestId','selection','reviewed',...(append?['existing']:[]),...(swap?['replace','confirmedNoTender','confirmedPhysical']:[])]);
 if(!c||!uuid(c.requestId)||c.reviewed!==true||!Array.isArray(c.selection)||c.selection.length<(append?1:2)||c.selection.length>8||(swap&&(!append||c.selection.length!==1||c.confirmedNoTender!==true||c.confirmedPhysical!==true)))return null;
 const selection:Pin[]=[];for(const raw of c.selection){const p=parsePin(raw);if(!p)return null;selection.push(p);}
 const existing:HeldPin[]=[];
 if(append){if(!Array.isArray(c.existing)||c.existing.length<(swap?0:1)||c.existing.length+selection.length>8)return null;for(const raw of c.existing){const p=parsePin(raw,true);if(!p||!('holdUntil' in p))return null;existing.push(p);}}
 const replace=swap?parsePin(c.replace,true):null;if(swap&&(!replace||!('holdUntil' in replace)||replace.version>=2147483647))return null;
 const all=[...selection,...existing,...(replace?[replace]:[])];
 if(new Set(all.map(p=>p.id)).size!==all.length||new Set(all.map(p=>p.sku.trim().toUpperCase())).size!==all.length)return null;
 return {requestId:c.requestId,selection,reviewed:true,...(append?{existing}:{}),...(replace&&'holdUntil' in replace?{replace,confirmedNoTender:true,confirmedPhysical:true}:{})};
}
const actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id};};
async function prior(tx:Tx,tenant:string,requestId:string){return tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,receiptType),eq(activityFeed.entityId,requestId),eq(activityFeed.action,'consignment_unpaid_batch_held'))).limit(2);}
function view(row:typeof activityFeed.$inferSelect,tenant:string,user:string){try{const c=parse(JSON.parse(String(row.metadata?.command)));if(!c||row.tenantId!==tenant||row.userId!==user||row.entityId!==c.requestId||row.metadata?.digest!==hash([tenant,user,c])||typeof row.metadata.holdUntil!=='string'||!Number.isFinite(Date.parse(row.metadata.holdUntil)))return null;return {receiptId:row.id,requestId:c.requestId,holdUntil:row.metadata.holdUntil,...(c.existing?{existing:c.existing}:{}),...(c.replace?{released:{...c.replace,resultingVersion:c.replace.version+1}}:{}),lines:c.selection.map(p=>({...p,resultingVersion:p.version+1}))};}catch{return null;}}
async function resolve(tx:Tx,tenant:string,p:Pin){const rows=await tx.select().from(items).where(and(...scope(tenant),inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${p.sku.trim().toUpperCase()}`)).limit(2);const item=rows[0];if(rows.length!==1||!item||item.itemType!==stockType||item.id!==p.id||item.version!==p.version||item.status!=='on_floor'||item.data.sku!==p.sku||item.title!==p.title||item.data.askingPriceCents!==p.askingCents)return null;
 const [party]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),eq(items.id,String(item.data.consignorId)),eq(items.itemType,'industry_v1:consignor'),eq(items.status,'active'))).limit(1);return party?item:null;}
async function resolveExisting(tx:Tx,tenant:string,user:string,p:HeldPin,now:number){
 const rows=await tx.select().from(items).where(and(...scope(tenant),inArray(items.itemType,[stockType,'industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${p.sku.trim().toUpperCase()}`)).limit(2),r=rows[0];
 if(rows.length!==1||!r||r.itemType!==stockType||r.status!=='held'||r.id!==p.id||r.version!==p.version||r.title!==p.title||r.data.sku!==p.sku||r.data.askingPriceCents!==p.askingCents||r.data.holdBy!==user||r.data.holdUntil!==p.holdUntil||Date.parse(p.holdUntil)<=now)return null;
 const [party]=await tx.select({id:items.id}).from(items).where(and(...scope(tenant),eq(items.id,String(r.data.consignorId)),eq(items.itemType,'industry_v1:consignor'),eq(items.status,'active'))).limit(1);return party?r:null;
}
export function registerConsignmentUnpaidHoldBatch(app:FastifyInstance,lock:(tx:Tx,t:string)=>Promise<void>){const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const q=exact(r.query,['requestId']),{tenant,user}=actor(r);if(!q||!uuid(q.requestId))return reply.code(400).send({error:'Choose original unpaid hold request.'});const ref=q.requestId,rows=await db.transaction(tx=>prior(tx,tenant,ref)),saved=rows.length===1?view(rows[0],tenant,user):null;return saved??reply.code(404).send({error:'Original unpaid hold request unavailable.'});});
 for(const singleAppend of [false,true])app.post(path+(singleAppend?'/append-single':''),{preHandler:guards,bodyLimit:6000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const c=parse(r.body),{tenant,user}=actor(r);if(!c||singleAppend!==Boolean(c.existing?.length&&!c.replace&&c.selection.length===1))return reply.code(400).send({error:'Review exact current unpaid tags and up to eight distinct available consigned tags.'});const digest=hash([tenant,user,c]);
 try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const old=await prior(tx,tenant,c.requestId);if(old.length){const saved=old.length===1&&old[0].metadata?.digest===digest?view(old[0],tenant,user):null;if(!saved)throw Error('HOLD_BATCH_CHANGED');return {status:200,saved};}
 if(c.replace&&process.env.OPERATOROS_CONSIGNMENT_UNPAID_HOLD_RELEASE!=='1')throw Error('HOLD_BATCH_CHANGED');
 const now=new Date(),holdUntil=new Date(+now+15*60_000).toISOString();
 // Existing unpaid basket is only a read-verified pin. Never renew or rewrite its older holds.
 for(const p of c.existing??[]){if(!await resolveExisting(tx,tenant,user,p,+now))throw Error('HOLD_BATCH_CHANGED');}
 const release=c.replace?await resolveExisting(tx,tenant,user,c.replace,+now):null;if(c.replace&&!release)throw Error('HOLD_BATCH_CHANGED');
 const selected:Row[]=[];for(const p of c.selection){const row=await resolve(tx,tenant,p);if(!row)throw Error('HOLD_BATCH_CHANGED');selected.push(row);}
 if([...c.existing??[],...(c.replace?[c.replace]:[])].some(p=>Date.parse(p.holdUntil)<=Date.now()))throw Error('HOLD_BATCH_CHANGED');
 if(release){const next={status:'on_floor',data:consignmentContract.stock_item.parse(release.data)};applyConsignmentStockHold(next,release,user,+now);consignmentContract.stock_item.validateState(next,release);const [updated]=await tx.update(items).set({data:next.data,status:'on_floor',version:release.version+1,updatedAt:now}).where(and(...scope(tenant),eq(items.id,release.id),eq(items.itemType,stockType),eq(items.version,release.version),eq(items.status,'held'))).returning({id:items.id});if(!updated)throw Error('HOLD_BATCH_CHANGED');await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_industry_updated',entityType:stockType,entityId:release.id,metadata:{moduleSlug:slug,unpaidHoldBatchRequestId:c.requestId,unpaidHoldReplaced:true}});}
 for(const stock of selected){const next={status:'held',data:consignmentContract.stock_item.parse(stock.data)};applyConsignmentStockHold(next,stock,user,+now);consignmentContract.stock_item.validateState(next,stock);if(next.data.holdUntil!==holdUntil)throw Error('HOLD_BATCH_CHANGED');const [updated]=await tx.update(items).set({data:next.data,status:'held',version:stock.version+1,updatedAt:now}).where(and(...scope(tenant),eq(items.id,stock.id),eq(items.itemType,stockType),eq(items.version,stock.version),eq(items.status,'on_floor'))).returning({id:items.id});if(!updated)throw Error('HOLD_BATCH_CHANGED');
 await tx.insert(activityFeed).values({tenantId:tenant,userId:user,action:'consignment_industry_updated',entityType:stockType,entityId:stock.id,metadata:{moduleSlug:slug,unpaidHoldBatchRequestId:c.requestId}});}
 const [event]=await tx.insert(activityFeed).values({tenantId:tenant,userId:user,entityType:receiptType,entityId:c.requestId,action:'consignment_unpaid_batch_held',metadata:{requestId:c.requestId,command:JSON.stringify(c),digest,holdUntil}}).returning();const saved=view(event,tenant,user);if(!saved)throw Error('HOLD_BATCH_CHANGED');return {status:201,saved};
 });return reply.code(result.status).send(result.saved);}catch(e){if(e instanceof Error&&e.message==='HOLD_BATCH_CHANGED')return reply.code(409).send({error:'An available or held tag changed, expired, is ambiguous, or unpaid replacement is not enabled. Review current stock before staging.',code:'HOLD_BATCH_CHANGED'});return reply.code(503).send({error:'Original unpaid holds not confirmed. Recover original request before staging again.'});}});
}
