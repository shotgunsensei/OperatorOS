import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {readCashDropSet} from './consignment-native-cash-drop.js';
import {computeConsignmentBlindClose} from './consignment-cash-shift.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',lane='consignment-cash-drop-planning-private',kind='cash_drop_proposal_v1',path='/v1/modules/consignment/industry-operations/cash-drop-planning';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v),digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),int=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(tenant:string,module=slug)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,module),isNull(items.deletedAt)];
const enabled=()=>process.env.OPERATOROS_CONSIGNMENT_CASH_DROP_PLANNING==='1';
const exact=(v:unknown,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))?v as Record<string,unknown>:null;
type Command={shiftId:string;shiftVersion:1;proposedCents:number;bagReference:string;evidenceReference:string};
function parse(v:unknown):Command|null{const c=exact(v,['shiftId','shiftVersion','proposedCents','bagReference','evidenceReference']);if(!c||!uuid(c.shiftId)||c.shiftVersion!==1||!int(c.proposedCents,1,99_999_999)||!uuid(c.bagReference)||!uuid(c.evidenceReference)||c.bagReference===c.evidenceReference)return null;return {shiftId:c.shiftId,shiftVersion:1,proposedCents:c.proposedCents,bagReference:c.bagReference,evidenceReference:c.evidenceReference};}
async function source(tx:Tx,t:string,u:string,c:Command){
 const [shift]=await tx.select().from(items).where(and(...scope(t),eq(items.itemType,'industry_v1:cash_shift'),eq(items.id,c.shiftId),eq(items.status,'open'))).limit(1);
 if(!shift||shift.version!==c.shiftVersion||shift.createdByUserId===u||typeof shift.data.shiftOn!=='string'||shift.data.shiftOn!==new Date().toISOString().slice(0,10))return null;
 const rows=await tx.select().from(items).where(and(...scope(t),eq(items.itemType,'industry_v1:recorded_cart'),sql`${items.data}->>'drawerShiftId'=${shift.id}`)).limit(5001);
 if(rows.some(r=>r.status!=='recorded'||r.version!==1||r.createdByUserId!==shift.createdByUserId||r.data.recordedOn!==shift.data.shiftOn||r.data.tenderMethod!=='cash')||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
 const drops=await readCashDropSet(tx,t,shift.id,shift.createdByUserId,String(shift.data.shiftOn));if(!drops||drops.pending)return null;const totals=computeConsignmentBlindClose(shift.data.openingCents,rows.map(r=>r.data.recordedTenderCents),0,drops.cashDropCents);if(!totals)return null;
 const receiptDigest=hash(rows.map(r=>[r.id,r.data.recordedTenderCents]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
 const sourceDigest=hash([t,u,c,shift.data.shiftOn,shift.createdByUserId,shift.data.openingCents,receiptDigest,drops.dropDigest]);
 return {shiftId:shift.id,shiftVersion:shift.version,shiftOn:shift.data.shiftOn,proposedCents:c.proposedCents,openingCents:totals.openingCents,recordedCashCents:totals.recordedCashCents,expectedBefore:totals.expectedCents,expectedAfterProposedDrop:totals.expectedCents-c.proposedCents,amountFits:c.proposedCents<=totals.expectedCents,receiptDigest,sourceDigest,canMoveCash:false as const};
}
async function recorded(tx:Tx,t:string,r:typeof items.$inferSelect){
 try{const d=r.data,c=parse(JSON.parse(String(d.command)));if(!c||r.version!==1||r.status!=='planned'||!uuid(d.commandId)||!digest(d.sourceDigest)||!int(d.expectedBefore,0,4_500_099_954_999)||!int(d.expectedAfter,0,4_500_099_954_999)||d.expectedAfter!==d.expectedBefore-c.proposedCents||d.shiftId!==c.shiftId||d.bagReference!==c.bagReference||d.evidenceReference!==c.evidenceReference||d.digest!==hash([t,r.createdByUserId,d.commandId,c,d.sourceDigest,d.expectedBefore,d.expectedAfter]))return null;
 const audit=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityId,r.id),eq(activityFeed.entityType,kind),eq(activityFeed.action,'consignment_cash_drop_proposal_recorded'),eq(activityFeed.userId,r.createdByUserId))).limit(2);if(audit.length!==1||audit[0].metadata?.digest!==d.digest)return null;
 return {id:r.id,commandId:d.commandId,shiftId:c.shiftId,proposedCents:c.proposedCents,expectedBefore:d.expectedBefore,expectedAfterProposedDrop:d.expectedAfter,sourceDigest:d.sourceDigest,bagReference:c.bagReference,evidenceReference:c.evidenceReference,canMoveCash:false as const};
 }catch{return null;}
}
/** Native under-lock planning only, no physical release. Only the separately confirmed native drop custody lane
 * can influence a new close. Historical no-drop proofs remain unchanged.
 * Real drops need versioned dual custody and independently reviewed finance
 * policy. No planned item may influence the register arithmetic. */
export function registerConsignmentCashDropPlanning(app:FastifyInstance,manage:(r:unknown)=>boolean,lock:(tx:Tx,t:string)=>Promise<void>){
 const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],actor=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string}};return {t:a.tenantContext.tenantId,u:a.user.id};};
 app.get(path,{preHandler:guards},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Manager access required.'});const {t,u}=actor(r);
  const result=await db.transaction(async tx=>{const open=await tx.select().from(items).where(and(...scope(t),eq(items.itemType,'industry_v1:cash_shift'),eq(items.status,'open'))).limit(101);if(open.length>100)return null;const proposals=await tx.select().from(items).where(and(...scope(t,lane),eq(items.itemType,kind),eq(items.createdByUserId,u))).orderBy(items.createdAt).limit(101);if(proposals.length>100)return null;const own=[];for(const row of proposals){const value=await recorded(tx,t,row);if(!value)return null;own.push(value);}return {open:open.filter(s=>s.version===1&&s.createdByUserId!==u&&s.data.shiftOn===new Date().toISOString().slice(0,10)).map(s=>({id:s.id,version:s.version,shiftOn:s.data.shiftOn})),proposals:own,writeEnabled:enabled(),canMoveCash:false};},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(409).send({error:'Planning evidence unavailable; no cash is authorized.'});
 });
 app.post(path+'/prepare',{preHandler:guards,bodyLimit:1000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Manager access required.'});const c=parse(r.body),{t,u}=actor(r);if(!c)return reply.code(400).send({error:'Choose the other cashier’s current shift and exact planned amount.'});const result=await db.transaction(tx=>source(tx,t,u,c),{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(409).send({error:'Current exact drawer source unavailable.'});});
 app.post(path,{preHandler:guards,bodyLimit:1500},async(r,reply)=>{reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Manager access required.'});const b=exact(r.body,['commandId','command','sourceDigest','reviewedNoMovement']),c=b&&parse(b.command),{t,u}=actor(r);if(!b||!c||!uuid(b.commandId)||!digest(b.sourceDigest)||b.reviewedNoMovement!==true)return reply.code(400).send({error:'Confirm exact planned review only; no movement authorized.'});const commandId=b.commandId,sourceDigest=b.sourceDigest;
  try{const result=await db.transaction(async tx=>{await lock(tx,t);const prior=await tx.select().from(items).where(and(...scope(t,lane),eq(items.itemType,kind),sql`(${items.data}->>'commandId'=${commandId} OR ${items.data}->>'bagReference'=${c.bagReference} OR ${items.data}->>'evidenceReference'=${c.evidenceReference})`)).limit(2);
   if(prior.length){const p=prior.length===1&&prior[0].createdByUserId===u?await recorded(tx,t,prior[0]):null;return p&&p.commandId===commandId&&p.sourceDigest===sourceDigest&&prior[0].data.command===JSON.stringify(c)?{status:200 as const,receipt:p}:null;}
   const fresh=await source(tx,t,u,c);if(!enabled()||!fresh||fresh.sourceDigest!==sourceDigest||!fresh.amountFits)return null;
   const d=hash([t,u,commandId,c,sourceDigest,fresh.expectedBefore,fresh.expectedAfterProposedDrop]);
   const [row]=await tx.insert(items).values({tenantId:t,createdByUserId:u,moduleSlug:lane,itemType:kind,title:'Proposed cash custody movement — not authorized',status:'planned',data:{commandId,shiftId:c.shiftId,command:JSON.stringify(c),sourceDigest,bagReference:c.bagReference,evidenceReference:c.evidenceReference,expectedBefore:fresh.expectedBefore,expectedAfter:fresh.expectedAfterProposedDrop,digest:d}}).returning();
   await tx.insert(activityFeed).values({tenantId:t,userId:u,entityType:kind,entityId:row.id,action:'consignment_cash_drop_proposal_recorded',metadata:{moduleSlug:slug,digest:d}});const receipt=await recorded(tx,t,row);if(!receipt)throw Error('PROPOSAL');return {status:201 as const,receipt};
  });return result?reply.code(result.status).send(result.receipt):reply.code(409).send({error:'Original source changed or proposal unavailable. No drop was posted.'});}catch{return reply.code(503).send({error:'Proposal not confirmed; reopen the original planning desk.'});}
 });
}
