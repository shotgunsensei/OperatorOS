import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {eq} from 'drizzle-orm';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {closeDatabasePool,databasePool,db} from '../../src/db.js';
import {signToken} from '../../src/lib/auth.js';
import {registerChurchGivingReviewPilotRoutes} from '../../src/routes/church-giving-review-pilot-routes.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers,users} from '../../src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';

test('signed Church sessions prepare a blind-reviewed exact batch, reopen it and fail closed', {
  timeout:40_000,
},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.equal(process.env.CHURCH_GIVING_SIGNED_FIXTURE,'1');
  assert.equal(target.protocol,'postgresql:');
  assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.username,'church_fixture');
  assert.equal(target.pathname,'/operatoros_church_giving_test');
  const app=fastify(), standard=fastify();
  try{
    await ensureSchemaReady();
    await databasePool.query(await readFile(new URL('../fixtures/church-giving-review-schema.sql',import.meta.url),'utf8'));
    const [preparer,reviewer,other,outsider,admin]=await Promise.all(Array.from({length:5},()=>createTestUser()));
    const tenantId=preparer.currentTenantId;
    await db.update(users).set({platformRole:'super_admin'}).where(eq(users.id,admin.id));
    const module=await createTestModule('church-ops');
    await db.insert(tenantUsers).values([reviewer,other].map(user=>({tenantId,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenantId,outsider.currentTenantId].map(id=>
      ({tenantId:id,moduleId:module.id,source:'admin' as const,status:'enabled' as const,allowAllMembers:false})));
    await db.insert(tenantUserModuleAccess).values([preparer,reviewer,other,outsider].map(user=>
      ({tenantId:user===outsider ? outsider.currentTenantId : tenantId,userId:user.id,moduleId:module.id,accessLevel:'user' as const})));
    await databasePool.query(`INSERT INTO church_giving_pilot.members (tenant_id,user_id,role) VALUES
      ($1,$2,'preparer'),($1,$3,'reviewer'),($1,$4,'reviewer'),($5,$6,'reviewer')`,
      [tenantId,preparer.id,reviewer.id,other.id,outsider.currentTenantId,outsider.id]);
    await app.register(cookie);
    registerChurchGivingReviewPilotRoutes(app,{tenantId,preparerId:preparer.id,reviewerId:reviewer.id,pool:databasePool});
    registerChurchGivingReviewPilotRoutes(standard);
    await app.ready();
    await standard.ready();
    const entry='/v1/modules/church-ops/industry-operations/giving-review';
    const request=(user:typeof preparer, path:string, payload?:object, scope?:{moduleId?:string;tenantId?:string;platform?:boolean})=>{
      const base={userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion};
      const token=signToken(scope?.platform ? {...base,sessionType:'platform'} :
        {...base,sessionType:'module',moduleId:scope?.moduleId??'church-ops',tenantId:scope?.tenantId??tenantId});
      return app.inject({url:path,method:payload?'POST':'GET',payload,cookies:{[SESSION_COOKIE_NAME]:token}});
    };
    const result=async(call:ReturnType<typeof request>,status:number)=>{
      const response=await call;
      assert.equal(response.statusCode,status,response.body);
      assert.equal(response.headers['cache-control'],'private, no-store');
      return response.json();
    };
    assert.equal(standard.hasRoute({method:'POST',url:entry}),false);
    const plan={requestId:randomUUID(),confirmed:true,allocations:[{slot:4,cashCents:1200,checkCents:300}]};
    await result(request(preparer,entry,{...plan,allocations:[{...plan.allocations[0],donor:'not allowed'}]}),400);
    await result(request(preparer,entry,plan,{platform:true}),404);
    await result(request(reviewer,entry,plan),404);
    await result(request(preparer,entry,plan,{moduleId:'not-church'}),403);
    const opened=(await result(request(preparer,entry,plan),200)).receipt;
    assert.equal(opened.version,1);
    const path=entry+'/'+opened.batchId;
    await result(request(preparer,path),404);
    await result(request(admin,path,undefined,{platform:true}),404);
    await result(request(other,path),404);
    await result(request(outsider,path,undefined,{tenantId:outsider.currentTenantId}),404);
    assert.deepEqual(await result(request(reviewer,path),200),{preview:{batchId:opened.batchId,version:1,fundCount:1}});
    const command={requestId:randomUUID(),confirmed:true,version:1,cashCents:1199,checkCents:301};
    await result(request(preparer,path+'/review',command),404);
    await result(request(reviewer,path+'/review',{...command,version:2}),400);
    const [first,replay]=await Promise.all(Array.from({length:2},()=>result(request(reviewer,path+'/review',command),200)));
    assert.deepEqual(first,replay);
    assert.equal(first.receipt.result.state,'tender-mismatch');
    assert.equal(first.receipt.result.cashVarianceCents,-1);
    assert.equal(first.receipt.result.checkVarianceCents,1);
    assert.deepEqual(await result(request(preparer,path),200),first);
    assert.deepEqual(await result(request(reviewer,path),200),first);
    await result(request(reviewer,path+'/review',{...command,cashCents:1200}),404);
    await databasePool.query("UPDATE church_giving_pilot.members SET active=false WHERE tenant_id=$1 AND user_id=$2",[tenantId,reviewer.id]);
    await result(request(reviewer,path),404);
    await result(request(reviewer,path+'/review',command),404);
    assert.equal((await databasePool.query('SELECT count(*)::int AS n FROM church_giving_pilot.reviews')).rows[0].n,1);
  }finally{
    await Promise.all([app.close(),standard.close()]);
    await closeDatabasePool();
  }
});
