import assert from 'node:assert/strict';
import test from 'node:test';
import * as comparer from './compare-replit-publish-constraints.mjs';

const names=[
 ['pulsedesk_departments','pulsedesk_departments_name_check'],
 ['pulsedesk_requests','pulsedesk_requests_summary_check'],
 ['callcommand_tenant_runtime_settings','callcommand_runtime_lease_check'],
 ['callcommand_number_billing_entitlements','callcommand_number_billing_quantity_check'],
 ['techdeck_resolution_raw_exports','tdri_raw_exports_size_ck'],
];
const first=()=>({format:1,readOnly:true,serverMajor:17,schema:'public',constraints:names.map(([tableName,constraintName])=>({
 tableName,constraintName,tableExists:true,definition:'CHECK ((length(sample) > 0))',kind:'c',validated:true,local:true,noInherit:false,enforced:null,
}))});
test('identical metadata for the exact five checks is a comparison, not publish permission',()=>{
 const report=comparer.comparePublishChecks(first(),first());
 assert.equal(report.comparison,'exact-match');
 assert.equal(report.publishAuthorized,false);
 assert.equal(report.checks.length,5);
 assert.ok(report.checks.every(check=>check.status==='match'));
});
test('reports missing, changed and nonvalidated definitions without guessing semantic equivalence',()=>{
 const review=first();
 review.constraints[0].definition=null;review.constraints[0].kind=null;
 review.constraints[1].definition='CHECK ((length(sample) >= 0))';
 review.constraints[2].validated=false;
 const {checks,comparison}=comparer.comparePublishChecks(first(),review);
 assert.equal(comparison,'not-established');
 assert.deepEqual(checks.map(x=>x.status),['missing','different','unverified','match','match']);
});
test('cross-major, duplicate, unknown, missing and writable captures cannot establish a comparison',()=>{
 const a=first(), valid=first();
 assert.equal(comparer.comparePublishChecks(a,{...valid,serverMajor:18}).comparison,'cross-version-unverified');
 for (const b of [
    {...valid,readOnly:false},
    {...valid,constraints:[...valid.constraints.slice(0,4),valid.constraints[0]]},
    {...valid,constraints:valid.constraints.slice(0,4)},
    {...valid,constraints:[...valid.constraints.slice(0,4),{...valid.constraints[4],tableName:'unknown'}]},
  ]) assert.throws(()=>comparer.comparePublishChecks(a,b),/capture/);
});
