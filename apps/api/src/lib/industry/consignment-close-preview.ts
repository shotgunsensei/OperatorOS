import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {consignmentPeriod,snapshotConsignmentPeriod} from './consignment.js';
import {consignmentPeriodSourceDigest} from './consignment-roll-forward.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
type Prior={id:string;month:string;closingCents:number;sourceDigest:string|null};
const slug='consignment',uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,digest=/^[a-f0-9]{64}$/;
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const statements=(tenant:string,consignor:string)=>[...lane(tenant),eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed'),sql`${items.data}->>'consignorId'=${consignor}`];
export class ConsignmentCloseReviewError extends Error{constructor(message:string,readonly status=409){super(message);}}
const conflict=(message:string)=>new ConsignmentCloseReviewError(message);
const closeFields=['periodStart','periodThrough','openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','closingCents','saleCount','paidCount','refundCount','adjustmentCents','adjustmentCount'] as const;
const exactTotals=(data:Data)=>Object.fromEntries(closeFields.map(field=>[field,data[field]]));
const digestOf=(tenant:string,consignor:string,month:string,sourceDigest:string,prior:Prior|null,party:{title:string;reference:string},totals:Data)=>
  createHash('sha256').update(JSON.stringify({tenant,consignor,month,sourceDigest,prior,party,totals:exactTotals(totals)})).digest('hex');

async function latestPrior(tx:Tx,tenant:string,consignor:string,before?:string){
  const all=await tx.select({id:items.id,data:items.data}).from(items).where(and(...statements(tenant,consignor),
    ...(before?[sql`${items.data}->>'periodThrough'<${before}`]:[]))).orderBy(desc(sql`${items.data}->>'periodThrough'`)).limit(2);
  if(!all.length)return null;
  const [first,second]=all;
  if(second&&first.data.periodThrough===second.data.periodThrough)throw conflict('Preceding statement is ambiguous. Keep the period open for review.');
  const value=first.data,month=String(value.month);
  if(typeof value.closingCents!=='number'||!Number.isSafeInteger(value.closingCents)||consignmentPeriod(month).through!==value.periodThrough)
    throw conflict('Preceding statement is incomplete. Keep the period open for review.');
  return {id:first.id,month,closingCents:value.closingCents,sourceDigest:typeof value.sourceDigest==='string'&&digest.test(value.sourceDigest)?value.sourceDigest:null};
}

/** Same canonical inputs used by the native close while its tenant mutation lock is held. */
export async function calculateConsignmentClose(tx:Tx,tenant:string,consignor:string,month:string,reviewed:boolean){
  const period=consignmentPeriod(month),today=new Date().toISOString().slice(0,10);
  if(period.through>=today)throw conflict('Close a completed UTC calendar month only.');
  const [partyRow]=await tx.select({title:items.title,data:items.data}).from(items).where(and(...lane(tenant),eq(items.itemType,'industry_v1:consignor'),eq(items.id,consignor))).limit(1);
  if(!partyRow)throw new ConsignmentCloseReviewError('Consignor not found.',404);
  const party={title:partyRow.title,reference:String(partyRow.data.reference)};
  const prior=await latestPrior(tx,tenant,consignor);
  if(prior&&consignmentPeriod(prior.month).nextStart!==period.start)throw conflict('Close the next month in sequence. Previous statements cannot change.');
  if(reviewed&&prior&&!prior.sourceDigest)throw conflict('Preceding statement has no supported source digest. Review it before closing.');
  const ledger=await tx.select({id:items.id,status:items.status,data:items.data}).from(items).where(and(...lane(tenant),eq(items.itemType,'industry_v1:stock_item'),
    sql`${items.data}->>'consignorId'=${consignor}`,inArray(items.status,['sold','settled','sale_returned']),sql`${items.data}->>'saleDate'<=${period.through}`)).limit(10001);
  const adjustments=await tx.select({id:items.id,data:items.data}).from(items).where(and(...lane(tenant),eq(items.itemType,'industry_v1:period_adjustment'),
    sql`${items.data}->>'consignorId'=${consignor}`,sql`${items.data}->>'effectiveOn'<=${period.through}`)).limit(10001);
  if(ledger.length+adjustments.length>10000)throw conflict('This ledger exceeds the supported close size. Keep the period open for review.');
  if(reviewed&&prior){
    const preceding=snapshotConsignmentPeriod(prior.month,ledger,adjustments);
    if(preceding.totals.closingCents!==prior.closingCents||consignmentPeriodSourceDigest(tenant,consignor,prior.month,preceding.events)!==prior.sourceDigest)
      throw conflict('Preceding archive source no longer matches retained records. Keep the period open for review.');
  }
  const {totals,events}=snapshotConsignmentPeriod(month,ledger,adjustments);
  if(prior&&prior.closingCents!==totals.openingCents)throw conflict('Opening payable does not match the previous statement. Keep the period open for review.');
  const sourceDigest=consignmentPeriodSourceDigest(tenant,consignor,month,events);
  return {tenantId:tenant,consignorId:consignor,month,prior,totals,sourceDigest,consignorTitle:party.title,consignorReference:party.reference,
    reviewDigest:digestOf(tenant,consignor,month,sourceDigest,prior,party,totals)};
}

// A committed ambiguous response is recovered from the immutable original, not
// newly mutable ledger facts. The predecessor basis remains the exact prior month.
export async function verifyConsignmentCloseReplay(tx:Tx,tenant:string,consignor:string,month:string,archive:Data,expected:string){
  const period=consignmentPeriod(month);
  if(archive.consignorId!==consignor||archive.month!==month||archive.periodStart!==period.start||archive.periodThrough!==period.through||
    typeof archive.sourceDigest!=='string'||!digest.test(archive.sourceDigest)||typeof archive.consignorTitle!=='string'||typeof archive.consignorReference!=='string')return false;
  const prior=await latestPrior(tx,tenant,consignor,period.start);
  if(prior&&(!prior.sourceDigest||consignmentPeriod(prior.month).nextStart!==period.start||prior.closingCents!==archive.openingCents))return false;
  return digestOf(tenant,consignor,month,archive.sourceDigest,prior,{title:archive.consignorTitle,reference:archive.consignorReference},archive)===expected;
}

export function registerConsignmentClosePreview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/period-close-preview/:consignorId',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'This review requires manager access.'});
    const {consignorId}=request.params as {consignorId:string};
    const query=(request.query??{}) as Record<string,unknown>,month=query.month;
    if(!uuid.test(consignorId)||typeof month!=='string'||!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month)||Object.keys(query).length!==1)
      return reply.code(400).send({error:'Choose one exact consignor and completed UTC month.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    try{
      return await db.transaction(async tx=>{
        const [closed]=await tx.select({id:items.id}).from(items).where(and(...statements(tenantId,consignorId),sql`${items.data}->>'month'=${month}`)).limit(1);
        if(closed)return {state:'already_closed',tenantId,consignorId,month,archiveId:closed.id};
        return {state:'ready',...await calculateConsignmentClose(tx,tenantId,consignorId,month,true)};
      },{isolationLevel:'repeatable read',accessMode:'read only'});
    }catch(error){
      const status=error instanceof ConsignmentCloseReviewError?error.status:409;
      return reply.code(status).send({error:status===404?'Consignor not found.':error instanceof ConsignmentCloseReviewError?error.message:'Retained ledger could not be verified. Keep the period open for review.'});
    }
  });
}
