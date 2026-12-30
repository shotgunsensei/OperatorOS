import {createHash,randomBytes} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as rows,activityFeed} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {code,creditCap,historyCap,nextCredit,parseCommand,uuid,type Entry} from './consignment-store-credit-rules.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const lane='consignment-store-credit-private', type='internal_customer_credit_entry_v1';
const path='/v1/modules/consignment/industry-operations/store-credit/:account';
const scoped=(tenantId:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,lane),eq(rows.itemType,type),isNull(rows.deletedAt));
function actor(request:unknown){
 const req=request as {tenantContext:{tenantId:string};user:{id:string}};
 return {tenantId:req.tenantContext.tenantId,actorId:req.user.id};
}
function view(row:typeof rows.$inferSelect):Entry{
 const {kind,reference,cents,delta,originalId,reason,revision}=row.data as Omit<Entry,'id'|'recordedAt'>;
 return {id:row.id,kind,reference,cents,delta,originalId,reason,revision,recordedAt:row.createdAt.toISOString()};
}
async function history(tx:Tx,tenantId:string,account:string){
 const records=await tx.select().from(rows).where(and(scoped(tenantId),sql`${rows.data}->>'account' = ${account}`)).limit(historyCap+1);
 return validateCreditHistory(records);
}
function validateCreditHistory(records:Array<typeof rows.$inferSelect>){
 const entries=records.map(view).sort((a,b)=>a.revision-b.revision);
 let balance=0;
 if(entries.length>historyCap||records.some(row=>row.status!=='recorded'||row.version!==1)||new Set(entries.map(e=>e.reference)).size!==entries.length||entries.some((entry,i)=>{
   if(!Number.isSafeInteger(entry.delta)||entry.revision!==i+1||!uuid(entry.id)||!Number.isFinite(Date.parse(entry.recordedAt))||(i>0&&entry.recordedAt<entries[i-1].recordedAt))return true;
   const parsed=parseCommand({kind:entry.kind,reference:entry.reference,cents:entry.cents,originalId:entry.originalId,reason:entry.reason,revision:i,reviewed:true});
   if(!parsed)return true;
   const next=nextCredit(entries.slice(0,i),parsed);
   if(!next||next.delta!==entry.delta)return true;
   balance=next.balance;return false;
 }))return null;
 return {entries,balance,revision:entries.length};
}
export function registerConsignmentStoreCredit(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
 const guards=[requireTenantMember,requireTenantModuleAccess('consignment')];
 registerCreditReconciliation(app,hasManagerAccess);
 registerCreditAccountDirectory(app,hasManagerAccess);
 registerNativeCreditReadiness(app,hasManagerAccess);
 app.get(path,{preHandler:guards},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Store credit requires manager access.'});
   const {account}=request.params as {account:string};
   if(!code(account))return reply.code(400).send({error:'Use an opaque customer account code.'});
   const {tenantId}=actor(request);
   const result=await db.transaction(tx=>history(tx,tenantId,account),{isolationLevel:'repeatable read',accessMode:'read only'});
   return result?{accountCode:account,...result}:reply.code(409).send({error:'Credit history requires reconciliation.'});
 });
 app.post(path,{preHandler:[...guards,requireTenantModuleWriteAccess],bodyLimit:1500},async(request,reply)=>{
   reply.header('Cache-Control','private, no-store');
   if(!hasManagerAccess(request))return reply.code(403).send({error:'Store credit requires manager access.'});
   const {account}=request.params as {account:string},command=parseCommand(request.body);
   if(!code(account)||!command)return reply.code(400).send({error:'Confirm an exact amount, evidence UUID and reason.'});
   const {tenantId,actorId}=actor(request);
   const result=await db.transaction(async tx=>{
     await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'consignment-credit-v1:'+tenantId},0))`);
     const [prior]=await tx.select().from(rows).where(and(scoped(tenantId),sql`${rows.data}->>'reference' = ${command.reference}`)).limit(1);
     const current=await history(tx,tenantId,account);
     if(!current)return null;
     if(prior){
       const saved=prior.data;
       if(prior.createdByUserId!==actorId||saved.account!==account||saved.kind!==command.kind||
          saved.cents!==command.cents||saved.originalId!==command.originalId||saved.reason!==command.reason||
          saved.revision!==command.revision+1)return null;
       return {replay:true,entry:view(prior),...current};
     }
     const next=nextCredit(current.entries,command);
     if(!next)return null;
     const [entry]=await tx.insert(rows).values({tenantId,moduleSlug:lane,itemType:type,createdByUserId:actorId,
       title:'Internal customer credit entry',status:'recorded',data:{account,kind:command.kind,reference:command.reference,
       cents:command.cents,reason:command.reason,originalId:command.originalId,delta:next.delta,revision:next.revision}}).returning();
     const record=view(entry);
     return {replay:false,entry:record,entries:[...current.entries,record],balance:next.balance,revision:next.revision};
   });
   if(!result)return reply.code(409).send({error:'Credit changed, evidence was used, or the requested balance is unavailable. Reload before review.'});
   return reply.code(result.replay?200:201).send({accountCode:account,...result});
 });
}

const date=(v:unknown):v is string=>{if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;};
const reportBound=5000,accountBound=200;
/** Reconcile independently evidenced external credit records, never customer funds or consignor debt. */
function creditReconciliation(tenant:string,from:string,through:string,records:Array<typeof rows.$inferSelect>){
 if(records.length>reportBound||records.some(r=>!code(r.data.account))||new Set(records.map(r=>r.data.reference)).size!==records.length)return null;
 const accounts=[...new Set(records.map(r=>String(r.data.account)))].sort();if(accounts.length>accountBound)return null;
 const lines=[],pins=[];
 for(const accountCode of accounts){
  const history=validateCreditHistory(records.filter(r=>r.data.account===accountCode));if(!history)return null;
  const line={accountCode,revision:history.revision,openingCents:0,issueCents:0,useCents:0,reverseIssueCents:0,reverseUseCents:0,closingCents:0,entryCount:0};
  for(const entry of history.entries){const day=entry.recordedAt.slice(0,10);if(!date(day))return null;
   if(day<from){line.openingCents+=entry.delta;continue;}if(day>through)continue;
   line.entryCount++;if(entry.kind==='issue')line.issueCents+=entry.cents;else if(entry.kind==='redeem')line.useCents+=entry.cents;else if(entry.delta<0)line.reverseIssueCents+=entry.cents;else line.reverseUseCents+=entry.cents;
  }
  line.closingCents=line.openingCents+line.issueCents-line.useCents-line.reverseIssueCents+line.reverseUseCents;
  const actual=history.entries.filter(e=>e.recordedAt.slice(0,10)<=through).reduce((n,e)=>n+e.delta,0);
  if(line.closingCents!==actual||line.closingCents<0||!Object.entries(line).filter(([k])=>k!=='accountCode').every(([,v])=>Number.isSafeInteger(v)))return null;
  // No private evidence references or IDs in the report; all immutable records enter the source pin.
  pins.push([accountCode,history.entries.map(e=>[e.id,e.revision,e.kind,e.reference,e.cents,e.delta,e.originalId,e.reason,e.recordedAt])]);
  if(line.openingCents||line.entryCount||line.closingCents)lines.push(line);
 }
 const totals={accountCount:lines.length,entryCount:0,openingCents:0,issueCents:0,useCents:0,reverseIssueCents:0,reverseUseCents:0,closingCents:0};
 for(const line of lines){for(const key of ['entryCount','openingCents','issueCents','useCents','reverseIssueCents','reverseUseCents','closingCents'] as const)totals[key]+=line[key];}
 if(!Object.values(totals).every(Number.isSafeInteger)||totals.openingCents+totals.issueCents-totals.useCents-totals.reverseIssueCents+totals.reverseUseCents!==totals.closingCents)return null;
 const digest=createHash('sha256').update(JSON.stringify(['customer-credit-reconciliation-v1',tenant,from,through,pins,lines,totals])).digest('hex');
 return {from,through,digest,lines,totals};
}
function registerCreditReconciliation(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const path='/v1/modules/consignment/industry-operations/store-credit-reconciliation',opts={preHandler:[requireTenantMember,requireTenantModuleAccess('consignment')]};
 async function run(request:FastifyRequest,reply:FastifyReply,download:boolean){
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Store credit reconciliation requires manager access.'});
  const q=(request.query??{}) as Record<string,unknown>;if(!date(q.from)||!date(q.through)||q.from>q.through||Date.parse(q.through)-Date.parse(q.from)>30*86400000||Object.keys(q).length!==(download?3:2)||(download&&(typeof q.digest!=='string'||! /^[a-f0-9]{64}$/.test(q.digest))))return reply.code(400).send({error:'Choose a bounded UTC credit record period and reviewed digest.'});
  const {tenantId}=actor(request),from=q.from,through=q.through;
  const result=await db.transaction(async tx=>creditReconciliation(tenantId,from,through,await tx.select().from(rows).where(scoped(tenantId)).limit(reportBound+1)),{isolationLevel:'repeatable read',accessMode:'read only'});
  if(!result||(download&&result.digest!==q.digest))return reply.code(409).send({error:'Credit records changed, exceed the report bound or fail exact reconciliation. No partial totals or file provided.'});
  if(!download)return result;
  const header=['row_type','from_utc','through_utc','source_sha256','opaque_account_code','history_revision','entry_count','opening_credit_cents','recorded_issue_cents','recorded_external_use_cents','reversed_issue_cents','reversed_use_cents','closing_recorded_credit_cents'];
  const fields=(r:typeof result.totals)=>[r.entryCount,r.openingCents,r.issueCents,r.useCents,r.reverseIssueCents,r.reverseUseCents,r.closingCents];
  const report=[header,['summary',from,through,result.digest,'','',...fields(result.totals)],...result.lines.map(r=>['account',from,through,result.digest,r.accountCode,r.revision,...fields({...r,accountCount:1})])];
  reply.header('X-Consignment-Credit-Digest',result.digest);reply.header('Content-Disposition',`attachment; filename="consignment-credit-${from}-${through}.csv"`);return reply.type('text/csv; charset=utf-8').send(report.map(r=>r.join(',')).join('\r\n')+'\r\n');
 }
 app.get(path,opts,(request,reply)=>run(request,reply,false));app.get(path+'.csv',opts,(request,reply)=>run(request,reply,true));
}

const accountLane='consignment-credit-accounts-private',accountKind='registered_external_credit_account_v1';
const accountPath='/v1/modules/consignment/industry-operations/store-credit-accounts';
const accountScope=(tenant:string)=>and(eq(rows.tenantId,tenant),eq(rows.moduleSlug,accountLane),eq(rows.itemType,accountKind),isNull(rows.deletedAt));
const accountEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_CREDIT_ACCOUNT_DIRECTORY==='1';
type AccountCommand={requestId:string;externalReference:string;reviewedNoBalance:true};
const accountCommand=(v:unknown):AccountCommand|null=>{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='externalReference,requestId,reviewedNoBalance')return null;
 const c=v as Record<string,unknown>;return uuid(c.requestId)&&uuid(c.externalReference)&&c.reviewedNoBalance===true?{requestId:c.requestId,externalReference:c.externalReference,reviewedNoBalance:true}:null;
};
const accountDigest=(tenant:string,user:string,c:AccountCommand,accountCode:string)=>createHash('sha256').update(JSON.stringify([tenant,user,c,accountCode])).digest('hex');
async function checkAccount(tx:Tx,tenant:string,r:typeof rows.$inferSelect){
 const {accountCode,requestId,externalReference,commandDigest}=r.data,c=accountCommand({requestId,externalReference,reviewedNoBalance:true});
 if(r.status!=='registered'||r.version!==1||!uuid(r.id)||!uuid(r.createdByUserId)||!code(accountCode)||!c||r.data.reviewedNoBalance!==true||r.data.openingCents!==0||commandDigest!==accountDigest(tenant,r.createdByUserId,c,accountCode))return null;
 const audit=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,r.id),eq(activityFeed.entityType,accountKind),eq(activityFeed.action,'consignment_external_credit_account_registered'),eq(activityFeed.userId,r.createdByUserId))).limit(2);
 if(audit.length!==1||audit[0].metadata?.digest!==commandDigest)return null;
 return {id:r.id,accountCode,requestId:c.requestId,externalReference:c.externalReference,registeredAt:r.createdAt.toISOString(),openingCents:0};
}
async function accountDirectory(tx:Tx,tenant:string){
 const entries=await tx.select().from(rows).where(scoped(tenant)).limit(reportBound+1),registered=await tx.select().from(rows).where(accountScope(tenant)).limit(accountBound+1);
 if(entries.length>reportBound||registered.length>accountBound||entries.some(r=>!code(r.data.account))||new Set(entries.map(r=>r.data.reference)).size!==entries.length)return null;
 const known=[];
 for(const r of registered){const checked=await checkAccount(tx,tenant,r);if(!checked)return null;known.push(checked);}
 if(new Set(known.map(r=>r.accountCode)).size!==known.length||new Set(known.map(r=>r.requestId)).size!==known.length||new Set(known.map(r=>r.externalReference)).size!==known.length)return null;
 const codes=[...new Set([...entries.map(r=>String(r.data.account)),...known.map(r=>r.accountCode)])].sort();
 if(codes.length>accountBound)return null;
 const result=[];
 for(const accountCode of codes){const verified=validateCreditHistory(entries.filter(r=>r.data.account===accountCode));if(!verified)return null;
  const record=known.find(r=>r.accountCode===accountCode);
  result.push({accountCode,revision:verified.revision,recordedBalance:verified.balance,registered:!!record,registeredAt:record?.registeredAt??null});
 }
 return result;
}
type AccountReceipt=NonNullable<Awaited<ReturnType<typeof checkAccount>>>;
async function originalAccount(tx:Tx,tenant:string,user:string,requestId:string):Promise<AccountReceipt|null>{
 const all=await tx.select().from(rows).where(and(accountScope(tenant),sql`${rows.data}->>'requestId'=${requestId}`)).limit(2);
 return all.length===1&&all[0].createdByUserId===user?checkAccount(tx,tenant,all[0]):null;
}
/** Manager registers a zero-opening-balance opaque reference; this does not
 * issue credit, authenticate a customer, authorize redemptions, or move money. */
function registerCreditAccountDirectory(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess('consignment')],write=[...read,requireTenantModuleWriteAccess];
 app.get(accountPath,{preHandler:read},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Credit account directory requires manager access.'});
  const q=(r.query??{}) as Record<string,unknown>,{tenantId,actorId}=actor(r);
  if(Object.hasOwn(q,'requestId')){if(Object.keys(q).length!==1||!uuid(q.requestId))return reply.code(400).send({error:'Choose the original account registration reference.'});
   const result=await db.transaction(tx=>originalAccount(tx,tenantId,actorId,q.requestId as string),{isolationLevel:'repeatable read',accessMode:'read only'});
   return result??reply.code(404).send({error:'Exact original account registration unavailable.'});}
  if(Object.keys(q).length)return reply.code(400).send({error:'Open the exact opaque account directory.'});
  const result=await db.transaction(tx=>accountDirectory(tx,tenantId),{isolationLevel:'repeatable read',accessMode:'read only'});
  return result?{accounts:result,writeEnabled:accountEnabled()}:reply.code(409).send({error:'The bounded credit directory cannot be fully verified. No account balances or partial list were provided.'});
 });
 app.post(accountPath,{preHandler:write,bodyLimit:800},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Credit account registration requires manager access.'});
  const c=accountCommand(r.body),{tenantId,actorId}=actor(r);if(!c)return reply.code(400).send({error:'Confirm a unique opaque reference and no opening credit.'});
  try{const result=await db.transaction(async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'consignment-credit-v1:'+tenantId},0))`);
   const previous=await originalAccount(tx,tenantId,actorId,c.requestId);
   if(previous)return previous.externalReference===c.externalReference?{status:200 as const,receipt:previous}:null;
   const occupied=await tx.select({id:rows.id}).from(rows).where(and(accountScope(tenantId),sql`(${rows.data}->>'requestId'=${c.requestId} OR ${rows.data}->>'externalReference'=${c.externalReference})`)).limit(1);
   const directory=await accountDirectory(tx,tenantId);
   if(!accountEnabled()||occupied.length||!directory||directory.length>=accountBound)return null;
   const accountCode='CR-'+randomBytes(8).toString('hex').toUpperCase();
   if(directory.some(r=>r.accountCode===accountCode))return null;
   const commandDigest=accountDigest(tenantId,actorId,c,accountCode);
   const [r]=await tx.insert(rows).values({tenantId,createdByUserId:actorId,moduleSlug:accountLane,itemType:accountKind,title:'Registered external credit account reference',status:'registered',data:{...c,accountCode,openingCents:0,commandDigest}}).returning();
   await tx.insert(activityFeed).values({tenantId,userId:actorId,action:'consignment_external_credit_account_registered',entityType:accountKind,entityId:r.id,metadata:{moduleSlug:'consignment',digest:commandDigest}});
   const receipt=await checkAccount(tx,tenantId,r);if(!receipt)throw Error('CREDIT_ACCOUNT_NOT_CONFIRMED');return {status:201 as const,receipt};
  });return result?reply.code(result.status).send(result.receipt):reply.code(409).send({error:'Original reference already exists, directory changed, or registration is not enabled. No account was registered.'});}
  catch{return reply.code(503).send({error:'Original account not confirmed. Check the registration reference before creating another.'});}
 });
}

/** The current checkout wire supports only already-accepted external cash/card.
 * This manager-only review pins a proposed full-credit basket without reducing
 * balance, reserving credit, modifying holds, or conferring customer authority. */
function registerNativeCreditReadiness(app:FastifyInstance,manage:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess('consignment'),requireTenantModuleWriteAccess];
 app.post(path+'/native-tender-readiness',{preHandler:read,bodyLimit:5000},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manage(r))return reply.code(403).send({error:'Manager review required.'});
  const {account}=r.params as {account:string},c=r.body as Record<string,unknown>,{tenantId,actorId}=actor(r),keys=['selection','taxCents','holderEvidenceReference','taxEvidenceReference','reviewed'];
  if(!code(account)||!c||Object.keys(c).length!==keys.length||!keys.every(k=>Object.hasOwn(c,k))||!Array.isArray(c.selection)||!c.selection.length||c.selection.length>8||typeof c.taxCents!=='number'||!Number.isSafeInteger(c.taxCents)||c.taxCents<0||c.taxCents>creditCap||!uuid(c.holderEvidenceReference)||!uuid(c.taxEvidenceReference)||c.holderEvidenceReference===c.taxEvidenceReference||c.reviewed!==true)return reply.code(400).send({error:'Pin exact original held stock, proposed tax and separate external evidence references.'});
  const selection:{id:string;version:number;sku:string;askingPriceCents:number;holdUntil:string}[]=[];
  for(const v of c.selection){if(!v||typeof v!=='object'||Object.keys(v).length!==5||!uuid(v.id)||!Number.isSafeInteger(v.version)||v.version<1||v.version>=2147483647||typeof v.sku!=='string'||!v.sku.trim()||v.sku.length>48||!Number.isSafeInteger(v.askingPriceCents)||v.askingPriceCents<1||v.askingPriceCents>99999999||typeof v.holdUntil!=='string'||!Number.isFinite(Date.parse(v.holdUntil))||new Date(v.holdUntil).toISOString()!==v.holdUntil)return reply.code(400).send({error:'Exact held basket is required.'});selection.push({id:v.id,version:v.version,sku:v.sku,askingPriceCents:v.askingPriceCents,holdUntil:v.holdUntil});}
  if(new Set(selection.map(v=>v.id)).size!==selection.length||new Set(selection.map(v=>v.sku.trim().toUpperCase())).size!==selection.length)return reply.code(400).send({error:'Each physical tag must be unique.'});
  const proposedTaxCents=c.taxCents,holderEvidenceReference=c.holderEvidenceReference,taxEvidenceReference=c.taxEvidenceReference;
  try{const result=await db.transaction(async tx=>{
   const current=await history(tx,tenantId,account),registered=await tx.select().from(rows).where(and(accountScope(tenantId),sql` ${rows.data}->>'accountCode'=${account} `)).limit(2);
   if(!current||registered.length!==1||!await checkAccount(tx,tenantId,registered[0]))return null;
   const available=await tx.select().from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'consignment'),eq(rows.itemType,'industry_v1:stock_item'),eq(rows.status,'held'),isNull(rows.deletedAt),inArray(rows.id,selection.map(v=>v.id)))).limit(9);
   if(available.length!==selection.length)return null;
   const asOf=new Date();
   for(const p of selection){const item=available.find(v=>v.id===p.id);if(!item||item.version!==p.version||item.data.holdBy!==actorId||item.data.holdUntil!==p.holdUntil||Date.parse(p.holdUntil)<=+asOf||item.data.sku!==p.sku||item.data.askingPriceCents!==p.askingPriceCents)return null;
    const duplicate=await tx.select({id:rows.id}).from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,'consignment'),isNull(rows.deletedAt),inArray(rows.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),sql`upper(btrim(${rows.data}->>'sku'))=upper(btrim(${p.sku}))`)).limit(2);if(duplicate.length!==1||duplicate[0].id!==p.id)return null;
   }
   const listedCents=selection.reduce((n,v)=>n+v.askingPriceCents,0),proposedTenderCents=listedCents+proposedTaxCents;
   const policyGates=['account_holder_authentication','cashier_delegation','tax_and_split_tender_policy','atomic_sale_credit_link','refund_reciprocity','finance_approval'];
   const sourceDigest=createHash('sha256').update(JSON.stringify([tenantId,actorId,registered[0].id,account,current.revision,selection,proposedTaxCents,holderEvidenceReference,taxEvidenceReference])).digest('hex');
   return {account,registeredAccountId:registered[0].id,ledgerRevision:current.revision,listedCents,proposedTaxCents,proposedTenderCents,recordedBalance:current.balance,balanceAfterProposedTender:current.balance-proposedTenderCents,amountFits:proposedTenderCents<=creditCap&&proposedTenderCents<=current.balance&&current.revision<historyCap,sourceDigest,expiresAt:new Date(Math.min(...selection.map(v=>Date.parse(v.holdUntil)))).toISOString(),policyGates,canPost:false};
  },{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(409).send({error:'Account or held basket changed; no proposal or tender was committed.'});}
  catch{return reply.code(503).send({error:'Native tender readiness unavailable. No account or stock changes.'});}
 });
}
