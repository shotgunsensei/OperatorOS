import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabaseEnvironment } from '../../../../scripts/parity/lib/database.mjs';
import { databasePool } from '../../src/db.js';
import { applyOperatorOSDatabaseRelease, verifyOperatorOSDatabaseRelease, DATABASE_RELEASE_CONTRACT, DATABASE_RELEASE_STEPS } from '../../src/lib/database-release.js';

test('current database release applies and verifies twice, preserving an empty tool ledger, on an exclusively disposable clean database', async () => {
  const disposable = assertDisposableDatabaseEnvironment({ ...process.env, DATABASE_URL: databasePool.options.connectionString });
  const { rows } = await databasePool.query<{ database: string; tables: number }>(`SELECT current_database() AS database,
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='public') AS tables`);
  assert.equal(rows[0]?.database, disposable.database);
  assert.equal(rows[0]?.tables, 0, 'Release proof must start clean and cannot share feature-test fixtures');
  assert.equal(DATABASE_RELEASE_CONTRACT.releaseVersion, DATABASE_RELEASE_STEPS.length);
  assert.equal(DATABASE_RELEASE_STEPS[67]?.id, 'tool_purchase_ledger');
  await applyOperatorOSDatabaseRelease(); await verifyOperatorOSDatabaseRelease();
  await applyOperatorOSDatabaseRelease(); await verifyOperatorOSDatabaseRelease();
  const data = await databasePool.query(`SELECT (SELECT count(*)::int FROM tool_purchases) orders,
    (SELECT count(*)::int FROM tool_purchase_events) events,(SELECT count(*)::int FROM tool_fulfillment_outbox) deliveries`);
  assert.deepEqual(data.rows[0], { orders: 0, events: 0, deliveries: 0 });
});
