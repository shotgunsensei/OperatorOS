import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,or,sql} from 'drizzle-orm';
import {assertDisposableDatabaseEnvironment} from '../../../../scripts/parity/lib/database.mjs';
import {db,databasePool} from '../../src/db.js';
import {moduleWorkflowItems as items,activityFeed} from '../../src/schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../../src/lib/tenant-auth.js';
import {originalUntaxedReturnLine} from '../../src/lib/industry/consignment-checkout-line-return.js';
import {syntheticId} from './consignment-store-credit-ledger.js';

export const fixtureReturnCreditPath='/__fixture/consignment/return-credit-entitlement';
export const fixtureReturnCreditKind='synthetic-native-return-credit-entitlement-v1';
const testSlug='consignment-credit-fixture',nativeSlug='consignment';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Row={id:string;version:number;status:string;data:Data};
type Authority={tenantId:string;returnId:string;returnVersion:number;externalReference:string;cents:number;
  classification:'synthetic_credit_already_observed_in_lieu';anyFundsMoved:false;verified:true};
export type VerifiedSyntheticReturnCredit=(tx:Tx,scope:{tenantId:string;returnId:string;externalReference:string})=>Promise<Authority|null>;
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const reference=(v:unknown):v is string=>typeof v==='string'&&/^SYNTH-[A-Z0-9][A-Z0-9_.-]{3,67}$/.test(v);
const fault=(status:404|409,error:string)=>({ok:false as const,status,error});
export function parseSyntheticReturnCredit(raw:unknown){
  const fields=['returnId','returnVersion','stockVersion','receiptVersion','externalReference','cents','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(key=>!Object.hasOwn(raw,key)))return null;
  const r=raw as Record<string,unknown>;
  if(!syntheticId(r.returnId)||!integer(r.returnVersion,1,2147483647)||!integer(r.stockVersion,1,2147483647)||
    !integer(r.receiptVersion,1,2147483647)||!reference(r.externalReference)||!integer(r.cents,1,99_999_999)||r.reviewed!==true)return null;
  return {returnId:r.returnId,returnVersion:r.returnVersion,stockVersion:r.stockVersion,receiptVersion:r.receiptVersion,
    externalReference:r.externalReference,cents:r.cents};
}
type Command=NonNullable<ReturnType<typeof parseSyntheticReturnCredit>>;
export function matchesVerifiedSyntheticReturnCredit(command:Command,authority:Authority|null,tenantId:string){
  return Boolean(authority&&authority.verified===true&&authority.anyFundsMoved===false&&
    authority.classification==='synthetic_credit_already_observed_in_lieu'&&authority.tenantId===tenantId&&authority.returnId===command.returnId&&
    authority.returnVersion===command.returnVersion&&authority.externalReference===command.externalReference&&authority.cents===command.cents);
}
export function exactSyntheticReturnCreditBoundary(command:Command,event:Row,stock:Row,checkout:Row){
  const evidence=event.data,original=checkout.data;
  if(event.id!==command.returnId||event.version!==command.returnVersion||event.status!=='recorded'||
    stock.status!=='sale_returned'||stock.version!==command.stockVersion||checkout.status!=='recorded'||checkout.version!==command.receiptVersion||
    evidence.stockId!==stock.id||evidence.checkoutId!==checkout.id||stock.data.returnReceiptId!==event.id||
    stock.data.checkoutReceiptId!==checkout.id||evidence.refundReference!==command.externalReference||
    stock.data.refundReceiptReference!==command.externalReference||evidence.refundedItemCents!==command.cents||
    stock.data.refundedItemCents!==command.cents||stock.data.saleCents!==command.cents||
    !integer(evidence.expectedVersion,1,2147483646)||stock.version!==evidence.expectedVersion+1||
    stock.data.saleDate!==original.recordedOn||stock.data.returnDate!==evidence.returnDate||
    stock.data.checkoutTenderRef!==original.tenderReference)return false;
  const line=originalUntaxedReturnLine(original,evidence);
  return Boolean(line&&line.cents===command.cents&&line.sku===stock.data.sku);
}

/** Explicit disposable opt-in only. Never register in runtime routes. */
export function registerSyntheticReturnCreditFixture(app:FastifyInstance,capability?:{
  enabled:true;syntheticOnly:true;tenantId:string;readVerifiedSource:VerifiedSyntheticReturnCredit;
}){
  if(!capability)return;
  if(capability.enabled!==true||capability.syntheticOnly!==true||!syntheticId(capability.tenantId)||
    typeof capability.readVerifiedSource!=='function')throw new Error('Synthetic return-credit capability is not enabled.');
  assertDisposableDatabaseEnvironment({...process.env,DATABASE_URL:databasePool.options.connectionString});
  const {tenantId,readVerifiedSource}=capability;
  const guards=[requireTenantMember,requireTenantModuleAccess(nativeSlug),requireTenantModuleWriteAccess];
  app.post(fixtureReturnCreditPath,{preHandler:guards,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=request as unknown as {tenantContext:{tenantId:string;role?:string};tenantModuleAccessLevel?:string;user:{id:string}};
    if(req.tenantContext.tenantId!==tenantId)return reply.code(404).send({error:'Synthetic return-credit scope not found.'});
    const manager=req.tenantModuleAccessLevel==='manager'||req.tenantModuleAccessLevel==='user'&&
      (req.tenantContext.role==='owner'||req.tenantContext.role==='admin');
    if(!manager)return reply.code(403).send({error:'Fixture manager access required.'});
    const command=parseSyntheticReturnCredit(request.body);
    if(!command)return reply.code(400).send({error:'Use exact synthetic evidence for an original recorded return.'});
    const actorId=req.user.id;
    const result=await db.transaction(async tx=>{
      // Serializes candidate observations without changing the native lock,
      // balances or any recorded return, checkout or stock row.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'fixture-cs17-return:'+tenantId},0))`);
      const native=[eq(items.tenantId,tenantId),eq(items.moduleSlug,nativeSlug),isNull(items.deletedAt)];
      const [event]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:checkout_line_return'),
        eq(items.id,command.returnId))).limit(1).for('share');
      if(!event)return fault(404,'Eligible native recorded return not found.');
      const [checkout]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:recorded_cart'),
        eq(items.id,String(event.data.checkoutId)))).limit(1).for('share');
      const [stock]=await tx.select().from(items).where(and(...native,eq(items.itemType,'industry_v1:stock_item'),
        eq(items.id,String(event.data.stockId)))).limit(1).for('share');
      if(!checkout||!stock||!exactSyntheticReturnCreditBoundary(command,event,stock,checkout))
        return fault(409,'The original untaxed checkout line, exact refunded cents, stock version, and return evidence did not match.');
      const proof=await readVerifiedSource(tx,{tenantId,returnId:command.returnId,externalReference:command.externalReference});
      if(!matchesVerifiedSyntheticReturnCredit(command,proof,tenantId))
        return fault(409,'Independently verified synthetic credit in lieu of funds is required. Native return data alone does not identify the refund medium.');
      const prior=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,testSlug),
        eq(items.itemType,fixtureReturnCreditKind),or(
          sql`${items.data}->>'returnId' = ${command.returnId}`,
          sql`${items.data}->>'externalReference' = ${command.externalReference}`,
        ))).limit(2);
      if(prior.length){
        if(prior.length===1&&!prior[0].deletedAt&&prior[0].createdByUserId===actorId&&
          Object.entries(command).every(([key,val])=>prior[0].data[key]===val))
          return {ok:true as const,replay:true,id:prior[0].id};
        return fault(409,'That original return or external reference was already used.');
      }
      const [entry]=await tx.insert(items).values({
        tenantId,createdByUserId:actorId,moduleSlug:testSlug,itemType:fixtureReturnCreditKind,title:'Synthetic nonredeemable return entitlement',
        status:'observed',data:{...command,stockId:stock.id,checkoutId:checkout.id,syntheticOnly:true,redemptionEnabled:false,instrumentCreated:false},
      }).returning({id:items.id});
      await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'fixture_native_return_credit_entitlement_observed',
        entityType:fixtureReturnCreditKind,entityId:entry.id,metadata:{moduleSlug:testSlug,returnId:event.id,cents:command.cents}});
      return {ok:true as const,replay:false,id:entry.id};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send({id:result.id,returnId:command.returnId,observedSyntheticCents:command.cents,
      instrumentCreated:false,redemptionEnabled:false,consignorLedgerChanged:false});
  });
}
