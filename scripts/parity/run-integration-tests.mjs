import { Client } from 'pg';
import { join } from 'node:path';
import { BUILD_ROOT, writeJson } from './lib/compiler.mjs';
import { assertDisposableDatabaseEnvironment, resetDisposablePublicSchema } from './lib/database.mjs';
import {
  PNPM,
  parseNodeTestSummary,
  requiredTestExitCode,
  run,
  runCaptured,
} from './lib/process.mjs';

const disposable = assertDisposableDatabaseEnvironment(process.env);
const client = new Client({ connectionString: disposable.url });
await client.connect();
try {
  await resetDisposablePublicSchema(client);
} finally {
  await client.end();
}
writeJson(join(BUILD_ROOT, 'database-reset.json'), {
  schemaVersion: 1,
  database: disposable.database,
  host: disposable.host,
  reset: true,
  resetAt: new Date().toISOString(),
});
const applyEnv = {
  ...process.env,
  APP_ENV: 'test',
  NODE_ENV: 'test',
  OPERATOROS_DATABASE_RELEASE_MODE: 'apply',
};
// The tool-release proof requires a genuinely empty schema. Run it here,
// immediately after the guarded disposable reset, not in the shared API fixtures.
const toolRelease = await runCaptured(PNPM, [
  '--dir', 'apps/api', 'exec', 'node', '--import', 'tsx', '--test', '--test-concurrency=1',
  'test/integration/tool-commerce-release.test.ts',
], { env: applyEnv });
const toolSummary = parseNodeTestSummary(`${toolRelease.stdout}\n${toolRelease.stderr}`);
let code = requiredTestExitCode(toolRelease.status, toolSummary);
writeJson(join(BUILD_ROOT, 'tool-release-test-summary.json'), {
  schemaVersion: 1, required: true, summary: toolSummary,
  processExitCode: toolRelease.status, releaseEligible: code === 0,
});
if (code === 0) code = run(PNPM, ['db:apply'], { env: applyEnv });
if (code === 0) code = run(PNPM, ['db:apply'], { env: applyEnv });
if (code === 0) code = run(PNPM, ['db:verify'], { env: applyEnv });
if (code === 0) {
  const result = await runCaptured(PNPM, [
    '--dir', 'apps/api', 'exec', 'node', '--import', 'tsx', '--test', '--test-concurrency=1',
    'test/database-release-contract.test.ts',
    'test/techdeck-resolution-contract.test.ts',
    'test/techdeck-resolution-database.test.ts',
    'test/techdeck-resolution-validation.test.ts',
    'test/techdeck-resolution-ingestion.test.ts',
    'test/techdeck-resolution-workspace.test.ts',
    'test/techdeck-resolution-documents.test.ts',
    'test/techdeck-resolution-semantic.test.ts',
    'test/tradeflowkit-schema-contract.test.ts',
    'test/database-release-lock.integration.test.ts',
    'test/module-session-boundary.test.ts',
    'test/tenant-isolation.test.ts',
    'test/shared-platform.test.ts',
    'test/shared-platform-routes.test.ts',
    'test/shared-platform-ui-static.test.ts',
    // The approved industry apps must exercise real authenticated record
    // operations on the disposable database, not only route rendering.
    'test/food-register-discount-quote.test.ts',
    'test/food-register-comp-quote.test.ts',
    'test/food-register-cost-estimate.test.ts',
    'test/food-stop-item-trace-math.test.ts',
    'test/food-stop-comparison-shape.test.ts',
    'test/food-catering-shape.test.ts',
    'test/food-catering-readiness-shape.test.ts',
    'test/food-pickup-capacity-shape.test.ts',
    'test/food-recipe-yield.test.ts',
    'test/food-register-station-api.test.ts',
    'test/industry-consignment-property-integration.test.ts',
    'test/permit-job-intake-routes.test.ts',
    'test/permit-estimate-revisions-routes.test.ts',
    'test/permit-unit-price-templates-routes.test.ts',
    'test/permit-warranty-assigned-service-routes.test.ts',
    'test/permit-subcontractor-work-orders-routes.test.ts',
    'test/permit-equipment-warranty-routes.test.ts',
    'test/permit-inspection-readiness-routes.test.ts',
    'test/consignment-cash-shift.test.ts',
    'test/consignment-custody-terms.test.ts',
    'test/consignment-pos-association.test.ts',
    'test/consignment-batch-intake.test.ts',
    'test/consignment-checkout-line-return.test.ts',
    'test/consignment-markdown-withdrawal.test.ts',
    'test/church-campus-schedule-contract.test.ts',
    'test/church-campus-schedule-integration.test.ts',
    'test/church-volunteer-window.test.ts',
    'test/church-cross-campus-duration-integration.test.ts',
    'test/church-resource-campus-window.test.ts',
    'test/church-overnight-resource-integration.test.ts',
    'test/church-producer-control-integration.test.ts',
    'test/church-producer-hold-integration.test.ts',
    'test/church-volunteer-qualification-contract.test.ts',
    'test/church-volunteer-qualification-integration.test.ts',
    'test/church-no-show-contract.test.ts',
    'test/church-no-show-integration.test.ts',
    'test/disposable/property-advisory-poll-http.test.ts',
    'test/disposable/property-budget-plan-http.test.ts',
    'test/disposable/property-vendor-historical-ref-http.test.ts',
    'test/disposable/property-arc-condition-http.test.ts',
    'test/church-adult-attendance-integration.test.ts',
    'test/church-communication-integration.test.ts',
    'test/church-free-events-integration.test.ts',
    'test/church-small-groups-integration.test.ts',
    'test/church-small-group-join-integration.test.ts',
    'test/church-small-group-release-integration.test.ts',
    'test/church-service-handoff-integration.test.ts',
    'test/church-newcomer-intake-integration.test.ts',
    'test/consignment-roll-forward.test.ts',
    'test/permit-punch-list-routes.test.ts',
    'test/permit-crew-dispatch-routes.test.ts',
    'test/permit-resource-scheduling.test.ts',
    'test/permit-cost-controls-routes.test.ts',
    'test/permit-exception-desk-routes.test.ts',
    'test/permit-private-closeout-routes.test.ts',
    'test/disposable/property-board-minutes-http.test.ts',
    'test/disposable/property-vendor-closeout-http.test.ts',
    'test/disposable/property-cases-http.test.ts',
    'test/disposable/property-arc-http.test.ts',
    'test/disposable/property-issue-cure-http.test.ts',
    'test/disposable/property-board-followthrough-http.test.ts',
    'test/disposable/property-policy-records-http.test.ts',
    'test/disposable/property-policy-batch-http.test.ts',
    'test/industry-food-pet-workflows.test.ts',
    'test/platform-tenant-hard-delete.test.ts',
  ], { env: applyEnv });
  const summary = parseNodeTestSummary(`${result.stdout}\n${result.stderr}`);
  code = requiredTestExitCode(result.status, summary);
  writeJson(join(BUILD_ROOT, 'integration-test-summary.json'), {
    schemaVersion: 1,
    required: true,
    processExitCode: result.status,
    summary,
    releaseEligible: code === 0,
  });
  if (!summary) process.stderr.write('Required integration test summary was not discoverable.\n');
  else if (summary.skipped || summary.todo || summary.cancelled) {
    process.stderr.write(`Required integration tests cannot be skipped, todo, or cancelled: ${JSON.stringify(summary)}\n`);
  }
}
process.exitCode = code;
