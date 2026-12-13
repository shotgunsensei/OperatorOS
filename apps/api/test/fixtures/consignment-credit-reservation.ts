import type {FastifyInstance} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {assertDisposableDatabaseEnvironment} from '../../../../scripts/parity/lib/database.mjs';
import {db,databasePool} from '../../src/db.js';
import {moduleWorkflowItems as items} from '../../src/schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../../src/lib/tenant-auth.js';
import {applySyntheticCreditEvent} from './consignment-credit-reservation-policy.js';

export const reservationPath='/__fixture/consignment/credit-reservation';
const slug='consignment-credit-fixture',sourceType='synthetic-native-return-credit-entitlement-v1';
const eventType='synthetic-credit-reservation-v1',cap=100;
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const ref=(value:unknown):value is string=>typeof value==='string'&&/^SYNTH-[A-Z0-9][A-Z0-9_.-]{3,67}$/.test(value);
const exact=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=max;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Authority={tenantId:string;sourceId:string;sourceVersion:number;cents:number;buyerKey:string;claimVersion:number;synthetic:true;active:true};
export type ReadSyntheticBuyerEvidence=(tx:Tx,scope:{tenantId:string;sourceId:string})=>Promise<Authority|null>;

function parse(raw:unknown){
  const fields=['sourceId','sourceVersion','action','cents','before','reference','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(f=>!Object.hasOwn(raw,f)))return null;
  const b=raw as Record<string,unknown>;
  const {sourceId,sourceVersion,action,cents,before,reference}=b;
  if(!uuid(sourceId)||!exact(sourceVersion,2147483647)||(action!=='reserve'&&action!=='release')||
    !exact(cents,99_999_999)||(before!==null&&!uuid(before))||!ref(reference)||b.reviewed!==true)return null;
  return {sourceId,sourceVersion,action,cents,before,reference};
}
const fault=(status:404|409,error:string)=>({ok:false as const,status,error});
export function registerSyntheticReservationFixture(app:FastifyInstance,capability?:{
  enabled:true;syntheticOnly:true;tenantId:string;readBuyer:ReadSyntheticBuyerEvidence;
}){
  if(!capability)return;
  if(capability.enabled!==true||capability.syntheticOnly!==true||!uuid(capability.tenantId)||typeof capability.readBuyer!=='function')throw Error('Synthetic booking requires explicit opt-in.');
  assertDisposableDatabaseEnvironment({...process.env,DATABASE_URL:databasePool.options.connectionString});
  const {tenantId,readBuyer}=capability;
  const preHandler=[requireTenantMember,requireTenantModuleAccess('consignment'),requireTenantModuleWriteAccess];
  app.post(reservationPath,{preHandler,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=request as unknown as {tenantContext:{tenantId:string;role?:string};tenantModuleAccessLevel?:string;user:{id:string}};
    if(req.tenantContext.tenantId!==tenantId)return reply.code(404).send({error:'No synthetic reservation here.'});
    const manager=req.tenantModuleAccessLevel==='manager'||req.tenantModuleAccessLevel==='user'&&
      (req.tenantContext.role==='owner'||req.tenantContext.role==='admin');
    if(!manager)return reply.code(403).send({error:'Fixture manager access required.'});
    const command=parse(request.body);
    if(!command)return reply.code(400).send({error:'Use only exact synthetic reservation evidence.'});
    const result=await db.transaction(async tx=>{
      // Both supported event writers serialize by tenant: references are globally one-use within this test lane.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'fixture-cs17-reservation:'+tenantId},0))`);
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug)];
      const [source]=await tx.select().from(items).where(and(...lane,eq(items.itemType,sourceType),eq(items.id,command.sourceId),isNull(items.deletedAt))).for('share').limit(1);
      if(!source)return fault(404,'Synthetic return evidence unavailable.');
      const limit=source.data.cents;
      if(source.status!=='observed'||source.version!==command.sourceVersion||source.data.syntheticOnly!==true||
        source.data.instrumentCreated!==false||source.data.redemptionEnabled!==false||!exact(limit,99_999_999))
        return fault(409,'Source differs from exact synthetic return evidence.');
      const claim=await readBuyer(tx,{tenantId,sourceId:source.id});
      if(!claim||claim.synthetic!==true||claim.active!==true||claim.tenantId!==tenantId||claim.sourceId!==source.id||
        claim.sourceVersion!==source.version||claim.cents!==limit||!ref(claim.buyerKey)||!exact(claim.claimVersion,2147483647))
        return fault(409,'Independent synthetic buyer evidence did not match.');
      const events=await tx.select().from(items).where(and(...lane,eq(items.itemType,eventType),
        sql`${items.data}->>'sourceId' = ${source.id}`)).limit(cap+1);
      if(events.length>cap||events.some(e=>e.deletedAt||e.status!=='recorded'||e.data.sourceVersion!==source.version||
        e.data.claimVersion!==claim.claimVersion||e.data.buyerKey!==claim.buyerKey||!exact(e.data.sequence,cap)))
        return fault(409,'Recorded evidence is inconsistent with this exact source and buyer; nothing changed.');
      events.sort((a,b)=>Number(a.data.sequence)-Number(b.data.sequence));
      let last:string|null=null,held=0;
      for(let i=0;i<events.length;i++){
        const e=events[i],d=e.data;
        const next=(d.action==='reserve'||d.action==='release')&&typeof d.cents==='number'?
          applySyntheticCreditEvent(limit,held,d.action,d.cents):null;
        if(d.sequence!==i+1||d.before!==last||next===null||d.held!==next)return fault(409,'Recorded event chain is inconsistent.');
        held=next;last=e.id;
      }
      const prior=await tx.select().from(items).where(and(...lane,eq(items.itemType,eventType),
        sql`${items.data}->>'reference' = ${command.reference}`)).limit(2);
      if(prior.length){
        const p=prior[0];
        if(prior.length!==1||!events.some(e=>e.id===p.id)||p.createdByUserId!==req.user.id||
          !Object.entries(command).every(([key,val])=>p.data[key]===val))
          return fault(409,'This synthetic reference was used for different evidence.');
        // Always echo the original immutable receipt; do not present it as current balance.
        return {ok:true as const,replay:true,id:p.id,heldAfterReceipt:p.data.held};
      }
      const next=applySyntheticCreditEvent(limit,held,command.action,command.cents);
      if(events.length===cap||command.before!==last||next===null)
        return fault(409,'This exact synthetic reservation is stale, already held, too large, or the ledger is full.');
      const [entry]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:eventType,
        createdByUserId:req.user.id,title:'Synthetic non-redeemable credit reservation evidence',status:'recorded',
        data:{...command,buyerKey:claim.buyerKey,claimVersion:claim.claimVersion,sequence:events.length+1,held:next}}).returning({id:items.id});
      return {ok:true as const,replay:false,id:entry.id,heldAfterReceipt:next};
    });
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return reply.code(result.replay?200:201).send({id:result.id,syntheticHeldCentsAfterReceipt:result.heldAfterReceipt,
      spendable:false,instrumentCreated:false,paymentMade:false,consignorLedgerChanged:false});
  });
}
