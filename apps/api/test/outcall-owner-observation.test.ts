import assert from 'node:assert/strict';
import {test} from 'node:test';
import cookie from '@fastify/cookie';
import fastify from 'fastify';
import {inArray,sql} from 'drizzle-orm';
import {db} from '../src/db.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {ensureOutCallTables} from '../src/lib/outcall-db-init.js';
import {registerOutCallRoutes} from '../src/routes/outcall-routes.js';
import {signToken} from '../src/lib/auth.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('OutCall exact owner records personal observation only, preserving ambiguous carrier state and all native call fields',async()=>{
 await ensureSchemaReady();await ensureOutCallTables();
 const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const owner=await create(),neighbor=await create(),foreign=await create();
  const t=owner.currentTenantId,mod=await createTestModule('outcall');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:t,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values({tenantId:t,userId:neighbor.id,role:'member'});
  await db.insert(tenantUserModuleAccess).values({tenantId:t,moduleId:mod.id,userId:neighbor.id,accessLevel:'viewer'});
  await app.register(cookie);await registerOutCallRoutes(app);await app.ready();
  const profile=(await db.execute<{id:string}>(sql`INSERT INTO outcall_profiles(tenant_id,user_id,name,message) VALUES(${t},${owner.id},'Synthetic owner profile','PRIVATE PROFILE MESSAGE') RETURNING id`)).rows[0].id;
  const make=async(provider:string,status:string,code:string|null,key:string)=> (await db.execute<{id:string}>(sql`INSERT INTO outcall_call_requests(tenant_id,user_id,profile_id,destination_fingerprint,destination_masked,source,status,provider,idempotency_key,scheduled_at,started_at,failure_code,completed_at)
   VALUES(${t},${owner.id},${profile},${'a'.repeat(64)},'PRIVATE DESTINATION','web',${status},${provider},${key},NOW()-interval '5 minutes',NOW()-interval '4 minutes',${code},CASE WHEN ${status}='completed' THEN NOW()-interval '3 minutes' ELSE NULL END) RETURNING id`)).rows[0].id;
  const ambiguous=await make('twilio','processing','OUTCALL_PROVIDER_OUTCOME_UNKNOWN','synthetic-observation-ambiguous'),testCall=await make('test','completed',null,'synthetic-observation-test');
  const endpoint='/v1/modules/outcall/calls/'+ambiguous+'/owner-observation',callRoot='/v1/modules/outcall/calls/';
  const req=(method:'GET'|'POST',url:string,actor=owner,payload?:object,scope=t)=>app.inject({method,url,payload,headers:{'x-tenant-id':scope,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  check(await req('GET',endpoint,neighbor),404);check(await req('GET',endpoint,foreign,undefined,foreign.currentTenantId),404);
  const original=check(await req('GET',callRoot+ambiguous+'/outcome'),200).call;
  const current=check(await req('GET',endpoint),200);assert.equal(current.canRecord,true);assert.equal(current.currentCategory,'unconfirmed');assert.equal(current.currentUpdatedAt,original.updatedAt);
  const testPath=callRoot+testCall+'/owner-observation';
  const synthetic=check(await req('GET',testPath),200);assert.equal(synthetic.canRecord,false);
  const command={choice:'not_received',observedCategory:'unconfirmed',observedUpdatedAt:current.currentUpdatedAt,confirmed:true};
  check(await req('POST',testPath,owner,{...command,observedUpdatedAt:synthetic.currentUpdatedAt}),409);
  check(await req('POST',endpoint,owner,{...command,observedUpdatedAt:'2020-01-01T00:00:00.000Z'}),409);check(await req('POST',endpoint,owner,{...command,confirmed:false}),400);
  assert.equal((await req('POST',endpoint,neighbor,command)).statusCode,403);
  const before=await db.execute(sql`SELECT * FROM outcall_call_requests WHERE id=${ambiguous}`);
  const results=await Promise.all([req('POST',endpoint,owner,command),req('POST',endpoint,owner,command)]);
  const recorded=check(results[0],200);assert.deepEqual(check(results[1],200),recorded);assert.equal(recorded.providerContacted,false);
  assert.equal(recorded.observation.choice,'not_received');assert.equal(recorded.observation.matchesCurrentEvidence,true);assert.equal(recorded.canRecord,false);
  assert.doesNotMatch(results[0].body,/PRIVATE|failureCode|providerCallSid|destination|idempotencyKey/);
  check(await req('POST',endpoint,owner,{...command,choice:'received_personally'}),409);
  assert.deepEqual((await db.execute(sql`SELECT * FROM outcall_call_requests WHERE id=${ambiguous}`)).rows,before.rows);
  const events=await db.execute(sql`SELECT * FROM outcall_events WHERE call_request_id=${ambiguous}`);assert.equal(events.rows.length,1);assert.equal(events.rows[0].provider_event_id,null);
  assert.equal(check(await req('GET',callRoot+ambiguous+'/outcome'),200).call.category,'unconfirmed');
  assert.equal(check(await req('GET',callRoot+'work-queue'),200).rows.find((r:any)=>r.id===ambiguous).category,'unconfirmed');
  await db.execute(sql`UPDATE outcall_call_requests SET updated_at=updated_at+interval '1 second',status='completed',completed_at=NOW(),failure_code=NULL WHERE id=${ambiguous}`);
  const changed=check(await req('GET',endpoint),200);assert.equal(changed.observation.id,recorded.observation.id);assert.equal(changed.observation.matchesCurrentEvidence,false);assert.equal(changed.currentCategory,'service_completed');
  check(await req('POST',endpoint,owner,command),409);
 }finally{
  await app.close();const ids=people.map(x=>x.currentTenantId);for(const t of ids){await db.execute(sql`DELETE FROM outcall_events WHERE tenant_id=${t}`);await db.execute(sql`DELETE FROM outcall_call_requests WHERE tenant_id=${t}`);await db.execute(sql`DELETE FROM outcall_profiles WHERE tenant_id=${t}`);}
  if(ids.length){await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
  for(const u of people.reverse())await cleanupUser(u.id);if(moduleId)await cleanupModule(moduleId);
 }
});
