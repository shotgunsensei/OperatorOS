import type {FastifyInstance} from 'fastify';
import {and,asc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';

const slug='consignment',limit=1600,pageSize=25;
type Data=Record<string,unknown>;
type Item={id:string;version:number;title:string;status:string;data:Data};
type Witness={id:string;status:string;data:Data};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const n=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const ref=(v:unknown):string|null=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{2,89}$/.test(v)?v:null;
function date(v:unknown):v is string{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const parsed=new Date(v+'T00:00:00Z');return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===v;
}
type Status='batch_matched'|'different_period'|'manual_only'|'missing_witness'|'stale_original'|'witness_mismatch'|'invalid_sale'|'return_not_payout';
export function settlementWitnessResult(stock:Item,statementId:string,through:string,today:string,receipt?:Witness,worksheet?:Witness){
  const d=stock.data;
  const base={itemId:stock.id,title:stock.title,sku:typeof d.sku==='string'?d.sku:null,saleOn:date(d.saleDate)?d.saleDate:null};
  function line(status:Status,expectedShareCents:number|null=null,on:string|null=null,reference:string|null=null,
    source:null|{receiptId:string;worksheetId:string;shareCents:number}=null){return {...base,status,expectedShareCents,on,reference,source};}
  if(!date(d.saleDate)||d.saleDate>today)return line('invalid_sale');
  if(d.saleDate>through)return null;
  if(!n(d.saleCents,1,99_999_999)||!n(d.consignorShareBps,0,10_000))return line('invalid_sale');
  const expected=Math.floor((d.saleCents*d.consignorShareBps+5000)/10_000);
  if(stock.status==='sold')return d.settlementReference!=null||d.settledDate!=null||d.payoutReceiptId!=null?line('witness_mismatch',expected):null;
  if(stock.status==='sale_returned'){
    if(date(d.returnDate)&&d.returnDate<=through)return null;
    return line('return_not_payout',expected,date(d.returnDate)?d.returnDate:null);
  }
  if(stock.status!=='settled')return null;
  if(!date(d.settledDate)||d.settledDate<d.saleDate||d.settledDate>today)return line('missing_witness',expected);
  if(d.settledDate<=through)return null;
  const on=d.settledDate,reference=ref(d.settlementReference);
  if(typeof d.settlementReference!=='string'||!d.settlementReference.trim())return line('missing_witness',expected,on);
  if(!d.payoutReceiptId)return line('manual_only',expected,on,reference);
  if(!receipt||!worksheet||receipt.id!==d.payoutReceiptId)return line('missing_witness',expected,on,reference);
  const r=receipt.data,w=worksheet.data;
  if(receipt.status!=='recorded'||worksheet.status!=='draft'||r.consignorId!==d.consignorId||w.consignorId!==d.consignorId||
    r.worksheetId!==worksheet.id||r.statementId!==w.statementId||r.externalPaidOn!==on||r.externalPayoutRef!==d.settlementReference||
    typeof r.worksheetLines!=='string'||r.worksheetLines!==w.worksheetLines||r.recordedPayoutCents!==w.totalCents||
    r.itemCount!==w.itemCount||!n(r.itemCount,1,24)||!n(r.recordedPayoutCents,1,2_399_999_976))
    return line('witness_mismatch',expected,on,reference);
  let entries:Array<{id:unknown;sku:unknown;version:unknown;consignorCents:unknown}>;
  try{
    const parsed=JSON.parse(r.worksheetLines);
    if(!Array.isArray(parsed)||parsed.length!==r.itemCount||parsed.some(row=>!row||typeof row!=='object'||
      typeof row.id!=='string'||!n(row.version,1,2147483646)||!n(row.consignorCents,1,99_999_999))||
      new Set(parsed.map(row=>row.id)).size!==parsed.length||parsed.reduce((sum,row)=>sum+row.consignorCents,0)!==r.recordedPayoutCents)
      return line('witness_mismatch',expected,on,reference);
    entries=parsed;
  }catch{return line('witness_mismatch',expected,on,reference);}
  const exact=entries.find(item=>item.id===stock.id);
  if(!exact||exact.sku!==d.sku||exact.consignorCents!==expected)return line('witness_mismatch',expected,on,reference);
  if(typeof exact.version!=='number'||exact.version+1!==stock.version)return line('stale_original',expected,on,reference);
  return line(r.statementId===statementId?'batch_matched':'different_period',expected,on,reference,
    {receiptId:receipt.id,worksheetId:worksheet.id,shareCents:expected});
}

export function registerConsignmentSettlementWitnesses(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/settlement-witnesses/:id',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)],
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Settlement witness review requires manager access.'});
    const {id:statementId}=request.params as {id:string};
    const query=(request.query??{}) as Record<string,unknown>,version=query.version,off=query.offset??'0';
    if(!id(statementId))return reply.code(404).send({error:'Closed statement unavailable.'});
    if(typeof version!=='string'||!/^[1-9][0-9]{0,9}$/.test(version)||Number(version)>2147483647||
      typeof off!=='string'||!/^(?:0|[1-9][0-9]{0,3})$/.test(off)||Number(off)%pageSize!==0||Number(off)>=limit||
      Object.keys(query).some(k=>k!=='version'&&k!=='offset'))return reply.code(400).send({error:'Choose an exact closed statement version and page.'});
    const offset=Number(off),{tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const loaded=await db.transaction(async tx=>{
      const scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const [archive]=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:period_statement'),
        eq(items.id,statementId),eq(items.status,'closed'))).limit(1);
      if(!archive)return {ok:false as const,code:404,error:'Closed statement unavailable.'};
      const {consignorId,periodThrough,sourceDigest}=archive.data,today=new Date().toISOString().slice(0,10);
      if(archive.version!==Number(version)||!id(consignorId)||!date(periodThrough)||periodThrough>=today||typeof sourceDigest!=='string'||
        !/^[a-f0-9]{64}$/.test(sourceDigest))return {ok:false as const,code:409,error:'The exact closed statement is incomplete or changed.'};
      const party=sql`${items.data}->>'consignorId' = ${consignorId}`;
      const stock=await tx.select({id:items.id,title:items.title,version:items.version,status:items.status,data:items.data}).from(items)
        .where(and(...scope,party,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled','sale_returned'])))
        .orderBy(asc(items.id)).limit(limit+1);
      if(stock.length>limit)return {ok:false as const,code:409,error:'Retained sale history exceeds this review limit. No partial evidence was returned.'};
      const links=[...new Set(stock.map(r=>r.data.payoutReceiptId).filter(id))];
      const receipts=links.length?await tx.select({id:items.id,status:items.status,data:items.data}).from(items)
        .where(and(...scope,party,eq(items.itemType,'industry_v1:recorded_batch_payout'),inArray(items.id,links))):[];
      const worksheetIds=[...new Set(receipts.map(r=>r.data.worksheetId).filter(id))];
      const worksheets=worksheetIds.length?await tx.select({id:items.id,status:items.status,data:items.data}).from(items)
        .where(and(...scope,party,eq(items.itemType,'industry_v1:payout_worksheet'),inArray(items.id,worksheetIds))):[];
      const receiptMap=new Map(receipts.map(row=>[row.id,row])),worksheetMap=new Map(worksheets.map(row=>[row.id,row]));
      const all=stock.flatMap(r=>{
        const witness=receiptMap.get(String(r.data.payoutReceiptId));
        const assessed=settlementWitnessResult(r,statementId,periodThrough,today,witness,worksheetMap.get(String(witness?.data.worksheetId)));
        return assessed?[assessed]:[];
      }).sort((a,b)=>Number(a.status==='batch_matched')-Number(b.status==='batch_matched'));
      return {ok:true as const,body:{statementId,version:archive.version,sourceDigest,periodThrough,consignorId,offset,lines:all.slice(offset,offset+pageSize),
        nextOffset:all.length>offset+pageSize?offset+pageSize:null}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!loaded.ok)return reply.code(loaded.code).send({error:loaded.error});
    return loaded.body;
  });
}
