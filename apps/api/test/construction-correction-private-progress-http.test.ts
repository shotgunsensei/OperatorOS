import assert from 'node:assert/strict';
import test from 'node:test';
import cookie from '@fastify/cookie';
import fastify from 'fastify';
import {and,eq} from 'drizzle-orm';
import {db} from '../src/db.js';
import {modules,moduleWorkflowItems as items,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {stageWorkerCorrectionAttachment} from '../src/lib/industry/construction-correction-store.js';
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
