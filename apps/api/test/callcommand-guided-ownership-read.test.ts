import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const all=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
test('provider ownership review is an exact administrator-scoped read, never a purchase or repair',()=>{
 const start=all.indexOf('/commercial/setup/orders/:id/provider-review');
 const end=all.indexOf('/commercial/setup/orders/:id/recover-existing',start);
 assert.ok(start>=0&&end>start);
 const route=all.slice(start,end);
 assert.match(route,/preHandler: admins/);
 assert.match(route,/s\.tenant_id=\$\{tenant\(request\)\}/);
 assert.match(route,/o\.idempotency_key='setup:'\s*\|\|\s*s\.id::text/);
 assert.match(route,/a\.tenant_id=o\.tenant_id AND a\.id=o\.telephony_account_id/);
 assert.match(route,/o\.provisioning_state='RECONCILIATION_REQUIRED'/);
 assert.match(route,/exactManagedInventoryNumber/);
 assert.match(route,/numberProvider\(\)\.listNumbers/);
 assert.match(route,/changed:false,readyForLiveCalls:false/);
 assert.doesNotMatch(route,/\.provisionNumber\(|\.updateRouting\(|\.releaseNumber\(|INSERT INTO|UPDATE callcommand|ensureTelephonyAccount/);
});
