import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { APP_IDENTITIES, getAppIdentity } from '../apps/web/src/lib/app-logos.ts';

const compact = ['brandforgeos', 'callcommand-ai', 'faultlinelab', 'ninja-launch-kit', 'snapproofos', 'studyforge-ai', 'torqueshed'];
const bytes = path => readFile(new URL(`../apps/web/public${path}`, import.meta.url));

test('weak legacy marks use dedicated wordmark-free editorial vector emblems', async () => {
  for (const key of compact) {
    const identity = getAppIdentity(key);
    assert.equal(identity.src, `/app-brand/${key}-mark.svg`, key);
    const svg = (await bytes(identity.src)).toString();
    assert.match(svg, /viewBox="0 0 96 96"/, key);
    assert.doesNotMatch(svg, /<text\b|<image\b|https?:\/\/(?!www\.w3\.org)/i, key);
  }
});

test('every registered identity ships distinct local compact, hero and thumbnail assets', async () => {
  const hashes = new Set();
  for (const [key, identity] of Object.entries(APP_IDENTITIES)) {
    for (const role of ['src', 'hero', 'thumbnail']) {
      assert.match(identity[role], /^\/(?:app-brand|app-logos|brand)\//, `${key} ${role}`);
      const asset = await bytes(identity[role]);
      assert.ok(asset.length > 100, `${key} ${role}`);
      const hash = createHash('sha256').update(asset).digest('hex');
      assert.ok(!hashes.has(hash), `${key} ${role} duplicates another identity asset`);
      hashes.add(hash);
    }
  }
});
