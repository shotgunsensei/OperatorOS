import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const api=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
const route=api.slice(api.indexOf('app.patch(`${base}/commercial/runtime-settings`'),api.indexOf('app.post(`${base}/commercial/lane-checkout`'));
const ui=readFileSync(new URL('../../web/src/components/module-shells/CallCommandSetup.tsx',import.meta.url),'utf8');
test('guided activation does not send a stale policy snapshot or modify existing overflow and lease policy',()=>{
 assert.match(ui,/commercialUpdateRuntime\(\{realtimeEnabled:true,activationChannelId:channel\.id,activationOnly:true,activationSetupOrderId:order\.id\},tenant\)/);
 assert.match(route,/activationOnly === true/);
 assert.match(route,/preserveRuntimePolicy=activationOnly\|\|reviewedExistingLineActivation/);
 for(const field of ['overflow_policy','overflow_forward_target_id','default_lease_seconds','maximum_lease_seconds'])
   assert.ok(route.includes(field+'=CASE WHEN ${preserveRuntimePolicy} THEN callcommand_tenant_runtime_settings.'+field+' ELSE EXCLUDED.'+field+' END'));
 assert.match(route,/activationOnly && [\s\S]*?CALLCOMMAND_ACTIVATION_ONLY_INVALID/);
});
test('guided activation requires the exact current saved setup and same phone, receptionist and workflow',()=>{
 assert.match(route,/FROM callcommand_setup_orders o[\s\S]*?o\.id=\$\{activationSetupOrderId\}[\s\S]*?o\.channel_id=c\.id[\s\S]*?o\.phone_e164=c\.phone_e164[\s\S]*?o\.profile_id=c\.profile_id[\s\S]*?o\.flow_id=c\.active_flow_id[\s\S]*?o\.status IN \('ready','attention'\)/);
 assert.match(route,/FOR UPDATE OF o/);
 assert.match(route,/CALLCOMMAND_ACTIVATION_SETUP_CHANGED/);
});
