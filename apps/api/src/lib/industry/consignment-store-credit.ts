import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as rows} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {code,historyCap,nextCredit,parseCommand,uuid,type Entry} from './consignment-store-credit-rules.js';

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
