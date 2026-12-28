import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanReleaseSyntax } from './check-release-source-syntax.mjs';

test('parse preflight reports both API and browser duplicate bindings with exact deterministic locations', async t => {
  const root=mkdtempSync(join(tmpdir(),'operatoros-syntax-proof-'));
  const files=['browser.spec.tsx','api.test.ts','good.mts'];
  t.after(()=>{for(const file of files)unlinkSync(join(root,file));rmdirSync(root);});
  writeFileSync(join(root,files[0]),'export function browser(){\n const result=<div/>;\n const result=<p/>;\n}\n','utf8');
  writeFileSync(join(root,files[1]),'export function api(){\n const replay=1;\n const replay=2;\n}\n','utf8');
  writeFileSync(join(root,files[2]),'export const valid: number = 1;\n','utf8');
  const result=await scanReleaseSyntax(root,files);
  assert.equal(result.files,3);
  assert.deepEqual(result.failures.map(({file,line})=>[file,line]),[['api.test.ts',3],['browser.spec.tsx',3]]);
  assert.ok(result.failures.every(error=>/already been declared/.test(error.message)));
});
