import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {reviewedPlatformCatalog,resolveReviewedCatalog} from '../src/lib/ninjamation-reviewed-catalog.js';
import {NINJAMATION_PHASE36_CATALOG_COMMIT} from '../src/lib/ninjamation-phase36.js';

test('sole actual owner-reviewed inventory manifest binds exact raw canonical source and rejects altered evidence',()=>{
 const catalog=resolveReviewedCatalog();assert.equal(catalog.length,1);const [entry]=catalog;
 const raw=reviewedPlatformCatalog[0] as {content:string;review:Record<string,unknown>;[key:string]:unknown};
 assert.equal(NINJAMATION_PHASE36_CATALOG_COMMIT,'9abc598855ef8e018ac1b1513f76fa29fb4f267c');
 assert.equal(createHash('sha256').update(raw.content).digest('hex'),'0469cc20a14f2390b8ab550905067517ad2c48d38c7dfbdb61e8d8e2846033c0');
 assert.equal(entry.evidence.blob,'678d3012ec862b5845e2a0e8599b5d6e4ae1f91e');assert.equal(entry.evidence.contentSha256,'74886f8880804b17113a4098efd62e9f475796b6f78f4f635fc2687d30c8cf5d');
 assert.equal(entry.evidence.path,'packs/reviewed/read-only/pack5_inventory_health.ps1');assert.equal(entry.evidence.review.reviewer,'John T. Williams Jr.');assert.equal(entry.evidence.review.reference,'SNAP-20261227-INV-01');assert.equal(entry.evidence.review.license,'Apache-2.0');assert.equal(entry.script.staticAnalysis.findingCount,0);
 for(const invalid of [{...raw,commit:'ca0e55fd086f6751a43964927166bfa69db012b6'},{...raw,branch:'review/pack5-read-only-inventory-20261227'},{...raw,content:raw.content+'\n'},{...raw,contentSha256:'0'.repeat(64)},{...raw,review:{...raw.review,decision:'pending'}},{...raw,review:{...raw.review,readOnlyIntent:false}},{...raw,review:{...raw.review,riskTier:'high'}},{...raw,review:{...raw.review,redistributionApproved:false}}])assert.equal(resolveReviewedCatalog([invalid]).length,0);
 assert.equal(resolveReviewedCatalog([raw,raw]).length,0);
});
