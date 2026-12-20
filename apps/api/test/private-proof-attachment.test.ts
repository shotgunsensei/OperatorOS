import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {PgDialect} from 'drizzle-orm/pg-core';
import {readPrivateProofAttachment} from '../src/lib/private-proof-attachment.js';

const content=Buffer.from('%PDF- synthetic storage fixture');
const scope={tenantId:'tenant-1',moduleId:'module-1',objectType:'correction-proof',objectId:'proof-3',
  attachmentId:'file-7',version:2,sha256:createHash('sha256').update(content).digest('hex')};
const row={content,size_bytes:String(content.length),detected_mime_type:'application/pdf'};

test('private proof reads the clean bounded tenant/object/version snapshot in one statement',async()=>{
  const result=await readPrivateProofAttachment({execute:async query=>{
    const rendered=new PgDialect().sqlToQuery(query);
    assert.deepEqual(rendered.params,Object.values(scope));
    for(const constraint of ["file.scan_status='clean'","file.deleted_at IS NULL","file.blob_purged_at IS NULL",
      "file.retention_until > statement_timestamp()","blob.tenant_id=file.tenant_id","octet_length(blob.content)=file.size_bytes"])
      assert.ok(rendered.sql.includes(constraint),constraint);
    return {rows:[row]};
  }},scope);
  assert.deepEqual(result,{content,mimeType:'application/pdf'});
});

test('missing, malformed, altered or unsupported proof returns no content',async()=>{
  for(const rows of [[],[row,row],[{...row,size_bytes:content.length+1}],
    [{...row,detected_mime_type:'text/plain'}],[{...row,content:Buffer.alloc(content.length,33)}]])
    assert.equal(await readPrivateProofAttachment({execute:async()=>({rows})},scope),null);
  for(const invalid of [{...scope,objectId:''},{...scope,version:0},{...scope,sha256:'missing'}])
    assert.equal(await readPrivateProofAttachment({execute:async()=>{throw Error('unexpected query');}},invalid),null);
});
