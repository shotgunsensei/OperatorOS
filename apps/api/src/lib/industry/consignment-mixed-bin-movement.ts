import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {normalizeConsignmentBin,parseConsignmentBinTransfer,recordConsignmentBinTransfer} from './consignment-bin-transfer.js';
import {parseOwnedMovement,recordOwnedMovement} from './consignment-owned-movement.js';
import {consignmentOwnedIntakeEnabled} from './consignment-owned-intake.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
const slug='consignment',lane='consignment-mixed-bin-private',kind='mixed_bin_movement_v1',path='/v1/modules/consignment/industry-operations/mixed-bin-movement';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(tenant:string,module=slug)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const conflict=()=>Error('MIXED_BIN_CHANGED'),enabled=()=>consignmentOwnedIntakeEnabled()&&process.env.OPERATOROS_CONSIGNMENT_BIN_BATCH==='1';
type Pin={ownership:'consigned'|'shop_owned';sku:string;status:string;data:Data};
function parse(raw:unknown){
 const sort=!!raw&&typeof raw==='object'&&Object.hasOwn(raw,'mode'),c=exact(raw,['requestId','source',...(sort?['mode']:['destination']),'selection','reason','reviewed']);if(!c||sort&&c.mode!=='sort'||!uuid(c.requestId)||c.reviewed!==true||!Array.isArray(c.selection)||c.selection.length<2||c.selection.length>8||typeof c.reason!=='string'||c.reason.trim().length<8||c.reason.trim().length>180||/[\x00-\x1f\x7f]/.test(c.reason))throw conflict();
 const source=normalizeConsignmentBin(c.source),destination=sort?null:normalizeConsignmentBin(c.destination),reason=c.reason.trim();if(source===destination)throw conflict();
 const selection:Pin[]=c.selection.map((raw,i)=>{
  const owned=!!raw&&typeof raw==='object'&&raw.ownership==='shop_owned',p=exact(raw,['ownership','id','version','sku','status',...(sort?['destination']:[]),...(owned?['intakeId','condition']:[])]);
  if(!p||typeof p.sku!=='string'||!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(p.sku)||!['consigned','shop_owned'].includes(String(p.ownership))||!(owned?p.status==='received':['received','on_floor'].includes(String(p.status))))throw conflict();
  const target=sort?normalizeConsignmentBin(p.destination):destination!;if(target===source)throw conflict();const reference=String(c.requestId).toUpperCase()+'/TAG-'+(i+1),data=owned?parseOwnedMovement({stockId:p.id,intakeId:p.intakeId,expectedVersion:p.version,expectedStatus:p.status,expectedBin:source,expectedCondition:p.condition,action:'move',destination:target,condition:p.condition,reference,reason,verified:true}):parseConsignmentBinTransfer({stockId:p.id,expectedVersion:p.version,expectedFrom:source,destination:target,sku:p.sku,reference,reason,reviewed:true});
  return {ownership:owned?'shop_owned':'consigned',sku:p.sku,status:String(p.status),data};
 });
 if(!selection.some(p=>p.ownership==='shop_owned')||!selection.some(p=>p.ownership==='consigned')||new Set(selection.map(p=>p.data.stockId)).size!==selection.length||new Set(selection.map(p=>p.sku)).size!==selection.length)throw conflict();
 if(sort&&new Set(selection.map(p=>p.data.destination)).size<2)throw conflict();
 return {requestId:c.requestId,source,...(sort?{mode:'sort' as const}:{destination:destination!}),selection,reason};
}
type Command=ReturnType<typeof parse>;
function wire(c:Command){return {requestId:c.requestId,source:c.source,...(c.mode==='sort'?{mode:'sort'}:{destination:c.destination}),reason:c.reason,reviewed:true,selection:c.selection.map(p=>({ownership:p.ownership,id:p.data.stockId,version:p.data.expectedVersion,sku:p.sku,status:p.status,...(c.mode==='sort'?{destination:p.data.destination}:{}),...(p.ownership==='shop_owned'?{intakeId:p.data.intakeId,condition:p.data.expectedCondition}:{})}))};}
async function read(tx:Tx,tenant:string,user:string,requestId:string,digest?:string){
 const rows=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(!rows.length)return null;const r=rows[0];if(rows.length!==1||r.version!==1||r.status!=='recorded'||r.createdByUserId!==user||typeof r.data.command!=='string'||typeof r.data.children!=='string')throw conflict();
 const c=parse(JSON.parse(r.data.command)),h=hash([tenant,user,c]);if(c.requestId!==requestId||r.data.digest!==h||(digest&&digest!==h))throw conflict();const ids=JSON.parse(r.data.children) as unknown[];
 if(!Array.isArray(ids)||ids.length!==c.selection.length||!ids.every(uuid)||new Set(ids).size!==ids.length)throw conflict();
 const result=[];for(const [i,p] of c.selection.entries()){const owned=p.ownership==='shop_owned',[child]=await tx.select().from(items).where(and(...scope(tenant),eq(items.id,String(ids[i])),eq(items.itemType,owned?'industry_v1:owned_stock_movement':'industry_v1:bin_transfer'))).limit(1);
  if(!child||child.createdByUserId!==user||child.version!==1||child.status!=='recorded'||Object.entries(p.data).some(([k,v])=>child.data[k]!==v)||child.data.sku!==p.sku||child.data.newVersion!==Number(p.data.expectedVersion)+1||(owned?child.data.newStatus!==p.status:child.data.stageAtMove!==p.status))throw conflict();
  result.push({id:String(ids[i]),stockId:p.data.stockId,ownership:p.ownership,sku:p.sku,priorVersion:p.data.expectedVersion,newVersion:child.data.newVersion,status:p.status,...(c.mode==='sort'?{destination:p.data.destination}:{})});
 }return {receiptId:r.id,requestId,source:c.source,...(c.mode==='sort'?{mode:'sort'}:{destination:c.destination}),lines:result};
}
export function registerConsignmentMixedBinMovement(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id};};
 app.get(path+'/readiness',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});return {writeEnabled:enabled()};});
 for(const sorting of [false,true])app.post(path+(sorting?'/sort':''),{preHandler:guards,bodyLimit:8192},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});let c:Command;try{c=parse(r.body);if(sorting!==(c.mode==='sort'))throw conflict();}catch{return reply.code(400).send({error:'Review two to eight distinct physical tags from both ownership lanes in one named bin.'});}
 const {tenant,user}=actor(r),requestId=c.requestId,digest=hash([tenant,user,c]);try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const old=await read(tx,tenant,user,requestId,digest);if(old)return {view:old,replay:true};if(!enabled())throw conflict();
  const ids=[];for(const p of c.selection){const owned=p.ownership==='shop_owned',duplicates=await tx.select().from(items).where(and(...scope(tenant),inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${items.data}->>'sku'))=${p.sku}`)).limit(2),stock=duplicates[0];
   if(duplicates.length!==1||!stock||stock.id!==p.data.stockId||stock.itemType!==(owned?'industry_v1:owned_stock_item':'industry_v1:stock_item')||stock.version!==p.data.expectedVersion||stock.status!==p.status||stock.data.sku!==p.sku||stock.data.binCode!==c.source)throw conflict();
   const child=owned?await recordOwnedMovement(tx,{tenantId:tenant,actorId:user},p.data,conflict,conflict):await recordConsignmentBinTransfer(tx,{tenantId:tenant,actorId:user},p.data,conflict,conflict);
   if(child.replay)throw conflict();ids.push(child.record.id);
  }
  await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:kind,status:'recorded',title:'Reviewed mixed ownership shelf movement',createdByUserId:user,data:{requestId,digest,command:JSON.stringify(wire(c)),children:JSON.stringify(ids)}});const view=await read(tx,tenant,user,requestId,digest);if(!view)throw conflict();return {view,replay:false};});return reply.code(result.replay?200:201).send(result.view);}catch{return reply.code(409).send({error:'At least one original stock tag, ownership, condition, source or revision changed, or both native movement workflows are not enabled. No movement was recorded.'});}
 });
 app.get(path+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['requestId']);if(!q||!uuid(q.requestId))return reply.code(400).send({error:'Exact original request required.'});const {tenant,user}=actor(r);try{return await db.transaction(tx=>read(tx,tenant,user,String(q.requestId)),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(404).send({error:'Original shelf movement unavailable.'});}catch{return reply.code(409).send({error:'Original shelf movement evidence cannot be verified.'});}});
}
