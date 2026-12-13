import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {buildConstructionCloseout,type ConstructionPacketRow} from '../src/lib/industry/construction-closeout-manifest.js';
import {PermitBundleFixtureError,verifyDisposablePermitBundle,type PermitBundleFixtureRead} from '../src/lib/industry/construction-closeout-bundle-fixture.js';
import {validatePermitReviewedPng} from './_permit-milestone-reviewed-png.js';

const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC','base64');

test('unmounted private bundle requires exact native attestation and every clean scoped version; no partial bytes',()=>{
  const saved=Object.fromEntries(['NODE_ENV','APP_ENV','PARITY_DATABASE_IS_DISPOSABLE'].map(key=>[key,process.env[key]]));
  try{
    process.env.NODE_ENV='test';process.env.APP_ENV='test';process.env.PARITY_DATABASE_IS_DISPOSABLE='1';
    const tenantId=randomUUID(),projectId=randomUUID(),scope={tenantId,projectId,attestedBy:randomUUID(),attestedAt:'2026-12-20T12:00:00.000Z'};
    const row=(id:string,kind:string,status:string,data:ConstructionPacketRow['data']):ConstructionPacketRow=>({
      id,tenantId,kind,title:'Synthetic private title',status,version:2,updatedAt:scope.attestedAt,data,
    });
    const m1=row(randomUUID(),'crew_milestone','complete',{projectId,proofRef:'SYN-CREW-1'});
    const m2=row(randomUUID(),'crew_milestone','complete',{projectId,proofRef:'SYN-CREW-2'});
    const sealed=buildConstructionCloseout(scope,[row(projectId,'project','active',{}),
      row(randomUUID(),'closeout','signed',{projectId,signedBy:'Synthetic private signoff'}),m1,m2]);
    const refs=sealed.packet.entries.filter(x=>x.fileContent==='no_original_file');
    assert.equal(refs.length,2);
    const files=refs.map(e=>({entryId:e.id,entrySha256:e.entrySha256,sourceId:e.source.id,sourceVersion:e.source.version,
      receiptId:randomUUID(),receiptVersion:3,fileSha256:sha(image)}));
    const trusted={format:'permit-file-bindings-v1',tenantId,projectId,packetSha256:sealed.sha256,files};
    const supplement=JSON.stringify(trusted);
    const sources=new Map(files.map((f):[string,PermitBundleFixtureRead['files'] extends ReadonlyMap<string,infer V> ? V : never]=>[f.receiptId,
      {...f,tenantId,projectId,checkedState:'current_reviewed',mime:'image/png',bytes:Buffer.from(image)}]));
    const input={target:{tenantId,projectId,packetSha256:sealed.sha256,supplementSha256:sha(supplement)},manifest:sealed.canonical,supplement,
      files:sources,validateReviewedPng:validatePermitReviewedPng};
    const success=verifyDisposablePermitBundle(input);
    assert.equal(success.files,2);assert.equal(success.sha256,sha(success.content));
    for(const file of JSON.parse(success.content).files)assert.deepEqual(Buffer.from(file.base64,'base64'),image);
    assert.doesNotMatch(success.content,/Synthetic private|SYN-CREW|https?:\/\/|filename/);
    assert.deepEqual(verifyDisposablePermitBundle({...input,files:new Map([...sources].reverse())}),success);
    const [id,good]=[...sources][0];
    const change=(value:Partial<typeof good>)=>new Map([...sources,[id,{...good,...value}]]);
    for(const partial of [
      {files:new Map([...sources].slice(1))},{files:change({projectId:randomUUID()})},{files:change({tenantId:randomUUID()})},
      {files:change({checkedState:'stale'})},{files:change({checkedState:'revoked'})},{files:change({checkedState:'unreviewed'})},
      {files:change({sourceVersion:good.sourceVersion+1})},{files:change({receiptVersion:good.receiptVersion+1})},
      {files:change({bytes:Buffer.from('not the signed PNG')})},{files:change({mime:'image/svg+xml'})},
      {manifest:sealed.canonical+' '},{supplement:supplement+' '},
    ])assert.throws(()=>verifyDisposablePermitBundle({...input,...partial}),PermitBundleFixtureError);
    const altered=JSON.stringify({...trusted,files:[{...files[0],entrySha256:'f'.repeat(64)},files[1]]});
    assert.throws(()=>verifyDisposablePermitBundle({...input,supplement:altered,target:{...input.target,supplementSha256:sha(altered)}}),PermitBundleFixtureError);
    process.env.APP_ENV='production';
    assert.throws(()=>verifyDisposablePermitBundle(input),PermitBundleFixtureError);
  }finally{
    for(const [k,value] of Object.entries(saved)){if(value===undefined)delete process.env[k];else process.env[k]=value;}
  }
});
