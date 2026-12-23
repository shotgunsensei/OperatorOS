import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const source=readFileSync(new URL('../src/components/module-shells/SnapProofShell.tsx',import.meta.url),'utf8');
test('SnapProof shell sizing rules are applied even while authentication or organization is loading',()=>{
 const style=source.indexOf('<style>{routeCss}</style>');
 const shell=source.indexOf('<ModuleApplicationShell');
 assert.ok(style>0&&style<shell,'layout styles must not wait for ready-only children');
 assert.equal(source.match(/<style>\{routeCss\}<\/style>/g)?.length,1);
 assert.match(source,/state=\{authLoading \|\| tenantLoading \? 'loading'/);
});
