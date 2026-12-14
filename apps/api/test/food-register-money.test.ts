import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCash, quoteOrder, closeDrawer } from '../src/lib/industry/food-register-money.js';

test('required modifiers, quantities and integer cents are validated before a menu snapshot', () => {
  const taco = { name: 'Taco', unitCents: 400, quantity: 2, modifierGroups: [
    { minimum: 1, maximum: 1, options: [{ id: 'salsa', name: 'Salsa', cents: 100 }] },
  ], selectedModifierIds: ['salsa'] };
  const quote = quoteOrder([taco], { discountCents: 100, tipCents: 20, taxBasisPoints: 700 });
  assert.equal(quote.subtotalCents, 1000);
  assert.equal(quote.taxCents, 63);
  assert.equal(quote.totalCents, 983);
  assert.deepEqual(quote.lines[0]?.modifiers, [{ id: 'salsa', name: 'Salsa', cents: 100 }]);
  taco.modifierGroups[0]!.options[0]!.cents = 200;
  assert.equal(quote.lines[0]?.unitCents, 500);
  for (const selectedModifierIds of [[], ['salsa', 'salsa'], ['unknown']]) {
    assert.throws(() => quoteOrder([{ ...taco, selectedModifierIds }], { discountCents: 0, tipCents: 0, taxBasisPoints: 0 }), /modifier/i);
  }
});

test('partial cash keeps a balance and only applied cash counts toward drawer', () => {
  const first = applyCash(500, 200);
  assert.deepEqual(first, { receivedCents: 200, appliedCents: 200, changeCents: 0, remainingCents: 300 });
  const second = applyCash(first.remainingCents, 500);
  assert.deepEqual(second, { receivedCents: 500, appliedCents: 300, changeCents: 200, remainingCents: 0 });
  assert.throws(() => applyCash(0, 100), /remaining/i);
  assert.throws(() => applyCash(100, 1.25), /cents/i);
  assert.deepEqual(closeDrawer(5000, [first.appliedCents, second.appliedCents], [-300], 5175), {
    expectedCents: 5200, countedCents: 5175, varianceCents: -25,
  });
});

test('rejects empty tickets, excess discount, bounded limits and impossible drawer totals', () => {
  const one = { name: 'Taco', unitCents: 400, quantity: 1, modifierGroups: [], selectedModifierIds: [] };
  assert.throws(() => quoteOrder([], { discountCents: 0, tipCents: 0, taxBasisPoints: 0 }), /lines/i);
  assert.throws(() => quoteOrder([one], { discountCents: 401, tipCents: 0, taxBasisPoints: 0 }), /discount/i);
  assert.throws(() => quoteOrder([{ ...one, quantity: 0 }], { discountCents: 0, tipCents: 0, taxBasisPoints: 0 }), /quantity/i);
  assert.throws(() => closeDrawer(0, [], [-1], 0), /drawer/i);
});
