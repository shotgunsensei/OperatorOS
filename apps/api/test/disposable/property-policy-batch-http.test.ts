import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {eq} from 'drizzle-orm';
import {databasePool,db} from '../../src/db.js';
import {modules,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../src/schema.js';
import {cleanupUser,createTestUser,ensureSchemaReady} from '../_setup.js';
type User=Awaited<ReturnType<typeof createTestUser>>;
const slug='hoa-property-management',base='/v1/modules/'+slug+'/policy-records';

test('Signed native policy batch opens all current private preparation requests together and exact retry never creates new work',async()=>{
 await ensureSchemaReady();
 const target=new URL(databasePool.options.connectionString??'');
 assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');assert.ok(['127.0.0.1','localhost','[::1]'].includes(target.hostname));
 assert.match(target.pathname,/(?:[-_])test(?:[-_]|$)/i);
 const app=(await import('fastify')).default(),users:User[]=[];
 let catalogStatus:{id:string;status:'coming_soon'}|null=null;
 const create=async()=>{const user=await createTestUser();users.push(user);return user;};
 const {signToken}=await import('../../src/lib/auth.js'),{registerPropertyPolicyRecordsRoutes}=await import('../../src/routes/property-policy-records-routes.js');
 const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
 try{
  const manager=await create(),officer=await create(),other=await create(),portal=await create(),foreign=await create(),tenant=manager.currentTenantId;
  const [module]=await db.select().from(modules).where(eq(modules.slug,slug)).limit(1);assert.ok(module);
  // Integration runner's canonical native catalog may be default-off. Model an
  // enabled HOA pilot only on this disposable DB, restoring the exact original.
  if(module.status==='coming_soon'){catalogStatus={id:module.id,status:module.status};await db.update(modules).set({status:'beta'}).where(eq(modules.id,module.id));}
  await db.insert(tenantUsers).values([officer,other,portal].map(u=>({tenantId:tenant,userId:u.id,role:u===portal?'member' as const:'admin' as const})));
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUserModuleAccess).values([officer,other,portal].map(u=>({tenantId:tenant,userId:u.id,moduleId:module.id,accessLevel:'user' as const})));
  await app.register((await import('@fastify/cookie')).default);registerPropertyCaseRoutes(app);registerPropertyPolicyRecordsRoutes(app);await app.ready();
  const call=(u:User,method:'GET'|'PUT'|'POST',path:string,payload?:object)=>app.inject({method,url:path,headers:{authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':u===foreign?foreign.currentTenantId:tenant},...(payload?{payload}:{})});
  const ok=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  ok(await call(manager,'PUT','/v1/modules/'+slug+'/private-cases/portal-only/'+portal.id,{}),200);
  const doc=async(title:string,id=randomUUID(),expectedRevision:number|null=null)=>ok(await call(manager,'PUT',base+'/documents/'+id+'/versions/'+randomUUID(),{title,expectedRevision,sourceRef:'REF-'+randomUUID().slice(0,8),note:'Private synthetic internal record.'}),201);
  const a=await doc('Synthetic agenda policy'),b=await doc('Synthetic grounds policy'),c=await doc('Synthetic reserve policy');
  const source=(d:any)=>({documentId:d.id,revision:d.revision,digest:d.digest});
  const body={documents:[source(a),source(b)],officerId:officer.id,purpose:'Prepare the fictional internal board reference packet.'};
  const url=(key=randomUUID())=>base+'/request-batches/'+key;
  const count=async()=>Number((await databasePool.query('SELECT count(*)::int AS count FROM hoa_internal_record_requests WHERE tenant_id=$1',[tenant])).rows[0].count);
  ok(await call(portal,'PUT',url(),body),403);ok(await call(manager,'PUT',url(),{...body,officerId:manager.id}),409);
  ok(await call(manager,'PUT',url(),{...body,officerId:portal.id}),409);
  ok(await call(manager,'PUT',url(),{...body,documents:[source(a),source(a)]}),409);
  ok(await call(foreign,'PUT',url(),{...body,officerId:other.id}),409);
  ok(await call(manager,'PUT',url(),{...body,documents:[source(a),{...source(b),digest:'0'.repeat(64)}]}),409);
  const nextB=await doc(b.title,b.id,1);ok(await call(manager,'PUT',url(),body),409);assert.equal(await count(),0);
  const valid={...body,documents:[source(a),source(nextB)]},batchUrl=url();
  const replies=await Promise.all([call(manager,'PUT',batchUrl,valid),call(manager,'PUT',batchUrl,valid)]);
  assert.deepEqual(replies.map(r=>r.statusCode).sort(),[200,201]);const receipt=replies[0].json();assert.deepEqual(replies[1].json(),receipt);assert.equal(await count(),2);
  ok(await call(manager,'PUT',url(),{...valid,documents:[source(a),source(c)]}),409);assert.equal(await count(),2);
  assert.equal(receipt.requests.length,2);assert.equal(receipt.officerId,officer.id);assert.doesNotMatch(JSON.stringify(receipt),/Private synthetic internal record|REF-/);
  ok(await call(manager,'PUT',batchUrl,{...valid,documents:[...valid.documents,source(c)]}),409);
  ok(await call(manager,'PUT',batchUrl,{...valid,purpose:'Changed purpose for a different request.'}),409);
  ok(await call(manager,'PUT',batchUrl,{...valid,documents:[source(a),source(c)]}),409);assert.equal(await count(),2);
  const assigned=ok(await call(officer,'GET',base),200).preparationQueue;assert.equal(assigned.length,2);assert.deepEqual(ok(await call(other,'GET',base),200).preparationQueue,[]);
  for(const item of receipt.requests){
    assert.ok(assigned.some((r:any)=>r.id===item.requestId&&r.requestedDigest===item.digest));
    ok(await call(other,'GET',base+'/requests/'+item.requestId),404);
    ok(await call(officer,'GET',base+'/requests/'+item.requestId),200);
  }
  const first=receipt.requests[0],firstPath=base+'/requests/'+first.requestId;
  ok(await call(officer,'PUT',firstPath+'/events/'+randomUUID(),{expectedVersion:1,state:'working',note:'Started fictional preparation.',responseRef:null}),201);
  ok(await call(manager,'PUT',firstPath+'/events/'+randomUUID(),{expectedVersion:2,state:'withdrawn',note:'No longer required internally.',responseRef:null}),201);
  ok(await call(officer,'GET',firstPath),404);
  await doc(a.title,a.id,1);
  assert.deepEqual(ok(await call(manager,'PUT',batchUrl,{...valid,documents:[...valid.documents].reverse()}),200),receipt);
  assert.equal(await count(),2);assert.equal(ok(await call(officer,'GET',base),200).preparationQueue.length,1);
  const retainedSecond=receipt.requests[1],additional=ok(await call(manager,'PUT',base+'/requests/'+randomUUID(),{...source(c),officerId:officer.id,purpose:'Prepare another different internal reference.'}),201);
  const extra=additional.request??additional;
  const chosen=[{requestId:retainedSecond.requestId,digest:retainedSecond.digest},{requestId:extra.id,digest:extra.requestedDigest}];
  const startEntries=chosen.map((x,i)=>({requestId:x.requestId,eventId:randomUUID(),expectedVersion:1,documentDigest:x.digest,note:'Started reviewed private preparation '+i}));
  const startGroup={entries:startEntries,eachSourceReviewed:true},startPath=base+'/preparation-start-cohort';
  ok(await call(manager,'PUT',startPath,startGroup),404);ok(await call(other,'PUT',startPath,startGroup),404);
  ok(await call(officer,'POST',startPath+'/recover',startGroup),409);
  ok(await call(officer,'PUT',startPath,{...startGroup,entries:[startEntries[0],{...startEntries[1],documentDigest:'0'.repeat(64)}]}),409);
  for(const x of chosen)assert.equal(ok(await call(officer,'GET',base+'/requests/'+x.requestId),200).request.state,'open');
  const started=await Promise.all([call(officer,'PUT',startPath,startGroup),call(officer,'PUT',startPath,startGroup)]);
  assert.deepEqual(started.map(r=>r.statusCode).sort(),[200,201],started.map(r=>r.body).join('\n'));assert.deepEqual(started[0].json(),started[1].json());
  assert.deepEqual(ok(await call(officer,'POST',startPath+'/recover',startGroup),200),started[0].json());
  assert.doesNotMatch(JSON.stringify(started[0].json()),/Started reviewed/);
  for(const x of chosen)assert.equal(ok(await call(officer,'GET',base+'/requests/'+x.requestId),200).request.state,'working');
  const entries=chosen.map((x,i)=>({requestId:x.requestId,eventId:randomUUID(),expectedVersion:2,documentDigest:x.digest,note:'Separately prepared and checked '+i,responseRef:'PREP-00'+i}));
  const close={entries,eachPreparationConfirmed:true},closePath=base+'/preparation-closure-cohort';
  ok(await call(manager,'PUT',closePath,close),404);ok(await call(other,'PUT',closePath,close),404);
  ok(await call(officer,'POST',closePath+'/recover',close),409);
  ok(await call(officer,'PUT',closePath,{...close,entries:[entries[0],{...entries[1],documentDigest:'0'.repeat(64)}]}),409);
  for(const x of chosen)assert.equal(ok(await call(officer,'GET',base+'/requests/'+x.requestId),200).request.state,'working');
  const closed=await Promise.all([call(officer,'PUT',closePath,close),call(officer,'PUT',closePath,close)]);
  assert.deepEqual(closed.map(r=>r.statusCode).sort(),[200,201],closed.map(r=>r.body).join('\n'));assert.deepEqual(closed[0].json(),closed[1].json());
  assert.deepEqual(ok(await call(officer,'POST',closePath+'/recover',close),200),closed[0].json());
  assert.doesNotMatch(JSON.stringify(closed[0].json()),/PREP-|Separately prepared/);
  ok(await call(officer,'POST',startPath+'/recover',startGroup),409);
  for(const x of chosen)assert.equal(ok(await call(officer,'GET',base+'/requests/'+x.requestId),200).request.state,'closed');
 }finally{try{await app.close();for(const u of users.reverse())await cleanupUser(u.id);}finally{if(catalogStatus)await db.update(modules).set({status:catalogStatus.status}).where(eq(modules.id,catalogStatus.id));}}
});
