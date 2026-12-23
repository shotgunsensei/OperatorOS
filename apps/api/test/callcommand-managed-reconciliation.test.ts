import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {exactManagedInventoryNumber} from '../src/lib/callcommand-managed-reconciliation.ts';

test('an exact unique tenant-provider number is positive acquisition evidence; absence and ambiguity are not',()=>{
 const account='AC'+'1'.repeat(32), phone='+19105550123';
 const exact={providerAccountId:account,phoneNumber:phone,providerNumberId:'PN'+'2'.repeat(32)};
 assert.equal(exactManagedInventoryNumber([exact],account,phone),exact);
 assert.equal(exactManagedInventoryNumber([],account,phone),undefined);
 assert.equal(exactManagedInventoryNumber([{...exact,providerAccountId:'AC'+'3'.repeat(32)}],account,phone),undefined);
 assert.equal(exactManagedInventoryNumber([{...exact,phoneNumber:'+19105550124'}],account,phone),undefined);
 assert.equal(exactManagedInventoryNumber([exact,{...exact,providerNumberId:'PN'+'4'.repeat(32)}],account,phone),undefined);
 assert.equal(exactManagedInventoryNumber([{...exact,providerNumberId:'invalid'}],account,phone),undefined);
});

test('new request keys cannot bypass unresolved exact-number ownership; missing inventory is not a definitive failure',()=>{
 const routes=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
 const provision=routes.slice(routes.indexOf('async function provisionManagedNumber'),routes.indexOf('async function serializeNumberPurchase'));
 const guard=provision.slice(provision.indexOf('const conflictingOrder'),provision.indexOf('const inventoryCounts'));
 assert.match(guard,/o\.tenant_id=\$\{tenant\(request\)\}/);
 assert.match(guard,/o\.operation_type='provision'/);
 assert.match(guard,/o\.requested_phone_e164=\$\{phone\}/);
 assert.match(guard,/c\.lifecycle_state='RELEASED' AND c\.provider_number_status='released'/);
 assert.match(guard,/CALLCOMMAND_NUMBER_ORDER_PENDING_REVIEW/);
 assert.ok(provision.indexOf('const conflictingOrder')>provision.indexOf('if (previousOrder)'));
 assert.ok(provision.indexOf('const conflictingOrder')<provision.indexOf('await ensureTelephonyAccount(request)'));
 const recovery=provision.slice(provision.indexOf('const definitiveRejection'),provision.indexOf('const failureCode ='));
 assert.match(recovery,/exactManagedInventoryNumber/);
 assert.match(recovery,/provisioning_state='RECONCILIATION_REQUIRED'/);
 assert.match(recovery,/receipt:receiptFor\(orderId,null,'pending'\)/);
 assert.match(recovery,/providerActionConfirmed:false/);
});
