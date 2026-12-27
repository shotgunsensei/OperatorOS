import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {eq,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {ATTACHMENT_SCAN_JOB,setAttachmentScannerForTests} from '../src/lib/shared-attachments.js';
import {processSharedJob} from '../src/lib/shared-background-jobs.js';
import {registerConstructionCloseoutRoutes} from '../src/routes/construction-closeout-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
// Independently parse stored ZIP local records and check central directory.
function unzip(buffer:Buffer){const out=new Map<string,Buffer>();let offset=0;
 while(buffer.readUInt32LE(offset)===0x04034b50){assert.equal(buffer.readUInt16LE(offset+8),0);const size=buffer.readUInt32LE(offset+18),nameLength=buffer.readUInt16LE(offset+26),extra=buffer.readUInt16LE(offset+28),start=offset+30+nameLength+extra;
  const name=buffer.toString('utf8',offset+30,offset+30+nameLength);assert.equal(out.has(name),false);out.set(name,buffer.subarray(start,start+size));offset=start+size;}
 assert.equal(buffer.readUInt32LE(offset),0x02014b50);assert.equal(buffer.readUInt32LE(buffer.length-22),0x06054b50);assert.equal(buffer.readUInt16LE(buffer.length-12),out.size);return out;}

test('signed manager downloads complete exact current closeout ZIP with private clean correction bytes or no archive',async()=>{
 await ensureSchemaReady();const app=fastify(),standard=fastify();type Actor=Awaited<ReturnType<typeof createTestUser>>;const actors:Actor[]=[];
 const actor=async()=>{const u=await createTestUser();actors.push(u);return u;};let tenant:string|undefined,mod:string|undefined;
 const manager=(raw:unknown)=>{const r=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};return r.tenantModuleAccessLevel==='manager'||(r.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(r.tenantContext?.role??''));};
 try{
  const owner=await actor(),worker=await actor(),reviewer=await actor(),foreign=await actor();tenant=owner.currentTenantId;mod=(await createTestModule('permit-warranty')).id;
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values([worker,reviewer].map(u=>({tenantId:tenant!,userId:u.id,role:'member' as const})));
  await db.insert(tenantUserModuleAccess).values([worker,reviewer].map(u=>({tenantId:tenant!,userId:u.id,moduleId:mod!,accessLevel:u===reviewer?'manager' as const:'user' as const})));
  await app.register(cookie);registerConstructionCloseoutRoutes(app,manager,{privateFilePilotTenantId:tenant});
  registerConstructionCloseoutRoutes(standard,manager);
  const route='/v1/modules/permit-warranty/projects/:projectId/closeout-packets/:packetId/zip';
  assert.equal(standard.hasRoute({method:'GET',url:route}),false);assert.equal(app.hasRoute({method:'GET',url:route}),true,'narrow pilot ZIP route must exist');
  await app.ready();
  const seed=async(kind:string,data:Record<string,string>,status='active',who=owner,createdAt=new Date())=>{const [row]=await db.insert(items).values({tenantId:tenant!,moduleSlug:'permit-warranty',itemType:kind,title:'Synthetic '+kind,data,status,createdByUserId:who.id,createdAt}).returning();return row;};
  const job=await seed('industry_v1:project',{}),otherJob=await seed('industry_v1:project',{}),permit=await seed('industry_v1:permit',{projectId:job.id,number:'TEST-PERMIT'},'issued'),inspection=await seed('industry_v1:inspection',{permitId:permit.id},'passed');
  const failure=await seed('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'corrections_required',occurred:'2026-12-21'},'completed',owner,new Date('2026-12-21T09:30:00Z'));
  const evidence=await seed('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',reference:'Synthetic owned file',observed:'2026-12-21'},'active',worker,new Date('2026-12-21T10:30:00Z'));
  const pass=await seed('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'passed',occurred:'2026-12-22',reference:'Synthetic authority reference'},'completed',owner,new Date('2026-12-22T09:30:00Z'));
  await seed('industry_v1:closeout',{projectId:job.id,signedBy:'Synthetic recorded signer',note:'Internal recorded note'},'signed');
  const base='/v1/modules/permit-warranty/projects/'+job.id,board=base+'/inspection-corrections',packetBase=base+'/closeout-packets';
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',url:string,payload?:object)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':u===foreign?foreign.currentTenantId:tenant!}});
  const expectStatus=(r:{statusCode:number;body:string;json():any},s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
  const correction=expectStatus(await call(owner,'POST',board,{action:'assign',failureId:failure.id,assigneeId:worker.id,instructions:'Repair synthetic item'}),201).record;
  const correctionPath=board+'/'+correction.id;
  const bytes=Buffer.from('%PDF-1.7\n% Synthetic closeout proof\n%%EOF\n');
  const upload=expectStatus(await call(worker,'POST',correctionPath+'/private-files',{mimeType:'application/pdf',contentBase64:bytes.toString('base64'),sha256:sha(bytes),requestId:randomUUID(),expectedVersion:correction.version}),201).file;
  const claimed=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${'fixture-'+randomUUID()} WHERE tenant_id=${tenant} AND module_id=${mod} AND handler_key=${ATTACHMENT_SCAN_JOB} AND payload_json->>'attachmentId'=${upload.id} AND status='pending' RETURNING *`);assert.equal(claimed.rows.length,1);
  setAttachmentScannerForTests({name:'synthetic-exact-fixture',configured:true,async scan(input){assert.deepEqual(input.content,bytes);return 'clean';}});
  try{await processSharedJob(claimed.rows[0]);}finally{setAttachmentScannerForTests(null);}
  const submitted=expectStatus(await call(worker,'PATCH',correctionPath,{action:'submit',expectedVersion:correction.version,evidenceId:evidence.id,privateFile:{id:upload.id,attachmentVersion:upload.attachmentVersion+1,sha256:upload.sha256}}),200).record;
  const verified=expectStatus(await call(owner,'PATCH',correctionPath,{action:'verify',expectedVersion:submitted.version,reinspectionId:pass.id}),200).record;assert.equal(verified.status,'verified');
  const review=expectStatus(await call(owner,'GET',packetBase+'/review'),200);
  const packet=expectStatus(await call(owner,'POST',packetBase,{expectedVersion:review.expectedVersion,expectedPreviousSha256:review.expectedPreviousSha256,expectedSourceSha256:review.sourceSha256,requestId:randomUUID()}),201).packet;
  const zip=packetBase+'/'+packet.id+'/zip?digest='+packet.digest;
  expectStatus(await call(owner,'GET',zip),409);
  expectStatus(await call(reviewer,'POST',packetBase+'/'+packet.id+'/handoff',{digest:packet.digest,requestId:randomUUID(),confirmedInternalReview:true}),201);
  expectStatus(await call(worker,'GET',zip),404);expectStatus(await call(foreign,'GET',zip),404);expectStatus(await call(owner,'GET',zip.replace(job.id,otherJob.id)),404);
  expectStatus(await call(owner,'GET',zip.replace(packet.digest,'0'.repeat(64))),409);
  const delivered=await call(owner,'GET',zip);assert.equal(delivered.statusCode,200,delivered.body);assert.equal(delivered.headers['content-type'],'application/zip');assert.equal(delivered.headers['cache-control'],'private, no-store');assert.equal(delivered.headers['x-closeout-packet-digest'],packet.digest);assert.equal(delivered.headers['x-closeout-zip-sha256'],sha(delivered.rawPayload));
  const extracted=unzip(delivered.rawPayload);assert.deepEqual([...extracted.keys()].sort(),['manifest.json','proof-001.pdf','proof-index.json']);assert.equal(extracted.get('manifest.json')!.toString(),packet.manifest);assert.deepEqual(extracted.get('proof-001.pdf'),bytes);
  const index=JSON.parse(extracted.get('proof-index.json')!.toString());assert.equal(index.packetDigest,packet.digest);assert.equal(index.files[0].sha256,sha(bytes));assert.equal(index.files[0].evidenceId,evidence.id);assert.equal(index.files[0].correctionId,correction.id);assert.equal(index.externalSignaturesVerified,false);
  const repeat=await call(reviewer,'GET',zip);assert.deepEqual(repeat.rawPayload,delivered.rawPayload);
  // A stale file or source must not silently create a partial ZIP, and the
  // canonical prior reference manifest remains readable, byte-for-byte.
  await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-interval '1 second' WHERE tenant_id=${tenant} AND id=${upload.id}`);expectStatus(await call(owner,'GET',zip),409);
  assert.equal(expectStatus(await call(owner,'GET',packetBase+'/'+packet.id),200).packet.manifest,packet.manifest);
  await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()+interval '1 day' WHERE tenant_id=${tenant} AND id=${upload.id}`);
  await db.execute(sql`UPDATE shared_attachment_blobs SET content=${Buffer.from(bytes.map((byte,i)=>i===10?byte^1:byte))} WHERE tenant_id=${tenant} AND attachment_id=${upload.id}`);expectStatus(await call(owner,'GET',zip),409);
  await db.execute(sql`UPDATE shared_attachment_blobs SET content=${bytes} WHERE tenant_id=${tenant} AND attachment_id=${upload.id}`);
  await seed('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'report_reference',reference:'Unmapped original',observed:'2026-12-22'});expectStatus(await call(owner,'GET',zip),409);
  const successorReview=expectStatus(await call(owner,'GET',packetBase+'/review'),200);
  const successor=expectStatus(await call(owner,'POST',packetBase,{expectedVersion:successorReview.expectedVersion,expectedPreviousSha256:successorReview.expectedPreviousSha256,expectedSourceSha256:successorReview.sourceSha256,requestId:randomUUID()}),201).packet;
  expectStatus(await call(reviewer,'POST',packetBase+'/'+successor.id+'/handoff',{digest:successor.digest,requestId:randomUUID(),confirmedInternalReview:true}),201);
  expectStatus(await call(owner,'GET',packetBase+'/'+successor.id+'/zip?digest='+successor.digest),409);expectStatus(await call(owner,'GET',zip),409);
 }finally{
  await app.close();await standard.close();if(tenant){await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenant} AND handler_key=${ATTACHMENT_SCAN_JOB}`);await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenant}`);await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenant}`);}
  for(const u of actors.reverse())await cleanupUser(u.id);if(mod)await cleanupModule(mod);
 }
});
