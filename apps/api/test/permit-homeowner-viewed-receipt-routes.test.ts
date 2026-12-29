import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('PW10 signed viewed-only receipt restricted to one exact current homeowner grant and released display',async()=>{
 await ensureSchemaReady();
 const fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default,{signToken}=await import('../src/lib/auth.js');
 const app=fastify(),actors:Awaited<ReturnType<typeof createTestUser>>[]=[],slug='permit-warranty';
 const base='/v1/modules/'+slug,ownerPath='/homeowner-schedules/viewed-receipt';let module:Awaited<ReturnType<typeof createTestModule>>|undefined;
 try{
  for(let i=0;i<4;i++)actors.push(await createTestUser());
  const [manager,viewer,neighbor,foreign]=actors,tenant=manager.currentTenantId;
  process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_PILOT_TENANT_ID=tenant;process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED='1';
  module=await createTestModule(slug);await db.insert(tenantModules).values([manager,foreign].map(u=>({tenantId:u.currentTenantId,moduleId:module!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUsers).values([viewer,neighbor].map(u=>({tenantId:tenant,userId:u.id,role:'viewer' as const})));
  await db.insert(tenantUserModuleAccess).values([viewer,neighbor].map(u=>({tenantId:tenant,userId:u.id,moduleId:module!.id,accessLevel:'none' as const})));
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');await app.register(cookie);await registerIndustryOperationsRoutes(app);await app.ready();
  const request=(u:typeof manager,method:'GET'|'POST'|'PATCH',url:string,payload?:object,org=tenant)=>app.inject({method,url:base+url,payload,headers:{authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':org}});
  const ok=async(p:ReturnType<typeof request>,code=200)=>{const r=await p;assert.equal(r.statusCode,code,r.body);return r.json();};
  const today=new Date().toISOString().slice(0,10),project=await ok(request(manager,'POST','/industry-operations',{kind:'project',title:'PRIVATE JOB',data:{site:'PRIVATE STREET',owner:'PRIVATE OWNER',targetDate:today}}),201);
  const task=await ok(request(manager,'POST','/industry-operations',{kind:'crew_milestone',title:'PRIVATE CREW',data:{projectId:project.id,crew:'PRIVATE STAFF',workArea:'PRIVATE AREA',start:today,due:today,blocker:'',completed:'',completionNote:'',proofRef:''}}),201);
  const stage='/projects/'+project.id+'/homeowner-schedule-stage',release=stage+'/release',review=()=>request(manager,'GET',release+'?recipientId='+viewer.id),managerPath=release+'/viewed-receipt';
  const stageInput={requestId:randomUUID(),expectedProjectVersion:project.version,previousDraftId:null,confirmed:true,entries:[{milestoneId:task.id,expectedVersion:task.version,label:'Kitchen schedule',selectionPrompt:'Choose fixture finish'}]};
  const saved=(await ok(request(manager,'POST',stage,stageInput),201)).draft;
  const v=await ok(review());assert.equal(v.state,'available');
  const grantInput={action:'release',recipientId:viewer.id,membershipId:v.recipient.membershipId,accessId:v.recipient.accessId,draftId:saved.id,draftSha256:saved.sha256,priorGrantId:null,confirmed:true};
  const grant=(await ok(request(manager,'POST',release,grantInput))).grantId;
  const display=(await ok(request(viewer,'GET','/homeowner-schedules'))).grants[0].preview;
  const digest=createHash('sha256').update(JSON.stringify([grant,display.display.map((i:{label:string;selectionPrompt:string;plannedStart:string;plannedThrough:string})=>[i.label,i.selectionPrompt,i.plannedStart,i.plannedThrough]),display.documents.map((i:{label:string;availability:string})=>[i.label,i.availability])])).digest('hex');
  const query='?grantId='+grant,managerQuery=query+'&recipientId='+viewer.id;
  const before=await ok(request(viewer,'GET',ownerPath+query));assert.deepEqual(before,{grantId:grant,displayDigest:digest,receipt:null});
  assert.deepEqual(await ok(request(manager,'GET',managerPath+managerQuery)),before);
  const command={grantId:grant,displayDigest:digest,confirmedViewed:true};
  assert.equal((await request(neighbor,'GET',ownerPath+query)).statusCode,404);assert.equal((await request(neighbor,'POST',ownerPath,command)).statusCode,404);
  assert.equal((await request(viewer,'POST',ownerPath,{...command,displayDigest:'0'.repeat(64)})).statusCode,409);
  assert.ok([403,404].includes((await request(foreign,'GET',ownerPath+query,undefined,foreign.currentTenantId)).statusCode));
  const race=await Promise.all([request(viewer,'POST',ownerPath,command),request(viewer,'POST',ownerPath,command)]);assert.deepEqual(race.map(r=>r.statusCode),[200,200]);assert.deepEqual(race[0].json(),race[1].json());
  const response=await request(viewer,'GET',ownerPath+query);assert.equal(response.headers['cache-control'],'private, no-store');assert.equal(response.statusCode,200);const receipt=response.json();assert.ok(receipt.receipt.id);assert.deepEqual(Object.keys(receipt).sort(),['displayDigest','grantId','receipt']);assert.deepEqual(Object.keys(receipt.receipt).sort(),['id','viewedAt']);assert.doesNotMatch(response.body,/PRIVATE|membershipId|draftId|projectId|recipientId/);
  assert.deepEqual(await ok(request(manager,'GET',managerPath+managerQuery)),receipt);
  const grantView=(await ok(request(viewer,'GET','/homeowner-schedules'))).grants[0],option=grantView.changeOptions[0];
  const grouped={grantId:grant,confirmed:true,items:[
   {requestId:randomUUID(),itemIndex:0,itemDigest:option.itemDigest,kind:'date_review',requestedValue:new Date(Date.now()+86400000).toISOString().slice(0,10)},
   {requestId:randomUUID(),itemIndex:0,itemDigest:option.itemDigest,kind:'selection_review',requestedValue:'Brushed nickel'}]};
  const change='/homeowner-schedules/change-requests';
  assert.equal((await request(neighbor,'POST',change,grouped)).statusCode,404);
  assert.equal((await request(viewer,'POST',change,{...grouped,items:[grouped.items[0],{...grouped.items[1],itemDigest:'f'.repeat(64)}]})).statusCode,409);
  assert.deepEqual((await ok(request(viewer,'GET','/homeowner-schedules'))).grants[0].changeRequests,[]);
  const persisted=await ok(request(viewer,'POST',change,grouped));assert.equal(persisted.requests.length,2);
  assert.deepEqual(await ok(request(viewer,'POST',change,grouped)),persisted);
  const readback=(await ok(request(viewer,'GET','/homeowner-schedules'))).grants[0].changeRequests;
  assert.equal(readback.length,2);assert.ok(readback.every((r:{status:string})=>r.status==='pending'));
  assert.doesNotMatch(JSON.stringify(readback),/PRIVATE|membershipId|draftId|projectId|recipientId/);
  const native=(await ok(request(manager,'GET','/industry-operations'))).records;assert.equal(native.find((r:{id:string})=>r.id===task.id).version,task.version);assert.doesNotMatch(JSON.stringify(native),/private_homeowner_schedule_viewed_receipt/);
  await ok(request(manager,'POST',release,{action:'revoke',recipientId:viewer.id,grantId:grant,expectedVersion:1,confirmed:true}));assert.equal((await request(viewer,'GET',ownerPath+query)).statusCode,404);assert.equal((await request(viewer,'POST',ownerPath,command)).statusCode,404);assert.equal((await request(viewer,'POST',change,grouped)).statusCode,404);
  const newGrant=(await ok(request(manager,'POST',release,{...grantInput,priorGrantId:grant}))).grantId;assert.notEqual(newGrant,grant);
  const renewed=await ok(request(viewer,'GET',ownerPath+'?grantId='+newGrant));assert.equal(renewed.receipt,null);assert.notEqual(renewed.displayDigest,digest);
  await ok(request(manager,'PATCH','/industry-operations/'+task.id,{expectedVersion:task.version,data:{due:new Date(Date.now()+86400000).toISOString().slice(0,10)}}));
  assert.equal((await request(viewer,'POST',ownerPath,{grantId:newGrant,displayDigest:renewed.displayDigest,confirmedViewed:true})).statusCode,404);
  const count=await db.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.itemType,'industry_v1:private_homeowner_schedule_viewed_receipt')));assert.equal(count.length,1);
  const off=fastify();delete process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED;await off.register(cookie);await registerIndustryOperationsRoutes(off);await off.ready();assert.equal(off.hasRoute({method:'GET',url:base+ownerPath}),false);await off.close();
 }finally{
  await app.close();const ids=actors.map(u=>u.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}
  for(const user of [...actors].reverse())await cleanupUser(user.id);if(module)await cleanupModule(module.id);
 }
});
