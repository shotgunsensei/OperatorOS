import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {GivingRefusal,absent,forbidden,canRead,canReview,authorizeGivingCommand,canonicalGivingCommand,planGivingEvent,
 projectGivingEvents,givingTotals,givingComparisonEvidence,type GivingEvidenceSelection,type Authority,type FinanceRole,type GivingCommand,type Event,type Batch} from './church-giving-ledger-domain.js';

type Actor={tenantId:string;userId:string;moduleAccess:string};
type EventRow={event_id:string;actor_id:string;kind:string;command:GivingCommand;occurred_at:Date|string;command_hash:string};
type MemberRow={user_id:string;role:string;name:string};
type Membership={role:string;membership_id:string};
type CloseSelection={requestId:string;expectedVersion:number;sourceEventId:string;reviewEventId:string;reconciliationEventId:string;confirmed:true};
type CloseRow={id:string;created_by_user_id:string;data:Record<string,unknown>;created_at:Date|string};
const clash=()=>new GivingRefusal(409,'CHURCH_GIVING_COMMAND_CONFLICT','This original command cannot be reused with different terms.');
const unavailable=()=>new GivingRefusal(503,'CHURCH_GIVING_UNAVAILABLE','Could not verify the saved giving ledger.');
const hash=(command:GivingCommand)=>createHash('sha256').update(JSON.stringify(command)).digest('hex');
const scopeKey=(tenantId:string)=>'church-giving-ledger-v1:'+tenantId;
const current=(b:Batch)=>b.revisions[b.revisions.length-1];
const stamp=(value:Date|string)=>new Date(value).toISOString();
const commandBatch=(c:GivingCommand)=>'batchId' in c?c.batchId:null;
function publicBatch(batch:Batch,actor:Actor){
 return {batchId:batch.batchId,revisions:batch.revisions.map(r=>({
  eventId:r.eventId,version:r.version,preparedByYou:r.preparedBy===actor.userId,at:r.at,draft:r.draft,totals:givingTotals(r.draft.allocations),
  ...(r.correctionReason?{correctionReason:r.correctionReason}:{}),
  ...(r.review?{review:{eventId:r.review.eventId,reviewedByYou:r.review.reviewedBy===actor.userId,at:r.review.at,
   counted:r.review.counted,matches:r.review.matches}}:{}),
  ...(r.reconciliation?{reconciliation:{eventId:r.reconciliation.eventId,reconciledByYou:r.reconciliation.reconciledBy===actor.userId,
   at:r.reconciliation.at,depositDate:r.reconciliation.depositDate,depositCents:r.reconciliation.depositCents,
   varianceCents:r.reconciliation.varianceCents}}:{})
 }))};
}
function receipt(id:string,command:GivingCommand,replayed:boolean){
 return {commandId:id,kind:command.kind,batchId:commandBatch(command),version:'expectedVersion' in command?
   command.expectedVersion+(command.kind==='correct'?1:0):command.kind==='create'?1:null,replayed};
}
const closeKind='industry_v1:church_giving_close_receipt';
const closeConflict=()=>new GivingRefusal(409,'CHURCH_GIVING_CLOSE_CONFLICT','Review the exact latest matched source, independent count and zero-variance deposit before closing.');
const closeUnavailable=()=>new GivingRefusal(404,'CHURCH_GIVING_CLOSE_UNAVAILABLE','The reviewed aggregate close pilot is not available.');
const closeEnabled=()=>process.env.OPERATOROS_CHURCH_GIVING_CLOSE_PILOT_ENABLED==='1';
function closeDigest(batchId:string,p:CloseSelection){
 return createHash('sha256').update(JSON.stringify([batchId,p.requestId,p.expectedVersion,p.sourceEventId,p.reviewEventId,p.reconciliationEventId])).digest('hex');
}
function closeFacts(row:CloseRow,batch:Batch){
 const d=row.data;
 const revision=batch.revisions.find(r=>r.version===d.expectedVersion);
 if(d.batchId!==batch.batchId||!revision||revision.eventId!==d.sourceEventId||!revision.review?.matches||
  revision.review.eventId!==d.reviewEventId||!revision.reconciliation||revision.reconciliation.eventId!==d.reconciliationEventId||
  revision.reconciliation.varianceCents!==0||row.created_by_user_id===revision.preparedBy||
  typeof d.requestId!=='string'||typeof d.membershipId!=='string'||typeof d.commandDigest!=='string'||
  closeDigest(batch.batchId,{requestId:d.requestId,expectedVersion:revision.version,sourceEventId:revision.eventId,reviewEventId:revision.review.eventId,
   reconciliationEventId:revision.reconciliation.eventId,confirmed:true})!==d.commandDigest)throw unavailable();
 return {id:row.id,requestId:d.requestId,version:revision.version,sourceEventId:revision.eventId,reviewEventId:revision.review.eventId,
  reconciliationEventId:revision.reconciliation.eventId,recordedAt:stamp(row.created_at),standing:current(batch).version===revision.version?'current-closed':'superseded'};
}
export function churchGivingLedgerService(pool:Pick<Pool,'connect'>){
 async function transaction<T>(actor:Actor,work:(client:PoolClient,authority:Authority,membershipId:string)=>Promise<T>):Promise<T>{
  const client=await pool.connect();
  try{
   await client.query('begin');
   // All commands and access reads serialize against grants, fund creation,
   // and exact revision review within this single tenant.
   await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[scopeKey(actor.tenantId)]);
   const membership=await client.query<Membership>(
    'select tu.role,tu.id as membership_id from tenant_users tu join users u on u.id=tu.user_id where tu.tenant_id=$1 and tu.user_id=$2 and u.status=$3 and u.deleted_at is null for share of tu,u',
    [actor.tenantId,actor.userId,'active']);
   if(membership.rows.length!==1||!membership.rows[0].membership_id)throw forbidden();
   const {role,membership_id}=membership.rows[0];
   const writeCapable=actor.moduleAccess==='manager'||actor.moduleAccess==='user';
   const allowed=writeCapable&&['owner','admin','member'].includes(role);
   const grant=allowed?await client.query<{role:FinanceRole}>(
     'select role from church_giving_finance_grants where tenant_id=$1 and user_id=$2 and membership_id=$3',[actor.tenantId,actor.userId,membership_id]):null;
   const authority={admin:allowed&&['owner','admin'].includes(role),role:grant?.rows[0]?.role??'none' as FinanceRole};
   const result=await work(client,authority,membership_id);
   await client.query('commit');return result;
  }catch(error){try{await client.query('rollback');}catch{/* retain the original error */}throw error;}
  finally{client.release();}
 }
 async function funds(client:PoolClient,tenantId:string){
  const rows=await client.query<{fund_code:string}>('select fund_code from church_giving_funds where tenant_id=$1 order by fund_code limit 101',[tenantId]);
  if(rows.rows.length>100)throw unavailable();
  return new Set(rows.rows.map(r=>r.fund_code));
 }
 async function load(client:PoolClient,tenantId:string,batchId:string):Promise<Batch|null>{
  const rows=await client.query<EventRow>(
    'select event_id,actor_id,kind,command,occurred_at,command_hash from church_giving_events where tenant_id=$1 and batch_id=$2 order by sequence limit 301',
    [tenantId,batchId]);
  if(rows.rows.length>300)throw unavailable();
  const events:Event[]=rows.rows.map(row=>{
    if(row.command.kind!==row.kind||commandBatch(row.command)!==batchId||hash(canonicalGivingCommand(row.command))!==row.command_hash)throw unavailable();
    return {id:row.event_id,actorId:row.actor_id,at:stamp(row.occurred_at),command:canonicalGivingCommand(row.command)};
  });
  try{return projectGivingEvents(events);}catch{throw unavailable();}
 }
 const finance=(a:Authority)=>{if(!canRead(a))throw forbidden();};
 return {
  access:(actor:Actor)=>transaction(actor,async(client,a)=>({
    ...a,...(canRead(a)?{fundCodes:[...await funds(client,actor.tenantId)]}:{fundCodes:[]}),...(closeEnabled()?{aggregateCloseEnabled:true}:{})
  })),
  members:(actor:Actor)=>transaction(actor,async(client,a)=>{
   if(!a.admin)throw forbidden();
   const rows=await client.query<MemberRow&{finance_role:FinanceRole|null}>(
    "select tu.user_id,tu.role,u.name,g.role as finance_role from tenant_users tu join users u on u.id=tu.user_id left join church_giving_finance_grants g on g.tenant_id=tu.tenant_id and g.user_id=tu.user_id and g.membership_id=tu.id where tu.tenant_id=$1 and u.status='active' and u.deleted_at is null order by u.name,tu.user_id limit 501",
    [actor.tenantId]);
   if(rows.rows.length>500)throw unavailable();
   return {members:rows.rows.map(r=>({userId:r.user_id,name:r.name,role:r.role,financeRole:r.finance_role??'none'}))};
  }),
  list:(actor:Actor,before:string|null)=>transaction(actor,async(client,a)=>{
   finance(a);
   const ids=await client.query<{batch_id:string;seq:string}>(
    'select batch_id,max(sequence)::text as seq from church_giving_events where tenant_id=$1 and batch_id is not null group by batch_id having ($2::bigint is null or max(sequence)<$2::bigint) order by max(sequence) desc limit 21',
    [actor.tenantId,before]);
   const batches=[];
   for(const {batch_id} of ids.rows.slice(0,20)){
    const b=await load(client,actor.tenantId,batch_id);if(!b)throw unavailable();
    const r=current(b);batches.push({batchId:b.batchId,version:r.version,date:r.draft.date,
     totalCents:givingTotals(r.draft.allocations).totalCents,state:r.reconciliation?
       r.reconciliation.varianceCents===0?'deposit-matches':'deposit-difference':
       r.review?r.review.matches?'count-matches':'count-difference':'awaiting-independent-count'});
   }
   return {batches,nextBefore:ids.rows.length>20?ids.rows[19].seq:null};
  }),
  read:(actor:Actor,batchId:string)=>transaction(actor,async(client,a)=>{
   finance(a);const batch=await load(client,actor.tenantId,batchId);if(!batch)throw absent();return publicBatch(batch,actor);
  }),
  reviewEvidence:(actor:Actor,batchId:string,expected:GivingEvidenceSelection)=>transaction(actor,async(client,a)=>{
   finance(a);const batch=await load(client,actor.tenantId,batchId);if(!batch)throw absent();
   const packet={tenantId:actor.tenantId,...givingComparisonEvidence(batch,expected)};
   return {packet,sha256:createHash('sha256').update(JSON.stringify(packet)).digest('hex')};
  }),
  closeHistory:(actor:Actor,batchId:string)=>transaction(actor,async(client,a)=>{
   finance(a);if(!closeEnabled())throw closeUnavailable();const batch=await load(client,actor.tenantId,batchId);if(!batch)throw absent();
   const {rows}=await client.query<CloseRow>(`
    select id,created_by_user_id,data,created_at from module_workflow_items
    where tenant_id=$1 and module_slug='church-ops' and item_type=$2 and status='recorded'
      and deleted_at is null and data->>'batchId'=$3 order by created_at,id limit 101`,[actor.tenantId,closeKind,batchId]);
   if(rows.length>100)throw unavailable();
   const receipts=rows.map(r=>closeFacts(r,batch));
   if(new Set(receipts.map(r=>r.version)).size!==receipts.length)throw unavailable();
   return {batchId,latestVersion:current(batch).version,receipts};
  }),
  recordClose:(actor:Actor,batchId:string,p:CloseSelection)=>transaction(actor,async(client,a,membershipId)=>{
   if(!closeEnabled())throw closeUnavailable();if(!canReview(a))throw forbidden();
   const batch=await load(client,actor.tenantId,batchId);if(!batch)throw absent();
   const digest=closeDigest(batchId,p);
   const prior=await client.query<CloseRow>(`select id,created_by_user_id,data,created_at from module_workflow_items
     where tenant_id=$1 and module_slug='church-ops' and item_type=$2 and status='recorded'
     and deleted_at is null and data->>'requestId'=$3 limit 2`,[actor.tenantId,closeKind,p.requestId]);
   if(prior.rows.length>1)throw unavailable();
   if(prior.rows[0]){
    const row=prior.rows[0];
    if(row.created_by_user_id!==actor.userId||row.data.membershipId!==membershipId||row.data.commandDigest!==digest)throw clash();
    return {receipt:closeFacts(row,batch),replayed:true};
   }
   const r=current(batch);
   if(r.version!==p.expectedVersion||r.eventId!==p.sourceEventId||r.preparedBy===actor.userId||
      !r.review?.matches||r.review.eventId!==p.reviewEventId||!r.reconciliation||r.reconciliation.eventId!==p.reconciliationEventId||
      r.reconciliation.varianceCents!==0)throw closeConflict();
   // Close is append-only evidence, not a bank posting or payout. Do not copy
   // amounts into the shared workflow table. Exact event ids refer to the
   // privately authorized giving ledger, and the same giving lock protects
   // the source, independent count, reconciliation and new closure.
   const duplicate=await client.query(`select id from module_workflow_items where tenant_id=$1 and module_slug='church-ops'
     and item_type=$2 and status='recorded' and deleted_at is null and data->>'batchId'=$3 and data->>'expectedVersion'=$4 limit 1`,
     [actor.tenantId,closeKind,batchId,String(r.version)]);
   if(duplicate.rows.length)throw closeConflict();
   const saved=await client.query<CloseRow>(`insert into module_workflow_items
     (tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
     values($1,$2,'church-ops',$3,'Reviewed internal aggregate giving close','recorded',$4::jsonb)
     returning id,created_by_user_id,data,created_at`,[actor.tenantId,actor.userId,closeKind,JSON.stringify({batchId,requestId:p.requestId,
      expectedVersion:p.expectedVersion,sourceEventId:p.sourceEventId,reviewEventId:p.reviewEventId,reconciliationEventId:p.reconciliationEventId,
      membershipId,commandDigest:digest})]);
   if(saved.rows.length!==1)throw unavailable();
   return {receipt:closeFacts(saved.rows[0],batch),replayed:false};
  }),
  original:(actor:Actor,commandId:string)=>transaction(actor,async(client,a)=>{
   if(!a.admin&&!canRead(a))throw forbidden();
   const rows=await client.query<EventRow>(
    'select event_id,actor_id,kind,command,occurred_at,command_hash from church_giving_events where tenant_id=$1 and event_id=$2',
    [actor.tenantId,commandId]);
   const row=rows.rows[0];
   if(!row||row.actor_id!==actor.userId)throw absent();
   const command=canonicalGivingCommand(row.command);
   authorizeGivingCommand(a,command);
   if(row.kind!==command.kind||row.command_hash!==hash(command))throw unavailable();
   return receipt(commandId,command,true);
  }),
  execute:(actor:Actor,commandId:string,input:GivingCommand)=>transaction(actor,async(client,a)=>{
   const command=canonicalGivingCommand(input);authorizeGivingCommand(a,command);
   const digest=hash(command);
   const previous=await client.query<EventRow>(
    'select event_id,actor_id,kind,command,occurred_at,command_hash from church_giving_events where tenant_id=$1 and event_id=$2',
    [actor.tenantId,commandId]);
   const prior=previous.rows[0];
   if(prior){
    if(prior.actor_id!==actor.userId||prior.command_hash!==digest||prior.kind!==command.kind||
       hash(canonicalGivingCommand(prior.command))!==digest)throw clash();
    return receipt(commandId,command,true);
   }
   if(command.kind==='grant'){
    if(command.role==='none'){
     // A no-op revocation must not record an unrelated/arbitrary user UUID in
     // the immutable audit. First check this exact tenant's saved grant, then
     // lock the existing user before deleting (no grant row lock before user).
     // The hard-delete retention guard takes a conflicting user row lock.
     const existing=await client.query<{user_id:string}>(
      'select user_id from church_giving_finance_grants where tenant_id=$1 and user_id=$2',
      [actor.tenantId,command.targetUserId]);
     if(existing.rows.length!==1)throw new GivingRefusal(409,'CHURCH_GIVING_GRANT_CONFLICT','No existing finance grant was found to revoke.');
     const locked=await client.query<{id:string}>('select id from users where id=$1 for share',[command.targetUserId]);
     if(locked.rows.length!==1)throw forbidden();
     const deleted=await client.query<{user_id:string}>(
      'delete from church_giving_finance_grants where tenant_id=$1 and user_id=$2 returning user_id',
      [actor.tenantId,command.targetUserId]);
     if(deleted.rows.length!==1)throw new GivingRefusal(409,'CHURCH_GIVING_GRANT_CONFLICT','The finance grant changed. Refresh the exact member.');
    }else{
     // A grant belongs to this exact membership row, not a user UUID alone.
     // Leaving/rejoining changes the row; old grants cannot become active.
     const target=await client.query<Membership>(
      "select tu.role,tu.id as membership_id from tenant_users tu join users u on u.id=tu.user_id where tu.tenant_id=$1 and tu.user_id=$2 and u.status='active' and u.deleted_at is null for share of tu,u",
      [actor.tenantId,command.targetUserId]);
     if(target.rows.length!==1||!target.rows[0].membership_id||!['owner','admin','member'].includes(target.rows[0].role))throw forbidden();
     await client.query(
      'insert into church_giving_finance_grants(tenant_id,user_id,membership_id,role) values($1,$2,$3,$4) on conflict(tenant_id,user_id) do update set membership_id=excluded.membership_id,role=excluded.role,changed_at=now()',
      [actor.tenantId,command.targetUserId,target.rows[0].membership_id,command.role]);
    }
   }else if(command.kind==='fund'){
    const existing=await funds(client,actor.tenantId);
    if(existing.has(command.fundCode)||existing.size>=100)throw new GivingRefusal(409,'CHURCH_GIVING_FUND_CONFLICT','Fund code already exists or the fund limit was reached.');
    await client.query('insert into church_giving_funds(tenant_id,fund_code) values($1,$2)',[actor.tenantId,command.fundCode]);
   }else{
    const batch=await load(client,actor.tenantId,command.batchId);
    planGivingEvent(a,batch,{id:commandId,actorId:actor.userId,at:new Date().toISOString(),command},await funds(client,actor.tenantId));
   }
   await client.query('insert into church_giving_events(tenant_id,event_id,batch_id,actor_id,command_hash,kind,command) values($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [actor.tenantId,commandId,commandBatch(command),actor.userId,digest,command.kind,JSON.stringify(command)]);
   return receipt(commandId,command,false);
  }),
 };
}
