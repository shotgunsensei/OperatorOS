import assert from 'node:assert/strict';
import test from 'node:test';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
import {makeSyntheticCreditAccountingFixture as install,syntheticCreditAccountingPath as path} from './fixtures/consignment-synthetic-credit-accounting.js';

test('signed disposable credit issue, concurrent redemption, replay and exact full compensating reversal',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='synthetic-accounting-disposable-only';
  const users:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:FastifyInstance|undefined,empty:FastifyInstance|undefined,moduleId:string|undefined;
  let dispose:(()=>Promise<void>)|undefined;
  try{
    const owner=await createTestUser();users.push(owner);
    const cashier=await createTestUser();users.push(cashier);
    const viewer=await createTestUser();users.push(viewer);
    const outsider=await createTestUser();users.push(outsider);
    const reviewer=await createTestUser();users.push(reviewer);
    const tenantId=owner.currentTenantId,buyer='SYNTH-BUYER-0001',second='SYNTH-BUYER-0002';
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([cashier,viewer,reviewer].map(u=>({tenantId,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId,userId:cashier.id,moduleId:mod.id,accessLevel:'user'},
      {tenantId,userId:viewer.id,moduleId:mod.id,accessLevel:'viewer'},
      {tenantId,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const auth=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await auth.registerModuleShellRoutes(app);
    empty=Fastify();await install(empty);await empty.ready();
    assert.equal((await empty.inject({method:'POST',url:path,payload:{}})).statusCode,404);
    const begin={customer:buyer,action:'issue',cents:2001,reference:'SYNTH-ISSUE-0001',reversalOf:null,reviewed:true};
    const proof={tenantId,customer:buyer,reference:begin.reference,cents:begin.cents,classification:'synthetic_only' as const,verified:true as const};
    ({dispose}=await install(app,{enabled:true,syntheticOnly:true,tenantId,
      authorizedCustomer:scope=>scope.tenantId===tenantId&&[buyer,second].includes(scope.customer),
      issueProof:scope=>scope.tenantId===tenantId&&scope.reference===proof.reference?proof:null}));
    await app.ready();
    const send=(payload:object,who=owner,target=tenantId,tail='')=>app!.inject({method:'POST',url:path+tail,payload,headers:{
      authorization:'Bearer '+signToken({userId:who.id,email:who.email,role:who.role,tokenVersion:who.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':target,
    }});
    const check=(payload:object,who=reviewer)=>send(payload,who,tenantId,'/approve');
    const native=()=>db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenantId));
    const before=await native();
    const pending={...begin,approvalId:null};
    const approveIssue={...begin,executorId:owner.id};
    assert.equal((await app.inject({method:'POST',url:path,payload:pending})).statusCode,401);
    assert.equal((await send(pending,cashier)).statusCode,403);
    assert.equal((await send(pending,viewer)).statusCode,403);
    assert.equal((await send(pending,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await send(pending)).statusCode,409);
    assert.equal((await check(approveIssue,cashier)).statusCode,403);
    assert.equal((await check(approveIssue,owner)).statusCode,400);
    assert.equal((await check({...approveIssue,customer:second})).statusCode,409);
    assert.equal((await check({...approveIssue,cents:1.1})).statusCode,400);
    assert.equal((await check({...approveIssue,cents:2000})).statusCode,409);
    assert.equal((await check({...approveIssue,reference:'SYNTH-NO-PROOF'})).statusCode,409);
    const accepted=await Promise.all([check(approveIssue),check(approveIssue)]);
    assert.deepEqual(accepted.map(r=>r.statusCode).sort(),[200,201],accepted.map(r=>r.body).join(' '));
    assert.deepEqual(accepted[0].json(),accepted[1].json());
    const issue={...begin,approvalId:accepted[0].json().id};
    assert.equal((await send(issue,reviewer)).statusCode,409);
    assert.equal((await send({...issue,customer:'SYNTH-UNKNOWN-CARE'})).statusCode,404);
    assert.equal((await send({...issue,customer:second})).statusCode,409);
    assert.equal((await send({...issue,cents:2000})).statusCode,409);
    const issued=await Promise.all([send(issue),send(issue)]);
    assert.deepEqual(issued.map(r=>r.statusCode).sort(),[200,201],issued.map(r=>r.body).join(' '));
    assert.deepEqual(issued[0].json(),issued[1].json());
    assert.equal(issued[0].json().syntheticBalanceAfterReceipt,2001);
    assert.equal(issued[0].headers['cache-control'],'no-store');

    const debit={...begin,action:'redeem',cents:1600,reference:'SYNTH-REDEEM-0001',approvalId:null};
    const alt={...debit,reference:'SYNTH-REDEEM-0002'};
    assert.equal((await send(debit,viewer)).statusCode,403);
    assert.equal((await send({...debit,customer:second},cashier)).statusCode,409);
    const race=await Promise.all([send(debit,cashier),send(alt,cashier)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409],race.map(r=>r.body).join(' '));
    const index=race.findIndex(r=>r.statusCode===201),winning=[debit,alt][index];
    const redeemed=race[index].json();
    assert.equal(redeemed.syntheticBalanceAfterReceipt,401);
    assert.equal((await send(winning,cashier)).json().id,redeemed.id);
    assert.equal((await send(winning)).statusCode,409); // same reference, different actor
    assert.equal((await send({...winning,cents:1599},cashier)).statusCode,409);
    assert.equal((await send({...winning,reference:begin.reference},cashier)).statusCode,409);
    const {approvalId:unused,...originalFacts}=winning;
    assert.equal(unused,null);
    const reverseFacts={...originalFacts,action:'reverse',reference:'SYNTH-REVERSE-0001',reversalOf:redeemed.id};
    const approveReverse={...reverseFacts,executorId:owner.id};
    assert.equal((await send({...reverseFacts,approvalId:null},cashier)).statusCode,403);
    assert.equal((await check({...approveReverse,customer:second})).statusCode,409);
    assert.equal((await check({...approveReverse,reversalOf:issued[0].json().id})).statusCode,409);
    assert.equal((await check({...approveReverse,cents:1599})).statusCode,409);
    const reversedApproval=await check(approveReverse);
    assert.equal(reversedApproval.statusCode,201,reversedApproval.body);
    const unrelatedApproval=await check({...approveReverse,reference:'SYNTH-DOUBLE-UNDO'});
    assert.equal(unrelatedApproval.statusCode,201,unrelatedApproval.body);
    const reverse={...reverseFacts,approvalId:reversedApproval.json().id};
    assert.equal((await send(reverse,reviewer)).statusCode,409);
    assert.equal((await send({...reverse,approvalId:unrelatedApproval.json().id})).statusCode,409);
    const compensated=await Promise.all([send(reverse),send(reverse)]);
    assert.deepEqual(compensated.map(r=>r.statusCode).sort(),[200,201],compensated.map(r=>r.body).join(' '));
    assert.deepEqual(compensated[0].json(),compensated[1].json());
    assert.equal(compensated[0].json().syntheticBalanceAfterReceipt,2001);
    assert.equal((await send({...reverse,reference:'SYNTH-DOUBLE-UNDO',approvalId:unrelatedApproval.json().id})).statusCode,409);
    assert.equal((await send(winning,cashier)).json().syntheticBalanceAfterReceipt,401);
    const final=await send({...winning,cents:2001,reference:'SYNTH-FINAL-REDEEM'},cashier);
    assert.equal(final.statusCode,201,final.body);
    assert.deepEqual(final.json(),{id:final.json().id,action:'redeem',cents:2001,reference:'SYNTH-FINAL-REDEEM',reversalOf:null,
      syntheticBalanceAfterReceipt:0,nativeTenderChanged:false,consignorLiabilityChanged:false,fundsMoved:false});
    assert.deepEqual(await native(),before);
  }finally{
    await app?.close();await empty?.close();await dispose?.();
    const ids=users.map(user=>user.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(users[0])await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,users[0].currentTenantId),inArray(tenantUsers.userId,users.slice(1).map(u=>u.id))));
    for(const user of users)await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
