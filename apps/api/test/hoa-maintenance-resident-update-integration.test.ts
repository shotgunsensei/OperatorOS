import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool} from '../src/db.js';
import {moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {inArray} from 'drizzle-orm';
import {signToken} from '../src/lib/auth.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed original reviewer explicitly publishes only neutral repair status from exact accepted evidence and current resident grant',async()=>{
  await ensureSchemaReady();
  const people=await Promise.all(Array.from({length:5},()=>createTestUser()));
  const [owner,reviewer,officer,resident,outsider]=people,tenant=owner.currentTenantId,slug='hoa-property-management';
  const root='/v1/modules/'+slug,base=root+'/maintenance-handoffs',cases=root+'/private-cases',app=Fastify();let moduleId:string|undefined;
  try{
    moduleId=(await createTestModule(slug)).id;
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,officer,resident].map(user=>({tenantId:tenant,userId:user.id,role:user===resident?'member' as const:'admin' as const})));
    await db.insert(tenantUserModuleAccess).values([reviewer,officer,resident].map(user=>({tenantId:tenant,userId:user.id,moduleId:moduleId!,accessLevel:'user' as const})));
    const [unit]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',status:'active',data:{propertyName:'Synthetic property',unitCode:'TEST-1'}}).returning();
    await app.register(cookie);await registerModuleShellRoutes(app,{OPERATOROS_HOA_MAINTENANCE_HANDOFF_ENABLED:'1'});await app.ready();
    const call=(method:'GET'|'PUT'|'PATCH',url:string,user=owner,payload?:object,scope=tenant)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':scope}});
    const checked=async(method:'GET'|'PUT'|'PATCH',url:string,expected:number,user=owner,payload?:object,scope=tenant)=>{
      const response=await call(method,url,user,payload,scope);assert.equal(response.statusCode,expected,response.body);return response.json();};
    const grant=cases+'/residency/'+unit.id+'/'+resident.id;await checked('PUT',grant,200,owner,{active:true});
    const caseId=randomUUID(),casePath=cases+'/'+caseId,privateBody='Private resident report about fictional latch.',privateNote='Private board note that must never be visible to resident.';
    await checked('PUT',casePath,201,resident,{unitId:unit.id,description:privateBody});
    await checked('PUT',casePath+'/reviewer',200,owner,{expectedVersion:1,reviewerId:reviewer.id});
    const original='Initial resident-facing status';await checked('PATCH',casePath+'/review',200,reviewer,{expectedVersion:2,status:'under_review',residentUpdate:original,internalNote:privateNote});
    const source=(await checked('GET',base,200,reviewer)).sources[0],handoffId=randomUUID(),path=base+'/'+handoffId;
    const dueOn=new Date().toISOString().slice(0,10);
    await checked('PUT',path,201,reviewer,{caseId,sourceVersion:source.version,sourceDigest:source.digest,replacesId:null,title:'Synthetic latch check',scope:'Inspect the exterior latch.',dueOn,assigneeId:officer.id,sourceConfirmed:true});
    const update=path+'/resident-update';await checked('GET',update,404,reviewer);
    const evidence=await checked('PUT',path+'/evidence',200,officer,{reference:'PRIVATE-EVIDENCE-REF',note:'Private work evidence note.'});
    await checked('PUT',path+'/finish',200,reviewer,{snapshotDigest:evidence.snapshotDigest,outcome:'accepted',reason:'Private manager acceptance reason.',internalOnlyConfirmed:true});
    const retained=await checked('GET',path,200,reviewer);assert.equal(retained.residentUpdateAvailable,true);
    await checked('GET',update,404,owner);await checked('GET',update,404,officer);await checked('GET',update,403,resident);await checked('GET',update,404,outsider,undefined,outsider.currentTenantId);
    assert.equal((await checked('GET',casePath,200,resident)).update,original); // internal acceptance alone is never visible
    const pre=await checked('GET',update,200,reviewer);assert.equal(pre.state,'ready');assert.equal(pre.sourceVersion,3);
    assert.equal(pre.preview,original+'\nManagement reviewed the internal maintenance evidence. Your report remains under review.');
    assert.ok(!JSON.stringify(pre).includes(privateNote)&&!JSON.stringify(pre).includes(privateBody)&&!JSON.stringify(pre).includes('PRIVATE-EVIDENCE-REF'));
    const input={sourceVersion:3,snapshotDigest:pre.snapshotDigest,reviewDigest:pre.reviewDigest,residentVisibleConfirmed:true};
    await checked('PUT',update,400,reviewer,{...input,residentVisibleConfirmed:false});await checked('PUT',update,409,reviewer,{...input,reviewDigest:'0'.repeat(64)});
    await checked('PUT',grant,200,owner,{active:false});await checked('PUT',update,404,reviewer,input);await checked('GET',casePath,404,resident);
    await checked('PUT',grant,200,owner,{active:true});await checked('PUT',update,409,reviewer,input); // changed grant lifecycle requires fresh preview
    const fresh=await checked('GET',update,200,reviewer);assert.notEqual(fresh.reviewDigest,pre.reviewDigest);
    const next={...input,reviewDigest:fresh.reviewDigest};
    const both=await Promise.all([call('PUT',update,reviewer,next),call('PUT',update,reviewer,next)]);
    assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201],both.map(r=>r.body).join(' '));assert.deepEqual(both[0].json(),both[1].json());
    const receipt=both[0].json();assert.equal(receipt.publishedVersion,4);assert.equal(receipt.current,true);assert.equal(receipt.state,'published');
    assert.deepEqual(await checked('GET',update,200,reviewer),receipt);
    const publicCase=await checked('GET',casePath,200,resident);assert.deepEqual(publicCase,{id:caseId,status:'under_review',version:4,update:fresh.preview});
    const internal=await checked('GET',casePath+'/review',200,reviewer);assert.equal(internal.internalNote,privateNote);assert.equal(internal.description,privateBody);
    assert.deepEqual((await checked('GET',path,200,reviewer)).handoff,retained.handoff);
    assert.equal((await databasePool.query<{n:number}>(`SELECT count(*)::int AS n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_maintenance_resident_update_v1'`,[tenant])).rows[0].n,1);
    assert.equal((await databasePool.query<{n:number}>(`SELECT count(*)::int AS n FROM hoa_case_audit WHERE tenant_id=$1 AND case_id=$2 AND case_version=4 AND event='review_updated'`,[tenant,caseId])).rows[0].n,1);
    await checked('PATCH',casePath+'/review',200,reviewer,{expectedVersion:4,status:'under_review',residentUpdate:'Later authorized status',internalNote:privateNote});
    assert.equal((await checked('GET',update,200,reviewer)).current,false);
    assert.equal((await checked('PUT',update,200,reviewer,next)).current,false); // no overwrite of later status
    assert.equal((await checked('GET',casePath,200,resident)).update,'Later authorized status');
    await checked('PUT',grant,200,owner,{active:false});await checked('GET',update,404,reviewer);await checked('PUT',update,404,reviewer,next);
  }finally{
    await app.close();
    for(const table of ['hoa_maintenance_handoffs','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals'])await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[[tenant,outsider.currentTenantId]]);
    await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,[tenant,outsider.currentTenantId]));
    for(const person of people.reverse())await cleanupUser(person.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();
  }
});
