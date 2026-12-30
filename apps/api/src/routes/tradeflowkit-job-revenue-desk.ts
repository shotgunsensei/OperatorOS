import type {FastifyInstance} from 'fastify';
import {and,asc,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {db} from '../db.js';
import {activityFeed,tradeflowkitCustomers,tradeflowkitJobs,tradeflowkitQuotes,tradeflowkitQuoteItems,tradeflowkitInvoices,tradeflowkitInvoiceItems,tradeflowkitTasks,tradeflowkitPayments} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {parseQuoteCreate} from '../lib/tradeflowkit-revenue.js';
import {allocateTradeFlowKitNumber} from './tradeflowkit-routes.js';
const path='/v1/modules/tradeflowkit/jobs/:id/revenue-desk';
const read=[requireTenantMember,requireTenantModuleAccess('tradeflowkit')],write=[...read,requireTenantModuleWriteAccess];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const scope=(r:unknown)=>{const a=r as {tenantContext:{tenantId:string};user:{id:string};params:{id:string}};return {tenant:a.tenantContext.tenantId,user:a.user.id,job:a.params.id};};type Scope=ReturnType<typeof scope>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const eligible=['lead','quoted','scheduled','in_progress','done'];
const receiptAction='job_quote_draft_reviewed';
async function job(tx:Tx,s:Scope,lock=false){const q=tx.select({id:tradeflowkitJobs.id,version:tradeflowkitJobs.version,title:tradeflowkitJobs.title,status:tradeflowkitJobs.status,customerId:tradeflowkitCustomers.id,customerName:tradeflowkitCustomers.name}).from(tradeflowkitJobs).innerJoin(tradeflowkitCustomers,and(eq(tradeflowkitCustomers.tenantId,s.tenant),eq(tradeflowkitCustomers.id,tradeflowkitJobs.customerId),isNull(tradeflowkitCustomers.deletedAt))).where(and(eq(tradeflowkitJobs.id,s.job),eq(tradeflowkitJobs.tenantId,s.tenant),isNull(tradeflowkitJobs.deletedAt))).limit(1);return (lock?await q.for('update'):await q)[0];}
async function original(tx:Tx,s:Scope,requestId:string):Promise<(Record<string,unknown>&{receiptId:string})|null>{const rows=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.entityId,s.job),eq(activityFeed.action,receiptAction),sql`${activityFeed.metadata}->>'requestId'=${requestId}`)).limit(2);return rows.length===1&&rows[0].userId===s.user?{receiptId:rows[0].id,...rows[0].metadata}:null;}
// A completed job status alone is not evidence that the field checklist was
// reviewed. Recover the exact current completion, original factual handoff and
// native task basis in the same read-only snapshot as its revenue documents.
async function verifiedFieldCompletion(tx:Tx,s:Scope,current:NonNullable<Awaited<ReturnType<typeof job>>>){
 if(current.status!=='done')return null;
 const [native]=await tx.select({completedAt:tradeflowkitJobs.completedAt,internalNotes:tradeflowkitJobs.internalNotes}).from(tradeflowkitJobs).where(and(eq(tradeflowkitJobs.tenantId,s.tenant),eq(tradeflowkitJobs.id,s.job),eq(tradeflowkitJobs.version,current.version),isNull(tradeflowkitJobs.deletedAt))).limit(1);
 if(!native?.completedAt||typeof native.internalNotes!=='string')return null;
 const completedAt=native.completedAt.toISOString();
 const rows=await tx.select({id:activityFeed.id,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.entityId,s.job),eq(activityFeed.action,'reviewed_closeout'),sql`${activityFeed.metadata}->>'newVersion'=${String(current.version)}`)).limit(2);
 if(rows.length!==1)return null;const m=rows[0].metadata;
 if(!m||m.jobId!==s.job||m.customerId!==current.customerId||m.priorVersion!==current.version-1||m.newVersion!==current.version||m.status!=='done'||m.completedAt!==completedAt||!uuid(m.commandId)||typeof m.digest!=='string'||! /^[a-f0-9]{64}$/.test(m.digest)||typeof m.workSummaryDigest!=='string'||! /^[a-f0-9]{64}$/.test(m.workSummaryDigest)||!Array.isArray(m.taskBasis)||m.taskBasis.length>100)return null;
 const prefix=`Field work handoff (${completedAt}): `,index=native.internalNotes.lastIndexOf(prefix);
 if(index<0||index>0&&!native.internalNotes.slice(0,index).endsWith('\n\n'))return null;
 const summary=native.internalNotes.slice(index+prefix.length);
 if(summary.trim()!==summary||summary.length<10||summary.length>400||/[\x00-\x1f\x7f]/.test(summary)||createHash('sha256').update(summary).digest('hex')!==m.workSummaryDigest)return null;
 const taskBasis=m.taskBasis;
 const tasks=await tx.select({id:tradeflowkitTasks.id,version:tradeflowkitTasks.version,title:tradeflowkitTasks.title,status:tradeflowkitTasks.status}).from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,s.tenant),eq(tradeflowkitTasks.jobId,s.job),isNull(tradeflowkitTasks.deletedAt))).orderBy(asc(tradeflowkitTasks.id)).limit(101);
 if(tasks.length!==taskBasis.length||tasks.some((t,i)=>!['completed','canceled'].includes(t.status)||taskBasis[i]?.id!==t.id||taskBasis[i]?.version!==t.version||taskBasis[i]?.status!==t.status))return null;
 const basis={jobId:s.job,customerId:current.customerId,version:current.version-1,title:current.title,status:'in_progress',tasks,complete:true};
 if(createHash('sha256').update(JSON.stringify(basis)).digest('hex')!==m.digest)return null;
 return {receiptId:rows[0].id,jobId:s.job,customerId:current.customerId,jobVersion:current.version,completedAt,summary,taskCount:tasks.length};
}
const invoiceAction='field_closeout_invoice_draft_reviewed';
async function invoiceReceipt(tx:Tx,s:Scope,requestId:string):Promise<(Record<string,unknown>&{receiptId:string})|null>{
 const rows=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,s.tenant),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.entityId,s.job),eq(activityFeed.action,invoiceAction),sql`${activityFeed.metadata}->>'requestId'=${requestId}`)).limit(2);
 return rows.length===1&&rows[0].userId===s.user?{receiptId:rows[0].id,...rows[0].metadata}:null;
}
async function acceptedReview(tx:Tx,s:Scope,quoteId:string,lock=false,ownInvoiceId?:string){
 const current=await job(tx,s,lock);if(!current||current.status!=='done')return null;
 if(lock)await tx.select({id:tradeflowkitTasks.id}).from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,s.tenant),eq(tradeflowkitTasks.jobId,s.job),isNull(tradeflowkitTasks.deletedAt))).orderBy(asc(tradeflowkitTasks.id)).limit(101).for('update');
 const completion=await verifiedFieldCompletion(tx,s,current);if(!completion)return null;
 const q=tx.select().from(tradeflowkitQuotes).where(and(eq(tradeflowkitQuotes.tenantId,s.tenant),eq(tradeflowkitQuotes.id,quoteId),eq(tradeflowkitQuotes.jobId,s.job),eq(tradeflowkitQuotes.customerId,current.customerId),isNull(tradeflowkitQuotes.deletedAt))).limit(1);
 const [quote]=lock?await q.for('update'):await q;if(!quote||quote.status!=='accepted'||!quote.acceptedAt)return null;
 const existing=await tx.select({id:tradeflowkitInvoices.id}).from(tradeflowkitInvoices).where(and(eq(tradeflowkitInvoices.tenantId,s.tenant),isNull(tradeflowkitInvoices.deletedAt),...(ownInvoiceId?[sql`${tradeflowkitInvoices.id}<>${ownInvoiceId}`]:[]),sql`(${tradeflowkitInvoices.jobId}=${s.job} OR ${tradeflowkitInvoices.sourceQuoteId}=${quoteId})`)).limit(1);if(existing.length)return null;
 const itemQuery=tx.select({lineNumber:tradeflowkitQuoteItems.lineNumber,description:tradeflowkitQuoteItems.description,quantityMilli:tradeflowkitQuoteItems.quantityMilli,unitPriceCents:tradeflowkitQuoteItems.unitPriceCents,lineTotalCents:tradeflowkitQuoteItems.lineTotalCents}).from(tradeflowkitQuoteItems).where(and(eq(tradeflowkitQuoteItems.tenantId,s.tenant),eq(tradeflowkitQuoteItems.quoteId,quote.id))).orderBy(asc(tradeflowkitQuoteItems.lineNumber)).limit(101);
 const rows=lock?await itemQuery.for('update'):await itemQuery;
 try{
  const parsed=parseQuoteCreate({customerId:current.customerId,jobId:s.job,lineItems:quote.lineItems,taxRateBps:quote.taxRateBps,discountCents:quote.discountCents,notes:quote.notes});
  if(parsed.subtotalCents!==quote.subtotalCents||parsed.taxCents!==quote.taxCents||parsed.totalCents!==quote.totalCents||rows.length!==parsed.lineItems.length||!rows.every((r,i)=>r.lineNumber===i+1&&r.description===parsed.lineItems[i].description&&r.quantityMilli===parsed.lineItems[i].quantity*1000&&r.unitPriceCents===parsed.lineItems[i].unitPriceCents&&r.lineTotalCents===parsed.lineItems[i].quantity*parsed.lineItems[i].unitPriceCents))return null;
  const basis={jobId:s.job,jobVersion:current.version,customerId:current.customerId,customerName:current.customerName,completionReceiptId:completion.receiptId,quoteId,quoteVersion:quote.version,quoteNumber:quote.number,acceptedAt:quote.acceptedAt.toISOString(),lineItems:parsed.lineItems,subtotalCents:quote.subtotalCents,taxRateBps:quote.taxRateBps,taxCents:quote.taxCents,discountCents:quote.discountCents,totalCents:quote.totalCents,notes:parsed.notes};
  return {basis,digest:createHash('sha256').update(JSON.stringify(basis)).digest('hex'),rows,quote};
 }catch{return null;}
}
const fieldPrefix='tfk_field_closeout_invoice_v1:';
export const isFieldOfficeDraft=(sourceId:string|null|undefined)=>typeof sourceId==='string'&&sourceId.startsWith(fieldPrefix);
const withdrawalAction='field_closeout_invoice_draft_withdrawn';
async function exactFieldDraft(tx:Tx,tenant:string,invoiceId:string,version:number,lock:boolean,requireCurrent=false){
 const q=tx.select().from(tradeflowkitInvoices).where(and(eq(tradeflowkitInvoices.tenantId,tenant),eq(tradeflowkitInvoices.id,invoiceId),isNull(tradeflowkitInvoices.deletedAt))).limit(1);
 const [invoice]=lock?await q.for('update'):await q;
 if(!invoice||!isFieldOfficeDraft(invoice.sourceId)||!uuid(invoice.sourceId!.slice(fieldPrefix.length))||!uuid(invoice.jobId)||!uuid(invoice.sourceQuoteId)||invoice.version!==version||invoice.status!=='draft'||invoice.sentAt||invoice.paidAt||invoice.paidCents!==0||invoice.balanceCents!==invoice.totalCents||invoice.publicTokenHash||!invoice.createdByUserId)return null;
 const requestId=invoice.sourceId!.slice(fieldPrefix.length),s={tenant,user:invoice.createdByUserId,job:invoice.jobId};
 const original=await invoiceReceipt(tx,s,requestId);
 if(!original||original.invoiceId!==invoice.id||original.invoiceVersion!==version||original.quoteId!==invoice.sourceQuoteId||original.customerId!==invoice.customerId||original.jobId!==invoice.jobId||original.totalCents!==invoice.totalCents||original.number!==invoice.number||original.status!=='draft'||!uuid(original.invoiceActivityId))return null;
 // Withdrawal stays available when the field work was reopened: it
 // certifies only the retained draft and original accepted quote, never
 // continued eligibility to send it. Mark-sent needs fresh field evidence.
 const reviewed=await acceptedReview(tx,s,invoice.sourceQuoteId,lock,invoice.id);
 if(requireCurrent&&(!reviewed||original.digest!==reviewed.digest||original.completionReceiptId!==reviewed.basis.completionReceiptId||original.jobVersion!==reviewed.basis.jobVersion||original.quoteVersion!==reviewed.basis.quoteVersion))return null;
 const quoteQuery=tx.select().from(tradeflowkitQuotes).where(and(eq(tradeflowkitQuotes.tenantId,tenant),eq(tradeflowkitQuotes.id,invoice.sourceQuoteId),eq(tradeflowkitQuotes.customerId,invoice.customerId),eq(tradeflowkitQuotes.jobId,invoice.jobId),isNull(tradeflowkitQuotes.deletedAt))).limit(1);
 const [quote]=lock?await quoteQuery.for('update'):await quoteQuery;
 const [customer]=await tx.select({name:tradeflowkitCustomers.name}).from(tradeflowkitCustomers).where(and(eq(tradeflowkitCustomers.tenantId,tenant),eq(tradeflowkitCustomers.id,invoice.customerId))).limit(1);
 if(!quote||!customer||quote.status!=='accepted'||quote.version!==original.quoteVersion||!quote.acceptedAt||!uuid(original.completionReceiptId)||typeof original.digest!=='string'||!/^[a-f0-9]{64}$/.test(original.digest))return null;
 const field=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'tradeflowkit_job'),eq(activityFeed.entityId,invoice.jobId),eq(activityFeed.id,original.completionReceiptId),eq(activityFeed.action,'reviewed_closeout'))).limit(2);
 if(field.length!==1||field[0].metadata?.jobId!==invoice.jobId||field[0].metadata?.customerId!==invoice.customerId||field[0].metadata?.newVersion!==original.jobVersion||field[0].metadata?.status!=='done')return null;
 let parsed:ReturnType<typeof parseQuoteCreate>;try{parsed=parseQuoteCreate({customerId:invoice.customerId,jobId:invoice.jobId,lineItems:quote.lineItems,taxRateBps:quote.taxRateBps,discountCents:quote.discountCents,notes:quote.notes});}catch{return null;}
 if(parsed.subtotalCents!==quote.subtotalCents||parsed.taxCents!==quote.taxCents||parsed.totalCents!==quote.totalCents)return null;
 const frozen={jobId:invoice.jobId,jobVersion:original.jobVersion,customerId:invoice.customerId,customerName:customer.name,completionReceiptId:original.completionReceiptId,quoteId:quote.id,quoteVersion:quote.version,quoteNumber:quote.number,acceptedAt:quote.acceptedAt.toISOString(),lineItems:parsed.lineItems,subtotalCents:quote.subtotalCents,taxRateBps:quote.taxRateBps,taxCents:quote.taxCents,discountCents:quote.discountCents,totalCents:quote.totalCents,notes:parsed.notes};
 if(createHash('sha256').update(JSON.stringify(frozen)).digest('hex')!==original.digest)return null;
 const b={...quote,customerName:customer.name,quoteNumber:quote.number,completionReceiptId:original.completionReceiptId};
 if(invoice.subtotalCents!==b.subtotalCents||invoice.taxRateBps!==b.taxRateBps||invoice.taxCents!==b.taxCents||invoice.discountCents!==b.discountCents||invoice.totalCents!==b.totalCents||invoice.notes!==b.notes||invoice.dueDate!==null||invoice.lineItems.length!==b.lineItems.length||!invoice.lineItems.every((l,i)=>l.description===b.lineItems[i].description&&l.quantity===b.lineItems[i].quantity&&l.unitPriceCents===b.lineItems[i].unitPriceCents))return null;
 const lines=await tx.select({lineNumber:tradeflowkitInvoiceItems.lineNumber,description:tradeflowkitInvoiceItems.description,quantityMilli:tradeflowkitInvoiceItems.quantityMilli,unitPriceCents:tradeflowkitInvoiceItems.unitPriceCents,lineTotalCents:tradeflowkitInvoiceItems.lineTotalCents}).from(tradeflowkitInvoiceItems).where(and(eq(tradeflowkitInvoiceItems.tenantId,tenant),eq(tradeflowkitInvoiceItems.invoiceId,invoice.id))).orderBy(asc(tradeflowkitInvoiceItems.lineNumber)).limit(101);
 const quoteLines=await tx.select({lineNumber:tradeflowkitQuoteItems.lineNumber,description:tradeflowkitQuoteItems.description,quantityMilli:tradeflowkitQuoteItems.quantityMilli,unitPriceCents:tradeflowkitQuoteItems.unitPriceCents,lineTotalCents:tradeflowkitQuoteItems.lineTotalCents}).from(tradeflowkitQuoteItems).where(and(eq(tradeflowkitQuoteItems.tenantId,tenant),eq(tradeflowkitQuoteItems.quoteId,quote.id))).orderBy(asc(tradeflowkitQuoteItems.lineNumber)).limit(101);
 if(JSON.stringify(lines)!==JSON.stringify(quoteLines)||lines.length!==quote.lineItems.length||!lines.every((l,i)=>l.lineNumber===i+1&&l.description===quote.lineItems[i].description&&l.quantityMilli===quote.lineItems[i].quantity*1000&&l.unitPriceCents===quote.lineItems[i].unitPriceCents&&l.lineTotalCents===quote.lineItems[i].quantity*quote.lineItems[i].unitPriceCents))return null;
 const [pay]=await tx.select({id:tradeflowkitPayments.id}).from(tradeflowkitPayments).where(and(eq(tradeflowkitPayments.tenantId,tenant),eq(tradeflowkitPayments.invoiceId,invoice.id))).limit(1);if(pay)return null;
 const audit=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.id,original.invoiceActivityId),eq(activityFeed.entityType,'tradeflowkit_invoice'),eq(activityFeed.entityId,invoice.id),eq(activityFeed.action,'created_from_quote'),eq(activityFeed.userId,invoice.createdByUserId))).limit(2);
 if(audit.length!==1||audit[0].metadata?.quoteId!==invoice.sourceQuoteId||audit[0].metadata?.totalCents!==invoice.totalCents||audit[0].metadata?.completionReceiptId!==b.completionReceiptId)return null;
 const basis={invoiceId:invoice.id,version:invoice.version,number:invoice.number,jobId:invoice.jobId,customerId:invoice.customerId,customerName:b.customerName,quoteId:invoice.sourceQuoteId,quoteNumber:b.quoteNumber,totalCents:invoice.totalCents,completionReceiptId:b.completionReceiptId,originalReceiptId:original.receiptId,sourceDigest:original.digest};
 return {invoice,basis,digest:createHash('sha256').update(JSON.stringify(basis)).digest('hex')};
}
export async function verifyFieldOfficeDraftForHandoff(tx:Tx,tenant:string,invoiceId:string,version:number){return !!await exactFieldDraft(tx,tenant,invoiceId,version,true,true);}
async function withdrawnReceipt(tx:Tx,tenant:string,user:string,invoiceId:string,requestId:string):Promise<(Record<string,unknown>&{receiptId:string})|null>{
 const rows=await tx.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityType,'tradeflowkit_invoice'),eq(activityFeed.entityId,invoiceId),eq(activityFeed.action,withdrawalAction),sql`${activityFeed.metadata}->>'requestId'=${requestId}`)).limit(2);
 return rows.length===1&&rows[0].userId===user?{receiptId:rows[0].id,...rows[0].metadata}:null;
}
export function registerTradeFlowKitJobRevenueDesk(app:FastifyInstance){
 app.get(path,{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=scope(r);if(!uuid(s.job)||Object.keys(r.query as object).length)return reply.code(400).send({error:'Choose an exact job.'});
 const result=await db.transaction(async tx=>{const current=await job(tx,s);if(!current)return null;
 const quotes=await tx.select({id:tradeflowkitQuotes.id,version:tradeflowkitQuotes.version,number:tradeflowkitQuotes.number,status:tradeflowkitQuotes.status,totalCents:tradeflowkitQuotes.totalCents}).from(tradeflowkitQuotes).where(and(eq(tradeflowkitQuotes.tenantId,s.tenant),eq(tradeflowkitQuotes.jobId,s.job),eq(tradeflowkitQuotes.customerId,current.customerId),isNull(tradeflowkitQuotes.deletedAt))).orderBy(desc(tradeflowkitQuotes.createdAt),desc(tradeflowkitQuotes.id)).limit(51);
 const invoices=await tx.select({id:tradeflowkitInvoices.id,number:tradeflowkitInvoices.number,status:tradeflowkitInvoices.status,totalCents:tradeflowkitInvoices.totalCents,balanceCents:tradeflowkitInvoices.balanceCents,sourceQuoteId:tradeflowkitInvoices.sourceQuoteId}).from(tradeflowkitInvoices).where(and(eq(tradeflowkitInvoices.tenantId,s.tenant),eq(tradeflowkitInvoices.jobId,s.job),eq(tradeflowkitInvoices.customerId,current.customerId),isNull(tradeflowkitInvoices.deletedAt))).orderBy(desc(tradeflowkitInvoices.createdAt),desc(tradeflowkitInvoices.id)).limit(51);
 const workItems=await tx.select({id:tradeflowkitTasks.id,version:tradeflowkitTasks.version,title:tradeflowkitTasks.title,status:tradeflowkitTasks.status}).from(tradeflowkitTasks).where(and(eq(tradeflowkitTasks.tenantId,s.tenant),eq(tradeflowkitTasks.jobId,s.job),isNull(tradeflowkitTasks.deletedAt),inArray(tradeflowkitTasks.status,['todo','in_progress','blocked','completed']),sql`coalesce(left(${tradeflowkitTasks.sourceId},length('tfk_quote_followup_v1:'))<>'tfk_quote_followup_v1:',true)`)).orderBy(asc(tradeflowkitTasks.sortOrder),asc(tradeflowkitTasks.id)).limit(51);
 return {job:current,quotes:quotes.slice(0,50),invoices:invoices.slice(0,50),truncated:quotes.length>50||invoices.length>50,workItems:workItems.slice(0,50),workItemsTruncated:workItems.length>50,fieldCompletion:await verifiedFieldCompletion(tx,s,current)};},{isolationLevel:'repeatable read',accessMode:'read only'});
 return result??reply.code(404).send({error:'Current job and customer not found.'});});
 // Office conversion is an explicit, source-pinned unsent draft. It does
 // not infer billable scope from field observations or post a customer invoice.
 const draftPath='/v1/modules/tradeflowkit/invoices/:id/field-draft-review';
 app.get(draftPath,{preHandler:write},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const s=scope(r),q=r.query as Record<string,unknown>;
  if(!uuid(s.job)||!q||Object.keys(q).length!==1)return reply.code(400).send({error:'Choose an exact draft or original withdrawal request.'});
  if(uuid(q.requestId)){const requestId=q.requestId;const receipt=await db.transaction(tx=>withdrawnReceipt(tx,s.tenant,s.user,s.job,requestId));return receipt??reply.code(404).send({error:'Original withdrawal not confirmed.'});}
  if(typeof q.version!=='string'||!/^[1-9]\d{0,9}$/.test(q.version)||Number(q.version)>2147483647)return reply.code(400).send({error:'Choose the exact invoice revision.'});
  const reviewed=await db.transaction(tx=>exactFieldDraft(tx,s.tenant,s.job,Number(q.version),false),{isolationLevel:'repeatable read',accessMode:'read only'});
  return reviewed?{...reviewed.basis,digest:reviewed.digest}:reply.code(409).send({error:'Current unsent draft or original accepted scope cannot be verified.'});
 });
 app.post(draftPath,{preHandler:write,bodyLimit:2000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const s=scope(r),c=r.body as Record<string,unknown>;
  if(!uuid(s.job)||!c||Object.keys(c).sort().join(',')!=='digest,reason,requestId,reviewed,version'||!uuid(c.requestId)||typeof c.digest!=='string'||!/^[a-f0-9]{64}$/.test(c.digest)||typeof c.version!=='number'||!Number.isSafeInteger(c.version)||c.version<1||typeof c.reason!=='string'||c.reason.trim().length<10||c.reason.trim().length>240||/[\x00-\x1f\x7f]/.test(c.reason)||c.reviewed!==true)return reply.code(400).send({error:'Review exact original draft and record the factual withdrawal reason.'});
  const requestId=c.requestId,digest=c.digest,version=c.version,reason=c.reason.trim();
  try{const result=await db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${s.tenant}),hashtext(${'tfk_field_draft_withdrawal:'+requestId}))`);
   const prior=await withdrawnReceipt(tx,s.tenant,s.user,s.job,requestId);if(prior)return prior.digest===digest&&prior.version===version&&prior.reason===reason?{status:200,body:prior}:{status:409,body:{error:'Original withdrawal request differs.'}};
   const current=await exactFieldDraft(tx,s.tenant,s.job,version,true);if(!current||current.digest!==digest)return {status:409,body:{error:'Original draft or accepted scope changed. Refresh before withdrawal.',code:'FIELD_DRAFT_CHANGED'}};
   const b=current.basis,now=new Date();
   const [archived]=await tx.update(tradeflowkitInvoices).set({deletedAt:now,status:'void',version:version+1,updatedAt:now}).where(and(eq(tradeflowkitInvoices.tenantId,s.tenant),eq(tradeflowkitInvoices.id,s.job),eq(tradeflowkitInvoices.version,version),eq(tradeflowkitInvoices.status,'draft'),isNull(tradeflowkitInvoices.deletedAt),isNull(tradeflowkitInvoices.publicTokenHash),eq(tradeflowkitInvoices.paidCents,0))).returning({id:tradeflowkitInvoices.id});
   if(!archived)throw Error('FIELD_DRAFT_CHANGED');
   const metadata={...b,digest,requestId,reason,newVersion:version+1,status:'void',archived:true};
   const [receipt]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,action:withdrawalAction,entityType:'tradeflowkit_invoice',entityId:s.job,metadata}).returning();return {status:201,body:{receiptId:receipt.id,...metadata}};
  });return reply.code(result.status).send(result.body);}catch{r.log.error('Reviewed office draft withdrawal could not be confirmed');return reply.code(503).send({error:'Original withdrawal not confirmed. Recover that request before trying another.'});}
 });
 app.get(path+'/accepted-quote-review',{preHandler:write},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const s=scope(r),q=r.query as Record<string,unknown>;
  if(!uuid(s.job)||!q||Object.keys(q).length!==1)return reply.code(400).send({error:'Choose an exact accepted quote or original request.'});
  if(uuid(q.requestId)){const requestId=q.requestId;const receipt=await db.transaction(tx=>invoiceReceipt(tx,s,requestId));return receipt??reply.code(404).send({error:'Original office draft not confirmed.'});}
  if(!uuid(q.quoteId))return reply.code(400).send({error:'Choose an exact accepted quote.'});const quoteId=q.quoteId;
  const reviewed=await db.transaction(tx=>acceptedReview(tx,s,quoteId),{isolationLevel:'repeatable read',accessMode:'read only'});
  return reviewed?{...reviewed.basis,digest:reviewed.digest}:reply.code(409).send({error:'Current field completion, original accepted quote or existing invoice evidence prevents draft preparation.'});
 });
 app.post(path+'/accepted-quote-review',{preHandler:write,bodyLimit:2000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');const s=scope(r),c=r.body as Record<string,unknown>;
  if(!uuid(s.job)||!c||Object.keys(c).sort().join(',')!=='digest,quoteId,requestId,reviewed'||!uuid(c.requestId)||!uuid(c.quoteId)||typeof c.digest!=='string'||!/^[a-f0-9]{64}$/.test(c.digest)||c.reviewed!==true)return reply.code(400).send({error:'Review exact accepted quote and field completion.'});
  const requestId=c.requestId,quoteId=c.quoteId,digest=c.digest,sourceId='tfk_field_closeout_invoice_v1:'+requestId;
  try{const result=await db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${s.tenant}),hashtext(${sourceId}))`);
   const prior=await invoiceReceipt(tx,s,requestId);if(prior)return prior.quoteId===quoteId&&prior.digest===digest?{status:200,body:prior}:{status:409,body:{error:'Original office review differs.'}};
   const [used]=await tx.select({id:tradeflowkitInvoices.id}).from(tradeflowkitInvoices).where(and(eq(tradeflowkitInvoices.tenantId,s.tenant),eq(tradeflowkitInvoices.sourceId,sourceId))).limit(1);if(used)return {status:409,body:{error:'Original office draft already used.'}};
   const review=await acceptedReview(tx,s,quoteId,true);if(!review||review.digest!==digest)return {status:409,body:{error:'Field completion, accepted quote or existing invoices changed. Refresh office review.',code:'FIELD_INVOICE_REVIEW_CHANGED'}};
   const b=review.basis,number=await allocateTradeFlowKitNumber(tx,s.tenant,'invoice');
   const [created]=await tx.insert(tradeflowkitInvoices).values({tenantId:s.tenant,createdByUserId:s.user,customerId:b.customerId,jobId:s.job,sourceQuoteId:quoteId,sourceId,number,status:'draft',lineItems:b.lineItems,subtotalCents:b.subtotalCents,taxRateBps:b.taxRateBps,taxCents:b.taxCents,discountCents:b.discountCents,totalCents:b.totalCents,paidCents:0,balanceCents:b.totalCents,notes:b.notes}).returning();
   await tx.insert(tradeflowkitInvoiceItems).values(review.rows.map(item=>({...item,tenantId:s.tenant,invoiceId:created.id})));
   const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,action:'created_from_quote',entityType:'tradeflowkit_invoice',entityId:created.id,metadata:{quoteId,totalCents:b.totalCents,number,completionReceiptId:b.completionReceiptId}}).returning();
   const metadata={requestId,digest,jobId:s.job,jobVersion:b.jobVersion,customerId:b.customerId,completionReceiptId:b.completionReceiptId,quoteId,quoteVersion:b.quoteVersion,invoiceId:created.id,invoiceVersion:created.version,number,totalCents:b.totalCents,status:'draft',invoiceActivityId:event.id};
   const [receipt]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,action:invoiceAction,entityType:'tradeflowkit_job',entityId:s.job,metadata}).returning();return {status:201,body:{receiptId:receipt.id,...metadata}};
  });return reply.code(result.status).send(result.body);}catch{r.log.error('Reviewed field invoice draft could not be confirmed');return reply.code(503).send({error:'Original office draft could not be confirmed. Recover that exact request before retrying.'});}
 });
 app.get(path+'/receipt',{preHandler:write},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=scope(r),q=r.query as {requestId?:unknown};if(!uuid(s.job)||!q||Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Choose original quote request.'});const saved=await db.transaction(tx=>original(tx,s,q.requestId as string));return saved??reply.code(404).send({error:'Original draft not confirmed.'});});
 app.post(path,{preHandler:write,bodyLimit:16000},async(r,reply)=>{reply.header('Cache-Control','private, no-store');const s=scope(r),c=r.body as Record<string,unknown>;if(!uuid(s.job)||!c||Object.keys(c).sort().join(',')!=='customerId,jobVersion,lineItems,notes,requestId,reviewed,taxRateBps'||!uuid(c.requestId)||!uuid(c.customerId)||!Number.isSafeInteger(c.jobVersion)||c.reviewed!==true||!Array.isArray(c.lineItems)||c.lineItems.length<1||c.lineItems.length>12||!Number.isSafeInteger(c.taxRateBps))return reply.code(400).send({error:'Review exact job, items and explicit tax rate.'});
 let input:ReturnType<typeof parseQuoteCreate>;try{input=parseQuoteCreate({customerId:c.customerId,jobId:s.job,lineItems:c.lineItems,taxRateBps:c.taxRateBps,notes:c.notes});}catch{return reply.code(400).send({error:'Invalid quote draft items, tax or notes.'});}
 const requestId=c.requestId,sourceId='tfk_reviewed_job_quote_v1:'+requestId,digest=createHash('sha256').update(JSON.stringify([s.tenant,s.user,s.job,c.jobVersion,input])).digest('hex');
 try{const result=await db.transaction(async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${s.tenant}),hashtext(${sourceId}))`);
 const prior=await original(tx,s,requestId);if(prior)return prior.commandDigest===digest?{status:200,body:prior}:{status:409,body:{error:'Original quote request differs.'}};
 const [used]=await tx.select({id:tradeflowkitQuotes.id}).from(tradeflowkitQuotes).where(and(eq(tradeflowkitQuotes.tenantId,s.tenant),eq(tradeflowkitQuotes.sourceId,sourceId))).limit(1);if(used)return {status:409,body:{error:'Original quote request already used.'}};
 const current=await job(tx,s,true);if(!current||current.version!==c.jobVersion||current.customerId!==c.customerId||!eligible.includes(current.status))return {status:409,body:{error:'Job or customer changed. Refresh exact job before adding a quote.',code:'JOB_REVENUE_CHANGED'}};
 const number=await allocateTradeFlowKitNumber(tx,s.tenant,'quote');
 const [quote]=await tx.insert(tradeflowkitQuotes).values({...input,tenantId:s.tenant,createdByUserId:s.user,number,sourceId,status:'draft'}).returning();
 await tx.insert(tradeflowkitQuoteItems).values(input.lineItems.map((item,index)=>({tenantId:s.tenant,quoteId:quote.id,lineNumber:index+1,description:item.description,quantityMilli:item.quantity*1000,unitPriceCents:item.unitPriceCents,lineTotalCents:item.quantity*item.unitPriceCents})));
 const [event]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,action:'created',entityType:'tradeflowkit_quote',entityId:quote.id,metadata:{customerId:current.customerId,jobId:s.job,totalCents:quote.totalCents,number}}).returning();
 const metadata={requestId,commandDigest:digest,quoteId:quote.id,quoteVersion:quote.version,number,jobId:s.job,jobVersion:current.version,customerId:current.customerId,totalCents:quote.totalCents,status:'draft',quoteActivityId:event.id};
 const [receipt]=await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.user,action:receiptAction,entityType:'tradeflowkit_job',entityId:s.job,metadata}).returning();return {status:201,body:{receiptId:receipt.id,...metadata}};
 });return reply.code(result.status).send(result.body);}catch{r.log.error('Reviewed job quote draft could not be confirmed');return reply.code(503).send({error:'Original draft could not be confirmed. Recover original request before retrying.'});}});
}
