import {createHash} from 'node:crypto';
import {and,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
type Data=Record<string,string|number|boolean|null>;
const slug='pet-service-manager',prefix='industry_v1:';
const scope=(tenantId:string,kind:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,prefix+kind),isNull(rows.deletedAt));
const cap=100;
function civil(value:unknown):value is string{
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
    new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
function amount(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=20_000_000;
}
type Source={day:string;cents:number;adjusted:number;reversed:boolean};
function readLedger(list:Row[],invoice:Row,today:string,badState:(message:string)=>Error){
  const seen=new Set<string>(),payments=new Map<string,Source>();
  let lastDay=String(invoice.data.visitDate),net=0;
  const fail=()=>badState('The signed invoice evidence is incomplete or inconsistent. Do not infer a balance or add another record.');
  for(const [index,row] of list.entries()){
    const data=row.data;
    if(row.deletedAt||row.status!=='recorded'||row.version!==1||data.invoiceVersion!==invoice.version||
      data.invoiceRevision!==invoice.data.invoiceRevision||data.invoiceTotalCents!==invoice.data.totalCents||
      data.sequence!==index+1||!amount(data.amountCents)||!civil(data.externalDate)||data.externalDate<lastDay||data.externalDate>today||
      typeof data.referenceDigest!=='string'||!/^[a-f0-9]{64}$/.test(data.referenceDigest)||seen.has(data.referenceDigest)||
      data.externalEvidenceVerified!==true)throw fail();
    seen.add(data.referenceDigest);
    lastDay=data.externalDate;
    if(data.event==='payment'){
      if(data.sourcePaymentId!==null)throw fail();
      net+=data.amountCents;
      payments.set(row.id,{day:data.externalDate,cents:data.amountCents,adjusted:0,reversed:false});
    }else{
      const prior=typeof data.sourcePaymentId==='string'?payments.get(data.sourcePaymentId):undefined;
      if(!prior||prior.reversed||prior.adjusted+data.amountCents>prior.cents||prior.day>data.externalDate||
        (data.event==='reversal'&&(prior.adjusted!==0||prior.cents!==data.amountCents))||
        (data.event!=='reversal'&&data.event!=='refund'))throw fail();
      net-=data.amountCents;prior.adjusted+=data.amountCents;prior.reversed=data.event==='reversal';
    }
    if(net<0||net>Number(invoice.data.totalCents))throw fail();
  }
  return {net,lastDay,payments};
}

export async function enforcePetInvoiceEvidence({tx,tenantId,data,current,badState,notFound}:{
  tx:Tx;tenantId:string;data:Data;current?:Row;badState:(message:string)=>Error;notFound:()=>Error;
}){
  if(current)throw badState('Historical external evidence cannot be modified.');
  const [invoice]=await tx.select().from(rows).where(and(scope(tenantId,'visit_invoice'),eq(rows.id,String(data.invoiceId)))).limit(1);
  if(!invoice)throw notFound();
  const figures=invoice.data,total=figures.totalCents;
  if(invoice.status!=='approved'||invoice.version!==data.invoiceVersion||!amount(total)||!Number.isSafeInteger(figures.invoiceRevision)||
    typeof figures.approvedAt!=='string'||!Number.isFinite(Date.parse(figures.approvedAt))||!civil(figures.visitDate)||
    !amount(figures.unitCents)||!Number.isSafeInteger(figures.quantity)||Number(figures.quantity)<1||Number(figures.quantity)>20||
    typeof figures.discountCents!=='number'||!Number.isSafeInteger(figures.discountCents)||figures.discountCents<0||
    figures.subtotalCents!==Number(figures.quantity)*figures.unitCents||figures.subtotalCents-figures.discountCents!==total)
    throw badState('Choose an exact current approved invoice with verified figures.');
  const [visit]=await tx.select({status:rows.status,data:rows.data}).from(rows).where(and(
    scope(tenantId,'service_booking'),eq(rows.id,String(figures.visitId)))).limit(1);
  if(!visit||visit.status!=='completed'||visit.data.packageId||visit.data.date!==figures.visitDate)
    throw badState('The completed standalone visit evidence could not be verified.');
  const invoiceHistory=await tx.select({id:rows.id,status:rows.status,data:rows.data,deletedAt:rows.deletedAt}).from(rows)
    .where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),eq(rows.itemType,prefix+'visit_invoice'),
      sql`${rows.data}->>'visitId'=${figures.visitId}`)).limit(cap+1);
  if(invoiceHistory.length>cap||invoiceHistory.some(row=>row.deletedAt||!Number.isSafeInteger(row.data.invoiceRevision))||
    invoiceHistory.filter(row=>row.status==='approved').length!==1||
    invoiceHistory.some(row=>row.id!==invoice.id&&Number(row.data.invoiceRevision)>=Number(figures.invoiceRevision)))
    throw badState('The current invoice revision cannot be verified.');
  const evidence=await tx.select().from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
    eq(rows.itemType,prefix+'visit_invoice_evidence'),sql`${rows.data}->>'invoiceId'=${invoice.id}`)).limit(cap+1);
  if(evidence.length>=cap)throw badState('This invoice reached its historical evidence limit; do not infer a settlement state.');
  evidence.sort((left,right)=>Number(left.data.sequence)-Number(right.data.sequence));
  const today=new Date().toISOString().slice(0,10);
  const {net,lastDay,payments}=readLedger(evidence,invoice,today,badState);
  if(!civil(data.externalDate)||data.externalDate<lastDay||data.externalDate>today||!amount(data.amountCents))
    throw badState('Record the exact historical date, in order from the visit date through today, and positive whole cents.');
  const digest=createHash('sha256').update(JSON.stringify(['pet-invoice-ref-v1',tenantId,String(data.externalReference).toLowerCase()])).digest('hex');
  const [duplicate]=await tx.select({id:rows.id}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
    eq(rows.itemType,prefix+'visit_invoice_evidence'),sql`${rows.data}->>'referenceDigest'=${digest}`)).limit(1);
  if(duplicate)throw badState('That external reference already has evidence recorded in this workspace. Review the existing receipts.');
  const sourceId=typeof data.sourcePaymentId==='string'?data.sourcePaymentId:undefined;
  if(data.event==='payment'){
    if(sourceId||net+data.amountCents>total)throw badState('This payment evidence would exceed the approved invoice amount.');
  }else{
    const source=sourceId?payments.get(sourceId):undefined;
    if(!source)throw notFound();
    if(source.reversed||source.adjusted+data.amountCents>source.cents||
      (data.event==='reversal'&&(source.adjusted!==0||source.cents!==data.amountCents)))
      throw badState('Use the exact original payment and an unrecorded amount. Reversal requires the full unadjusted original payment.');
  }
  // Keep the one-way duplicate witness, never return or store the raw reference.
  delete data.externalReference;
  Object.assign(data,{referenceDigest:digest,invoiceRevision:figures.invoiceRevision,invoiceTotalCents:total,
    sequence:evidence.length+1,recordedAt:new Date().toISOString()});
}
