import assert from 'node:assert/strict';
import test from 'node:test';
import { publicInquiry } from '../apps/web/src/lib/audience-lanes.ts';

test('closed checkout offers a fixed business inquiry with the selected known product', () => {
  for (const [key, product] of [['techdeck', 'TechDeck'], ['tradeflowkit', 'TradeFlowKit'], ['pulsedesk', 'PulseDesk']]) {
    const inquiry = publicInquiry(key);
    assert.equal(inquiry.product, product);
    assert.equal(inquiry.href, `mailto:john@shotgunninjas.com?subject=${encodeURIComponent(`OperatorOS ${product} inquiry`)}`);
  }
});

test('unrecognized or repeated product selectors cannot influence the address or subject', () => {
  for (const value of [undefined, ['techdeck', 'pulsedesk'], 'techdeck\r\nbcc:bad@example.com']) {
    assert.deepEqual(publicInquiry(value), { product: 'OperatorOS', href: 'mailto:john@shotgunninjas.com?subject=OperatorOS%20product%20inquiry' });
  }
});
