import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {sql} from 'drizzle-orm';
import {db,databasePool} from '../src/db.js';
import {DATABASE_RELEASE_CONTRACT} from '../src/lib/database-release-contract.js';
import {verifyOperatorOSDatabaseRelease} from '../src/lib/database-release.js';
import {consignmentPrivateIntakePhotoObjectType,permitWarrantyPrivateProofObjectType} from '../src/lib/private-proof-attachment.js';
import {createAttachment,ATTACHMENT_SCAN_JOB,setAttachmentScannerForTests,getAttachmentContent,listAttachments,softDeleteAttachment} from '../src/lib/shared-attachments.js';
import {createAttachmentDownloadGrant,consumeAttachmentDownloadGrant,listSharedPlatformOperations,requestAttachmentRescan} from '../src/lib/shared-platform-control-plane.js';
import {processSharedJob} from '../src/lib/shared-background-jobs.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser} from './_setup.js';
import {assertDisposableDatabaseEnvironment} from '../../../scripts/parity/lib/database.mjs';

test('v134 rollback reader protects future private Consignment photo class without disabling ordinary attachments',async()=>{
 assertDisposableDatabaseEnvironment({...process.env,DATABASE_URL:databasePool.options.connectionString});assert.equal(DATABASE_RELEASE_CONTRACT.releaseVersion,134);await verifyOperatorOSDatabaseRelease();
 const oldEnv=process.env.APP_ENV;process.env.APP_ENV='test';const owner=await createTestUser(),other=await createTestUser(),mod=await createTestModule('consignment'),tenantId=owner.currentTenantId,moduleId=mod.id;
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=','base64'),sha256=createHash('sha256').update(bytes).digest('hex');
 const scans:unknown[]=[];const setupScanner=()=>setAttachmentScannerForTests({name:'synthetic-rollback-fixture',configured:true,async scan(input){scans.push(input);return 'clean';}});setupScanner();
 const create=async(objectType:string,objectId=randomUUID())=>createAttachment({tenantId,moduleId,objectType,objectId,originalName:'synthetic-image.png',declaredMimeType:'image/png',content:bytes,createdByUserId:owner.id,retentionUntil:new Date(Date.now()+7*86400000),idempotencyKey:randomUUID()});
 const attachment=(a:Record<string,unknown>)=>({tenantId,moduleId,attachmentId:String(a.id)});
 const runScan=async(a:Record<string,unknown>)=>{const r=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner='v134-photo-fixture' WHERE tenant_id=${tenantId} AND module_id=${moduleId} AND handler_key=${ATTACHMENT_SCAN_JOB} AND payload_json->>'attachmentId'=${String(a.id)} AND status='pending' RETURNING *`);assert.equal(r.rows.length,1);await processSharedJob(r.rows[0]);return (await db.execute(sql`SELECT scan_status,version FROM shared_attachments WHERE tenant_id=${tenantId} AND id=${String(a.id)}`)).rows[0];};
 try{
  const privateId='stock:'+randomUUID()+':1',privatePhoto=await create(consignmentPrivateIntakePhotoObjectType,privateId),permit=await create(permitWarrantyPrivateProofObjectType),ordinaryId=randomUUID(),ordinary=await create('ordinary_fixture_attachment',ordinaryId);
  assert.equal(await getAttachmentContent(attachment(privatePhoto)),null);assert.equal((await runScan(privatePhoto)).scan_status,'clean');assert.equal((await runScan(permit)).scan_status,'clean');assert.equal((await runScan(ordinary)).scan_status,'clean');assert.deepEqual(scans,[{content:bytes,detectedMimeType:'image/png',sha256},{content:bytes,detectedMimeType:'image/png',sha256},{content:bytes,detectedMimeType:'image/png',sha256}]);
  assert.equal(await getAttachmentContent(attachment(privatePhoto)),null);assert.equal(await getAttachmentContent({...attachment(privatePhoto),tenantId:other.currentTenantId}),null);assert.equal(await getAttachmentContent(attachment(permit)),null);const read=await getAttachmentContent(attachment(ordinary));assert.deepEqual(read?.content,bytes);
  assert.deepEqual(await listAttachments({...attachment(privatePhoto),objectType:consignmentPrivateIntakePhotoObjectType,objectId:privateId,includeDeleted:true}),[]);assert.equal((await listAttachments({...attachment(ordinary),objectType:'ordinary_fixture_attachment',objectId:ordinaryId})).length,1);
  const inventory=await listSharedPlatformOperations({tenantId});assert.ok(!inventory.attachments.some(a=>a.id===privatePhoto.id));assert.ok(inventory.attachments.some(a=>a.id===ordinary.id));
  assert.equal(await softDeleteAttachment({...attachment(privatePhoto),version:2,deletedByUserId:owner.id}),null);
  await assert.rejects(createAttachmentDownloadGrant({...attachment(privatePhoto),actorUserId:owner.id}));await assert.rejects(createAttachmentDownloadGrant({...attachment(permit),actorUserId:owner.id}));
  const grant=await createAttachmentDownloadGrant({...attachment(ordinary),actorUserId:owner.id});assert.deepEqual((await consumeAttachmentDownloadGrant(grant.token))?.content,bytes);
  // A grant written by an unsafe historical build cannot bypass the reader fence.
  const badToken='future-private-fixture-'+randomUUID(),badHash=createHash('sha256').update(badToken).digest('hex');await db.execute(sql`INSERT INTO shared_download_grants(tenant_id,module_id,attachment_id,token_hash,created_by_user_id,expires_at,max_uses) VALUES(${tenantId},${moduleId},${String(privatePhoto.id)},${badHash},${owner.id},NOW()+INTERVAL '1 hour',1)`);assert.equal(await consumeAttachmentDownloadGrant(badToken),null);
  await db.execute(sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${tenantId} AND id IN (${String(privatePhoto.id)},${String(permit.id)},${String(ordinary.id)})`);
  await assert.rejects(requestAttachmentRescan({...attachment(privatePhoto),actorUserId:owner.id}));await assert.rejects(requestAttachmentRescan({...attachment(permit),actorUserId:owner.id}));assert.ok(await requestAttachmentRescan({...attachment(ordinary),actorUserId:owner.id}));
  const corrupt=await create(consignmentPrivateIntakePhotoObjectType);await db.execute(sql`UPDATE shared_attachment_blobs SET content=${Buffer.alloc(bytes.length,7)} WHERE tenant_id=${tenantId} AND attachment_id=${String(corrupt.id)}`);const bad=await runScan(corrupt);assert.equal(bad.scan_status,'pending');assert.equal(bad.version,1);assert.equal(scans.length,3);
  // Scanner result must be bound to the same metadata revision and digest after scan returns.
  const raced=await create(consignmentPrivateIntakePhotoObjectType);setAttachmentScannerForTests({name:'synthetic-racing-fixture',configured:true,async scan(){await db.execute(sql`UPDATE shared_attachments SET version=version+1 WHERE tenant_id=${tenantId} AND id=${String(raced.id)}`);return 'clean';}});const changed=await runScan(raced);assert.equal(changed.scan_status,'pending');assert.equal(changed.version,2);
 }finally{setAttachmentScannerForTests(null);if(oldEnv===undefined)delete process.env.APP_ENV;else process.env.APP_ENV=oldEnv;await db.execute(sql`DELETE FROM shared_download_grants WHERE tenant_id=${tenantId}`);await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenantId}`);await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenantId}`);await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenantId}`);await cleanupUser(other.id);await cleanupUser(owner.id);await cleanupModule(mod.id);try{await verifyOperatorOSDatabaseRelease();}finally{await databasePool.end();}}
});
