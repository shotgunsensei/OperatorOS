import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { and,eq } from 'drizzle-orm';
import { db } from '../src/db.js';
import { tenantUsers } from '../src/schema.js';
import { cleanupUser,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerDormantChurchCareInvitationRehearsal } from './fixtures/church-care-invitation-rehearsal-routes.js';

const base='/v1/modules/church-ops/industry-operations/care-invitation-rehearsal';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
test('Dormant signed care invite requires the exact adult and reviewer, erases rehearsal evidence at deadline',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-care-invitation-fixture-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const app=Fastify(),dark=Fastify();
  const actors:Actor[]=[];
  const actor=async()=>{const record=await createTestUser();actors.push(record);return record;};
  let now=Date.parse('2027-01-10T14:00:00Z');
  try{
    const coordinator=await actor(),adult=await actor(),otherAdult=await actor(),reviewer=await actor(),teamLeader=await actor(),foreign=await actor();
    const tenant=coordinator.currentTenantId;
    await db.insert(tenantUsers).values([adult,otherAdult,reviewer,teamLeader].map(user=>({
      tenantId:tenant,userId:user.id,role:user.id===teamLeader.id?'admin' as const:'member' as const,
    })));
    await app.register(cookie);
    const config={syntheticOnly:true,tenantId:tenant,coordinators:[coordinator.id],adults:[adult.id,otherAdult.id],reviewers:[reviewer.id]};
    await registerDormantChurchCareInvitationRehearsal(dark,config,()=>now,{});
    assert.equal((await dark.inject({method:'POST',url:base+'/invite'})).statusCode,404);
    const lab=await registerDormantChurchCareInvitationRehearsal(app,config,()=>now);
    assert.ok(lab);
    const request=(path:string,user?:Actor,body?:Record<string,unknown>)=>app.inject({
      method:body?'POST':'GET',url:base+path,payload:body,headers:user?{authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      }),'x-tenant-id':user.id===foreign.id?foreign.currentTenantId:tenant}:{},
    });
    function check(r:{statusCode:number;body:string;json:()=>any},code:number){assert.equal(r.statusCode,code,r.body);return r.json();}
    const data={adultId:adult.id,reviewerId:reviewer.id,reviewEndsAt:new Date(now+3_600_000).toISOString(),
      eraseAt:new Date(now+7_200_000).toISOString()};
    check(await request('/invite',teamLeader,data),404);
    check(await request('/invite',coordinator,{...data,comment:'DO NOT STORE'}),400);
    const id=check(await request('/invite',coordinator,data),201).invitation.id;
    check(await request('/reviewer/'+id),401);
    check(await request('/reviewer/'+id,reviewer),404);
    check(await request('/adult/'+id,otherAdult),404);
    check(await request('/adult/'+id,foreign),404);
    const consent='/adult/'+id+'/consent';
    check(await request(consent,coordinator,{choice:'grant',expectedVersion:1}),404);
    check(await request(consent,adult,{choice:'grant',expectedVersion:1}),200);
    check(await request('/reviewer/'+id,teamLeader),404);
    const active=await request('/reviewer/'+id,reviewer);
    assert.equal(active.headers['cache-control'],'private, no-store');
    assert.deepEqual(Object.keys(check(active,200).envelope).sort(),['id','receipt','reviewEndsAt','version']);
    const choice={expectedVersion:2,code:'staff-reviewed'};
    const contenders=await Promise.all([request('/reviewer/'+id+'/review',reviewer,choice),
      request('/reviewer/'+id+'/review',reviewer,{...choice,code:'closed-no-action'})]);
    assert.deepEqual(contenders.map(r=>r.statusCode).sort(),[200,409]);
    check(await request(consent,adult,{choice:'withdraw',expectedVersion:3}),200);
    check(await request('/reviewer/'+id,reviewer),404);
    const expiring=check(await request('/invite',coordinator,data),201).invitation.id;
    check(await request('/adult/'+expiring+'/consent',adult,{choice:'grant',expectedVersion:1}),200);
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,reviewer.id)));
    const denied=await request('/reviewer/'+expiring,reviewer);
    assert.ok([403,404].includes(denied.statusCode),denied.body);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:reviewer.id,role:'member'});
    now=Date.parse(data.reviewEndsAt);
    check(await request('/reviewer/'+expiring,reviewer),404);
    check(await request('/adult/'+expiring,adult),200);
    now=Date.parse(data.eraseAt);
    assert.equal(lab.sweep(),2);
    assert.equal(lab.count(),0);
    check(await request('/adult/'+expiring,adult),404);
  }finally{
    await app.close();await dark.close();
    for(const user of actors.reverse())await cleanupUser(user.id);
  }
});
