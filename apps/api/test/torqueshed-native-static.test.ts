import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
function files(path: string): string[] { return readdirSync(path).flatMap(name => { const full = join(path, name); return statSync(full).isDirectory() ? files(full) : [full]; }); }

test('native CI database is explicitly disposable and passes the real target guard', async () => {
  const workflow = read('.github/workflows/torqueshed-native.yml');
  const contracts = workflow.match(/  contracts:\r?\n([\s\S]*?)(?=\r?\n  android-device:)/u)?.[1];
  assert.ok(contracts, 'native contract job must exist');
  const start = contracts.match(/^\s+run: bash scripts\/ci\/loopback-postgres\.sh start ([0-9]+) ([a-z0-9_]+)\s*$/mu);
  assert.ok(start, 'native contract must create its own PostgreSQL process');
  const [, databasePort, databaseName] = start;
  const databaseUrl = contracts.match(/^\s+DATABASE_URL:\s*(\S+)\s*$/mu)?.[1];
  const disposable = contracts.match(/^\s+PARITY_DATABASE_IS_DISPOSABLE:\s*["']?(1)["']?\s*$/mu)?.[1];
  const { assertDisposableDatabaseEnvironment } = await import('../../../scripts/parity/lib/database.mjs');
  const target = assertDisposableDatabaseEnvironment({ DATABASE_URL: databaseUrl, PARITY_DATABASE_IS_DISPOSABLE: disposable });
  assert.equal(target.database, databaseName, 'test pool and service must target the same disposable database');
  assert.equal(new URL(databaseUrl!).port, databasePort, 'test pool must use the proven loopback port');
  assert.ok(contracts.includes(`bash scripts/ci/loopback-postgres.sh stop ${databasePort}`));
  const bootstrap = read('scripts/ci/loopback-postgres.sh');
  assert.match(bootstrap, /--auth=scram-sha-256/);
  assert.match(bootstrap, /-h 127\.0\.0\.1 -p \$port -c unix_socket_directories/);
  assert.match(bootstrap, /host\(inet_server_addr\(\)\)/);
  assert.match(bootstrap, /grep -Fx "\$database\|127\.0\.0\.1\|127\.0\.0\.1\|\$port"/);
});

test('Phase 29 active native product is Expo Router and never imports migration evidence', () => {
  const appRoot = resolve(root, 'apps/torqueshed-native'); const source = files(appRoot).filter(path => /\.(ts|tsx|json)$/.test(path)).map(path => readFileSync(path, 'utf8')).join('\n');
  assert.match(read('apps/torqueshed-native/package.json'), /expo-router\/entry/);
  assert.doesNotMatch(source, /apps\/modules\/torqueshed\/source|artifacts\/torqueshed-mobile/);
  for (const route of ['(tabs)/index.tsx','(tabs)/garage.tsx','(tabs)/builds.tsx','(tabs)/assist.tsx','(tabs)/market.tsx','build/[id].tsx','diagnostic/[id].tsx','live-bay/[id].tsx','profile.tsx','settings.tsx','notifications.tsx']) assert.ok(statSync(resolve(appRoot, 'src/app', route)).isFile(), route);
});

test('native security, offline, association, and release gates are explicit', () => {
  const auth = read('apps/torqueshed-native/src/lib/auth.tsx'); const queue = read('apps/torqueshed-native/src/lib/offline-queue.ts'); const sync = read('apps/torqueshed-native/src/lib/sync.tsx'); const server = read('apps/api/src/lib/torqueshed-native-auth.ts'); const rootLayout = read('apps/torqueshed-native/src/app/_layout.tsx');
  assert.match(auth, /SecureStore/); assert.match(auth, /WHEN_UNLOCKED_THIS_DEVICE_ONLY/); assert.match(auth, /codeChallenge/); assert.doesNotMatch(auth, /AsyncStorage\.setItem\([^\n]*(accessToken|refreshToken)/);
  assert.match(auth, /pending-revocations/); assert.match(auth, /public\/torqueshed\/native\/logout/); assert.match(auth, /NetInfo\.addEventListener/); assert.match(auth, /revocationFlushInFlight/); assert.match(auth, /serializeRevocationOperation/); assert.match(auth, /sessionTransitions\.serialize/); assert.match(auth, /sessionTransitions\.isCurrent\(snapshot\.generation\)/);
  assert.match(auth, /shouldClearSessionAfterRefreshFailure/); assert.match(auth, /revokeRotatedSession/); assert.match(auth, /ownsFailedRotation/);
  assert.match(queue, /client mutation|idempotency|Idempotency|QueuedMutation/i); assert.match(queue, /tenantId.*userId/); assert.match(queue, /ScopedQueueCoordinator/); assert.match(queue, /FileSystem\.documentDirectory/); assert.match(queue, /persistQueuedFile/); assert.match(queue, /removeTerminalFile/); assert.match(queue, /parseStoredQueue/); assert.match(sync, /status !== 408 && error\.status !== 429/);
  assert.match(sync, /syncingRef/); assert.match(sync, /queuedScopeKeyRef/); assert.match(sync, /NATIVE_SYNC_SCOPE_CHANGED/); assert.match(sync, /NATIVE_SYNC_REAUTH_REQUIRED/); assert.match(sync, /accessToken: executingAccessToken/); assert.doesNotMatch(sync, /\[online, scope\?\.tenantId, scope\?\.userId, syncing\]/);
  assert.match(read('apps/torqueshed-native/src/lib/api.ts'), /refreshInFlightByAccessToken/); assert.match(read('apps/torqueshed-native/src/lib/api.ts'), /validateRefreshResult/);
  assert.match(rootLayout, /if \(!auth\.session\)/); assert.match(rootLayout, /resume this route/);
  assert.match(server, /tsn_a_/); assert.match(server, /resolveTenantModuleAccess/); assert.match(server, /timingSafeEqual/); assert.match(server, /revokeTorqueShedNativeRefreshToken/);
  assert.ok(Number(read('apps/api/src/lib/database-release-contract.ts').match(/^\s*releaseVersion:\s*(\d+)\s*,\s*$/mu)?.[1] ?? 0) >= 49, 'cumulative database release must be v49 or later');
  assert.match(read('apps/web/src/app/.well-known/apple-app-site-association/route.ts'), /TORQUESHED_IOS_TEAM_ID/);
  assert.match(read('apps/web/src/app/.well-known/assetlinks.json/route.ts'), /TORQUESHED_ANDROID_SHA256_CERT_FINGERPRINT/);
  assert.doesNotMatch(read('apps/torqueshed-native/app.config.ts'), /YOUR_|PLACEHOLDER|REPLACE_ME|0000000000|AA:AA:AA/i);
});
