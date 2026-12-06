import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { APP_IDENTITIES, getAppIdentity } from '../src/lib/app-logos.js';

test('every canonical app has distinct offline spot art that is not its launcher icon', () => {
  const sig = new Set<string>();
  for (const [slug, app] of Object.entries(APP_IDENTITIES)) {
    assert.equal(app.artwork, '/app-art/' + slug + '.svg', slug);
    assert.notEqual(app.src, app.artwork);
    const svg = readFileSync(new URL('../public' + app.artwork, import.meta.url), 'utf8');
    assert.match(svg, /viewBox="0 0 400 168"/);
    assert.doesNotMatch(svg, /<(?:script|image|foreignObject|text)\b|(?:xlink:)?href\s*=|url\(https?:/i);
    const digest = createHash('sha256').update(svg).digest('hex');
    assert.equal(sig.has(digest), false, slug);
    sig.add(digest);
    assert.match(app.secondary, /^#[\da-f]{6}$/i);
    assert.notEqual(app.secondary, app.accent);
    assert.ok(app.displayFont.length > 8 && app.motif.length > 2, slug);
  }
  assert.equal(getAppIdentity('pool-hall')?.artwork, getAppIdentity('ninja-pool-hall')?.artwork);
});
