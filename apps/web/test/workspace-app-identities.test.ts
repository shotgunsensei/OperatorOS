import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OPERATOROS_MODULE_REGISTRY } from '../../../packages/modules/registry.js';
import { lunchBreakGames } from '../../../packages/modules/lunch-break.js';
import { getAppIdentity, WORKSPACE_START_APPS } from '../src/lib/app-logos.js';

const industry = [
  'church-ops', 'consignment', 'permit-warranty', 'food-truck-ops',
  'hoa-property-management', 'pet-service-manager',
] as const;
const publicRoot = new URL('../public/', import.meta.url);

function luminance(hex: string) {
  const linear = (part: string) => {
    const s = parseInt(part, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(hex.slice(1, 3)) + 0.7152 * linear(hex.slice(3, 5))
    + 0.0722 * linear(hex.slice(5, 7));
}

test('every known workspace entry has its own readable, local artwork', () => {
  const keys = [
    ...OPERATOROS_MODULE_REGISTRY.filter(entry => entry.status !== 'hidden').map(entry => entry.slug),
    ...industry,
    ...WORKSPACE_START_APPS.map(([id]) => id),
    ...lunchBreakGames().map(game => game.id).filter(id => id !== 'pool-hall'),
    'lunch-break', 'officeexit', 'vendortrust',
  ];
  const distinctAssets = new Set<string>();
  const distinctArtwork = new Set<string>();
  for (const key of keys) {
    const identity = getAppIdentity(key);
    assert.ok(identity, key);
    assert.match(identity.src, /^\/(?:brand|app-logos)\/[a-z0-9-]+\.(?:svg|png)$/);
    const asset = readFileSync(new URL(identity.src.slice(1), publicRoot));
    assert.ok(asset.length > 128, key);
    const hash = createHash('sha256').update(asset).digest('hex');
    assert.ok(!distinctAssets.has(identity.src), 'duplicate asset: ' + key);
    assert.ok(!distinctArtwork.has(hash), 'duplicate bytes: ' + key);
    distinctAssets.add(identity.src);
    distinctArtwork.add(hash);
    assert.ok((luminance(identity.accent) + 0.05) / (luminance(identity.canvas) + 0.05) >= 4.5, key);
  }
});

test('existing logo assets and playable Pool Hall identity are preserved', () => {
  for (const key of ['tradeflowkit', 'techdeck', 'torqueshed', 'ninjamation', 'snapproofos', 'pulsedesk', 'faultlinelab']) {
    assert.equal(getAppIdentity(key)?.src, '/app-logos/' + key + '.png');
  }
  assert.equal(getAppIdentity('pool-hall'), getAppIdentity('ninja-pool-hall'));
  assert.equal(getAppIdentity('future-unnamed-app'), undefined);
  assert.equal(getAppIdentity('constructor'), undefined);
});
