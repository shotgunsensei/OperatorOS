import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {recordConsignmentCheckoutLineReturn} from './consignment-checkout-line-return.js';
import {consignmentContract} from './consignment.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Move=ReturnType<typeof consignmentContract.checkout_line_return.parse>;
const slug='consignment',lane='consignment-checkout-return-batch-private',kind='recorded_original_return_batch_v1',path='/v1/modules/consignment/industry-operations/checkout-line-return-batch';
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(tenant:string,module=slug)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const conflict=()=>Error('RETURN_BATCH_CONFLICT');
const exact=(x:unknown,keys:string[])=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k))?x as Record<string,unknown>:null;
function parse(raw:unknown):Move[]{
 if(!Array.isArray(raw)||raw.length<2||raw.length>8)throw conflict();
 const moves=raw.map(x=>{if(!exact(x,['checkoutId','stockId','expectedVersion','originalReference','refundReference','returnDate','refundedItemCents','disposition','reason','reviewed']))throw conflict();return consignmentContract.checkout_line_return.parse(x);});
 if(new Set(moves.map(m=>m.stockId)).size!==moves.length||new Set(moves.map(m=>String(m.refundReference).toLowerCase())).size!==moves.length||new Set(moves.map(m=>m.checkoutId)).size!==1||moves.some(m=>m.disposition!=='quarantine'))throw conflict();return moves;
}
async function read(tx:Tx,tenant:string,user:string,commandId:string,digest?:string){
 const rows=await tx.select().from(items).where(and(...scope(tenant,lane),eq(items.itemType,kind),sql`${items.data}->>'commandId'=${commandId}`)).limit(2);if(!rows.length)return null;
 const r=rows[0];if(rows.length!==1||r.status!=='recorded'||r.version!==1||r.createdByUserId!==user||typeof r.data.moves!=='string'||typeof r.data.children!=='string')throw conflict();
 const stored=JSON.parse(r.data.moves) as unknown[];if(!Array.isArray(stored)||stored.some(m=>!exact(m,['checkoutId','stockId','expectedVersion','originalReference','refundReference','returnDate','refundedItemCents','disposition','reason'])))throw conflict();
 const moves=parse(stored.map(m=>({...m as Move,reviewed:true}))),ids=JSON.parse(r.data.children) as unknown[];
 if(r.data.digest!==hash([tenant,user,commandId,moves])||(digest&&r.data.digest!==digest)||!Array.isArray(ids)||ids.length!==moves.length||new Set(ids).size!==ids.length)throw conflict();
 const children=[];for(const [i,id] of ids.entries()){if(!uuid(id))throw conflict();const [child]=await tx.select().from(items).where(and(...scope(tenant),eq(items.itemType,'industry_v1:checkout_line_return'),eq(items.id,id))).limit(1);const move=moves[i];if(!child||child.status!=='recorded'||child.version!==1||child.createdByUserId!==user||Object.entries(move).some(([k,v])=>child.data[k]!==v)||!Number.isSafeInteger(child.data.consignorShareReversalCents)||!Number.isSafeInteger(child.data.shopShareReversalCents)||Number(child.data.consignorShareReversalCents)+Number(child.data.shopShareReversalCents)!==move.refundedItemCents)throw conflict();children.push({id,stockId:String(move.stockId),checkoutId:String(move.checkoutId),refundReference:String(move.refundReference),refundedItemCents:Number(move.refundedItemCents),disposition:String(move.disposition),returnDate:String(move.returnDate)});}
 return {receiptId:r.id,commandId,children};
}
export function registerConsignmentLineReturnBatch(app:FastifyInstance,manager:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>,closedThrough:(tx:Tx,t:string,c:string)=>Promise<string|null>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const c=r as {tenantContext:{tenantId:string};user:{id:string}};return {tenant:c.tenantContext.tenantId,user:c.user.id};};
 app.get(path+'/readiness',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});return {writeEnabled:process.env.OPERATOROS_CONSIGNMENT_LINE_RETURN_BATCH==='1'};});
 app.post(path,{preHandler:guards,bodyLimit:8192},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const b=exact(r.body,['commandId','moves']);if(!b||!uuid(b.commandId))return reply.code(400).send({error:'Select two to eight distinct original receipt lines and confirm completed outside refunds.'});let moves:Move[];try{moves=parse(b.moves);}catch{return reply.code(400).send({error:'Invalid or duplicate original line or refund reference.'});}const commandId=b.commandId,{tenant,user}=actor(r),digest=hash([tenant,user,commandId,moves]);
  try{const result=await db.transaction(async tx=>{await lock(tx,tenant);const prior=await read(tx,tenant,user,commandId,digest);if(prior)return {view:prior,replay:true};if(process.env.OPERATOROS_CONSIGNMENT_LINE_RETURN_BATCH!=='1')throw conflict();const ids=[];for(const m of moves){const child=await recordConsignmentCheckoutLineReturn(tx,{tenantId:tenant,actorId:user},m,c=>closedThrough(tx,tenant,c),conflict,conflict);if(child.replay)throw conflict();ids.push(child.record.id);}await tx.insert(items).values({tenantId:tenant,moduleSlug:lane,itemType:kind,status:'recorded',title:'Reviewed completed outside refunds on one original receipt',createdByUserId:user,data:{commandId,digest,moves:JSON.stringify(moves),children:JSON.stringify(ids)}});const view=await read(tx,tenant,user,commandId,digest);if(!view)throw conflict();return {view,replay:false};});return reply.code(result.replay?200:201).send(result.view);}catch{return reply.code(409).send({error:'An original line, amount, period or refund reference changed, is ineligible, or the workflow is disabled. No batch was recorded.'});}
 });
 app.get(path+'/receipt',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=exact(r.query,['commandId']);if(!q||!uuid(q.commandId))return reply.code(400).send({error:'Exact original command required.'});const {tenant,user}=actor(r);try{return await db.transaction(tx=>read(tx,tenant,user,String(q.commandId)),{isolationLevel:'repeatable read',accessMode:'read only'})??reply.code(404).send({error:'Original batch receipt unavailable.'});}catch{return reply.code(409).send({error:'Original batch evidence cannot be verified.'});}});
}
