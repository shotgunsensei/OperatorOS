import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {eq} from 'drizzle-orm';
import {assertDisposableDatabaseEnvironment} from '../../../scripts/parity/lib/database.mjs';
import {db} from '../src/db.js';
import {users} from '../src/schema.js';
import {cleanupUser,createTestUser,ensureSchemaReady} from './_setup.js';

const registry=JSON.parse(readFileSync(new URL('../../../config/operatoros-module-registry.json',import.meta.url),'utf8')) as
  Array<{ moduleId:string; productionBaseUrl:string; enabled:boolean }>;
const modules=registry.filter(row=>row.enabled&&row.moduleId!=='operatoros');

test('global logout revokes every issued module session without affecting another account',async()=>{
  assertDisposableDatabaseEnvironment(process.env);
  await ensureSchemaReady();
  assert.equal(modules.length,14);
  assert.equal(new Set(modules.map(row=>row.moduleId)).size,14);
  const Fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {registerAuthRoutes}=await import('../src/routes/auth-routes.js');
  const {signToken}=await import('../src/lib/auth.js');
  const app=Fastify();
  const owners:Awaited<ReturnType<typeof createTestUser>>[]=[];
  try{
    await app.register(cookie);
    await registerAuthRoutes(app);
    await app.ready();
    const actor=await createTestUser();owners.push(actor);
    const other=await createTestUser();owners.push(other);
    const issue=(account:typeof actor,tokenVersion:number,moduleId?:string)=>signToken({
      userId:account.id,email:account.email,role:account.role,tokenVersion,
      ...(moduleId?{sessionType:'module' as const,moduleId,tenantId:account.currentTenantId}:{sessionType:'platform' as const}),
    });
    const appHost='app.operatoros.net',authHost='auth.operatoros.net';
    const ownerSessions=[
      {host:appHost,token:issue(actor,actor.tokenVersion)},
      {host:authHost,token:issue(actor,actor.tokenVersion)},
      ...modules.map(row=>({host:new URL(row.productionBaseUrl).hostname,moduleId:row.moduleId,token:issue(actor,actor.tokenVersion,row.moduleId)})),
    ];
    const unrelated={host:appHost,token:issue(other,other.tokenVersion)};
    const me=({host,token}:{host:string;token:string})=>app.inject({
      method:'GET',url:'/v1/auth/me',headers:{host,authorization:'Bearer '+token},
    });
    for(const session of ownerSessions){
      const active=await me(session);
      assert.equal(active.statusCode,200,session.host);
      assert.equal(active.json().session.type,'moduleId'in session?'module':'platform',session.host);
    }
    assert.equal((await me(unrelated)).statusCode,200);
    const logout=await app.inject({
      method:'POST',url:'/v1/auth/logout-all',
      headers:{host:appHost,cookie:'operatoros_session='+ownerSessions[0].token},
      payload:{},
    });
    assert.equal(logout.statusCode,200);
    assert.deepEqual(logout.json(),{ok:true,revokedAllSessions:true});
    assert.match(String(logout.headers['set-cookie']),/operatoros_session=;/);
    assert.doesNotMatch(String(logout.headers['set-cookie']),/\bDomain=/i);
    const [after]=await db.select({version:users.tokenVersion}).from(users).where(eq(users.id,actor.id));
    assert.equal(after.version,actor.tokenVersion+1);
    for(const session of ownerSessions){
      const stale=await me(session);
      assert.equal(stale.statusCode,401,session.host);
      assert.equal(stale.json().code,'TOKEN_REVOKED',session.host);
    }
    assert.equal((await me(unrelated)).statusCode,200);
    assert.equal((await me({host:appHost,token:issue(actor,after.version)})).statusCode,200);
  }finally{
    await app.close();
    for(const user of owners.reverse())await cleanupUser(user.id);
  }
});
