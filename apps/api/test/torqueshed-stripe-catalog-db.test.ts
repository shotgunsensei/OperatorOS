import test from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import { users } from '../src/schema.js';
import { signToken } from '../src/lib/auth.js';
import { cleanupUser, createTestUser, ensureSchemaReady } from './_setup.js';
import { db } from '../src/db.js';
import { ensureTorqueShedStripeCatalogTables } from '../src/lib/torqueshed-stripe-catalog-db-init.js';
import {
  TORQUESHED_CREDIT_CATALOG,
  TORQUESHED_CREDIT_CATALOG_VERSION,
  getValidatedTorqueShedPrice,
  persistTorqueShedCatalogMapping,
  torqueShedCatalogReadiness,
  type TorqueShedCatalogMapping,
} from '../src/lib/torqueshed-credit-catalog.js';

test('validated environment-specific mappings resolve and stale mapping disables readiness', async () => {
  assert.equal(process.env.APP_ENV, 'test');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE, '1');
  await ensureTorqueShedStripeCatalogTables();
  await db.execute(sql`DELETE FROM torqueshed_stripe_credit_catalog WHERE stripe_account_id='acct_catalog_db_test'`);
  for (const item of TORQUESHED_CREDIT_CATALOG) {
    await persistTorqueShedCatalogMapping({
      environment: 'test', packageKey: item.key, catalogVersion: TORQUESHED_CREDIT_CATALOG_VERSION,
      lookupKey: item.lookupKey, units: item.units, amountMinor: item.amountMinor, currency: item.currency,
      stripeAccountId: 'acct_catalog_db_test',
      stripeProductId: `catalog_product_${item.key}`, stripePriceId: `catalog_price_${item.key}`,
      active: true, validationStatus: 'validated', driftCode: null, validatedAt: new Date(),
    });
  }
  assert.equal((await torqueShedCatalogReadiness('test')).state, 'validated');
  const roadside = await getValidatedTorqueShedPrice({ environment: 'test', packageKey: 'roadside-25000' });
  assert.equal(roadside.stripePriceId, 'catalog_price_roadside-25000');
  await db.execute(sql`
    UPDATE torqueshed_stripe_credit_catalog SET active=FALSE,validation_status='stale',drift_code='PRICE_INACTIVE'
    WHERE stripe_account_id='acct_catalog_db_test' AND package_key='roadside-25000'
  `);
  assert.equal((await torqueShedCatalogReadiness('test')).state, 'stale');
  await assert.rejects(
    getValidatedTorqueShedPrice({ environment: 'test', packageKey: 'roadside-25000' }),
    (error: any) => error.code === 'TORQUE_CATALOG_UNAVAILABLE',
  );
  await db.execute(sql`DELETE FROM torqueshed_stripe_credit_catalog WHERE stripe_account_id='acct_catalog_db_test'`);
});

test('signed Platform Credit Catalog agrees with the exact canonical checkout mapping, not historical or drifted rows', async () => {
  assert.equal(process.env.APP_ENV, 'test');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE, '1');
  await ensureSchemaReady();
  const admin = await createTestUser();
  const member = await createTestUser();
  await db.update(users).set({ platformRole: 'super_admin' }).where(eq(users.id, admin.id));
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerPlatformRoutes } = await import('../src/routes/platform-routes.js');
  const app = Fastify();
  await app.register(cookie, { secret: 'test-only-credit-catalog' });
  await registerPlatformRoutes(app);
  await app.ready();
  const original = process.env.STRIPE_MODE;
  const diagnosticEnv = ['APP_ENV','OPERATOROS_DETERMINISTIC_PROVIDER_MODE','TORQUESHED_CREDIT_PURCHASES_ENABLED',
    'TORQUESHED_CREDIT_PURCHASES_MODE','TORQUESHED_CREDIT_PURCHASES_EXPECTED_RELEASE_COMMIT','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_ENDPOINT_URL'] as const;
  const oldDiagnostic = Object.fromEntries(diagnosticEnv.map(key => [key, process.env[key]]));
  const account = 'acct_catalog_admin_fixture';
  const route = '/v1/platform/torqueshed/credit-catalog';
  const bearer = (user: typeof admin) => ({ authorization: `Bearer ${signToken({
    userId: user.id, email: user.email, role: user.role, sessionType: 'platform',
  })}` });
  const get = async () => {
    const reply = await app.inject({ method: 'GET', url: route, headers: bearer(admin) });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(reply.headers['cache-control'], 'private, no-store');
    return reply.json();
  };
  const mapping = (item: (typeof TORQUESHED_CREDIT_CATALOG)[number], version: string = TORQUESHED_CREDIT_CATALOG_VERSION): TorqueShedCatalogMapping => ({
    environment: 'test', packageKey: item.key, catalogVersion: version,
    lookupKey: version === TORQUESHED_CREDIT_CATALOG_VERSION ? item.lookupKey : `historical_${item.lookupKey}`,
    units: item.units, amountMinor: item.amountMinor, currency: item.currency,
    stripeAccountId: account, stripeProductId: `fixture_product_${version}_${item.key}`,
    stripePriceId: `fixture_price_${version}_${item.key}`, active: true,
    validationStatus: 'validated', driftCode: null, validatedAt: new Date(),
  });
  try {
    process.env.STRIPE_MODE = 'test';
    await db.execute(sql`DELETE FROM torqueshed_stripe_credit_catalog WHERE stripe_account_id=${account}`);
    assert.equal((await app.inject({ method: 'GET', url: route })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: route, headers: bearer(member) })).statusCode, 403);
    for (const item of TORQUESHED_CREDIT_CATALOG) await persistTorqueShedCatalogMapping(mapping(item, 'historical-credit-v0'));
    const historical = await get();
    assert.equal(historical.ready, false, 'historical validated rows are not the current catalog');
    assert.equal((await torqueShedCatalogReadiness('test')).state, 'stale');
    for (const item of historical.packages) {
      assert.equal(item.active, false);
      assert.equal(item.validationStatus, 'stale');
      assert.equal(item.driftCode, 'CATALOG_VERSION_MISMATCH');
      assert.equal(item.priceId, null, 'do not present historical prices as current');
    }
    await assert.rejects(getValidatedTorqueShedPrice({ environment: 'test', packageKey: 'roadside-25000' }), (error: any) => error.code === 'TORQUE_CATALOG_UNAVAILABLE');

    for (const item of TORQUESHED_CREDIT_CATALOG) await persistTorqueShedCatalogMapping(mapping(item));
    const current = await get();
    assert.equal(current.ready, true);
    assert.equal((await torqueShedCatalogReadiness('test')).state, 'validated');
    // Use real readiness checks with the kill switch closed and no provider credentials.
    // This signed read must diagnose ALL independent blockers without changing any mapping.
    process.env.APP_ENV = 'production';
    process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE = '0';
    process.env.TORQUESHED_CREDIT_PURCHASES_ENABLED = '0';
    process.env.TORQUESHED_CREDIT_PURCHASES_MODE = 'test';
    process.env.TORQUESHED_CREDIT_PURCHASES_EXPECTED_RELEASE_COMMIT = '0'.repeat(40);
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_ENDPOINT_URL;
    const readiness = await get();
    assert.equal(readiness.ready, true, 'current catalog is still validated');
    assert.equal(readiness.purchaseReadiness.ready, false);
    assert.equal(readiness.purchaseReadiness.code, 'TORQUE_CREDIT_PURCHASES_DISABLED');
    assert.equal(readiness.purchaseReadiness.checks.length, 8);
    const failed = readiness.purchaseReadiness.checks.filter((check: {ready:boolean})=>!check.ready);
    for (const code of ['TORQUE_CREDIT_PURCHASES_DISABLED','TORQUE_PAYMENT_PROVIDER_DISABLED','TORQUE_WEBHOOK_NOT_READY','TORQUE_RELEASE_IDENTITY_MISMATCH']) {
      const check=failed.find((row:{code:string})=>row.code===code);
      assert.ok(check?.administratorAction, code);
    }
    assert.match(failed.find((row:{key:string})=>row.key==='release').administratorAction, /TORQUESHED_CREDIT_PURCHASES_EXPECTED_RELEASE_COMMIT/);
    assert.equal(readiness.purchaseReadiness.checks.find((row:{key:string})=>row.key==='catalog').ready, true);
    assert.deepEqual(readiness.packages,current.packages);
    assert.equal((await app.inject({ method:'GET',url:route,headers:bearer(member) })).statusCode,403);
    // Restore the test-only provider environment before the existing drift tests.
    for (const key of diagnosticEnv) {const value=oldDiagnostic[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}

    for (const item of TORQUESHED_CREDIT_CATALOG) {
      const shown = current.packages.find((row: any) => row.packageKey === item.key);
      const checkout = await getValidatedTorqueShedPrice({ environment: 'test', packageKey: item.key });
      assert.equal(shown.priceId, checkout.stripePriceId, 'historical row cannot shadow canonical price');
      assert.equal(shown.validationStatus, 'validated');
    }
    const roadside = mapping(TORQUESHED_CREDIT_CATALOG[0]);
    for (const defect of [
      { lookupKey: 'incorrect_lookup' }, { units: roadside.units + 1 },
      { amountMinor: roadside.amountMinor + 1 }, { currency: 'EUR' },
    ]) {
      await persistTorqueShedCatalogMapping({ ...roadside, ...defect });
      const drift = await get();
      assert.equal(drift.ready, false, JSON.stringify(defect));
      assert.equal((await torqueShedCatalogReadiness('test')).state, 'stale');
      const shown = drift.packages.find((item: any) => item.packageKey === roadside.packageKey);
      assert.equal(shown.validationStatus, 'drift');
      assert.equal(shown.active, false);
      assert.equal(shown.driftCode, 'CATALOG_SNAPSHOT_MISMATCH');
      await assert.rejects(getValidatedTorqueShedPrice({ environment: 'test', packageKey: roadside.packageKey }), (error: any) => error.code === 'TORQUE_CATALOG_UNAVAILABLE');
      await persistTorqueShedCatalogMapping(roadside);
    }
    assert.equal((await get()).ready, true);
  } finally {
    for (const key of diagnosticEnv) {const value=oldDiagnostic[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}
    if (original === undefined) delete process.env.STRIPE_MODE;
    else process.env.STRIPE_MODE = original;
    await db.execute(sql`DELETE FROM torqueshed_stripe_credit_catalog WHERE stripe_account_id=${account}`);
    await app.close();
    await cleanupUser(member.id);
    await cleanupUser(admin.id);
  }
});
