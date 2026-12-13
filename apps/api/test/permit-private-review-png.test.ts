import {test} from 'node:test';
import assert from 'node:assert/strict';
import {permitReviewedPngMaxBytes,validatePermitReviewedPng} from '../src/lib/industry/construction-private-review-png.js';
const valid=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC','base64');
test('strict reviewed PNG accepts exact bounded raster and refuses metadata, damaged data, trailing and unsupported types',()=>{
  assert.deepEqual(validatePermitReviewedPng(valid),{width:1,height:1,length:valid.length});
  assert.throws(()=>validatePermitReviewedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADnRFWHR0ZXN0AHN5bnRoZXRpY2Gk3AAAAAAMSURBVHicY2BkYgYAAA4AB9dv5HgAAAAASUVORK5CYII=','base64')),/metadata-free/);
  const damaged=Buffer.from(valid);damaged[damaged.length-16]^=0x80;
  assert.throws(()=>validatePermitReviewedPng(damaged),/metadata-free/);
  assert.throws(()=>validatePermitReviewedPng(valid.subarray(0,-1)),/metadata-free/);
  assert.throws(()=>validatePermitReviewedPng(Buffer.concat([valid,Buffer.from([0])])),/metadata-free/);
  assert.throws(()=>validatePermitReviewedPng(Buffer.alloc(permitReviewedPngMaxBytes+1)),/metadata-free/);
  assert.throws(()=>validatePermitReviewedPng(Buffer.from([0xff,0xd8,0xff])),/metadata-free/);
});