import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {SESSION_COOKIE_NAME} from '../../../../packages/auth/index.js';
import {db,databasePool} from '../../src/db.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../../src/schema.js';
import {signToken} from '../../src/lib/auth.js';
import {deleteFoodRegisterTenantData} from '../../src/lib/industry/food-register-lifecycle.js';
import {registerModuleShellRoutes} from '../../src/routes/module-shell-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';

await ensureSchemaReady();
const {applyOperatorOSDatabaseRelease}=await import('../../src/lib/database-release.js');await applyOperatorOSDatabaseRelease();
const owner=await createTestUser(),clerk=await createTestUser(),manager=await createTestUser(),foreign=await createTestUser(),tenant=owner.currentTenantId,slug='food-truck-ops';
const inquiry=randomUUID(),quote=randomUUID(),app=Fastify(),root='/v1/modules/'+slug+'/register/catering';
let moduleId:string|undefined,closing:Promise<void>|undefined;
const stop=()=>closing??=(async()=>{await app.close();await db.transaction(tx=>deleteFoodRegisterTenantData(tx,tenant));
  await cleanupUser(clerk.id);await cleanupUser(manager.id);await cleanupUser(foreign.id);await cleanupUser(owner.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();})();
process.on('SIGTERM',()=>void stop().catch(()=>{process.exitCode=1;}));
try{
  moduleId=(await createTestModule(slug)).id;
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:clerk.id,role:'member'},{tenantId:tenant,userId:manager.id,role:'admin'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'},{tenantId:tenant,userId:manager.id,moduleId,accessLevel:'manager'}]);
  process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED='1';
  await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
  const signed=(user:typeof owner,scope=tenant)=>signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'module',tenantId:scope,moduleId:slug});
  const session=signed(owner);
  async function call(method:'GET'|'PUT',path:string,status:number,payload?:object,user=owner,scope=tenant){
    const r=await app.inject({method,url:root+path,payload,headers:{cookie:SESSION_COOKIE_NAME+'='+signed(user,scope),'x-tenant-id':scope}});
    assert.equal(r.statusCode,status,r.body);assert.equal(r.headers['cache-control'],'no-store');return r.json();
  }
  const future=(hours:number)=>new Date(Math.ceil((Date.now()+hours*3600_000)/60_000)*60_000).toISOString();
  const serviceAt=future(48),prepDueAt=future(46);
  await call('PUT','/'+inquiry,201,{reference:'SYN-PREP-BATCH',serviceAt,headcount:16});
  await call('PUT','/'+inquiry+'/approval',201,{requestId:quote,managerApproved:true,prepDueAt,lines:[
    {item:'Soup & bread',lane:'hot',quantity:12,unitCents:1250},{item:'Tea',lane:'cold',quantity:4,unitCents:375},
    {item:'Included labels',lane:'pack',quantity:1,unitCents:0},
  ]});
  const source=await call('GET','/'+inquiry,200);assert.equal(source.quote.requestId,quote);assert.equal(source.quote.subtotalCents,16500);
  await call('GET','/'+inquiry,403,undefined,clerk);await call('GET','/'+inquiry,404,undefined,foreign,foreign.currentTenantId);
  await call('GET','/'+randomUUID(),404);
  const prep='/'+inquiry+'/quotes/'+quote+'/prep-readiness';
  await call('PUT',prep+'/1/'+randomUUID(),201,{state:'shortage',revision:0,shortfall:5});
  const stale={lines:[{lineNo:1,revision:0,planned:12,ready:6},{lineNo:2,revision:0,planned:4,ready:4}]};
  await call('PUT',prep+'/measured-batch/'+randomUUID(),409,stale);
  const initial=await call('GET',prep,200);
  assert.equal(initial.lines[0].review.revision,1);assert.equal(initial.lines[1].review,null);
  const station=randomUUID();
  await call('PUT',prep+'/2/'+randomUUID(),201,{state:'ready',revision:0});
  await call('PUT',prep+'/3/'+randomUUID(),201,{state:'ready',revision:0});
  const stationResult=await app.inject({method:'PUT',url:'/v1/modules/'+slug+'/register/stations/'+station,payload:{label:'Receiving truck',cashierId:clerk.id},
    headers:{cookie:SESSION_COOKIE_NAME+'='+session,'x-tenant-id':tenant}});
  assert.equal(stationResult.statusCode,201,stationResult.body);
  const snapshot=async()=>({inquiries:(await db.execute(sql`SELECT to_jsonb(i) AS row FROM food_catering_inquiries i WHERE tenant_id=${tenant} ORDER BY id`)).rows,
    quotes:(await db.execute(sql`SELECT to_jsonb(q) AS row FROM food_catering_quotes q WHERE tenant_id=${tenant} ORDER BY inquiry_id`)).rows,
    orders:(await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM food_register_orders WHERE tenant_id=${tenant}`)).rows[0].n});
  const before=await snapshot();
  const url=await app.listen({host:'127.0.0.1',port:0});
  process.stdout.write('catering-batch-ready '+JSON.stringify({url,tenant,session,cookieName:SESSION_COOKIE_NAME,inquiry,quote,station,clerkSession:signed(clerk),managerSession:signed(manager),foreignSession:signed(foreign,foreign.currentTenantId),foreignTenant:foreign.currentTenantId})+'\n');
  process.on('message',message=>{
        if(message==='verify')void snapshot().then(async current=>{
      assert.deepEqual(current,before);
      const handoffs=(await db.execute<{lineNo:number;ready:number;shortfall:number;stamp:string}>(sql`SELECT line_no AS "lineNo",ready_units AS ready,shortfall,recorded_at::text AS stamp
        FROM food_catering_prep_handoffs WHERE tenant_id=${tenant} ORDER BY line_no`)).rows;
      assert.deepEqual(handoffs.map(r=>[r.lineNo,r.ready,r.shortfall]),[[1,7,5],[2,4,0]]);
      assert.equal(handoffs[0].stamp,handoffs[1].stamp);process.send?.({verified:true});
    }).catch(()=>process.send?.({verified:false}));
    if(message==='shutdown')void stop().then(()=>{process.disconnect?.();}).catch(()=>{process.exitCode=1;process.disconnect?.();});
  });
}catch(error){await stop();throw error;}
