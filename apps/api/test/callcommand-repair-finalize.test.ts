import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
test('initial routing and repair do not activate a newly saved paused line',()=>{
 const provision=source.slice(source.indexOf('const activated = health.health'),source.indexOf('async function serializeNumberPurchase'));
 assert.match(provision,/UPDATE callcommand_channels SET status='paused'/);
 assert.doesNotMatch(provision,/activated_at=\$\{activated/);
 const repair=source.slice(source.indexOf('/commercial/numbers/:id/repair'),source.indexOf('/commercial/numbers/reconcile'));
 assert.match(repair,/status=\$\{readiness\.ready && channel\.status==='active' \? 'active' : 'paused'\}/);
 assert.match(repair,/readyForActivation: readiness\.ready/);
 assert.match(repair,/readyForLiveCalls: false/);
 assert.match(repair,/UPDATE callcommand_number_orders SET status='completed'/);
 assert.match(repair,/telephony_account_id=\$\{channel.telephony_account_id\}/);
 assert.match(repair,/requested_profile_id=\$\{channel.profile_id\}/);
 assert.match(repair,/requested_flow_id=\$\{channel.active_flow_id\}/);
 assert.match(repair,/exactManagedInventoryNumber\(\[health\]/);
 assert.match(source,/status='active',activated_at=COALESCE\(activated_at,NOW\(\)\),version=version\+1/);
});
