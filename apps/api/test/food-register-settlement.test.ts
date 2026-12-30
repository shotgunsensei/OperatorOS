import assert from 'node:assert/strict';
import test from 'node:test';
import {
  postRegisterCash,
  type CashCommand, type SettlementScope, type SettlementTransaction,
  type LockedCashOrder, type CashPosting, type RegisterCashResult,
} from '../src/lib/industry/food-register-settlement.js';

const merchant: SettlementScope = { tenantId: 'one', drawerId: 'drawer-a', actorId: 'clerk-a' };
const request: CashCommand = { orderId: 'ticket', operationId: 'retry-a', expectedVersion: 1, receivedCents: 700 };

// Serial test double for the contract. It deliberately has no claim to prove
// row locks, simultaneous PostgreSQL connections, or transactional rollback.
function fixture() {
  const events: string[] = [];
  const row: LockedCashOrder = { version: 1, remainingCents: 500, drawerOpen: true };
  const saved = new Map<string, CashPosting>();
  const commitResults: RegisterCashResult[] = [];
  const tx: SettlementTransaction = {
    async lockAuthorizedOrder(scope, id) {
      events.push('authorize');
      if (scope.tenantId !== merchant.tenantId || scope.drawerId !== merchant.drawerId ||
        scope.actorId !== merchant.actorId || id !== request.orderId) return null;
      return { ...row };
    },
    async findPosting(_scope, _orderId, key) {
      events.push('replay-lookup');
      return saved.get(key) ?? null;
    },
    async commitPosting(_scope, input, result) {
      events.push('write');
      saved.set(input.operationId, { expectedVersion: input.expectedVersion, result });
      row.version = result.version;
      row.remainingCents = result.remainingCents;
      commitResults.push(result);
    },
  };
  return { tx, row, events, commitResults };
}

test('authorized exact retry survives settled, incremented version and closed drawer', async () => {
  const f = fixture();
  const initial = await postRegisterCash(f.tx, merchant, request);
  assert.deepEqual(initial, {
    receivedCents: 700, appliedCents: 500, changeCents: 200, remainingCents: 0,
    version: 2, receiptId: initial.receiptId,
  });
  assert.match(initial.receiptId ?? '', /^[0-9a-f-]{36}$/);
  f.row.drawerOpen = false;
  assert.deepEqual(await postRegisterCash(f.tx, merchant, request), initial);
  assert.equal(f.commitResults.length, 1);
  await assert.rejects(postRegisterCash(f.tx, merchant, { ...request, receivedCents: 800 }), { code: 'CASH_REPLAY_CONFLICT' });
  await assert.rejects(postRegisterCash(f.tx, merchant, { ...request, expectedVersion: 2 }), { code: 'CASH_REPLAY_CONFLICT' });
});

test('tenant, drawer and actor denial happens before replay lookup', async () => {
  const f = fixture();
  await postRegisterCash(f.tx, merchant, request);
  f.events.length = 0;
  for (const attempt of [{ tenantId: 'two' }, { drawerId: 'drawer-b' }, { actorId: 'unassigned' }]) {
    await assert.rejects(postRegisterCash(f.tx, { ...merchant, ...attempt }, request), { code: 'REGISTER_ORDER_NOT_FOUND' });
  }
  assert.deepEqual(f.events, ['authorize', 'authorize', 'authorize']);
  assert.equal(f.commitResults.length, 1);
});

test('partial payment issues no receipt; another key at the stale version cannot settle', async () => {
  const f = fixture();
  const partial = await postRegisterCash(f.tx, merchant, { ...request, receivedCents: 200 });
  assert.equal(partial.receiptId, null);
  assert.equal(partial.remainingCents, 300);
  await assert.rejects(postRegisterCash(f.tx, merchant, { ...request, operationId: 'new-key' }), { code: 'REGISTER_VERSION_CONFLICT' });
  f.row.drawerOpen = false;
  await assert.rejects(postRegisterCash(f.tx, merchant, { ...request, operationId: 'other-key', expectedVersion: 2 }), { code: 'REGISTER_DRAWER_CLOSED' });
  assert.equal(f.commitResults.length, 1);
  // An adjusted row without the exact signed native repricing basis remains
  // full-only; preserve the old negative while the real native fixture proves split.
  const legacy=fixture();legacy.row.discounted=true;legacy.row.version=2;
  await assert.rejects(postRegisterCash(legacy.tx,merchant,{...request,expectedVersion:2,receivedCents:200}),{code:'REGISTER_DISCOUNT_REQUIRES_FULL_TENDER'});
  assert.equal(legacy.commitResults.length,0);assert.equal(legacy.row.remainingCents,500);
  const full=await postRegisterCash(legacy.tx,merchant,{...request,expectedVersion:2,receivedCents:700});
  assert.equal(full.remainingCents,0);assert.equal(full.changeCents,200);
});
