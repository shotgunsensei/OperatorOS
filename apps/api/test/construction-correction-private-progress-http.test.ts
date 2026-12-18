import assert from 'node:assert/strict';
import test from 'node:test';
import cookie from '@fastify/cookie';
import fastify from 'fastify';
import {and,eq,sql} from 'drizzle-orm';
import {db} from '../src/db.js';
import {adminAuditLogs,modules,moduleWorkflowItems as items,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {scanWorkerCorrectionAttachment,stageWorkerCorrectionAttachment} from '../src/lib/industry/construction-correction-store.js';
import {registerConstructionCorrectionRoutes} from '../src/routes/construction-correction-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('disposable PostgreSQL: signed Permit progress is unmounted by default and worker-only when explicitly registered',async()=>{
 await ensureSchemaReady();
 const owner=await createTestUser(),worker=await createTestUser();
 const tenantId=owner.currentTenantId!,slug='permit-warranty';
 const defaultApp=fastify(), fixtureApp=fastify();
 let createdModule:string|null=null;
 try{
  const existing=(await db.select().from(modules).where(eq(modules.slug,slug)).limit(1))[0];
  const mod=existing??await createTestModule(slug);
  if(!existing)createdModule=mod.id;
  await db.insert(tenantModules).values([tenantId,worker.currentTenantId!].map(id=>({tenantId:id,moduleId:mod.id,status:'enabled' as const,source:'included' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values({tenantId,userId:worker.id,role:'member'});
  const common={tenantId,moduleSlug:slug,createdByUserId:owner.id};
  const [job]=await db.insert(items).values({...common,itemType:'industry_v1:project',title:'Synthetic project',status:'open'}).returning();
  const [record]=await db.insert(items).values({...common,itemType:'construction_inspection_correction_v1',title:'Synthetic correction',status:'assigned',
   data:{projectId:job.id,assigneeId:worker.id}}).returning();
  const scoped={tenantId,projectId:job.id,actorId:worker.id,correctionId:record.id,revision:record.version};
  const bytes=Buffer.from([255,216,255,224,0,16,74,70,73,70,0,255,217]);
  assert.deepEqual(await stageWorkerCorrectionAttachment(scoped,{content:bytes,fileName:'fixture.jpg'}),{duplicate:false});
  await defaultApp.register(cookie);await fixtureApp.register(cookie);
  registerConstructionCorrectionRoutes(defaultApp,()=>true);
  registerConstructionCorrectionRoutes(fixtureApp,()=>true,{workerAttachmentProgress:true});
  const makePath=(rev:number|string)=>'/v1/modules/permit-warranty/projects/'+job.id+'/inspection-corrections/'+record.id+'/revisions/'+rev+'/private-file-progress';
  const path=makePath(record.version);
  const signed=(u:typeof owner,tenant=tenantId)=>({authorization:'Bearer '+signToken({
   userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform',
  }),'x-tenant-id':tenant});
  assert.equal((await defaultApp.inject({method:'GET',url:path,headers:signed(worker)})).statusCode,404);
  const success=await fixtureApp.inject({method:'GET',url:path,headers:signed(worker)});
  assert.equal(success.statusCode,200,success.body);
  assert.deepEqual(success.json(),{state:'awaiting_check'});
  assert.equal(success.headers['cache-control'],'private, no-store');
  assert.equal(success.headers['x-content-type-options'],'nosniff');
  assert.equal((await fixtureApp.inject({method:'GET',url:path})).statusCode,401);
  assert.equal((await fixtureApp.inject({method:'GET',url:path,headers:signed(owner)})).statusCode,404,'Owner has no override');
  assert.equal((await fixtureApp.inject({method:'GET',url:path,headers:signed(worker,worker.currentTenantId!)})).statusCode,404);
  assert.equal((await fixtureApp.inject({method:'GET',url:makePath(record.version+1),headers:signed(worker)})).statusCode,404);
  assert.equal((await fixtureApp.inject({method:'GET',url:makePath('1.5'),headers:signed(worker)})).statusCode,400);
  assert.equal((await fixtureApp.inject({method:'GET',url:path+'?actorId='+worker.id,headers:signed(worker)})).statusCode,400);
  assert.equal((await fixtureApp.inject({method:'HEAD',url:path,headers:signed(worker)})).statusCode,404);
  const member=and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,worker.id));
  await db.update(tenantUsers).set({role:'viewer'}).where(member);
  const viewer=await fixtureApp.inject({method:'GET',url:path,headers:signed(worker)});
  assert.equal(viewer.statusCode,404,viewer.body);
  await db.update(tenantUsers).set({role:'member'}).where(member);
  await db.update(items).set({version:record.version+1,data:{...record.data,assigneeId:owner.id}}).where(eq(items.id,record.id));
  const former=await fixtureApp.inject({method:'GET',url:path,headers:signed(worker)});
  assert.equal(former.statusCode,404);
  assert.equal(former.headers['cache-control'],'private, no-store');
  assert.equal((await fixtureApp.inject({method:'GET',url:makePath(record.version+1),headers:signed(owner)})).statusCode,404);
 }finally{
  await defaultApp.close();await fixtureApp.close();await cleanupUser(owner.id);await cleanupUser(worker.id);
  if(createdModule)await cleanupModule(createdModule);
 }
});


test('disposable PostgreSQL: signed fixture-only correction delivery does not expose private metadata or replay a read',async()=>{
 await ensureSchemaReady();
 const owner=await createTestUser(),worker=await createTestUser();
 const tenantId=owner.currentTenantId!,slug='permit-warranty';
 const ordinary=fastify(),fixture=fastify();
 let createdModule:string|null=null;
 try{
  const prior=(await db.select().from(modules).where(eq(modules.slug,slug)).limit(1))[0];
  const module=prior??await createTestModule(slug);
  if(!prior)createdModule=module.id;
  await db.insert(tenantModules).values([tenantId,worker.currentTenantId!].map(id=>({tenantId:id,moduleId:module.id,status:'enabled' as const,source:'included' as const,allowAllMembers:true})));
  const membership=and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,worker.id));
  await db.insert(tenantUsers).values({tenantId,userId:worker.id,role:'member'});
  const common={tenantId,moduleSlug:slug,createdByUserId:owner.id};
  const [job]=await db.insert(items).values({...common,itemType:'industry_v1:project',title:'Synthetic project',status:'open'}).returning();
  const [record]=await db.insert(items).values({...common,itemType:'construction_inspection_correction_v1',title:'Synthetic correction',status:'assigned',
   data:{projectId:job.id,assigneeId:worker.id}}).returning();
  const scope={tenantId,projectId:job.id,actorId:worker.id,correctionId:record.id,revision:record.version};
  const bytes=Buffer.from([255,216,255,224,0,16,74,70,73,70,0,255,217]);
  await stageWorkerCorrectionAttachment(scope,{content:bytes,fileName:'private-original.jpg'});
  await ordinary.register(cookie);await fixture.register(cookie);
  registerConstructionCorrectionRoutes(ordinary,()=>true);
  registerConstructionCorrectionRoutes(fixture,()=>true,{workerAttachmentDelivery:true});
  const url='/v1/modules/permit-warranty/projects/'+job.id+'/inspection-corrections/'+record.id+'/revisions/'+record.version+'/private-file-download';
  const signed=(u:typeof owner,tenant=tenantId)=>({authorization:'Bearer '+signToken({
   userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform',
  }),'x-tenant-id':tenant});
  const read=(headers=signed(worker),suffix='')=>fixture.inject({method:'GET',url:url+suffix,headers});
  assert.equal((await ordinary.inject({method:'GET',url,headers:signed(worker)})).statusCode,404);
  assert.equal((await read()).statusCode,404,'Pending bytes cannot be delivered');
  assert.equal(await scanWorkerCorrectionAttachment(scope,{name:'fixture',configured:true,scan:async()=> 'clean'}),'clean');
  assert.equal((await fixture.inject({method:'GET',url})).statusCode,401);
  assert.equal((await read(signed(owner))).statusCode,404,'Owner has no assignment override');
  assert.equal((await read(signed(worker,worker.currentTenantId!))).statusCode,404);
  assert.equal((await read(signed(worker),'?filename=other.jpg')).statusCode,400);
  assert.equal((await fixture.inject({method:'HEAD',url,headers:signed(worker)})).statusCode,404);
  const unacceptable=[{'range':'bytes=0-1'},{'if-range':'"fixture"'},{'if-none-match':'*'},
   {'if-match':'*'},{'if-modified-since':'Mon, 01 Jan 2024 00:00:00 GMT'},
   {'if-unmodified-since':'Mon, 01 Jan 2024 00:00:00 GMT'}];
  for(const header of unacceptable){
   const reply=await read({...signed(worker),...header} as ReturnType<typeof signed>);
   assert.equal(reply.statusCode,400,reply.body);
   assert.equal(reply.headers['cache-control'],'private, no-store');
  }
  const audit=()=>db.select().from(adminAuditLogs).where(eq(adminAuditLogs.tenantId,tenantId));
  assert.equal((await audit()).length,0);
  const download=await read();
  assert.equal(download.statusCode,200,download.body);
  assert.deepEqual(download.rawPayload,bytes);
  assert.equal(download.headers['content-type'],'application/octet-stream');
  assert.equal(download.headers['content-disposition'],'attachment; filename="correction-proof.jpg"');
  assert.equal(download.headers['cache-control'],'private, no-store');
  assert.equal(download.headers['x-content-type-options'],'nosniff');
  assert.equal(download.headers['cross-origin-resource-policy'],'same-origin');
  assert.equal(download.headers['etag'],undefined);
  assert.equal(download.headers['last-modified'],undefined);
  assert.equal(download.headers['location'],undefined);
  assert.equal((await audit()).length,1);
  await db.update(tenantUsers).set({role:'viewer'}).where(membership);
  assert.equal((await read()).statusCode,404);
  await db.update(tenantUsers).set({role:'member'}).where(membership);
  await db.execute(sql`ALTER TABLE admin_audit_logs ADD CONSTRAINT reject_fixture_http_delivery
    CHECK (action <> 'permit_correction_private_file_delivery_prepared') NOT VALID`);
  try {
   const rejected=await read();
   assert.equal(rejected.statusCode,500);
   assert.equal(rejected.headers['cache-control'],'private, no-store');
   assert.equal(rejected.headers['content-disposition'],undefined);
   assert.deepEqual(rejected.json(),{code:'INSPECTION_CORRECTION_UNAVAILABLE',error:'The exact correction could not be verified.'});
  }finally{await db.execute(sql`ALTER TABLE admin_audit_logs DROP CONSTRAINT reject_fixture_http_delivery`);}
  await db.update(items).set({version:record.version+1,data:{...record.data,assigneeId:owner.id}}).where(eq(items.id,record.id));
  assert.equal((await read()).statusCode,404);
  assert.equal((await audit()).length,1);
 }finally{
  await ordinary.close();await fixture.close();
  await db.delete(adminAuditLogs).where(eq(adminAuditLogs.tenantId,tenantId));
  await cleanupUser(owner.id);await cleanupUser(worker.id);if(createdModule)await cleanupModule(createdModule);
 }
});
