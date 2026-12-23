import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const routes=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
const source=routes.slice(routes.indexOf('const receiptFor='),routes.indexOf('const inventoryCounts ='));
test('managed order replay proves an exact tenant phone and never claims acquisition for a missing line',()=>{
 assert.match(source,/tenantId:tenant\(request\),phone,idempotencyKey,orderId:id,channelId,state/);
 assert.match(source,/phone_e164=\$\{phone\} AND product_mode='general' AND deleted_at IS NULL/);
 assert.match(source,/if\(!saved\)return \{statusCode:202,body:\{duplicate:true,providerActionConfirmed:false/);
 assert.match(source,/receipt:receiptFor\(String\(previousOrder.id\),null,'pending'\)/);
 assert.match(source,/receipt:receiptFor\(String\(previousOrder.id\),String\(saved.id\),'acquired'\)/);
 assert.match(routes,/receipt:receiptFor\(String\(row.id\),null,'pending'\)/);
 assert.match(routes,/receipt:receiptFor\(String\(row.id\),String\(saved.id\),'acquired'\)/);
 assert.equal((routes.match(/receipt:receiptFor\(orderId,String\(channel.id\),'acquired'\)/g)||[]).length,2);
});
