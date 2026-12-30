import {sql} from 'drizzle-orm';
import {db} from '../db.js';
import {enqueueOutboxMessage} from './shared-notification-outbox.js';
import {lineEmailContextKey,lineEmailKey,lineEmailBodyDigest,readLineEmailAuthority} from './callcommand-line-email-policy.js';

type Row=Record<string,any>;
type Executor=Pick<typeof db,'execute'>;
/** One exact terminal-call email per explicitly enabled line. The outbox and
 * action receipt commit together. Never send historical or ambiguous repeats. */
export async function queueCallCommandTerminalLineEmail(input:{tenantId:string;callId:string},database:Pick<typeof db,'transaction'>=db){
  return database.transaction(async tx=>{
    const key=lineEmailKey(input.callId);
    const authority=await readLineEmailAuthority(input,tx,true);
    if(!authority)return null;
    const {row,destination,message}=authority;
    const prior=await tx.execute(sql`SELECT id,status,provider_reference FROM callcommand_action_runs
      WHERE tenant_id=${input.tenantId} AND call_id=${input.callId} AND idempotency_key=${key} LIMIT 1`);
    if(prior.rows[0])return {duplicate:true,actionId:String(prior.rows[0].id)};
    // Older realtime/flow email actions may have already reached the same
    // mailbox. If the original destination cannot be proved, never guess.
    const legacy=await tx.execute(sql`SELECT run.id,run.rule_id,ob.destination
      FROM callcommand_action_runs run LEFT JOIN shared_outbox_messages ob
        ON ob.tenant_id=run.tenant_id AND ob.module_id=${row.module_id}
        AND ob.id::text=run.provider_reference AND ob.channel='email' AND ob.idempotency_key=run.idempotency_key
      WHERE run.tenant_id=${input.tenantId} AND run.call_id=${input.callId} AND run.action_type='email' LIMIT 101`);
    if(legacy.rows.length>100||legacy.rows.some((r:Row)=>r.rule_id===row.rule_id||typeof r.destination!=='string'||r.destination.toLowerCase()===destination.toLowerCase())){
      const saved=await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,rule_id,action_type,status,idempotency_key,provider,safe_result,error_code,reservation_status,completed_at)
        VALUES(${input.tenantId},${input.callId},${row.rule_id},'email','failed',${key},'operatoros','{"externalDelivery":false,"priorEmailReviewRequired":true}'::jsonb,'CALLCOMMAND_EMAIL_PRIOR_ACTION_REVIEW_REQUIRED','failed',NOW())
        ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING id`);
      return {duplicate:false,actionId:String(saved.rows[0]?.id??''),queued:false};
    }
    const custodian=await tx.execute(sql`SELECT tu.user_id FROM tenant_users tu JOIN users u ON u.id=tu.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE tu.tenant_id=${input.tenantId} AND tu.role IN ('owner','admin','member') ORDER BY CASE tu.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,tu.joined_at,tu.user_id LIMIT 1`);
    const userId=custodian.rows[0]?.user_id?String(custodian.rows[0].user_id):null;
    const queued=await enqueueOutboxMessage({tenantId:input.tenantId,moduleId:String(row.module_id),requestedByUserId:userId,channel:'email',
      destination,subject:message.subject,body:message.body,idempotencyKey:key,correlationId:'callcommand:'+input.callId,
      context:{[lineEmailContextKey]:true,callId:input.callId,lineId:String(row.channel_id),ruleId:String(row.rule_id),ruleVersion:Number(row.rule_version),bodyDigest:lineEmailBodyDigest(message.body)},maxAttempts:5},tx);
    const ob=queued.message as Row|undefined;
    if(!ob||ob.idempotency_key!==key||ob.channel!=='email'||ob.destination!==destination||ob.context_json?.[lineEmailContextKey]!==true
      ||ob.context_json?.callId!==input.callId||ob.context_json?.ruleVersion!==Number(row.rule_version)||ob.context_json?.bodyDigest!==lineEmailBodyDigest(message.body)||ob.body!==message.body)throw Error('CALLCOMMAND_LINE_EMAIL_OUTBOX_CONFLICT');
    const stopped=ob.status==='cancelled';
    const receipt={externalDelivery:false,mailboxReceiptConfirmed:false,outboxMessageId:String(ob.id),lineEmailMode:'redacted-terminal-v1'};
    const saved=await tx.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,rule_id,action_type,status,idempotency_key,provider,provider_reference,safe_result,error_code,reservation_status,completed_at)
      VALUES(${input.tenantId},${input.callId},${row.rule_id},'email',${stopped?'failed':'queued'},${key},'shared-notification-outbox',${String(ob.id)},
       ${JSON.stringify(receipt)}::jsonb,${stopped?'DESTINATION_SUPPRESSED':null},${stopped?'failed':'completed'},NOW())
      ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING id`);
    if(!saved.rows[0])throw Error('CALLCOMMAND_LINE_EMAIL_ACTION_CONFLICT');
    return {duplicate:false,actionId:String(saved.rows[0].id),queued:!stopped};
  });
}
/** Queue failure must not change a signed carrier result. If the database is
 * still readable, retain an explicit failed receipt instead of an endless run. */
export async function queueCallCommandTerminalLineEmailSafely(input:{tenantId:string;callId:string}){
  try{return await queueCallCommandTerminalLineEmail(input);}catch{
    try{
      const authority=await readLineEmailAuthority(input);
      if(authority)await db.execute(sql`INSERT INTO callcommand_action_runs(tenant_id,call_id,rule_id,action_type,status,idempotency_key,provider,safe_result,error_code,reservation_status,completed_at)
        VALUES(${input.tenantId},${input.callId},${authority.row.rule_id},'email','failed',${lineEmailKey(input.callId)},'operatoros','{"externalDelivery":false}'::jsonb,'CALLCOMMAND_EMAIL_QUEUE_FAILED','failed',NOW())
        ON CONFLICT(tenant_id,idempotency_key) DO NOTHING`);
    }catch{/* A database outage cannot prove a persisted receipt. */}
    return {queued:false,errorCode:'CALLCOMMAND_EMAIL_QUEUE_FAILED'};
  }
}
const reference=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const safeCode=(value:unknown)=>typeof value==='string'&&/^[A-Z0-9_]{1,80}$/.test(value)?value:null;
export function emailDeliveryEvidence(run:Row,outbox?:Row){
  if(run.action_type!=='email')return null;
  if(run.provider!=='shared-notification-outbox'){
    const accepted=run.status==='delivered'&&run.safe_result?.externalDelivery===true&&typeof run.provider_reference==='string'&&run.provider_reference.length>0;
    return {state:accepted?'provider_accepted':run.status==='test_recorded'?'test_recorded':['failed','cancelled','canceled'].includes(run.status)?'failed':'unconfirmed',provider:accepted?String(run.provider):null,errorCode:safeCode(run.error_code),attempts:Number(run.attempts??0),providerAcceptedAt:accepted?run.completed_at??null:null,mailboxReceiptConfirmed:false};
  }
  if(!outbox||outbox.id!==run.provider_reference||outbox.idempotency_key!==run.idempotency_key||outbox.call_id!==run.call_id)
    return {state:'unconfirmed',provider:null,errorCode:'CALLCOMMAND_EMAIL_RECEIPT_UNAVAILABLE',attempts:null,providerAcceptedAt:null,mailboxReceiptConfirmed:false};
  const status=String(outbox.status),accepted=status==='delivered'&&typeof outbox.provider_message_id==='string'&&outbox.provider_message_id.length>0&&!!outbox.delivered_at;
  const state=accepted?'provider_accepted':status==='recorded'?'test_recorded':status==='pending'?'pending':status==='processing'?'processing':status==='retry'?'retrying':status==='disabled'?'disabled':status==='cancelled'?'cancelled':status==='dead_letter'?'failed':'unconfirmed';
  return {state,provider:typeof outbox.provider_name==='string'?outbox.provider_name:null,errorCode:safeCode(outbox.last_error_code),attempts:Number(outbox.attempt_count??0),providerAcceptedAt:accepted?outbox.delivered_at:null,mailboxReceiptConfirmed:false};
}
/** Read the already-persisted delivery evidence without returning body/address,
 * attempting delivery, or mutating a call. This also repairs legacy UI readback. */
export async function projectCallCommandEmailActions(input:{tenantId:string;moduleId:string;rows:Row[]},executor:Executor=db){
  const ids=[...new Set(input.rows.filter(r=>r.action_type==='email'&&r.provider==='shared-notification-outbox'&&reference.test(String(r.provider_reference))).map(r=>String(r.provider_reference)))];
  const found=ids.length?await executor.execute(sql`SELECT id,idempotency_key,context_json->>'callId' AS call_id,status,provider_name,provider_message_id,
    delivered_at,attempt_count,last_error_code FROM shared_outbox_messages WHERE tenant_id=${input.tenantId} AND module_id=${input.moduleId} AND channel='email'
    AND id IN (${sql.join(ids.map(id=>sql`${id}`),sql`,`)})`):{rows:[]};
  const evidence=new Map(found.rows.map((r:Row)=>[String(r.id),r]));
  return input.rows.map(run=>{const delivery=emailDeliveryEvidence(run,evidence.get(String(run.provider_reference)));return delivery?{...run,email_delivery:delivery}:run;});
}
