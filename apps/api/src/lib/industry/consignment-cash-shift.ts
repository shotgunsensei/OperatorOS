import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../schema.js';
import {readCashDropSet,cashDropCloseSeal,matchesCashDropSeal} from './consignment-native-cash-drop.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;actorId:string};
type Fail=(message:string)=>Error;
const slug='consignment',shiftType='industry_v1:cash_shift',closeType='industry_v1:cash_shift_close',receiptType='industry_v1:recorded_cart';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isId=(value:unknown):value is string=>typeof value==='string'&&uuid.test(value);
const integer=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;
const day=(value:Date)=>value.toISOString().slice(0,10);
const limit=5000;
const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const owned=(actor:Actor)=>[...lane(actor.tenantId),eq(items.createdByUserId,actor.actorId)];
const bound=(value:unknown)=>typeof value==='string'?value.trim():'';
type Failure={ok:false;status:400|404|409;error:string};
const fault=(status:Failure['status'],error:string):Failure=>({ok:false,status,error});
const maximum=4_500_099_954_999;
export function parseConsignmentCashOpen(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const row=raw as Record<string,unknown>;
  if(Object.keys(row).length!==3||!isId(row.shiftId)||!integer(row.openingCents,99_999_999)||row.verified!==true)return null;
  return {shiftId:row.shiftId,openingCents:row.openingCents};
}
export function parseConsignmentCashClose(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const row=raw as Record<string,unknown>,note=bound(row.note);
  const hasBasis=Object.hasOwn(row,'countBasis');
  if(Object.keys(row).length!==(hasBasis?4:3)||!integer(row.countedCents,maximum)||row.verified!==true||note.length<5||note.length>180||
    (hasBasis&&(typeof row.countBasis!=='string'||! /^[a-f0-9]{64}$/.test(row.countBasis))))return null;
  return {countedCents:row.countedCents,note,...(hasBasis?{countBasis:String(row.countBasis)}:{})};
}
export function computeConsignmentBlindClose(floatCents:unknown,receiptAmounts:unknown[],countedCents:unknown,cashDropCents:unknown=0){
  if(receiptAmounts.length>limit||!integer(floatCents,99_999_999)||!integer(countedCents,maximum)||!integer(cashDropCents,maximum))return null;
  let recordedCashCents=0;
  for(const amount of receiptAmounts){if(!integer(amount,899_999_991)||amount===0)return null;recordedCashCents+=amount;}
  const expectedCents=floatCents+recordedCashCents-cashDropCents;
  if(!Number.isSafeInteger(expectedCents)||expectedCents<0)return null;
  return {openingCents:floatCents,receiptCount:receiptAmounts.length,recordedCashCents,expectedCents,countedCents,varianceCents:countedCents-expectedCents};
}
function linkedCashDigest(receipts:ReadonlyArray<{id:string;data:Record<string,unknown>}>){
  return createHash('sha256').update(JSON.stringify(receipts.map(receipt=>[receipt.id,receipt.data.recordedTenderCents])
    .sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))).digest('hex');
}
function openView(row:{id:string;data:Record<string,unknown>}){
  return {id:row.id,shiftOn:row.data.shiftOn,openingCents:row.data.openingCents};
}
function closeView(row:{id:string;data:Record<string,unknown>}){
  return {id:row.id,...row.data};
}
/** Called only under the same lock as drawer open/close and stock checkout. */
export async function assertConsignmentCashShift(tx:Tx,actor:Actor,shiftId:string,utcToday:string,badState:Fail){
  const [row]=await tx.select({id:items.id,data:items.data}).from(items)
    .where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId),eq(items.status,'open'))).limit(1);
  if(!row||row.data.shiftOn!==utcToday)throw badState('Select your current open cash shift. Refresh before attributing cash.');
}
const voidEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_EMPTY_DRAWER_VOID==='1';
const validDay=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&day(new Date(v+'T00:00:00Z'))===v;
const voidReference=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(v);
export function readEmptyDrawerVoid(row:{id:string;status:string;version:number;createdByUserId:string|null;data:Record<string,unknown>}){
 const d=row.data;return row.status==='voided'&&row.version===2&&isId(row.id)&&isId(row.createdByUserId)&&d.voidedBy===row.createdByUserId&&voidReference(d.voidReference)&&typeof d.voidReason==='string'&&d.voidReason.length>=10&&d.voidReason.length<=180&&validDay(d.shiftOn)&&validDay(d.voidedOn)&&d.voidedOn>=d.shiftOn&&d.voidedOn<=day(new Date())&&integer(d.openingCents,99_999_999)&&d.voidNoCashMovement===true?{shiftId:row.id,shiftOn:d.shiftOn,openingCents:d.openingCents,voidedOn:d.voidedOn,reference:d.voidReference}:null;
}
async function emptyShiftEvidence(tx:Tx,tenant:string,shiftId:string){
 const [receipt]=await tx.select({id:items.id}).from(items).where(and(...lane(tenant),eq(items.itemType,receiptType),sql`${items.data}->>'drawerShiftId' = ${shiftId}`)).limit(1);
 const [close]=await tx.select({id:items.id}).from(items).where(and(...lane(tenant),eq(items.itemType,closeType),sql`${items.data}->>'shiftId' = ${shiftId}`)).limit(1);
 const [drop]=await tx.select({id:items.id}).from(items).where(and(eq(items.tenantId,tenant),eq(items.moduleSlug,'consignment-cash-drop-private'),isNull(items.deletedAt),sql`${items.data}->>'shiftId'=${shiftId}`)).limit(1);return !receipt&&!close&&!drop;
}
export function registerConsignmentCashShift(app:FastifyInstance,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const guards=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
  const path='/v1/modules/consignment/industry-operations/cash-shift';
  function actorFor(request:unknown):Actor{
    const req=request as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
  }
  app.get(path,{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const actor=actorFor(request);
    const result=await db.transaction(async tx=>{
      const [open]=await tx.select({id:items.id,data:items.data}).from(items)
        .where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.status,'open'))).limit(1);
      const [closed]=await tx.select({id:items.id,data:items.data}).from(items)
        .where(and(...owned(actor),eq(items.itemType,closeType))).orderBy(desc(items.createdAt),desc(items.id)).limit(1);
      return {active:open?openView(open):null,lastClose:closed?closeView(closed):null};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return result;
  });
  // The cashier can locate older seals without knowing an opaque shift ID.
  // Only own closed metadata is enumerated; the exact sealed-close reader
  // still recomputes all retained cash evidence before any handoff.
  app.get(path+'/history',{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const actor=actorFor(request),q=request.query as Record<string,unknown>;
    if(!q||Object.keys(q).sort().join(',')!=='from,through'||!validDay(q.from)||!validDay(q.through)||q.from>q.through||q.through>day(new Date())||Date.parse(q.through)-Date.parse(q.from)>30*86400000)return reply.code(400).send({error:'Choose a completed or current UTC drawer history interval of up to 31 days.'});
    const from=q.from,through=q.through;
    const rows=await db.select({id:items.id,data:items.data,version:items.version}).from(items).where(and(...owned(actor),eq(items.itemType,closeType),eq(items.status,'closed'),sql`${items.data}->>'shiftOn' >= ${from} AND ${items.data}->>'shiftOn' <= ${through}`)).orderBy(desc(sql`${items.data}->>'shiftOn'`),desc(items.createdAt),desc(items.id)).limit(101);
    const bounded=rows.slice(0,100),reviewable=bounded.filter(r=>r.version===1&&isId(r.id)&&isId(r.data.shiftId)&&validDay(r.data.shiftOn)&&validDay(r.data.closedOn)&&r.data.closedOn>=r.data.shiftOn);
    return {from,through,rows:reviewable.map(r=>({closeId:r.id,shiftId:r.data.shiftId,shiftOn:r.data.shiftOn,closedOn:r.data.closedOn})),truncated:rows.length>100,unverifiedCount:bounded.length-reviewable.length};
  });
  app.post(path+'/open',{preHandler:guards,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const input=parseConsignmentCashOpen(request.body);
    if(!input)return reply.code(400).send({error:'Record the opening float you counted and confirm it.'});
    const actor=actorFor(request);
    const result=await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);
      const [prior]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,input.shiftId))).limit(1);
      if(prior){
        if(prior.data.openingCents===input.openingCents&&prior.status==='open')return {ok:true as const,shift:openView(prior),replay:true};
        return fault(409,'That shift reference has already been used. Refresh before opening a shift.');
      }
      const [active]=await tx.select({id:items.id}).from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.status,'open'))).limit(1);
      if(active)return fault(409,'Close your current shift before opening another.');
      const shiftOn=day(new Date());
      const [shift]=await tx.insert(items).values({
        id:input.shiftId,tenantId:actor.tenantId,createdByUserId:actor.actorId,moduleSlug:slug,itemType:shiftType,title:'Clerk cash shift',status:'open',
        data:{shiftOn,openingCents:input.openingCents},
      }).onConflictDoNothing().returning({id:items.id,data:items.data});
      if(!shift)return fault(409,'That shift reference is unavailable. Refresh before opening another.');
      await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.actorId,action:'consignment_cash_shift_opened',entityType:shiftType,
        entityId:shift.id,metadata:{moduleSlug:slug,openingCents:input.openingCents,shiftOn}});
      return {ok:true as const,shift:openView(shift),replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send(result.shift);
  });
  // A mistaken opening can be voided before any linked tender or count; never manufacture a financial close.
  app.get(path+'/:shiftId/empty-opening',{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {shiftId}=request.params as {shiftId:string};if(!isId(shiftId))return reply.code(404).send({error:'Original shift unavailable.'});const actor=actorFor(request);
    const result=await db.transaction(async tx=>{const [shift]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId))).limit(1);if(!shift||!await emptyShiftEvidence(tx,actor.tenantId,shiftId))return null;const prior=readEmptyDrawerVoid(shift);if(prior)return {voided:prior,canVoid:false};if(shift.status!=='open'||shift.version!==1||!integer(shift.data.openingCents,99_999_999))return null;return {voided:null,canVoid:voidEnabled(),shift:openView(shift)};},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Opening is not empty, exact or available.'});
  });
  app.post(path+'/:shiftId/empty-opening',{preHandler:guards,bodyLimit:1500},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {shiftId}=request.params as {shiftId:string},raw=request.body as Record<string,unknown>|null;
    if(!isId(shiftId)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==5||!integer(raw.openingCents,99_999_999)||!validDay(raw.shiftOn)||!voidReference(raw.reference)||typeof raw.reason!=='string'||raw.reason.trim()!==raw.reason||raw.reason.length<10||raw.reason.length>180||raw.confirmedNoCashMovement!==true)return reply.code(400).send({error:'Review original opening, correction reference and confirm no cash activity occurred.'});
    const actor=actorFor(request),result=await db.transaction(async tx=>{await lock(tx,actor.tenantId);const [shift]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId))).limit(1);if(!shift)return fault(404,'Original shift unavailable.');if(shift.data.shiftOn!==raw.shiftOn||shift.data.openingCents!==raw.openingCents||!await emptyShiftEvidence(tx,actor.tenantId,shiftId))return fault(409,'Opening changed or native cash/count evidence exists. No opening was voided.');const prior=readEmptyDrawerVoid(shift);if(prior)return shift.data.voidReference===raw.reference&&shift.data.voidReason===raw.reason?{ok:true as const,receipt:prior,replay:true}:fault(409,'Original opening already has a different correction.');
      if(!voidEnabled()||shift.status!=='open'||shift.version!==1)return fault(409,'Empty-opening correction is unavailable.');
      const [duplicate]=await tx.select({id:items.id}).from(items).where(and(...lane(actor.tenantId),eq(items.itemType,shiftType),sql`${items.data}->>'voidReference'=${raw.reference}`)).limit(1);if(duplicate)return fault(409,'Opening correction reference is already used.');
      const [updated]=await tx.update(items).set({status:'voided',version:2,updatedAt:new Date(),data:{...shift.data,voidReference:String(raw.reference),voidReason:String(raw.reason),voidedOn:day(new Date()),voidedBy:actor.actorId,voidNoCashMovement:true}}).where(and(...owned(actor),eq(items.id,shiftId),eq(items.itemType,shiftType),eq(items.status,'open'),eq(items.version,1))).returning();const receipt=updated&&readEmptyDrawerVoid(updated);if(!receipt)throw Error('EMPTY_OPENING');await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.actorId,action:'consignment_empty_cash_opening_voided',entityType:shiftType,entityId:shiftId,metadata:{moduleSlug:slug,reference:raw.reference}});return {ok:true as const,receipt,replay:false};});if(!result.ok)return reply.code(result.status).send({error:result.error});return reply.code(result.replay?200:201).send(result.receipt);
  });
  // The optional robust count preparation pins the recorded cash evidence without exposing totals.
  app.get(path+'/:shiftId/count-basis',{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {shiftId}=request.params as {shiftId:string};
    if(!isId(shiftId))return reply.code(400).send({error:'Choose your exact open drawer.'});const actor=actorFor(request);
    const basis=await db.transaction(async tx=>{
      const [shift]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId),eq(items.status,'open'))).limit(1);
      if(!shift)return null;
      const cash=await tx.select({id:items.id,data:items.data}).from(items).where(and(...owned(actor),eq(items.itemType,receiptType),sql`${items.data}->>'drawerShiftId' = ${shiftId}`)).limit(limit+1);
      const drops=await readCashDropSet(tx,actor.tenantId,shiftId,actor.actorId,String(shift.data.shiftOn));
      if(!drops||drops.pending||cash.some(r=>r.data.recordedOn!==shift.data.shiftOn||r.data.tenderMethod!=='cash')||!computeConsignmentBlindClose(shift.data.openingCents,cash.map(r=>r.data.recordedTenderCents),0,drops.cashDropCents))return null;
      return {shiftId,shiftOn:shift.data.shiftOn,countBasis:cashDropCloseSeal(linkedCashDigest(cash),drops).receiptDigest,...(drops.count?{cashDropCount:drops.count}:{})};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return basis??reply.code(409).send({error:'Your original open drawer or linked cash evidence is unavailable. No count was prepared.'});
  });
  app.get(path+'/:shiftId/sealed-close',{preHandler:guards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {shiftId}=request.params as {shiftId:string};if(!isId(shiftId))return reply.code(400).send({error:'Choose the original drawer.'});const actor=actorFor(request);
    const result=await db.transaction(async tx=>{const [shift]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId),eq(items.status,'closed'))).limit(1);if(!shift)return null;
      const closed=await tx.select({id:items.id,data:items.data}).from(items).where(and(...owned(actor),eq(items.itemType,closeType),eq(items.status,'closed'),sql`${items.data}->>'shiftId' = ${shiftId}`)).limit(2);const row=closed[0];if(closed.length!==1||row.data.shiftOn!==shift.data.shiftOn||row.data.openingCents!==shift.data.openingCents)return null;
      const cash=await tx.select({id:items.id,data:items.data}).from(items).where(and(...owned(actor),eq(items.itemType,receiptType),sql`${items.data}->>'drawerShiftId' = ${shiftId}`)).limit(limit+1);
      const drops=await readCashDropSet(tx,actor.tenantId,shiftId,actor.actorId,String(shift.data.shiftOn));const totals=drops&&computeConsignmentBlindClose(shift.data.openingCents,cash.map(r=>r.data.recordedTenderCents),row.data.countedCents,drops.cashDropCents);if(!totals||cash.some(r=>r.data.recordedOn!==shift.data.shiftOn||r.data.tenderMethod!=='cash')||!matchesCashDropSeal(row.data,linkedCashDigest(cash),drops)||Object.entries(totals).some(([k,v])=>row.data[k]!==v))return null;return closeView(row);
    },{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Exact sealed drawer count is unavailable.'});
  });
  app.post(path+'/:shiftId/close',{preHandler:guards,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const {shiftId}=request.params as {shiftId:string};
    const input=parseConsignmentCashClose(request.body);
    if(!isId(shiftId)||!input)return reply.code(400).send({error:'Record the independently counted drawer and add a count note.'});
    const actor=actorFor(request);
    const result=await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);
      const [shift]=await tx.select().from(items).where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId))).limit(1);
      if(!shift)return fault(404,'Cash shift not found.');
      const [prior]=await tx.select({id:items.id,data:items.data}).from(items)
        .where(and(...owned(actor),eq(items.itemType,closeType),sql`${items.data}->>'shiftId' = ${shiftId}`)).limit(1);
      if(prior){
        if(prior.data.cashDropCount!==undefined){const drops=await readCashDropSet(tx,actor.tenantId,shiftId,actor.actorId,String(shift.data.shiftOn)),original=await tx.select({id:items.id,data:items.data}).from(items).where(and(...owned(actor),eq(items.itemType,receiptType),sql`${items.data}->>'drawerShiftId'=${shiftId}`)).limit(limit+1);
          const totals=drops&&computeConsignmentBlindClose(shift.data.openingCents,original.map(r=>r.data.recordedTenderCents),prior.data.countedCents,drops.cashDropCents);
          if(!totals||!input.countBasis||prior.data.receiptDigest!==input.countBasis||original.some(r=>r.data.recordedOn!==shift.data.shiftOn||r.data.tenderMethod!=='cash')||!matchesCashDropSeal(prior.data,linkedCashDigest(original),drops)||Object.entries(totals).some(([k,v])=>prior.data[k]!==v))return fault(409,'Reopen the original drop-bearing close.');}
        return prior.data.countedCents===input.countedCents&&prior.data.note===input.note&&(!input.countBasis||prior.data.receiptDigest===input.countBasis)?{ok:true as const,close:closeView(prior),replay:true}:fault(409,'The blind count is already sealed. Open the original close.');
      }
      if(shift.status!=='open')return fault(409,'This shift is not open.');
      const cash=await tx.select({id:items.id,data:items.data}).from(items).where(and(...owned(actor),eq(items.itemType,receiptType),
        sql`${items.data}->>'drawerShiftId' = ${shiftId}`)).limit(limit+1);
      if(cash.some(receipt=>receipt.data.recordedOn!==shift.data.shiftOn||receipt.data.tenderMethod!=='cash'))
        return fault(409,'A linked receipt has a non-cash method or differs from the original shift date. No close was recorded.');
      const drops=await readCashDropSet(tx,actor.tenantId,shiftId,actor.actorId,String(shift.data.shiftOn));
      if(!drops||drops.pending)return {...fault(409,'Resolve the exact pending custody drop before sealing the drawer.'),code:'CONSIGNMENT_COUNT_BASIS_CHANGED'};
      const totals=computeConsignmentBlindClose(shift.data.openingCents,cash.map(receipt=>receipt.data.recordedTenderCents),input.countedCents,drops.cashDropCents);
      if(!totals)return fault(409,'Linked cash evidence could not be safely reconciled. No close was recorded.');
      const seal=cashDropCloseSeal(linkedCashDigest(cash),drops),receiptDigest=seal.receiptDigest;
      if((drops.count&&!input.countBasis)||input.countBasis&&input.countBasis!==receiptDigest)return {...fault(409,'Linked cash changed after you prepared this count. Prepare again and recount before sealing.'),code:'CONSIGNMENT_COUNT_BASIS_CHANGED'};
      const now=new Date();
      const [row]=await tx.insert(items).values({
        tenantId:actor.tenantId,createdByUserId:actor.actorId,moduleSlug:slug,itemType:closeType,title:'Sealed blind cash count',status:'closed',
        data:{...totals,shiftId,shiftOn:shift.data.shiftOn,closedOn:day(now),note:input.note,...seal},
      }).returning({id:items.id,data:items.data});
      await tx.update(items).set({status:'closed',version:shift.version+1,updatedAt:now})
        .where(and(...owned(actor),eq(items.itemType,shiftType),eq(items.id,shiftId),eq(items.status,'open')));
      await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.actorId,action:'consignment_cash_shift_blind_closed',
        entityType:closeType,entityId:row.id,metadata:{moduleSlug:slug,shiftId,receiptCount:totals.receiptCount,varianceCents:totals.varianceCents}});
      return {ok:true as const,close:closeView(row),replay:false};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error,...('code' in result?{code:result.code}:{})});
    return reply.code(result.replay?200:201).send(result.close);
  });
}
