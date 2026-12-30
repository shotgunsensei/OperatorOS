import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {eq,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {moduleWorkflowItems,activityFeed,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {ATTACHMENT_SCAN_JOB,setAttachmentScannerForTests,getAttachmentContent,listAttachments,softDeleteAttachment,postgresAttachmentStorage} from '../src/lib/shared-attachments.js';
import {createAttachmentDownloadGrant,requestAttachmentRescan,listSharedPlatformOperations} from '../src/lib/shared-platform-control-plane.js';
import {processSharedJob} from '../src/lib/shared-background-jobs.js';
import {petPrivateHouseholdMediaObjectType as objectType} from '../src/lib/private-proof-attachment.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet household: separate exact waiver agreement and scanned private file custody never imply clearance or generic media access',async()=>{
 await ensureSchemaReady();
 const vars=['APP_ENV','OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED','OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID','OPERATOROS_PET_OWNER_WAIVER_AGREEMENT_ENABLED','OPERATOROS_PET_PRIVATE_MEDIA_ENABLED','OPERATOROS_PET_PRIVATE_MEDIA_STORAGE_APPROVED','OPERATOROS_PET_PRIVATE_MEDIA_PILOT_TENANT_ID'] as const;
 const original=Object.fromEntries(vars.map(name=>[name,process.env[name]]));
 const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 let tenant='',mod:Awaited<ReturnType<typeof createTestModule>>|undefined;
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const manager=await create(),viewer=await create(),neighbor=await create();tenant=manager.currentTenantId;mod=await createTestModule('pet-service-manager');
  await db.insert(tenantModules).values({tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false});
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:viewer.id,role:'viewer'},{tenantId:tenant,userId:neighbor.id,role:'viewer'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:viewer.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:neighbor.id,moduleId:mod.id,accessLevel:'none'}]);
  process.env.APP_ENV='test';process.env.OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED='1';process.env.OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID=tenant;process.env.OPERATOROS_PET_OWNER_WAIVER_AGREEMENT_ENABLED='1';
  process.env.OPERATOROS_PET_PRIVATE_MEDIA_ENABLED='1';process.env.OPERATOROS_PET_PRIVATE_MEDIA_STORAGE_APPROVED='1';process.env.OPERATOROS_PET_PRIVATE_MEDIA_PILOT_TENANT_ID=tenant;
  const scanned:unknown[]=[];setAttachmentScannerForTests({name:'synthetic-pet-document-clean',configured:true,async scan(input){scanned.push(input);return 'clean';}});
  await app.register(cookie);await registerIndustryOperationsRoutes(app);await app.ready();
  const base='/v1/modules/pet-service-manager/industry-operations',waiver=base+'/owner-waiver',media=base+'/private-media';
  const call=(method:'GET'|'POST',url:string,user=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const q=(v:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(v).map(([k,value])=>[k,String(value)]));
  const house=await post('household','Synthetic household',{handoff:'PRIVATE household note'});
  const pet=await post('pet_profile','Synthetic pet',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const terms='Synthetic exact waiver terms for this pet.';
  const edition=await post('waiver_edition','Synthetic edition',{revision:1,terms});
  const intake=await post('household_intake','Pending synthetic intake',{householdId:house.id,waiverId:edition.id,petIds:JSON.stringify([pet.id]),service:'training',contactName:'Synthetic contact',contactPhone:'555-010-1234',privateNote:'PRIVATE intake'});
  const pair={householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,recipientId:viewer.id};
  const source={householdId:house.id,householdVersion:house.version,intakeId:intake.id,intakeVersion:intake.version,waiverId:edition.id,waiverVersion:edition.version,recipientId:viewer.id};
  const originals=[house.id,pet.id,edition.id,intake.id];
  const snapshot=async()=>(await db.execute(sql`SELECT id,status,version,data FROM module_workflow_items WHERE tenant_id=${tenant} AND id IN (${sql.join(originals.map(x=>sql`${x}`),sql`, `)}) ORDER BY id`)).rows;
  const before=await snapshot();
  const reviewed=check(await call('GET',waiver+'/admin'+q(source)));assert.equal(reviewed.state,'available');
  const release=check(await call('POST',waiver+'/admin',manager,{...source,action:'release',membershipId:reviewed.recipient.membershipId,accessId:reviewed.recipient.accessId,sourceDigest:reviewed.sourceDigest,priorGrantId:null,confirmed:true}));
  const pin={grantId:release.grantId,sourceDigest:reviewed.sourceDigest};
  assert.equal(check(await call('GET',waiver+'/agreement'+q(pin),viewer)).authorization,null);
  check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'agree',confirmed:true}),404);
  check(await call('POST',waiver+'/admin/agreement',viewer,{...pin,action:'authorize',confirmed:true}),403);
  check(await call('POST',waiver+'/admin/agreement',manager,{...pin,sourceDigest:'0'.repeat(64),action:'authorize',confirmed:true}),409);
  assert.equal(check(await call('POST',waiver+'/admin/agreement',manager,{...pin,action:'authorize',confirmed:true})).authorization.status,'active');
  check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'agree',confirmed:true}),404);
  check(await call('POST',waiver+'/agreement',neighbor,{...pin,choice:'agree',confirmed:true}),404);
  const ack=check(await call('POST',waiver+'/acknowledge',viewer,{...pin,confirmed:true}));assert.ok(ack.receipt.id);
  check(await call('POST',waiver+'/agreement',viewer,{...pin,sourceDigest:'0'.repeat(64),choice:'agree',confirmed:true}),409);
  const assent=check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'agree',confirmed:true}));assert.equal(assent.agreement.choice,'agree');assert.equal(assent.termsDigest,createHash('sha256').update(terms).digest('hex'));
  assert.deepEqual(check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'agree',confirmed:true})),assent);
  check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'decline',confirmed:true}),409);
  const withdrawn=check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'withdraw',confirmed:true}));assert.ok(withdrawn.agreement.withdrawnAt);assert.equal(withdrawn.agreement.id,assent.agreement.id);
  assert.deepEqual(check(await call('GET',waiver+'/admin/agreement'+q(pin))),withdrawn);assert.deepEqual(await snapshot(),before);

  // A separate current grant authorizes only one native private readiness
  // document and requires the exact household account's affirmative permission.
  assert.deepEqual(check(await call('GET',media,neighbor)).grants,[]);
  assert.equal(check(await call('GET',media+'/admin/availability')).enabled,true);
  const grant=check(await call('POST',media+'/admin/issue',manager,{...pair,purpose:'readiness_document',visitId:null,visitVersion:null,retentionDays:7,confirmed:true}));
  const grantId=grant.grantId,bytes=Buffer.from('%PDF- synthetic private Pet document fixture'),sha256=createHash('sha256').update(bytes).digest('hex');
  const upload={grantId,commandId:randomUUID(),mimeType:'application/pdf',contentBase64:bytes.toString('base64'),sha256,confirmed:true};
  assert.equal(check(await call('GET',media,viewer)).grants[0].consented,false);
  check(await call('POST',media+'/upload',viewer,upload),404);
  check(await call('POST',media+'/consent',neighbor,{grantId,confirmed:true}),404);
  assert.equal(check(await call('POST',media+'/consent',viewer,{grantId,confirmed:true})).consented,true);
  check(await call('POST',media+'/upload',neighbor,upload),404);
  const uploaded=check(await call('POST',media+'/upload',viewer,upload)).grant.file;assert.equal(uploaded.scanStatus,'pending');
  assert.equal(check(await call('POST',media+'/upload',viewer,upload)).grant.file.id,uploaded.id);
  check(await call('POST',media+'/upload',viewer,{...upload,commandId:randomUUID()}),409);
  const custody=await db.execute<{attachment_id:string}>(sql`SELECT data->>'attachmentId' AS attachment_id FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='pet-private-household-media' AND item_type='custody_v1' AND data->>'grantId'=${grantId}`);
  assert.equal(custody.rows.length,1);const attachmentId=custody.rows[0].attachment_id;
  const contentPath=(version:number)=>media+'/content'+q({grantId,fileId:uploaded.id,version,sha256});
  check(await call('GET',contentPath(uploaded.attachmentVersion),viewer),404);
  // Simulate an unavailable verdict without granting a generic rescan. Restore
  // this exact fixture's pending state to run its original scanner job.
  await db.execute(sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${tenant} AND id=${attachmentId}`);
  const attachment={tenantId:tenant,moduleId:mod.id,attachmentId};
  await assert.rejects(requestAttachmentRescan({...attachment,actorUserId:manager.id}));
  await db.execute(sql`UPDATE shared_attachments SET scan_status='pending' WHERE tenant_id=${tenant} AND id=${attachmentId}`);
  const job=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner='synthetic-pet-media-fixture' WHERE tenant_id=${tenant} AND module_id=${mod.id} AND handler_key=${ATTACHMENT_SCAN_JOB} AND payload_json->>'attachmentId'=${attachmentId} AND status='pending' RETURNING *`);
  assert.equal(job.rows.length,1);await processSharedJob(job.rows[0]);assert.deepEqual(scanned,[{content:bytes,detectedMimeType:'application/pdf',sha256}]);
  const clean=check(await call('GET',media+'/admin')).grants[0].file;assert.equal(clean.scanStatus,'clean');assert.ok(clean.attachmentVersion>uploaded.attachmentVersion);
  const oldVersion=await call('GET',contentPath(uploaded.attachmentVersion),viewer);assert.equal(oldVersion.statusCode,404);
  const read=await call('GET',contentPath(clean.attachmentVersion),viewer);assert.equal(read.statusCode,200);assert.deepEqual(read.rawPayload,bytes);assert.equal(read.headers['cache-control'],'private, no-store');
  check(await call('GET',contentPath(clean.attachmentVersion),neighbor),404);
  assert.equal(await getAttachmentContent(attachment),null);
  assert.deepEqual(await listAttachments({...attachment,objectType,objectId:'pet-grant:'+grantId}),[]);
  assert.equal(await softDeleteAttachment({...attachment,deletedByUserId:manager.id,version:clean.attachmentVersion}),null);
  await assert.rejects(createAttachmentDownloadGrant({...attachment,actorUserId:manager.id}));
  const support=await listSharedPlatformOperations({tenantId:tenant});assert.ok(!JSON.stringify(support.attachments).includes(attachmentId));
  const decision=check(await call('POST',media+'/admin/review',manager,{grantId,fileId:clean.id,attachmentVersion:clean.attachmentVersion,sha256,outcome:'review_document',confirmed:true}));assert.equal(decision.grant.file.review,'review_document');
  assert.deepEqual(await snapshot(),before);assert.ok(!JSON.stringify(check(await call('GET',base)).records).includes(attachmentId));
  check(await call('POST',media+'/revoke',neighbor,{grantId,version:1,confirmed:true}),404);
  check(await call('POST',media+'/revoke',viewer,{grantId,version:1,confirmed:true}));
  check(await call('GET',contentPath(clean.attachmentVersion),viewer),404);assert.deepEqual(check(await call('GET',media,viewer)).grants,[]);
  assert.deepEqual(await postgresAttachmentStorage.get({tenantId:tenant,attachmentId}),bytes);
  assert.deepEqual(await snapshot(),before);
  // Membership epoch change cannot revive or repeat the earlier exact assent.
  await db.delete(tenantUsers).where(sql`${tenantUsers.tenantId}=${tenant} AND ${tenantUsers.userId}=${viewer.id}`);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:viewer.id,role:'viewer'});
  check(await call('POST',waiver+'/agreement',viewer,{...pin,choice:'agree',confirmed:true}),404);
  assert.deepEqual(await snapshot(),before);
 }finally{
  setAttachmentScannerForTests(null);
  for(const name of vars){const value=original[name];if(value===undefined)delete process.env[name];else process.env[name]=value;}
  await app.close();
  if(tenant){await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenant}`);await db.execute(sql`DELETE FROM shared_download_grants WHERE tenant_id=${tenant}`);await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenant}`);await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenant}`);await db.delete(activityFeed).where(eq(activityFeed.tenantId,tenant));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));}
  for(const u of [...people].reverse())await cleanupUser(u.id);if(mod)await cleanupModule(mod.id);
 }
});
