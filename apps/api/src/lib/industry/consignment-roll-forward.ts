import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentPeriod,snapshotConsignmentPeriod} from './consignment.js';

type Data=Record<string,string|number|boolean|null>;
type LedgerRow=Parameters<typeof snapshotConsignmentPeriod>[1][number];
type Adjustment=NonNullable<Parameters<typeof snapshotConsignmentPeriod>[2]>[number];
type Event=ReturnType<typeof snapshotConsignmentPeriod>['events'][number];
type Prior={id:string;closingCents:unknown}|undefined;
const slug='consignment', limit=10_000, pageSize=50;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function consignmentPeriodSourceDigest(tenantId:string,consignorId:string,month:string,events:Event[]){
  return createHash('sha256').update(JSON.stringify({tenantId,consignorId,month,events})).digest('hex');
}
export function proveConsignmentRollForward(scope:{tenantId:string;consignorId:string},archive:Data,
  ledger:LedgerRow[],adjustments:Adjustment[],prior:Prior,offset:number){
  const failed=(reason:string)=>({verified:false as const,reason,basis:null,totalSources:0,nextOffset:null,lines:[]});
  if(ledger.length+adjustments.length>limit)return failed('Source evidence exceeds the proof limit. No partial lines were returned.');
  if(typeof archive.sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(archive.sourceDigest))
    return failed('This archived statement has no supported source digest.');
  try{
    const month=String(archive.month),{totals,events}=snapshotConsignmentPeriod(month,ledger,adjustments);
    if(Object.entries(totals).some(([key,value])=>archive[key]!==value)||
      consignmentPeriodSourceDigest(scope.tenantId,scope.consignorId,month,events)!==archive.sourceDigest)
      return failed('Retained source records do not match the archived statement. The original archive was not changed.');
    if(prior&&prior.closingCents!==totals.openingCents)
      return failed('The preceding archived close does not match this opening payable.');
    const lines=events.map(event=>({id:event.id,
      sourceType:event.kind==='adjustment'?'period_adjustment':'stock_item',
      kind:event.kind,on:event.on,scope:event.on<totals.periodStart?'opening':'movement',
      signedCents:event.kind==='paid'||event.kind==='refund'?-event.cents:event.cents,
    })).sort((a,b)=>a.on.localeCompare(b.on)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
    return {verified:true as const,reason:null,basis:prior?{kind:'prior_statement' as const,id:prior.id}:{kind:'retained_preperiod_facts' as const},
      totalSources:lines.length,nextOffset:offset+pageSize<lines.length?offset+pageSize:null,lines:lines.slice(offset,offset+pageSize)};
  }catch{
    return failed('The retained source evidence is missing or invalid. No unverified lines were returned.');
  }
}
function archiveView(id:string,data:Data){
  const cents=(field:string)=>typeof data[field]==='number'&&Number.isSafeInteger(data[field])?data[field]:null;
  return {id,month:data.month,consignorTitle:data.consignorTitle,periodStart:data.periodStart,periodThrough:data.periodThrough,
    openingCents:cents('openingCents'),salePayableCents:cents('salePayableCents'),recordedPaidCents:cents('recordedPaidCents'),
    recordedReturnCents:cents('recordedReturnCents'),adjustmentCents:cents('adjustmentCents'),closingCents:cents('closingCents'),
    sourceDigest:typeof data.sourceDigest==='string'&&/^[a-f0-9]{64}$/.test(data.sourceDigest)?data.sourceDigest:null};
}
export function registerConsignmentRollForward(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/payable-proof/:statementId',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
      reply.header('Cache-Control','no-store');
      if(!hasManagerAccess(request))return reply.code(403).send({error:'This proof requires manager access.'});
      const {statementId}=request.params as {statementId:string};
      const query=(request.query??{}) as Record<string,unknown>,raw=query.offset??'0';
      if(!uuid.test(statementId)||Object.keys(query).some(key=>key!=='offset')||
        typeof raw!=='string'||!/^(?:0|[1-9][0-9]{0,4})$/.test(raw)||Number(raw)>2*limit||Number(raw)%pageSize!==0)
        return reply.code(400).send({error:'Choose an archived statement and valid source page.'});
      const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
      const proof=await db.transaction(async tx=>{
        const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
        const statements=[...scope,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
        const [archive]=await tx.select({id:items.id,data:items.data}).from(items).where(and(...statements,eq(items.id,statementId))).limit(1);
        if(!archive)return null;
        const view=archiveView(archive.id,archive.data);
        const consignorId=String(archive.data.consignorId),month=String(archive.data.month);
        if(!uuid.test(consignorId)||!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month))
          return {archive:view,proof:{verified:false,reason:'This archived statement is missing its consignor or month.',basis:null,totalSources:0,nextOffset:null,lines:[]}};
        const {start,through}=consignmentPeriod(month);
        const before=new Date(Date.parse(start)-86_400_000).toISOString().slice(0,7);
        const party=sql`${items.data}->>'consignorId' = ${consignorId}`;
        const [prior]=await tx.select({id:items.id,closingCents:sql<unknown>`${items.data}->'closingCents'`}).from(items)
          .where(and(...statements,party,sql`${items.data}->>'month' = ${before}`)).limit(1);
        const ledger=await tx.select({id:items.id,status:items.status,data:items.data}).from(items).where(and(
          ...scope,party,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled','sale_returned']),
          sql`${items.data}->>'saleDate' <= ${through}`,
        )).limit(limit+1);
        const adjustments=await tx.select({id:items.id,data:items.data}).from(items).where(and(
          ...scope,party,eq(items.itemType,'industry_v1:period_adjustment'),sql`${items.data}->>'effectiveOn' <= ${through}`,
        )).limit(limit+1);
        return {archive:view,proof:proveConsignmentRollForward({tenantId,consignorId},archive.data,ledger,adjustments,prior,Number(raw))};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
      if(!proof)return reply.code(404).send({error:'Archived statement not found.'});
      return proof;
    });
}
