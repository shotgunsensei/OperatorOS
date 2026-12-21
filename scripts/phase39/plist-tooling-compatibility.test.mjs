import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const packageRoot = (name, from) => dirname(require.resolve(name + '/package.json', { paths: [from] }));
const nativeRoot = join(process.cwd(), 'apps', 'torqueshed-native');

test('patched plist resolves and round-trips ordinary Apple config via all three CommonJS consumers', () => {
  const capacitor = packageRoot('@capacitor/cli', process.cwd());
  const nativeRun = packageRoot('native-run', capacitor);
  const expo = packageRoot('expo', nativeRoot);
  const plugins = packageRoot('@expo/config-plugins', expo);
  const xcode = packageRoot('xcode', plugins);
  const simplePlist = packageRoot('simple-plist', xcode);
  const propertyList = { CFBundleName: 'OperatorOS Fixture', CFBundleVersion: '1', Flags: [true, false], Limits: [2] };
  for (const [parent, label] of [[capacitor, 'Capacitor CLI'], [nativeRun, 'native-run'], [simplePlist, 'simple-plist via Expo/xcode']]) {
    const entry = require.resolve('plist', { paths: [parent] });
    const manifest = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'));
    assert.equal(manifest.name, 'plist');
    const [major, minor, patch] = manifest.version.split('.').map(Number);
    assert.ok(major > 5 || (major === 5 && (minor > 0 || patch >= 1)), label + ' must resolve a patched version');
    const plist = require(entry);
    assert.equal(typeof plist.build, 'function', label);
    assert.equal(typeof plist.parse, 'function', label);
    assert.deepEqual(plist.parse(plist.build(propertyList)), propertyList, label);
  }
});
