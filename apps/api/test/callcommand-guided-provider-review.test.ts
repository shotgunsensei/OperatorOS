import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
test('guided setup read and cancel preserve pending provider ownership even after lost progress response',()=>{
 const read=source.slice(source.indexOf('/commercial/setup`'),source.indexOf('/commercial/setup/orders`'));
 assert.match(read,/o\.tenant_id=s\.tenant_id/);
 assert.match(read,/o\.idempotency_key='setup:'\s*\|\|\s*s\.id::text/);
 assert.match(read,/o\.provisioning_state='RECONCILIATION_REQUIRED'/);
 assert.match(read,/THEN 'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED'/);
 const cancel=source.slice(source.indexOf('/commercial/setup/orders/:id/cancel'),source.indexOf('/commercial/workspace'));
 assert.match(cancel,/provisioning_state IN \([^)]*'RECONCILIATION_REQUIRED'/);
 assert.match(cancel,/CALLCOMMAND_SETUP_PROVIDER_REVIEW_REQUIRED/);
 assert.match(source,/code:previousOrder\.provisioning_state==='RECONCILIATION_REQUIRED'\?'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED'/);
});
