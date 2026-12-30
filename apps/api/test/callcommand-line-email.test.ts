import assert from 'node:assert/strict';
import test from 'node:test';
import {PgDialect} from 'drizzle-orm/pg-core';
process.env.APP_ENV='test';process.env.NODE_ENV='test';process.env.SESSION_SECRET='callcommand-line-email-disposable-only';
process.env.DATABASE_URL='postgresql://operatoros:local-only@127.0.0.1:7349/operatoros_test';
const {configuredLineEmail,reviewedLineEmailForCall,buildRedactedCallEmail,lineEmailBodyDigest,lineEmailDeliveryRefusal,lineEmailKey}=await import('../src/lib/callcommand-line-email-policy.js');
const {queueCallCommandTerminalLineEmail,emailDeliveryEvidence,projectCallCommandEmailActions}=await import('../src/lib/callcommand-line-email.js');
const tenantId='10000000-0000-4000-8000-000000000001',callId='10000000-0000-4000-8000-000000000002',lineId='10000000-0000-4000-8000-000000000003',ruleId='10000000-0000-4000-8000-000000000004',moduleId='10000000-0000-4000-8000-000000000005',outboxId='10000000-0000-4000-8000-000000000006',actionId='10000000-0000-4000-8000-000000000007';
const destination='support@example.invalid',key=lineEmailKey(callId),now=Date.parse('2026-12-30T14:00:00.000Z');
const rule={enabled:true,managed_key:'commercial_channel_alerts:'+lineId,conditions_json:{channelId:lineId},updated_at:'2026-12-30T12:00:00Z',
  actions_json:[{actionType:'email',enabled:true,destination,deliveryMode:'redacted-terminal-v1',body:'untrusted custom body'}]};
const source={...rule,rule_id:ruleId,rule_version:2,module_id:moduleId,channel_id:lineId,tenant_id:tenantId,id:callId,
  direction:'inbound',provider_outcome:'completed',ended_at:'2026-12-30T13:00:00Z',duration_seconds:46,priority:'high',disposition:'follow_up_required',
  summary:'private caller name and credentials',transcript:'private transcript',customer_name:'private customer',phone_masked:'private phone',security_code:'private code'};

test('one reviewed exact line sends privacy-minimized terminal summary, never retrospectively or via model text',async()=>{
  assert.equal(configuredLineEmail(rule,lineId),destination);
  assert.equal(configuredLineEmail({...rule,actions_json:[{actionType:'email',enabled:true,destination}]},lineId),null);
  assert.equal(configuredLineEmail({...rule,conditions_json:{channelId:lineId,priority:'high'}},lineId),null);
  assert.equal(configuredLineEmail({...rule,actions_json:[...rule.actions_json,...rule.actions_json]},lineId),null);
  assert.equal(reviewedLineEmailForCall([rule],lineId,'2026-12-30T11:59:59Z'),null);
  assert.equal(reviewedLineEmailForCall([rule],lineId,'2026-12-30T12:00:01Z'),destination);
  const message=buildRedactedCallEmail(source)!;
  assert.match(message.body,/Carrier outcome: completed/);assert.match(message.body,/Priority: high/);
  assert.match(message.body,new RegExp(callId));assert.ok(message.body.includes('https://callcommand-ai.operatoros.net/calls/'+callId));assert.doesNotMatch(message.body,/private caller|private transcript|private customer|private phone|private code|untrusted custom body|support@example/);
  assert.equal(buildRedactedCallEmail({...source,provider_outcome:'invalid'}),null);
  const context={callCommandLineEmailV1:true,callId,lineId,ruleId,ruleVersion:2,bodyDigest:lineEmailBodyDigest(message.body)};
  const outbox={id:outboxId,tenant_id:tenantId,module_id:moduleId,channel:'email',destination,context_json:context,idempotency_key:key,...message,created_at:'2026-12-30T13:00:01Z',status:'pending'};
  let current:Record<string,unknown>|null=source;
  const read={execute:async()=>({rows:current?[current]:[]})};
  assert.equal(await lineEmailDeliveryRefusal(outbox,read as never,now),null);
  assert.equal(await lineEmailDeliveryRefusal({...outbox,body:'tampered'},read as never,now),'CALLCOMMAND_EMAIL_CONFIGURATION_CHANGED');
  assert.equal(await lineEmailDeliveryRefusal(outbox,read as never,now+24*60*60*1000),'CALLCOMMAND_EMAIL_DELIVERY_WINDOW_EXPIRED');
  current=null;assert.equal(await lineEmailDeliveryRefusal(outbox,read as never,now),'CALLCOMMAND_EMAIL_CONFIGURATION_CHANGED');

  const dialect=new PgDialect();let inserts=0,actionWrites=0,hasPrior=false,legacy=false;
  const queries:string[]=[];
  const database={transaction:async(work:(tx:unknown)=>Promise<unknown>)=>work({execute:async(stmt:Parameters<PgDialect['sqlToQuery']>[0])=>{
    const query=dialect.sqlToQuery(stmt);queries.push(query.sql);
    if(query.sql.includes('FROM callcommand_calls c')){assert.match(query.sql,/terminal_reconciled_at IS NOT NULL/);assert.match(query.sql,/r.updated_at<=c.created_at/);assert.match(query.sql,/NOT EXISTS.*callcommand_msp_call_contexts/s);assert.match(query.sql,/FOR UPDATE OF c/);return {rows:[source]};}
    if(query.sql.includes('SELECT id,status,provider_reference FROM callcommand_action_runs'))return {rows:hasPrior?[{id:actionId}]:[]};
    if(query.sql.includes('FROM callcommand_action_runs run LEFT JOIN'))return {rows:legacy?[{id:'legacy',destination:null}]:[]};
    if(query.sql.includes('SELECT tu.user_id'))return {rows:[{user_id:'synthetic-manager'}]};
    if(query.sql.includes('FROM shared_notification_suppressions'))return {rows:[]};
    if(query.sql.includes('INSERT INTO shared_outbox_messages')){inserts++;assert.ok(query.params.includes(key));assert.ok(query.params.includes(message.body));return {rows:[outbox]};}
    if(query.sql.includes('INSERT INTO callcommand_action_runs')){actionWrites++;hasPrior=true;return {rows:[{id:actionId}]};}
    assert.fail('unexpected SQL '+query.sql);
  }})};
  assert.deepEqual(await queueCallCommandTerminalLineEmail({tenantId,callId},database as never),{duplicate:false,actionId,queued:true});
  assert.deepEqual(await queueCallCommandTerminalLineEmail({tenantId,callId},database as never),{duplicate:true,actionId});
  assert.equal(inserts,1);assert.equal(actionWrites,1);
  hasPrior=false;legacy=true;
  assert.deepEqual(await queueCallCommandTerminalLineEmail({tenantId,callId},database as never),{duplicate:false,actionId,queued:false});
  assert.equal(inserts,1);assert.equal(actionWrites,2);
});

test('existing queued email status is truthful from original tenant-scoped outbox, never mailbox proof',async()=>{
  const run={action_type:'email',provider:'shared-notification-outbox',provider_reference:outboxId,idempotency_key:key,call_id:callId,status:'queued'};
  const ob={id:outboxId,idempotency_key:key,call_id:callId,status:'delivered',provider_name:'resend',provider_message_id:'synthetic-accepted',delivered_at:'2026-12-30T13:00:03Z',attempt_count:1};
  assert.equal(emailDeliveryEvidence(run,ob)?.state,'provider_accepted');assert.equal(emailDeliveryEvidence(run,ob)?.mailboxReceiptConfirmed,false);
  assert.equal(emailDeliveryEvidence(run,{...ob,status:'delivered',provider_message_id:null})?.state,'unconfirmed');
  assert.equal(emailDeliveryEvidence(run,{...ob,call_id:'foreign-call'})?.state,'unconfirmed');
  for(const [status,state] of [['pending','pending'],['processing','processing'],['retry','retrying'],['recorded','test_recorded'],['disabled','disabled'],['dead_letter','failed'],['cancelled','cancelled']])assert.equal(emailDeliveryEvidence(run,{...ob,status})?.state,state);
  const dialect=new PgDialect();
  const projected=await projectCallCommandEmailActions({tenantId,moduleId,rows:[run]}, {execute:async(stmt:Parameters<PgDialect['sqlToQuery']>[0])=>{
    const q=dialect.sqlToQuery(stmt);assert.match(q.sql,/tenant_id=\$\d+ AND module_id=\$\d+ AND channel='email'/);assert.ok(q.params.includes(tenantId));assert.ok(q.params.includes(moduleId));
    assert.doesNotMatch(q.sql,/destination|\bbody\b/);return {rows:[ob]};
  }} as never);
  assert.equal(projected[0].email_delivery.state,'provider_accepted');
  assert.equal(projected[0].status,'queued'); // historical reservation unchanged; display uses exact outbox evidence.
});
