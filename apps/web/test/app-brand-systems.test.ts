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

test('34 app identities have distinct local heroes, thumbnails, and a usable mark', () => {
  const hashes = new Set<string>();
  const apps = Object.entries(APP_IDENTITIES);
  assert.equal(apps.length, 34);
  for (const [slug, app] of apps) {
    for (const [kind, asset, budget] of [
      ['hero', app.hero, 180 * 1024], ['thumbnail', app.thumbnail, 44 * 1024],
    ] as const) {
      assert.equal(asset, `/app-brand/${slug}-${kind}.webp`);
      const file = readFileSync(new URL('../public' + asset, import.meta.url));
      assert.equal(file.subarray(0, 4).toString(), 'RIFF');
      assert.equal(file.subarray(8, 12).toString(), 'WEBP');
      assert.ok(file.length <= budget, slug + ' ' + kind + ' byte budget');
      const sha = createHash('sha256').update(file).digest('hex');
      assert.ok(!hashes.has(sha), slug + ' has repeated art');
      hashes.add(sha);
    }
    assert.match(app.src, /^\/(?:app-brand|app-logos|brand)\/[\w-]+\.(?:png|svg)$/);
    const mark = readFileSync(new URL('../public' + app.src, import.meta.url));
    assert.ok(mark.length > 0);
    if (app.src.endsWith('.svg')) assert.doesNotMatch(mark.toString(), /<(?:script|image|foreignObject)\b|(?:xlink:)?href\s*=|url\(https?:/i);
  }
  assert.equal(getAppIdentity('tradeflowkit')?.src, '/app-logos/tradeflowkit.png');
  assert.equal(getAppIdentity('techdeck')?.src, '/app-logos/techdeck.png');
});

test('all 34 launch identities use distinct self-contained precision compact marks and keep source logos', () => {
  const hashes=new Set<string>();
  for(const [slug,app] of Object.entries(APP_IDENTITIES)){
    assert.equal(app.compact, '/app-brand/'+slug+'-mark.svg');
    const svg=readFileSync(new URL('../public'+app.compact,import.meta.url),'utf8');
    assert.match(svg,/viewBox="0 0 96 96"/);
    assert.match(svg,/id="chassis"/);
    assert.doesNotMatch(svg,/<(?:script|image|foreignObject|text)\b|(?:xlink:)?href\s*=|url\(https?:/i);
    const hash=createHash('sha256').update(svg).digest('hex');
    assert.equal(hashes.has(hash),false,slug);
    hashes.add(hash);
    assert.ok(readFileSync(new URL('../public'+app.src,import.meta.url)).length>100);
  }
  assert.equal(hashes.size,34);
});
