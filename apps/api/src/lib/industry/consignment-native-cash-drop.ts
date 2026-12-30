import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {validateRecordedConsignmentTender} from './consignment.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
const slug='consignment',lane='consignment-cash-drop-private',kind='cash_drop_custody_v1',path='/v1/modules/consignment/industry-operations/cash-drops';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const cents=(v:unknown,min=0,max=99_999_999):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const date=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(t:string,m=slug)=>[eq(items.tenantId,t),eq(items.moduleSlug,m),isNull(items.deletedAt)];
const own=(t:string)=>and(...scope(t,lane),eq(items.itemType,kind));
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_NATIVE_CASH_DROP==='1';
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
type Request={commandId:string;shiftId:string;shiftOn:string;amountCents:number;bagReference:string;cashierEvidenceReference:string;preparedNoMovement:true};
function parseOpen(v:unknown):Request|null{const c=exact(v,['commandId','shiftId','shiftOn','amountCents','bagReference','cashierEvidenceReference','preparedNoMovement']);if(!c||!id(c.commandId)||!id(c.shiftId)||!date(c.shiftOn)||!cents(c.amountCents,1)||!id(c.bagReference)||!id(c.cashierEvidenceReference)||c.bagReference===c.cashierEvidenceReference||c.preparedNoMovement!==true)return null;return {commandId:c.commandId,shiftId:c.shiftId,shiftOn:c.shiftOn,amountCents:c.amountCents,bagReference:c.bagReference,cashierEvidenceReference:c.cashierEvidenceReference,preparedNoMovement:true};}
type Decision={dropId:string;requestDigest:string;decision:'received'|'cancelled_no_movement';evidenceReference:string;receivedAmountCents:number|null;reviewed:true};
function parseDecision(v:unknown):Decision|null{const c=exact(v,['dropId','requestDigest','decision','evidenceReference','receivedAmountCents','reviewed']);if(!c||!id(c.dropId)||!sha(c.requestDigest)||!(c.decision==='received'||c.decision==='cancelled_no_movement')||!id(c.evidenceReference)||(c.decision==='received'?!cents(c.receivedAmountCents,1):c.receivedAmountCents!==null)||c.reviewed!==true)return null;return {dropId:c.dropId,requestDigest:c.requestDigest,decision:c.decision,evidenceReference:c.evidenceReference,receivedAmountCents:c.receivedAmountCents as number|null,reviewed:true};}
async function evidence(tx:Tx,t:string,u:string,rowId:string,action:string,digest:string){const found=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.userId,u),eq(activityFeed.entityId,rowId),eq(activityFeed.entityType,kind),eq(activityFeed.action,action))).limit(2);return found.length===1&&found[0].metadata?.digest===digest;}
async function read(tx:Tx,t:string,r:Row){
 try{const d=r.data,c=parseOpen(JSON.parse(String(d.command)));if(!c||!id(r.id)||!id(r.createdByUserId)||d.commandId!==c.commandId||d.shiftId!==c.shiftId||d.shiftOn!==c.shiftOn||d.bagReference!==c.bagReference||d.cashierEvidenceReference!==c.cashierEvidenceReference||d.requestDigest!==hash([t,r.createdByUserId,c])||!['pending','received','cancelled'].includes(r.status)||r.version!==(r.status==='pending'?1:2)||!await evidence(tx,t,r.createdByUserId,r.id,'consignment_cash_drop_prepared',String(d.requestDigest)))return null;
  let decision:null|{actorId:string;reference:string;digest:string;state:'received'|'cancelled_no_movement'}=null;
  if(r.status==='pending'){if(d.decision!==undefined||d.decisionDigest!==undefined||d.decisionBy!==undefined)return null;}
  else{const v=parseDecision(JSON.parse(String(d.decision))),u=d.decisionBy,dd=d.decisionDigest;if(!v||!id(u)||!sha(dd)||v.dropId!==r.id||v.requestDigest!==d.requestDigest||v.evidenceReference!==d.decisionReference||(v.decision==='received'&&v.receivedAmountCents!==c.amountCents)||v.evidenceReference===c.bagReference||v.evidenceReference===c.cashierEvidenceReference||dd!==hash([t,u,v])||r.status!==(v.decision==='received'?'received':'cancelled')||(v.decision==='received'?u===r.createdByUserId:u!==r.createdByUserId)||!await evidence(tx,t,u,r.id,'consignment_cash_drop_decided',dd))return null;decision={actorId:u,reference:v.evidenceReference,digest:dd,state:v.decision};}
  return {id:r.id,version:r.version,status:r.status,cashierId:r.createdByUserId,command:c,requestDigest:String(d.requestDigest),decision};
 }catch{return null;}
}
type View=NonNullable<Awaited<ReturnType<typeof read>>>;
export type CashDropSet={count:number;cashDropCents:number;dropDigest:string;pending:number;rows:View[]};
export async function readCashDropSet(tx:Tx,t:string,shiftId:string,cashierId:string,shiftOn:string):Promise<CashDropSet|null>{
 const rows=await tx.select().from(items).where(and(own(t),sql`${items.data}->>'shiftId'=${shiftId}`)).limit(101);if(rows.length>100)return null;
 const views:View[]=[];for(const r of rows){const v=await read(tx,t,r);if(!v||v.cashierId!==cashierId||v.command.shiftId!==shiftId||v.command.shiftOn!==shiftOn)return null;views.push(v);}
 if(new Set(views.map(r=>r.command.commandId)).size!==views.length||new Set(views.flatMap(v=>[v.command.bagReference,v.command.cashierEvidenceReference,...(v.decision?[v.decision.reference]:[])])).size!==views.reduce((n,v)=>n+2+(v.decision?1:0),0))return null;
 const accepted=views.filter(v=>v.status==='received').sort((a,b)=>a.id.localeCompare(b.id)),cashDropCents=accepted.reduce((n,v)=>n+v.command.amountCents,0),dropDigest=hash(accepted.map(v=>[v.id,v.version,v.cashierId,v.command.amountCents,v.requestDigest,v.decision!.actorId,v.decision!.digest]));
 return {count:accepted.length,cashDropCents,dropDigest,pending:views.filter(v=>v.status==='pending').length,rows:views};
}
/** V1 legacy seal is byte-for-byte preserved when no received drop exists.
 * A V2 seal binds the independent custody record set as well as sale receipts. */
export function cashDropCloseSeal(cashReceiptDigest:string,drops:CashDropSet):Record<string,string|number>&{receiptDigest:string}{return drops.count?{receiptDigest:hash(['consignment-cash-drop-close-v2',cashReceiptDigest,drops.dropDigest]),cashReceiptDigest,dropDigest:drops.dropDigest,cashDropCount:drops.count,cashDropCents:drops.cashDropCents}:{receiptDigest:cashReceiptDigest};}
export function cashDropFacts(d:Record<string,unknown>){
 const keys=['cashReceiptDigest','dropDigest','cashDropCount','cashDropCents'];
 if(keys.every(k=>d[k]===undefined))return {cashDropCount:0,cashDropCents:0};
 if(!sha(d.cashReceiptDigest)||!sha(d.dropDigest)||!cents(d.cashDropCount,1,100)||!cents(d.cashDropCents,1,9_999_999_900)||d.receiptDigest!==hash(['consignment-cash-drop-close-v2',d.cashReceiptDigest,d.dropDigest]))return null;
 return {cashDropCount:d.cashDropCount,cashDropCents:d.cashDropCents};
}
export function matchesCashDropSeal(d:Record<string,unknown>,cashReceiptDigest:string,drops:CashDropSet|null){if(!drops||drops.pending)return false;const expected=cashDropCloseSeal(cashReceiptDigest,drops),facts=cashDropFacts(d);return !!facts&&facts.cashDropCount===drops.count&&facts.cashDropCents===drops.cashDropCents&&Object.entries(expected).every(([k,v])=>d[k]===v);}
export async function verifyClosedCashDrop(tx:Tx,t:string,row:{createdByUserId:string;data:Record<string,unknown>}){
 const d=row.data,facts=cashDropFacts(d);if(!facts||!id(d.shiftId)||!date(d.shiftOn))return false;
 const drops=await readCashDropSet(tx,t,d.shiftId,row.createdByUserId,d.shiftOn);
 if(!drops||drops.pending||facts.cashDropCount!==drops.count||facts.cashDropCents!==drops.cashDropCents)return false;
 return !drops.count||d.dropDigest===drops.dropDigest;
}
async function openShift(tx:Tx,t:string,shiftId:string){const [r]=await tx.select().from(items).where(and(...scope(t),eq(items.itemType,'industry_v1:cash_shift'),eq(items.id,shiftId),eq(items.status,'open'))).limit(1);return r&&r.version===1&&date(r.data.shiftOn)&&cents(r.data.openingCents)?r:null;}
async function currentCashCents(tx:Tx,t:string,s:Row){const rows=await tx.select().from(items).where(and(...scope(t),eq(items.itemType,'industry_v1:recorded_cart'),sql`${items.data}->>'drawerShiftId'=${s.id}`)).limit(5001);if(rows.length>5000||!cents(s.data.openingCents)||rows.some(r=>r.version!==1||r.status!=='recorded'||r.createdByUserId!==s.createdByUserId||r.data.recordedOn!==s.data.shiftOn||r.data.tenderMethod!=='cash'||!cents(r.data.recordedTenderCents,1,899_999_991)||!cents(r.data.proceedsCents,1,799_999_992)))return null;try{for(const r of rows)validateRecordedConsignmentTender(r.data,Number(r.data.proceedsCents));return s.data.openingCents+rows.reduce((n,r)=>n+Number(r.data.recordedTenderCents),0);}catch{return null;}}
async function duplicate(tx:Tx,t:string,refs:string[]){const checks=refs.map(v=>or(sql`${items.data}->>'commandId'=${v}`,sql`${items.data}->>'bagReference'=${v}`,sql`${items.data}->>'cashierEvidenceReference'=${v}`,sql`${items.data}->>'decisionReference'=${v}`));return (await tx.select({id:items.id}).from(items).where(and(own(t),or(...checks))).limit(1)).length>0;}
/** Record actual internal cash custody, never a bank deposit or provider transfer.
 * Cashier initiates without movement; a distinct existing manager receives the
 * exact physical amount under the same lock used by sale and blind close. */
export function registerConsignmentNativeCashDrop(app:FastifyInstance,manage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {t:a.tenantContext.tenantId,u:a.user.id};};
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const {t,u}=actor(r),q=exact(r.query,['shiftId']);if(!q||!id(q.shiftId))return reply.code(400).send({error:'Choose exact open drawer.'});const shiftId=q.shiftId;const result=await db.transaction(async tx=>{const s=await openShift(tx,t,shiftId);if(!s||s.createdByUserId!==u&&!manage(r))return null;const a=await readCashDropSet(tx,t,s.id,s.createdByUserId,String(s.data.shiftOn));return a?{shiftId:s.id,shiftOn:s.data.shiftOn,version:s.version,isCashier:s.createdByUserId===u,writeEnabled:enabled(),rows:a.rows}:null;},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Exact drawer drop custody unavailable.'});});
 app.get(path+'/pending',{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Independent manager access required.'});const {t,u}=actor(r);
  const result=await db.transaction(async tx=>{const rows=await tx.select().from(items).where(and(own(t),eq(items.status,'pending'))).limit(101);if(rows.length>100)return null;const pending=[];for(const row of rows){const v=await read(tx,t,row),s=v&&await openShift(tx,t,v.command.shiftId);if(!v||!s||s.createdByUserId!==v.cashierId||s.data.shiftOn!==v.command.shiftOn)return null;if(v.cashierId!==u)pending.push(v);}return {writeEnabled:enabled(),rows:pending};},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(409).send({error:'Pending custody evidence is inconsistent; no partial queue shown.'});
 });
 app.post(path,{preHandler:guards,bodyLimit:1200},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const c=parseOpen(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Choose exact open drawer and physically counted sealed bag; no movement yet.'});
  try{const result=await db.transaction(async tx=>{await lock(tx,t);const d=hash([t,u,c]),old=await tx.select().from(items).where(and(own(t),sql`${items.data}->>'commandId'=${c.commandId}`)).limit(2);if(old.length){const v=old.length===1&&old[0].createdByUserId===u&&old[0].data.requestDigest===d?await read(tx,t,old[0]):null;return v?{status:200 as const,view:v}:null;}
   const s=await openShift(tx,t,c.shiftId);if(!enabled()||!s||s.createdByUserId!==u||s.data.shiftOn!==c.shiftOn||c.shiftOn!==new Date().toISOString().slice(0,10)||await duplicate(tx,t,[c.commandId,c.bagReference,c.cashierEvidenceReference]))return null;
   const a=await readCashDropSet(tx,t,s.id,u,c.shiftOn),total=await currentCashCents(tx,t,s);if(!a||a.pending||a.rows.length>=100||total===null||a.cashDropCents+c.amountCents>total)return null;
   const [row]=await tx.insert(items).values({tenantId:t,createdByUserId:u,moduleSlug:lane,itemType:kind,status:'pending',title:'Sealed cash drop awaiting independent receiver',data:{commandId:c.commandId,shiftId:c.shiftId,shiftOn:c.shiftOn,bagReference:c.bagReference,cashierEvidenceReference:c.cashierEvidenceReference,command:JSON.stringify(c),requestDigest:d}}).returning();
   await tx.insert(activityFeed).values({tenantId:t,userId:u,entityType:kind,entityId:row.id,action:'consignment_cash_drop_prepared',metadata:{moduleSlug:slug,digest:d}});const view=await read(tx,t,row);if(!view)throw Error('DROP');return {status:201 as const,view};
  });return result?reply.code(result.status).send(result.view):reply.code(409).send({error:'Original source changed, another drop pending or physical amount exceeds accounted cash; no release authorized.'});}catch{return reply.code(503).send({error:'Original request uncertain. Reopen the exact drawer before repeating.'});}
 });
 app.post(path+'/decision',{preHandler:guards,bodyLimit:1000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const c=parseDecision(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Choose exact pending custody and independent evidence.'});
 try{const result=await db.transaction(async tx=>{await lock(tx,t);const [row]=await tx.select().from(items).where(and(own(t),eq(items.id,c.dropId))).limit(1);if(!row)return null;const old=await read(tx,t,row),d=hash([t,u,c]);if(!old||old.requestDigest!==c.requestDigest)return null;if(old.status!=='pending')return old.decision?.actorId===u&&old.decision.digest===d?{status:200 as const,view:old}:null;
   const s=await openShift(tx,t,old.command.shiftId);if(!s||s.createdByUserId!==old.cashierId||s.data.shiftOn!==old.command.shiftOn||await duplicate(tx,t,[c.evidenceReference]))return null;
   if(c.decision==='received'){if(!enabled()||!manage(r)||u===old.cashierId||c.receivedAmountCents!==old.command.amountCents||old.command.shiftOn!==new Date().toISOString().slice(0,10))return null;const total=await currentCashCents(tx,t,s),a=await readCashDropSet(tx,t,s.id,s.createdByUserId,String(s.data.shiftOn));if(total===null||!a||a.pending!==1||a.cashDropCents+old.command.amountCents>total)return null;}else if(u!==old.cashierId)return null;
   const [saved]=await tx.update(items).set({status:c.decision==='received'?'received':'cancelled',version:2,updatedAt:new Date(),data:{...row.data,decisionBy:u,decision:JSON.stringify(c),decisionReference:c.evidenceReference,decisionDigest:d}}).where(and(own(t),eq(items.id,row.id),eq(items.version,1),eq(items.status,'pending'))).returning();
   if(!saved)return null;await tx.insert(activityFeed).values({tenantId:t,userId:u,entityType:kind,entityId:row.id,action:'consignment_cash_drop_decided',metadata:{moduleSlug:slug,digest:d}});const view=await read(tx,t,saved);if(!view)throw Error('DROP');return {status:200 as const,view};
 });return result?reply.code(result.status).send(result.view):reply.code(409).send({error:'Custody receipt refused. Exact original and distinct receiver required; no bank posting.'});}catch{return reply.code(503).send({error:'Original decision uncertain; reopen the exact drawer.'});}
 });
}
