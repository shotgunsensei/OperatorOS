import assert from 'node:assert/strict';
import test from 'node:test';
import {selectVendorWorkQueue} from '../src/components/industry/property-vendor-work-queue.ts';
const rows=[
  {id:'first',state:'dispatched',revokedAt:null},
  {id:'ready',state:'proof_submitted',revokedAt:null},
  {id:'accepted',state:'accepted',revokedAt:null},
  {id:'revoked',state:'proof_submitted',revokedAt:'2026-12-19T10:00:00Z'},
];
test('the manager proof queue excludes withdrawn work and keeps server order',()=>{
  assert.deepEqual(selectVendorWorkQueue(rows,'proof_submitted',new Set()).map(row=>row.id),['ready']);
  assert.deepEqual(selectVendorWorkQueue(rows,'revoked',new Set()).map(row=>row.id),['revoked']);
  assert.deepEqual(selectVendorWorkQueue(rows,'all',new Set()),rows);
});
test('a pending revocation readback stays visible under another filter, without duplicate cards',()=>{
  const pending=new Set(['first','ready','missing']);
  assert.deepEqual(selectVendorWorkQueue(rows,'proof_submitted',pending).map(row=>row.id),['first','ready']);
  assert.deepEqual(selectVendorWorkQueue(rows,'accepted',pending).map(row=>row.id),['first','ready','accepted']);
});
