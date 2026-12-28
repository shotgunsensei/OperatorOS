import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet purpose contacts disclose only during the exact assigned current visit, with expiry and revocation',async()=>{
  await ensureSchemaReady();
  const priorKey=process.env.PET_VISIT_CONTACT_KEY;
  delete process.env.PET_VISIT_CONTACT_KEY;
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,workerAccount,otherWorker]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},
      {tenantId,userId:workerAccount.id,role:'member'},{tenantId,userId:otherWorker.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,actor:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,actor,
      {expectedVersion:row.version,...payload}),200);
    const household=await post('household','Synthetic home',{handoff:'PRIVATE household data'});
    const otherHouse=await post('household','Unrelated home',{handoff:'Unrelated data'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const date=new Date().toISOString().slice(0,10);
    const worker=await post('worker_qualification','Assigned account',{workerId:workerAccount.id,effectiveFrom:date,validThrough:date});
    const booked=await post('service_booking','Synthetic appointment',{petId:pet.id,date,startTime:'09:00',duration:30,
      staff:workerAccount.name,location:'PRIVATE location',instruction:'PRIVATE note',followUp:'',workerQualificationId:worker.id});
    const arrived=await patch(booked,workerAccount,{status:'arrived'});
    const endpoint=ops+'/visit-contacts',pair={petId:pet.id,householdId:household.id};
    const url=endpoint+'?'+new URLSearchParams(pair);
    const expiry=new Date(Date.now()+86400000).toISOString(),emergency='+12025550100',pickup='+12025550101';
    const authorization={...pair,action:'issue',purpose:'emergency',phone:emergency,consentVerified:true,expiresAt:expiry};
    const reveal={action:'reveal',visitId:arrived.id,expectedVersion:arrived.version,purpose:'emergency',neededNow:true};
    assert.equal(check(await req('GET',url),200).enabled,false);
    check(await req('POST',endpoint,manager,authorization),503);
    process.env.PET_VISIT_CONTACT_KEY=Buffer.alloc(32,37).toString('base64');
    check(await req('POST',endpoint,workerAccount,authorization),404);
    check(await req('POST',endpoint,manager,{...authorization,consentVerified:false}),400);
    check(await req('POST',endpoint,manager,{...authorization,householdId:otherHouse.id}),404);
    check(await req('POST',endpoint,manager,{...authorization,expiresAt:new Date(Date.now()-60000).toISOString()}),409);
    check(await req('POST',endpoint,manager,authorization),201);
    check(await req('POST',endpoint,manager,authorization),409);
    check(await req('POST',endpoint,manager,{...authorization,purpose:'pickup',phone:pickup}),201);
    const metadata=await req('GET',url),entries=check(metadata,200).contacts;
    assert.equal(metadata.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(metadata.body,/1202555010|encryptedPhone|nonce|PRIVATE/);
    check(await req('GET',url,workerAccount),404);
    check(await req('POST',endpoint,manager,reveal),404);
    check(await req('POST',endpoint,otherWorker,reveal),404);
    check(await req('POST',endpoint,otherManager,reveal,otherManager.currentTenantId),404);
    assert.ok([403,404].includes((await req('POST',endpoint,viewer,reveal)).statusCode));
    check(await req('POST',endpoint,workerAccount,{...reveal,neededNow:false}),400);
    check(await req('POST',endpoint,workerAccount,{...reveal,expectedVersion:booked.version}),404);
    const viaModule=(data:Record<string,unknown>)=>app.inject({method:'POST',url:endpoint,payload:data,headers:{
      'x-tenant-id':tenantId,authorization:'Bearer '+signToken({userId:workerAccount.id,email:workerAccount.email,role:workerAccount.role,
        tokenVersion:workerAccount.tokenVersion,sessionType:'module',tenantId,moduleId:'pet-service-manager'})}});
    const result=await viaModule(reveal),em=check(result,200);
    assert.deepEqual(Object.keys(em).sort(),['phone','purpose','visibleMs']);
    assert.equal(em.phone,emergency);
    assert.equal(result.headers['cache-control'],'private, no-store');
    assert.ok(em.visibleMs>0&&em.visibleMs<=30000);
    assert.equal(check(await viaModule({...reveal,purpose:'pickup'}),200).phone,pickup);
    let emergencyRecord=entries.find((row:any)=>row.purpose==='emergency');
    const pickupRecord=entries.find((row:any)=>row.purpose==='pickup');
    for(const who of [manager,workerAccount]){
      const plain=await req('GET',ops,who);
      check(plain,200);assert.doesNotMatch(plain.body,/1202555010|encryptedPhone|private_purpose_contact/);
    }
    check(await req('PATCH',ops+'/'+emergencyRecord.contactId,manager,{expectedVersion:1,title:'Unauthorized generic edit'}),404);
    const [encrypted]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,emergencyRecord.contactId));
    assert.match(String(encrypted.data.encryptedPhone),/^[A-Za-z0-9+/]+={0,2}$/);
    assert.doesNotMatch(JSON.stringify(encrypted.data),/12025550100/);
    check(await req('POST',endpoint,manager,{...pair,action:'revoke',purpose:'pickup',contactId:emergencyRecord.contactId,expectedVersion:1}),404);
    const oldId=emergencyRecord.contactId,newPhone='+12025550102';
    const replace={...authorization,action:'replace',contactId:oldId,expectedVersion:emergencyRecord.version,phone:newPhone};
    check(await req('POST',endpoint,workerAccount,replace),404);
    check(await req('POST',endpoint,manager,{...replace,expectedVersion:2}),409);
    check(await req('POST',endpoint,manager,{...replace,consentVerified:false}),400);
    const originalKey=process.env.PET_VISIT_CONTACT_KEY;
    delete process.env.PET_VISIT_CONTACT_KEY;
    check(await req('POST',endpoint,manager,replace),503);
    process.env.PET_VISIT_CONTACT_KEY=originalKey;
    assert.equal(check(await viaModule(reveal),200).phone,emergency);
    const replaced=check(await req('POST',endpoint,manager,replace),201);
    assert.equal(replaced.replacesContactId,oldId);
    check(await req('POST',endpoint,manager,replace),409);
    const reopened=await req('GET',url);
    assert.doesNotMatch(reopened.body,/1202555010|encryptedPhone|nonce/);
    emergencyRecord=check(reopened,200).contacts.find((row:any)=>row.purpose==='emergency');
    assert.equal(emergencyRecord.contactId,replaced.contactId);
    assert.equal(emergencyRecord.replacesContactId,oldId);
    const [oldContact]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,oldId));
    assert.equal(oldContact.status,'revoked');assert.equal(oldContact.data.encryptedPhone,undefined);
    assert.equal(oldContact.data.replacedByContactId,replaced.contactId);
    assert.equal(check(await viaModule(reveal),200).phone,newPhone);
    assert.equal(check(await viaModule({...reveal,purpose:'pickup'}),200).phone,pickup);

    const revoke={...pair,action:'revoke',purpose:'emergency',contactId:emergencyRecord.contactId,expectedVersion:1};
    const savedKey=process.env.PET_VISIT_CONTACT_KEY;
    delete process.env.PET_VISIT_CONTACT_KEY;
    check(await req('POST',endpoint,manager,revoke),200);
    check(await req('POST',endpoint,manager,revoke),200);
    process.env.PET_VISIT_CONTACT_KEY=savedKey;
    check(await viaModule(reveal),404);
    const [revoked]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,emergencyRecord.contactId));
    assert.equal(revoked.status,'revoked');assert.equal(revoked.data.encryptedPhone,undefined);
    const [timed]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,arrived.id));
    await db.update(moduleWorkflowItems).set({data:{...timed.data,actualArrivedAt:new Date(Date.now()-4*3600000).toISOString()}})
      .where(eq(moduleWorkflowItems.id,arrived.id));
    check(await viaModule({...reveal,purpose:'pickup'}),404);
    await db.update(moduleWorkflowItems).set({data:timed.data}).where(eq(moduleWorkflowItems.id,arrived.id));
    const [storedPickup]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,pickupRecord.contactId));
    await db.update(moduleWorkflowItems).set({data:{...storedPickup.data,expiresAt:new Date(Date.now()-60000).toISOString()}})
      .where(eq(moduleWorkflowItems.id,pickupRecord.contactId));
    check(await viaModule({...reveal,purpose:'pickup'}),404);
    await patch(arrived,workerAccount,{status:'completed',data:{followUp:'PRIVATE care note'}});
    check(await viaModule({...reveal,purpose:'pickup'}),404);
    const audited=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.action,'pet_private_contact_revealed')));
    assert.equal(audited.length,5);assert.doesNotMatch(JSON.stringify(audited),/1202555010|PRIVATE/);
  }finally{
    if(priorKey===undefined)delete process.env.PET_VISIT_CONTACT_KEY;else process.env.PET_VISIT_CONTACT_KEY=priorKey;
    await app.close();
    const ids=people.map(person=>person.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
