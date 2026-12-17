import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  consignmentContract, prepareConsignmentPayoutLines, snapshotConsignmentPeriod,
} from '../src/lib/industry/consignment.js';

const stock = consignmentContract.stock_item;
const consignorA = '11111111-1111-4111-8111-111111111111';
const consignorB = '22222222-2222-4222-8222-222222222222';
const saleOn = '2026-11-20';
const month = '2026-11';

function intake(sku: string, cents: number, bps: number, consignorId = consignorA) {
  const item = {id: sku, status: 'available', data: stock.parse({
    consignorId, sku, askingPriceCents: cents, consignorShareBps: bps,
    saleCents: null, saleDate: null, settledDate: null, settlementReference: null,
  })};
  stock.validateState(item);
  return item;
}

function sale(item: ReturnType<typeof intake>, cents: number, bps = item.data.consignorShareBps) {
  const sold = {...item, status: 'sold', data: stock.parse({
    ...item.data, saleCents: cents, saleDate: saleOn, consignorShareBps: bps,
  })};
  stock.validateState(sold, item);
  return sold;
}

// Synthetic comparisons, not a live shop ledger, agreement, or payout.
test('pre-agreed flat item rates produce exact separate closes and worksheets', () => {
  const regular = sale(intake('REGULAR', 15000, 5000), 15000);
  const formal = sale(intake('FORMAL', 24000, 6000), 24000);
  const lower = sale(intake('SEPARATE', 10000, 5000, consignorB), 10000);

  const main = snapshotConsignmentPeriod(month, [regular, formal]);
  assert.equal(main.totals.closingCents, 21900);
  assert.deepEqual(prepareConsignmentPayoutLines([regular, formal], 21900), {
    total: 21900,
    payouts: [{id: 'FORMAL', consignorCents: 14400}, {id: 'REGULAR', consignorCents: 7500}],
  });

  const separate = snapshotConsignmentPeriod(month, [lower]);
  assert.equal(separate.totals.closingCents, 5000);
  // The worksheet supports external recording; there is no mailing-channel decision.
  assert.equal(prepareConsignmentPayoutLines([lower], 5000).total, 5000);
});

test('a markdown cannot rewrite intake terms or silently substitute a final-price policy', () => {
  const item = intake('FORMAL-CROSSING', 24000, 6000);
  const markdown = {...item, data: stock.parse({...item.data, askingPriceCents: 20000})};
  stock.validateState(markdown, item);
  assert.throws(() => sale(markdown, 20000, 5000), /split and its agreement are frozen/);

  // The existing flat contract still calculates $120; it does not infer this shop's
  // treatment at exactly $200. A proposed $100 worksheet cannot be substituted.
  const sold = sale(markdown, 20000);
  assert.equal(snapshotConsignmentPeriod(month, [sold]).totals.closingCents, 12000);
  assert.throws(() => prepareConsignmentPayoutLines([sold], 10000), /do not match/);

  // The monthly worksheet input is completed ledger sales, not asking prices.
  assert.equal(snapshotConsignmentPeriod(month, []).totals.closingCents, 0);
  assert.equal(markdown.data.saleCents, null);
});
