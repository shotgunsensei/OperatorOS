import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { and,eq,inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { moduleWorkflowItems,tenantModules,tenantUserModuleAccess,tenantUsers,users } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerChurchDurableCareRehearsal } from '../src/routes/church-durable-care-rehearsal-routes.js';

const path='/v1/modules/church-ops/industry-operations/private-adult-care-rehearsal';
type Account=Awaited<ReturnType<typeof createTestUser>>;
test('Signed synthetic care checks the exact original consent principals and fails closed across suspension, membership and identity changes',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-durable-care-dummy-disposable-only';
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const {signToken}=await import('../src/lib/auth.js');
  let app=Fastify();
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const disabled=Fastify(),overlap=Fastify();
  const accounts:Account[]=[];
  const make=async()=>{const account=await createTestUser();accounts.push(account);return account;};
  let now=Date.parse('2027-01-10T14:00:00Z'),tenant:string|undefined;
  try{
    const coordinator=await make(),adult=await make(),otherAdult=await make(),steward=await make(),replacement=await make(),witness=await make(),leader=await make(),foreign=await make();
    tenant=coordinator.currentTenantId;
    fixture=await createTestModule('church-ops');
    await db.insert(tenantModules).values({tenantId:tenant,moduleId:fixture.id,status:'enabled',source:'admin',allowAllMembers:false});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,moduleId:fixture.id,userId:leader.id,accessLevel:'manager'});
    const config={syntheticOnly:true,tenantId:tenant,coordinatorIds:[coordinator.id],adultIds:[adult.id,otherAdult.id],
      stewardIds:[steward.id,replacement.id],witnessIds:[witness.id]};
    await db.insert(tenantUsers).values([adult,otherAdult,steward,replacement,witness,leader].map(user=>({
      tenantId:coordinator.currentTenantId,userId:user.id,role:user.id===leader.id?'admin' as const:'member' as const,
    })));
    await registerIndustryOperationsRoutes(disabled);
    await registerChurchDurableCareRehearsal(disabled,config,{},()=>now);
    await registerChurchDurableCareRehearsal(overlap,{...config,witnessIds:[steward.id]},process.env,()=>now);
    assert.equal((await disabled.inject({method:'POST',url:path+'/invite'})).statusCode,404);
    assert.equal((await overlap.inject({method:'POST',url:path+'/invite'})).statusCode,404);
    const start=async()=>{
      await app.register(cookie);
      await registerIndustryOperationsRoutes(app);
      const runtime=await registerChurchDurableCareRehearsal(app,config,process.env,()=>now);
      assert.ok(runtime);
      await app.ready();
      return runtime;
    };
    await start();
    const request=(suffix:string,user?:Account,payload?:Record<string,unknown>,conditional?:{'if-none-match'?:string;'if-modified-since'?:string})=>app.inject({
      method:payload?'POST':'GET',url:path+suffix,headers:user?{
        authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
        'x-tenant-id':user.id===foreign.id?foreign.currentTenantId:coordinator.currentTenantId,...conditional,
      }:{},...(payload?{payload}:{}),
    });
    function check(r:{statusCode:number;body:string;json:()=>any},expected:number){assert.equal(r.statusCode,expected,r.body);return r.json();}
    const input={adultId:adult.id,stewardId:steward.id,witnessId:witness.id,
      consentExpiresAt:new Date(now+3600_000).toISOString(),eraseAt:new Date(now+7200_000).toISOString()};
    check(await request('/invite',leader,input),404);
    check(await request('/invite',coordinator,{...input,description:'NEVER STORED'}),400);
    const invited=check(await request('/invite',coordinator,input),201).envelope;
    const id='/'+invited.id;
    check(await request(id),401);
    check(await request(id,leader),404);
    check(await request(id,foreign),404);
    check(await request(id,otherAdult),404);
    check(await request(id,steward),404);
    check(await request(id,witness),404);
    check(await request(id+'/consent',coordinator,{expectedVersion:1,decision:'grant',stewardId:steward.id,witnessId:witness.id,explicitSharing:true}),404);
    const granted=check(await request(id+'/consent',adult,{expectedVersion:1,decision:'grant',stewardId:steward.id,witnessId:witness.id,explicitSharing:true}),200).envelope;
    const command={expectedVersion:granted.version,code:'staff-review-finished'};
    check(await request(id+'/resolve',witness,command),404);
    const competing=await Promise.all([request(id+'/resolve',steward,command),request(id+'/resolve',steward,command)]);
    assert.deepEqual(competing.map(r=>r.statusCode).sort(),[201,409]);
    const proposal=competing.find(r=>r.statusCode===201)!.json().envelope;
    const review={expectedVersion:proposal.version,dispositionId:proposal.disposition.id,decision:'return-for-review',confirmed:true};
    check(await request(id+'/witness',steward,review),404);
    check(await request(id+'/witness',witness,{...review,dispositionId:crypto.randomUUID()}),409);
    const returned=check(await request(id+'/witness',witness,review),200).envelope;
    assert.equal(returned.status,'returned');
    const move={expectedVersion:returned.version,replacementStewardId:replacement.id,reason:'staff-unavailable'};
    check(await request(id+'/transfer',steward,move),404);
    check(await request(id+'/transfer',leader,move),404);
    const moved=check(await request(id+'/transfer',coordinator,move),201);
    check(await request(id,steward),404);
    check(await request(id,replacement),404);
    check(await request(id,witness),404);
    const sharing=check(await request(id,adult),200).envelope.sharing;
    assert.deepEqual(sharing.pendingTransfer,{id:moved.transferId,stewardId:replacement.id});
    const share={expectedVersion:moved.version,transferId:moved.transferId,decision:'grant',
      replacementStewardId:replacement.id,witnessId:witness.id,explicitSharing:true};
    check(await request(id+'/transfer-consent',otherAdult,share),404);
    check(await request(id+'/transfer-consent',coordinator,share),404);
    check(await request(id+'/transfer-consent',adult,{...share,replacementStewardId:steward.id}),409);
    const renewedPair=await Promise.all([request(id+'/transfer-consent',adult,share),request(id+'/transfer-consent',adult,share)]);
    assert.deepEqual(renewedPair.map(r=>r.statusCode).sort(),[200,409]);
    const renewed=renewedPair.find(r=>r.statusCode===200)!.json().envelope;
    check(await request(id,steward),404);
    const nextSteward=check(await request(id,replacement),200).envelope;
    assert.equal(nextSteward.disposition,null);
    assert.equal(check(await request(id,witness),200).envelope.disposition,null);
    check(await request(id+'/witness',witness,{...review,expectedVersion:renewed.version}),409);
    const ready=check(await request(id+'/resolve',replacement,{expectedVersion:renewed.version,code:'closed-no-action'}),201).envelope;
    const accepted=check(await request(id+'/witness',witness,{expectedVersion:ready.version,
      dispositionId:ready.disposition.id,decision:'accept',confirmed:true}),200).envelope;
    assert.equal(accepted.status,'closed');
    assert.ok(accepted.disposition.witness.id);
    await app.close();app=Fastify();
    const maintenance=await start();
    const reopening=await request(id,witness);
    assert.equal(reopening.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(reopening,200).envelope,accepted);
    assert.doesNotMatch(reopening.body,/adultId|stewardId|witnessId|NEVER STORED/);
    assert.equal(reopening.body.includes(adult.id),false);
    const own=check(await request(id,adult),200).envelope;
    assert.equal(own.disposition,undefined);
    check(await request(id+'/consent',adult,{expectedVersion:accepted.version,decision:'withdraw'}),200);
    check(await request(id,witness),404);
    check(await request(id,steward),404);
    check(await request(id,replacement),404);
    const counted=async()=>await db.select({id:moduleWorkflowItems.id,status:moduleWorkflowItems.status}).from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,coordinator.currentTenantId),eq(moduleWorkflowItems.moduleSlug,'church-private-care-rehearsal'),
      inArray(moduleWorkflowItems.itemType,['industry_v1:church_care_rehearsal_invite','industry_v1:church_care_rehearsal_disposition',
        'industry_v1:church_care_rehearsal_witness','industry_v1:church_care_rehearsal_transfer']),
    )).orderBy(moduleWorkflowItems.id);
    async function conditionalDenied(url:string,who:Account,before:{headers:Record<string,unknown>;body:string},envelopeId:string){
      assert.equal(before.headers['cache-control'],'private, no-store');
      assert.equal(before.headers.etag,undefined);
      assert.equal(before.headers['last-modified'],undefined);
      assert.ok(before.body.includes(envelopeId));
      const retained=await counted();
      const conditions=[{'if-none-match':'*'},{'if-modified-since':new Date(now+60_000).toUTCString()}];
      for(const headers of conditions){
        const response=await request(url,who,undefined,headers);
        const denied=check(response,404);
        assert.equal(response.headers['cache-control'],'private, no-store');
        assert.equal(response.headers.etag,undefined);
        assert.equal(response.headers['last-modified'],undefined);
        assert.equal(Object.hasOwn(denied,'envelope'),false);
        assert.equal(response.body.includes(envelopeId),false);
      }
      assert.deepEqual(await counted(),retained,'denial must not rewrite or delete retained private history');
    }
    await conditionalDenied(id,witness,reopening,invited.id);
    assert.equal((await counted()).length,7); // old dispositions/witnesses and versioned transition kept private
    const declined=check(await request('/invite',coordinator,input),201).envelope;
    const declinedId='/'+declined.id;
    const grantedForDecline=check(await request(declinedId+'/consent',adult,{expectedVersion:1,decision:'grant',
      stewardId:steward.id,witnessId:witness.id,explicitSharing:true}),200).envelope;
    const pendingDecline=check(await request(declinedId+'/transfer',coordinator,{...move,expectedVersion:grantedForDecline.version}),201);
    const refuseTransfer={expectedVersion:pendingDecline.version,transferId:pendingDecline.transferId,decision:'decline'};
    assert.equal(check(await request(declinedId+'/transfer-consent',adult,refuseTransfer),200).state,'sharing-ended');
    check(await request(declinedId+'/transfer-consent',adult,refuseTransfer),404);
    check(await request(declinedId,steward),404);
    check(await request(declinedId,replacement),404);
    check(await request(declinedId,witness),404);
    const expiring=check(await request('/invite',coordinator,input),201).envelope;
    check(await request('/'+expiring.id+'/consent',adult,{expectedVersion:1,decision:'grant',stewardId:steward.id,witnessId:witness.id,explicitSharing:true}),200);
    const beforeExpiry=await request('/'+expiring.id,witness);
    check(beforeExpiry,200);
    now=Date.parse(input.consentExpiresAt);
    check(await request('/'+expiring.id,witness),404);
    await conditionalDenied('/'+expiring.id,witness,beforeExpiry,expiring.id);
    assert.equal(await maintenance.purgeExpired(),0);
    now=Date.parse(input.eraseAt);
    assert.equal(await maintenance.purgeExpired(),11);
    assert.deepEqual(await counted(),[]);
    check(await request(id,adult),404);

    const originalDeadline=new Date(now+7_200_000).toISOString();
    const freshUntil=new Date(now+3_600_000).toISOString();
    async function freshConsent(){
      const created=check(await request('/invite',coordinator,{...input,consentExpiresAt:freshUntil,eraseAt:originalDeadline}),201).envelope;
      const path='/'+created.id;
      const granted=check(await request(path+'/consent',adult,{expectedVersion:created.version,decision:'grant',
        stewardId:steward.id,witnessId:witness.id,explicitSharing:true}),200).envelope;
      return {path,granted};
    }
    const activeCase=await freshConsent();
    check(await request(activeCase.path,steward),200);
    check(await request(activeCase.path,witness),200);
    await db.update(users).set({status:'suspended'}).where(eq(users.id,adult.id));
    check(await request(activeCase.path,steward),404);
    check(await request(activeCase.path,witness),404);
    check(await request(activeCase.path+'/resolve',steward,{expectedVersion:activeCase.granted.version,code:'staff-review-finished'}),404);
    await db.update(users).set({status:'active',tokenVersion:adult.tokenVersion+1}).where(eq(users.id,adult.id));
    adult.tokenVersion++;
    check(await request(activeCase.path,witness),404); // old consent does not return after a credential/security epoch change
    const selfAfterReset=check(await request(activeCase.path,adult),200).envelope;
    assert.equal(selfAfterReset.consentExpiresAt,freshUntil);
    check(await request(activeCase.path+'/consent',adult,{expectedVersion:selfAfterReset.version,decision:'withdraw'}),200);

    const witnessCase=await freshConsent();
    const seen=check(await request(witnessCase.path+'/resolve',steward,{expectedVersion:witnessCase.granted.version,code:'closed-no-action'}),201).envelope;
    assert.ok(seen.disposition.id);
    const generic='/v1/modules/church-ops/industry-operations';
    const managerHeaders={authorization:'Bearer '+signToken({userId:leader.id,email:leader.email,role:leader.role,
      tokenVersion:leader.tokenVersion,sessionType:'platform'}),'x-tenant-id':coordinator.currentTenantId};
    const genericList=await app.inject({method:'GET',url:generic,headers:managerHeaders});
    const rows=check(genericList,200).records;
    assert.ok(Array.isArray(rows));
    assert.doesNotMatch(genericList.body,/closed-no-action|church_care_rehearsal|stewardConsentToken/);
    assert.ok(!rows.some((row:{id:string})=>row.id===seen.disposition.id||row.id===seen.id));
    check(await app.inject({method:'PATCH',url:generic+'/'+seen.disposition.id,headers:managerHeaders,
      payload:{status:'completed',expectedVersion:1}}),404);
    check(await request(witnessCase.path,leader),404);
    assert.equal(disabled.hasRoute({method:'GET',url:path+'/:id'}),false);
    assert.equal(disabled.hasRoute({method:'POST',url:path+'/invite'}),false);
    await db.update(users).set({tokenVersion:witness.tokenVersion+1}).where(eq(users.id,witness.id));
    witness.tokenVersion++;
    check(await request(witnessCase.path,steward),404);
    check(await request(witnessCase.path,witness),404);
    check(await request(witnessCase.path+'/witness',witness,{expectedVersion:seen.version,
      dispositionId:seen.disposition.id,decision:'accept',confirmed:true}),404);

    const membershipCase=await freshConsent();
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,coordinator.currentTenantId),eq(tenantUsers.userId,adult.id)));
    check(await request(membershipCase.path,steward),404);
    await db.insert(tenantUsers).values({tenantId:coordinator.currentTenantId,userId:adult.id,role:'member'});
    check(await request(membershipCase.path,witness),404);
    check(await request(membershipCase.path,adult),404);
    assert.equal(await maintenance.purgeExpired(),0); // denial never rewrites or advances the retained evidence/deadline
    assert.equal((await counted()).length,4);
    now=Date.parse(originalDeadline);
    assert.equal(await maintenance.purgeExpired(),4);
    assert.equal(await maintenance.purgeExpired(),0);
    assert.deepEqual(await counted(),[]);
  }finally{
    await app.close();await disabled.close();await overlap.close();
    if(tenant)await db.delete(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
      inArray(moduleWorkflowItems.itemType,['industry_v1:church_care_rehearsal_invite','industry_v1:church_care_rehearsal_disposition',
        'industry_v1:church_care_rehearsal_witness','industry_v1:church_care_rehearsal_transfer'])));
    if(tenant&&fixture){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.moduleId,fixture.id)));
      await db.delete(tenantModules).where(and(eq(tenantModules.tenantId,tenant),eq(tenantModules.moduleId,fixture.id)));
      await cleanupModule(fixture.id);
    }
    for(const account of accounts.reverse())await cleanupUser(account.id);
  }
});
