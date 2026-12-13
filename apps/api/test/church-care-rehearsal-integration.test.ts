import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { db } from '../src/db.js';
import { tenantUsers } from '../src/schema.js';
import { cleanupUser,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerDormantChurchCareRehearsal } from './fixtures/church-care-rehearsal.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
type Options=NonNullable<Parameters<typeof registerDormantChurchCareRehearsal>[1]>;
type Transaction=Parameters<Parameters<Options['store']['atomic']>[1]>[0];
type Header=Parameters<Transaction['insert']>[0];
type Receipt=Parameters<Transaction['recordReceipt']>[1];
const base='/v1/modules/church-ops/industry-operations/care-rehearsal';

test('Dormant care rehearsal denies before receipt access; explicit disposition and withdrawal are exact and private',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-care-rehearsal-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const app=Fastify(),dark=Fastify();
  const actors:Actor[]=[];
  const actor=async()=>{const result=await createTestUser();actors.push(result);return result;};
  const role=new Map<string,'coordinator'|'steward'>(),headers=new Map<string,Header>(),receipts=new Map<string,Receipt>();
  const counts={header:0,receipt:0};
  let now=Date.parse('2027-01-10T14:00:00Z');
  let next:Promise<unknown>=Promise.resolve();
  const store:Options['store']={
    atomic<T>(id:string,handle:(tx:Transaction)=>Promise<T>){
      const transaction=next.then(()=>handle({
        async careOptInRole(userId){return role.get(id+':'+userId)??null;},
        async header(key){counts.header++;const h=headers.get(id+':'+key);return h?{...h}:undefined;},
        async insert(h){assert.equal(h.tenantId,id);headers.set(id+':'+h.id,{...h});},
        async withdraw(h,version){assert.equal(h.tenantId,id);headers.set(id+':'+h.id,{...h,version,consent:'withdrawn',expiresAt:null});},
        async receipt(key){counts.receipt++;return receipts.get(id+':'+key);},
        async recordReceipt(h,r){
          assert.equal(h.tenantId,id);assert.ok(!receipts.has(id+':'+h.id));
          receipts.set(id+':'+h.id,{...r});headers.set(id+':'+h.id,{...h,version:r.version});
        },
      }));
      next=transaction.catch(()=>undefined);
      return transaction;
    },
  };
  try{
    const coordinator=await actor(),steward=await actor(),otherSteward=await actor(),generic=await actor(),foreign=await actor();
    const tenant=coordinator.currentTenantId,foreignTenant=foreign.currentTenantId;
    await db.insert(tenantUsers).values([steward,otherSteward,generic].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    role.set(tenant+':'+coordinator.id,'coordinator');
    role.set(tenant+':'+steward.id,'steward');
    role.set(tenant+':'+otherSteward.id,'steward');
    role.set(foreignTenant+':'+foreign.id,'coordinator');
    await registerDormantChurchCareRehearsal(dark);
    assert.equal((await dark.inject({method:'GET',url:base+'/a'})).statusCode,404);
    await app.register(cookie);
    await registerDormantChurchCareRehearsal(app,{syntheticOnly:true,allowTenants:new Set([tenant,foreignTenant]),store,now:()=>now});
    const token=(user:Actor,sessionType:'platform'|'module'='platform')=>'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType,
      ...(sessionType==='module'?{moduleId:'church-ops',tenantId:tenant}:{}),
    });
    const request=(method:'GET'|'POST',path:string,user?:Actor,payload?:Record<string,unknown>,state?:'module')=>app.inject({
      method,url:base+path,payload,headers:user?{'x-tenant-id':user.id===foreign.id?foreignTenant:tenant,authorization:token(user,state)}:{},
    });
    const read=(id:string,user?:Actor,state?:'module')=>request('GET','/'+id,user,undefined,state);
    const respond=(id:string,user:Actor,payload:Record<string,unknown>)=>request('POST','/'+id+'/decision',user,payload);
    function check(r:{statusCode:number;body:string;json:()=>any},code:number){assert.equal(r.statusCode,code,r.body);return r.json();}
    const body={consent:'granted',stewardId:steward.id,expiresAt:new Date(now+3_600_000).toISOString()};
    check(await request('POST','',generic,body),404);
    check(await request('POST','',coordinator,{...body,notes:'NEVER STORED'}),400);
    check(await request('POST','',coordinator,{...body,stewardId:foreign.id}),404);
    const denied=check(await request('POST','',coordinator,{consent:'declined'}),201);
    assert.equal(denied.consent,'declined');
    const granted=check(await request('POST','',coordinator,body),201);
    const protectedStart=counts.receipt;
    const headerStart=counts.header;
    check(await read(granted.id),401);
    check(await read(granted.id,generic),404);
    check(await read(granted.id,coordinator,'module'),404);
    assert.equal(counts.header,headerStart);
    check(await read(granted.id,otherSteward),404);
    check(await read(granted.id,foreign),404);
    check(await read(denied.id,coordinator),404);
    assert.equal(counts.receipt,protectedStart);
    const initial=await read(granted.id,steward);
    assert.equal(initial.headers['cache-control'],'no-store');
    assert.deepEqual(Object.keys(check(initial,200)).sort(),['consent','disposition','expiresAt','id','version']);
    const first={action:'record-internal-disposition',expectedVersion:1,code:'staff-reviewed'};
    check(await respond(granted.id,coordinator,first),404);
    check(await respond(granted.id,steward,{...first,notes:'NO DETAILS'}),400);
    const contenders=await Promise.all([respond(granted.id,steward,first),
      respond(granted.id,steward,{...first,code:'closed-no-action'})]);
    assert.deepEqual(contenders.map(r=>r.statusCode).sort(),[200,409]);
    const winner=contenders.find(r=>r.statusCode===200)!.json().disposition;
    const original=check(await read(granted.id,coordinator),200);
    assert.deepEqual(original.disposition,winner);
    const sinceOptOut=counts.receipt;
    role.delete(tenant+':'+steward.id);
    check(await read(granted.id,steward),404);
    assert.equal(counts.receipt,sinceOptOut);
    role.set(tenant+':'+steward.id,'steward');
    const withdrawn=check(await respond(granted.id,coordinator,{action:'withdraw',expectedVersion:2}),200);
    assert.equal(withdrawn.consent,'withdrawn');
    check(await read(granted.id,coordinator),404);
    check(await read(granted.id,steward),404);
    check(await respond(granted.id,steward,{...first,expectedVersion:3}),404);
    assert.equal(counts.receipt,sinceOptOut);
    assert.deepEqual(receipts.get(tenant+':'+granted.id),winner);
    const expiring=check(await request('POST','',coordinator,body),201);
    now=Date.parse(body.expiresAt);
    check(await read(expiring.id,steward),404);
    check(await respond(expiring.id,steward,first),404);
    assert.equal(counts.receipt,sinceOptOut);
  }finally{
    await app.close();await dark.close();
    for(const user of actors.reverse())await cleanupUser(user.id);
  }
});
