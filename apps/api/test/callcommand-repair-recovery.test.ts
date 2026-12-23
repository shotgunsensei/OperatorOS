import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const file=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
const route=file.slice(file.indexOf('app.post(`${base}/commercial/numbers/:id/repair`'),file.indexOf('app.post(`${base}/commercial/numbers/reconcile`'));
test('a previously degraded account can recover using the current provider observation rather than its stored status',()=>{
 assert.match(route,/providerAccountReady: health\.accountStatus === 'active'/);
 assert.match(route,/UPDATE callcommand_telephony_accounts SET[\s\S]*?health\.accountStatus[\s\S]*?RETURNING id/);
 assert.doesNotMatch(route,/providerAccountReady: channel\.account_status/);
});
test('repair cannot overwrite a changed or released channel; recovered exact setup order no longer blocks another selection',()=>{
 assert.match(route,/provider_config_version=\$\{channel\.provider_config_version\}/);
 assert.match(route,/lifecycle_state NOT IN \('RELEASED','RELEASE_PENDING'\)/g);
 assert.match(route,/if\s*\(!repaired\.rows\.length\)/);
 assert.match(route,/if \(readiness\.ready\) \{[\s\S]*?UPDATE callcommand_setup_orders SET status='ready'[\s\S]*?channel_id=\$\{channelId\}[\s\S]*?phone_e164=\$\{channel\.phone_e164\}[\s\S]*?profile_id=\$\{channel\.profile_id\}[\s\S]*?flow_id=\$\{channel\.active_flow_id\}[\s\S]*?status='attention'/);
});
