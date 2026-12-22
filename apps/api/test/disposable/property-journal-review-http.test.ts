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
import {registerPropertyJournalReviewPilotRoutes} from '../../src/routes/property-journal-review-pilot-routes.js';
import {tenantModules,tenantUserModuleAccess,tenantUsers,users} from '../../src/schema.js';
import {createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';

test('signed HOA sessions preserve an exact independently reviewed journal without posting', {
  skip:process.env.HOA_JOURNAL_SIGNED_FIXTURE!=='1',timeout:40_000,
},async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.username,'church_fixture');
  assert.equal(target.pathname,'/operatoros_hoa_journal_test');
  const app=fastify(), standard=fastify();
  try{
    await ensureSchemaReady();
    await databasePool.query(await readFile(new URL('../fixtures/property-journal-review-pilot.sql',import.meta.url),'utf8'));
    const [preparer,reviewer,other,outsider,admin]=await Promise.all(Array.from({length:5},()=>createTestUser()));
    const tenantId=preparer.currentTenantId;
    await db.update(users).set({platformRole:'super_admin'}).where(eq(users.id,admin.id));
    const module=await createTestModule('hoa-property-management');
    await db.insert(tenantUsers).values([reviewer,other].map(user=>({tenantId,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenantId,outsider.currentTenantId].map(id=>
      ({tenantId:id,moduleId:module.id,source:'admin' as const,status:'enabled' as const,allowAllMembers:false})));
    await db.insert(tenantUserModuleAccess).values([preparer,reviewer,other,outsider].map(user=>
      ({tenantId:user===outsider ? outsider.currentTenantId : tenantId,userId:user.id,moduleId:module.id,accessLevel:'user' as const})));
    await databasePool.query(`INSERT INTO property_journal_pilot.members (tenant_id,user_id,role) VALUES
      ($1,$2,'preparer'),($1,$3,'reviewer'),($1,$4,'reviewer'),($5,$6,'reviewer')`,
      [tenantId,preparer.id,reviewer.id,other.id,outsider.currentTenantId,outsider.id]);
    await app.register(cookie);
    registerPropertyJournalReviewPilotRoutes(app,{tenantId,preparerId:preparer.id,reviewerId:reviewer.id,pool:databasePool});
    registerPropertyJournalReviewPilotRoutes(standard);
    await app.ready();
    await standard.ready();
    const entry='/v1/modules/hoa-property-management/industry-operations/journal-review';
    const request=(user:typeof preparer, path:string, payload?:object, scope?:{moduleId?:string;tenantId?:string;platform?:boolean})=>{
      const base={userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion};
      const token=signToken(scope?.platform ? {...base,sessionType:'platform'} :
        {...base,sessionType:'module',moduleId:scope?.moduleId??'hoa-property-management',tenantId:scope?.tenantId??tenantId});
      return app.inject({url:path,method:payload?'POST':'GET',payload,cookies:{[SESSION_COOKIE_NAME]:token}});
    };
    const result=async(call:ReturnType<typeof request>,status:number)=>{
      const response=await call;
      assert.equal(response.statusCode,status,response.body);
      assert.equal(response.headers['cache-control'],'private, no-store');
      return response.json();
    };
    assert.equal(standard.hasRoute({method:'POST',url:entry}),false);
    const packetId=randomUUID(),secondPacket=randomUUID();
    const chart=[{id:'roof',normalSide:'debit'},{id:'repairs',normalSide:'debit'},{id:'payable',normalSide:'credit'}];
    await databasePool.query(`INSERT INTO property_journal_pilot.evidence
      (tenant_id,packet_id,revision,fund_id,period_id,chart_version,chart)
      VALUES($1,$2,2,'reserve','2026-12',3,$4),($1,$3,2,'reserve','2026-12',3,$4)`,
      [tenantId,packetId,secondPacket,JSON.stringify(chart)]);
    const plan={packetId,revision:2,fundId:'reserve',periodId:'2026-12',chartVersion:3,requestId:randomUUID(),confirmed:true,
      lines:[{accountId:'roof',side:'debit',cents:1200},{accountId:'repairs',side:'debit',cents:300},
        {accountId:'payable',side:'credit',cents:1500}]};
    await result(request(preparer,entry,{...plan,lines:[{...plan.lines[0],name:'not accepted'},...plan.lines.slice(1)]}),400);
    await result(request(preparer,entry,plan,{platform:true}),404);
    await result(request(reviewer,entry,plan),404);
    await result(request(preparer,entry,plan,{moduleId:'not-hoa'}),403);
    await result(request(preparer,entry,{...plan,fundId:'operating'}),404);
    const opened=(await result(request(preparer,entry,plan),200)).proposal;
    const path=entry+'/'+opened.proposalId;
    await result(request(preparer,path),404);
    await result(request(admin,path,undefined,{platform:true}),404);
    await result(request(other,path),404);
    await result(request(outsider,path,undefined,{tenantId:outsider.currentTenantId}),404);
    const {preview}=await result(request(reviewer,path),200);
    assert.equal(preview.proposalId,opened.proposalId);
    assert.equal(preview.packetId,packetId);
    assert.equal(preview.revision,2);
    assert.equal(preview.balancedCents,1500);
    assert.equal(preview.lines.length,3);
    const command={requestId:randomUUID(),confirmed:true,revision:2,packetId};
    await result(request(preparer,path+'/review',command),404);
    await result(request(reviewer,path+'/review',{...command,revision:1}),404);
    const holds=Array.from({length:2},()=>result(request(reviewer,path+'/review',command),200));
    const [first,replay]=await Promise.all(holds);
    assert.deepEqual(first,replay);
    assert.equal(first.receipt.state,'reviewed-not-posted');
    assert.deepEqual(await result(request(preparer,path),200),first);
    assert.deepEqual(await result(request(reviewer,path),200),first);
    await result(request(reviewer,path+'/review',{...command,requestId:randomUUID()}),404);
    const second=(await result(request(preparer,entry,{...plan,packetId:secondPacket,requestId:randomUUID()}),200)).proposal;
    const secondPath=entry+'/'+second.proposalId;
    await result(request(reviewer,secondPath),200);
    await databasePool.query('UPDATE property_journal_pilot.evidence SET current=false WHERE tenant_id=$1 AND packet_id IN ($2,$3)',
      [tenantId,packetId,secondPacket]);
    await result(request(reviewer,secondPath),404);
    await result(request(reviewer,secondPath+'/review',{...command,packetId:secondPacket,requestId:randomUUID()}),404);
    const history=await result(request(preparer,path),200);
    assert.deepEqual(history,{receipt:{...first.receipt,state:'historical-not-posted'}});
    await databasePool.query("UPDATE property_journal_pilot.members SET active=false WHERE tenant_id=$1 AND user_id=$2",[tenantId,reviewer.id]);
    await result(request(reviewer,path),404);
    assert.equal((await databasePool.query('SELECT count(*)::int AS n FROM property_journal_pilot.reviews')).rows[0].n,1);
  }finally{
    await Promise.all([app.close(),standard.close()]);
    await closeDatabasePool();
  }
});
