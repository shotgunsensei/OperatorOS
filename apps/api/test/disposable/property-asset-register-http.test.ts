import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {inArray} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {databasePool,db} from '../../src/db.js';
import {moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';
import {applyPropertyCasesSchema} from '../../src/lib/industry/property-cases-db.js';

const slug='hoa-property-management',base='/v1/modules/'+slug+'/industry-operations';
type User=Awaited<ReturnType<typeof createTestUser>>;
test('signed manager registers and retires a verified shared-area asset after actual native work',async()=>{
  const target=new URL(databasePool.options.connectionString??'');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(target.hostname));
  assert.ok(/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(target.pathname.slice(1))&&!target.search&&!target.hash);
  const safety=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1 AND
    (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,[target.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await ensureSchemaReady();await applyPropertyCasesSchema(databasePool);
  const users:User[]=[],tenants:string[]=[],modules:string[]=[];
  let app:FastifyInstance|undefined;
  try{
    for(let i=0;i<4;i++)users.push(await createTestUser());
    const [manager,staff,portal,outsider]=users,tenant=manager.currentTenantId;
    tenants.push(tenant,outsider.currentTenantId);
    const module=await createTestModule(slug);modules.push(module.id);
    await db.insert(tenantUsers).values([staff,portal].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUserModuleAccess).values([staff,portal].map(user=>({tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'user' as const})));
    const [area,unit,foreign]=await db.insert(moduleWorkflowItems).values([
      {tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Pool equipment room',status:'active',data:{propertyName:'Synthetic association',unitCode:'COMMON POOL'}},
      {tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Other unit',status:'active',data:{propertyName:'Synthetic association',unitCode:'TEST-2'}},
      {tenantId:outsider.currentTenantId,createdByUserId:outsider.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Foreign unit',status:'active',data:{propertyName:'Other association',unitCode:'FOREIGN'}},
    ]).returning();
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const api=app;
    const signed=(user:User,tenantId=tenant)=>({authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':tenantId});
    const call=(method:'GET'|'POST'|'PATCH',path:string,user:User,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+portal.id,headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    const payload={kind:'property_asset',title:'Pool circulation pump',status:'active',data:{
      unitId:area.id,assetTag:'pump-01',locationKind:'common_area',locationDetail:'Pool equipment room',category:'plumbing',
      manufacturer:'Synthetic manufacturer',model:'Model Z',serialNumber:'PRIVATE-SERIAL-123',installedOn:'2026-01-01',
      condition:'attention',conditionNote:'Seal requires inspection',retiredReason:null,sourceConfirmed:true,
    }};
    assert.equal((await call('POST','',staff,payload)).statusCode,403);
    assert.equal((await call('POST','',manager,{...payload,data:{...payload.data,sourceConfirmed:false}})).statusCode,400);
    assert.equal((await call('POST','',manager,{...payload,data:{...payload.data,unitId:foreign.id}})).statusCode,404);
    const registered=await call('POST','',manager,payload);
    assert.equal(registered.statusCode,201,registered.body);
    const asset=registered.json();
    assert.equal(asset.data.assetTag,'PUMP-01');
    assert.equal((await call('POST','',manager,{...payload,data:{...payload.data,unitId:unit.id,assetTag:'PUMP-01'}})).statusCode,409);
    const visible=await call('GET','',staff);
    assert.equal(visible.statusCode,200,visible.body);
    assert.ok(visible.json().records.every((row:{kind:string})=>row.kind!=='property_asset'));
    assert.ok(!visible.body.includes('PRIVATE-SERIAL-123'));
    assert.equal((await call('GET','',portal)).statusCode,403);
    assert.equal((await call('PATCH','/'+asset.id,staff,{expectedVersion:asset.version,data:{condition:'good'}})).statusCode,404);
    assert.equal((await call('PATCH','/'+asset.id,manager,{expectedVersion:asset.version,data:{assetTag:'OTHER'}})).statusCode,409);
    const batchRow={title:'Synthetic second pump',assetTag:'BATCH-01',locationDetail:'Pool room',category:'plumbing',condition:'attention',manufacturer:null,model:null,serialNumber:null};
    const batch={requestId:randomUUID(),unitId:area.id,unitVersion:area.version,locationKind:'common_area',sourceConfirmed:true,rows:[batchRow,{...batchRow,title:'Synthetic filter',assetTag:'BATCH-02'}]};
    assert.equal((await call('POST','/asset-intake',staff,batch)).statusCode,403);
    assert.equal((await call('POST','/asset-intake',portal,batch)).statusCode,403);
    assert.equal((await call('POST','/asset-intake',manager,{...batch,unitVersion:area.version+1})).statusCode,409);
    assert.equal((await call('POST','/asset-intake',manager,{...batch,rows:[batchRow,{...batchRow,assetTag:'PUMP-01'}]})).statusCode,409);
    assert.equal((await call('GET','',manager)).json().records.some((r:any)=>r.data.assetTag==='BATCH-01'),false);
    const batchRace=await Promise.all([1,2].map(()=>call('POST','/asset-intake',manager,batch)));
    assert.deepEqual(batchRace.map(r=>r.statusCode).sort(),[200,201],batchRace.map(r=>r.body).join('\n'));assert.deepEqual(batchRace[0].json(),batchRace[1].json());
    const imported=batchRace[0].json().assets;assert.deepEqual(imported.map((r:any)=>r.assetTag),['BATCH-01','BATCH-02']);
    const actual=(await call('GET','',manager)).json().records;assert.ok(imported.every((r:any)=>actual.some((saved:any)=>saved.id===r.id&&saved.kind==='property_asset'&&saved.data.unitId===area.id&&saved.version===1)));
    assert.equal((await call('POST','/asset-intake',manager,{...batch,rows:[batchRow,{...batchRow,assetTag:'BATCH-03'}]})).statusCode,409);
    const multiLocationInventory={requestId:randomUUID(),sourceConfirmed:true,rows:[{...batchRow,assetTag:'MULTI-01',unitId:unit.id,unitVersion:unit.version,locationKind:'unit'},{...batchRow,assetTag:'MULTI-02',unitId:area.id,unitVersion:area.version,locationKind:'common_area'}]};
    assert.equal((await call('POST','/asset-intake/multi-location',staff,multiLocationInventory)).statusCode,403);
    assert.equal((await call('POST','/asset-intake/multi-location',manager,{...multiLocationInventory,rows:[multiLocationInventory.rows[0],{...multiLocationInventory.rows[1],unitVersion:99}]})).statusCode,409);
    assert.ok(!(await call('GET','',manager)).json().records.some((r:any)=>r.data.assetTag==='MULTI-01'));
    const multiLocationProof=await call('POST','/asset-intake/multi-location',manager,multiLocationInventory);assert.equal(multiLocationProof.statusCode,201,multiLocationProof.body);
    assert.deepEqual((await call('POST','/asset-intake/multi-location/recover',manager,multiLocationInventory)).json(),multiLocationProof.json());
    assert.equal((await call('POST','/asset-intake/multi-location',manager,{...multiLocationInventory,requestId:randomUUID()})).statusCode,409);
    const multiLocationRecords=(await call('GET','',manager)).json().records;
    for(const e of multiLocationInventory.rows){const r=multiLocationProof.json().assets.find((x:any)=>x.assetTag===e.assetTag);assert.equal(r.unitId,e.unitId);assert.equal(r.locationKind,e.locationKind);assert.equal(multiLocationRecords.find((x:any)=>x.id===r.id).data.unitId,e.unitId);}
    const multiInspectCommand={requestId:randomUUID(),observationsConfirmed:true,rows:multiLocationProof.json().assets.map((a:any,i:number)=>({assetId:a.id,assetVersion:a.version,unitId:a.unitId,unitVersion:a.unitVersion,condition:i===0?'attention':'good',note:i===0?'Fictional worn bearing observed during round.':'Fictional equipment condition observed as stable.',work:i===0?{priority:'planned',dueDate:'2026-12-30'}:null}))};
    assert.equal((await call('POST','/asset-intake/inspection-multi-location',staff,multiInspectCommand)).statusCode,403);
    assert.equal((await call('POST','/asset-intake/inspection-multi-location',manager,{...multiInspectCommand,rows:[multiInspectCommand.rows[0],{...multiInspectCommand.rows[1],assetVersion:99}]})).statusCode,409);
    assert.ok((await call('GET','',manager)).json().records.filter((r:any)=>multiInspectCommand.rows.some((a:any)=>a.assetId===r.id)).every((r:any)=>r.version===1));
    const multiInspectProof=await call('POST','/asset-intake/inspection-multi-location',manager,multiInspectCommand);assert.equal(multiInspectProof.statusCode,201,multiInspectProof.body);
    assert.deepEqual((await call('POST','/asset-intake/inspection-multi-location/recover',manager,multiInspectCommand)).json(),multiInspectProof.json());
    const multiInspectRecords=(await call('GET','',manager)).json().records;
    for(const e of multiInspectCommand.rows){const r=multiInspectProof.json().observations.find((x:any)=>x.assetId===e.assetId);assert.equal(r.unitId,e.unitId);assert.equal(r.afterVersion,2);assert.equal(r.note,e.note);if(e.work){const work=multiInspectRecords.find((x:any)=>x.id===r.workId);assert.equal(work.data.description,e.note);assert.equal(work.data.assetVersion,2);assert.equal(work.status,'reported');}else assert.equal(r.workId,null);}
    const correctedAsset=(await call('POST','',manager,{...payload,title:'Separate verified asset',data:{...payload.data,assetTag:'CORRECTION-01',serialNumber:null}})).json();
    const correction={expectedVersion:correctedAsset.version,data:{manufacturer:'Verified Maker',model:'Corrected model',serialNumber:'SYNTHETIC-NEW',installedOn:'2026-12-01'},propertyAssetCorrectionReason:'Verified original equipment label and installation record.'};
    assert.equal((await call('PATCH','/'+correctedAsset.id,staff,correction)).statusCode,404);
    assert.equal((await call('PATCH','/'+correctedAsset.id,manager,{expectedVersion:correctedAsset.version,data:correction.data})).statusCode,409);
    assert.equal((await call('PATCH','/'+correctedAsset.id,manager,{...correction,data:{...correction.data,condition:'good'}})).statusCode,409);
    const corrected=await call('PATCH','/'+correctedAsset.id,manager,correction);
    assert.equal(corrected.statusCode,200,corrected.body);
    assert.equal(corrected.json().data.serialNumber,'SYNTHETIC-NEW');assert.equal(corrected.json().data.assetTag,'CORRECTION-01');
    assert.equal((await call('PATCH','/'+correctedAsset.id,manager,correction)).statusCode,409);
    const evidence=await databasePool.query<{data:Record<string,string>}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_asset_metadata_correction_v1' AND data->>'assetId'=$2`,[tenant,correctedAsset.id]);
    assert.equal(evidence.rows.length,1);assert.equal(JSON.parse(evidence.rows[0].data.before).serialNumber,null);
    assert.equal(JSON.parse(evidence.rows[0].data.after).serialNumber,'SYNTHETIC-NEW');
    const inspected={requestId:randomUUID(),unitId:area.id,unitVersion:area.version,observationsConfirmed:true,rows:[{assetId:imported[0].id,assetVersion:1,condition:'good',note:'Verified stable pump operation.',work:null},{assetId:imported[1].id,assetVersion:1,condition:'attention',note:'Observed fictional pressure discrepancy.',work:{title:'Check filter pressure',description:'Inspect pressure discrepancy before next pool cycle.',priority:'planned',dueDate:'2026-12-30'}}]};
    assert.equal((await call('POST','/asset-intake/inspection',staff,inspected)).statusCode,403);
    assert.equal((await call('POST','/asset-intake/inspection',manager,{...inspected,rows:[inspected.rows[0],{...inspected.rows[1],assetVersion:2}]})).statusCode,409);
    assert.ok((await call('GET','',manager)).json().records.filter((row:any)=>imported.some((a:any)=>a.id===row.id)).every((row:any)=>row.version===1));
    const inspectionRace=await Promise.all([1,2].map(()=>call('POST','/asset-intake/inspection',manager,inspected)));
    assert.deepEqual(inspectionRace.map(r=>r.statusCode).sort(),[200,201],inspectionRace.map(r=>r.body).join('\n'));assert.deepEqual(inspectionRace[0].json(),inspectionRace[1].json());
    const observedBatch=inspectionRace[0].json().observations;assert.equal(observedBatch[0].workId,null);assert.equal(observedBatch[1].beforeCondition,'attention');assert.equal(observedBatch[1].afterVersion,2);assert.equal(observedBatch[1].note,inspected.rows[1].note);
    const afterInspection=(await call('GET','',manager)).json().records;const inspectionWork=afterInspection.find((r:any)=>r.id===observedBatch[1].workId);assert.equal(inspectionWork.status,'reported');assert.equal(inspectionWork.data.assetId,imported[1].id);assert.equal(inspectionWork.data.assetVersion,2);assert.equal(inspectionWork.data.assignee,null);assert.equal(inspectionWork.data.scheduledDate,null);
    assert.equal((await call('POST','/asset-intake/inspection',manager,{...inspected,rows:[inspected.rows[0],{...inspected.rows[1],note:'Different observed evidence.'}]})).statusCode,409);
    const observed=await call('PATCH','/'+asset.id,manager,{expectedVersion:asset.version,data:{condition:'out_of_service',conditionNote:'Seal leaking during inspection'}});
    assert.equal(observed.statusCode,200,observed.body);const updated=observed.json();
    const workPayload={kind:'maintenance',title:'Replace physical seal',status:'reported',data:{unitId:area.id,
      assetId:asset.id,assetVersion:asset.version,assetReviewConfirmed:true,category:'plumbing',priority:'planned',description:'Replace seal after isolation; manager reviewed actual need.',
      dueDate:'2026-12-30',assignee:null,scheduledDate:null,resolution:null,reviewNote:null}};
    assert.equal((await call('POST','',manager,workPayload)).statusCode,409);
    const exact={...workPayload,data:{...workPayload.data,assetVersion:updated.version}};
    assert.equal((await call('POST','',manager,{...exact,data:{...exact.data,assetReviewConfirmed:false}})).statusCode,400);
    assert.equal((await call('POST','',staff,exact)).statusCode,403);
    assert.equal((await call('POST','',manager,{...exact,data:{...exact.data,unitId:unit.id}})).statusCode,409);
    assert.equal((await call('POST','',outsider,{...exact,data:{...exact.data,unitId:foreign.id}},outsider.currentTenantId)).statusCode,404);
    const record=await call('POST','',manager,exact);
    assert.equal(record.statusCode,201,record.body);let order=record.json();
    assert.equal(order.data.assetVersion,updated.version);
    assert.equal((await call('PATCH','/'+asset.id,manager,{...correction,expectedVersion:updated.version})).statusCode,409);
    const ordinary=(await call('POST','',manager,{kind:'maintenance',title:'Review unstarted repair priority',data:{unitId:unit.id,category:'other',priority:'standard',description:'Original internal repair report.',dueDate:'2026-12-30',assignee:null,scheduledDate:null,resolution:null,reviewNote:null}})).json();
    const triage={expectedVersion:ordinary.version,status:'reported',data:{category:'electrical',priority:'urgent',dueDate:'2026-12-29'},propertyTriageReason:'Manager verified the operational urgency.'};
    assert.equal((await call('PATCH','/'+ordinary.id,staff,triage)).statusCode,403);
    assert.equal((await call('PATCH','/'+order.id,manager,{...triage,expectedVersion:order.version})).statusCode,409);
    assert.equal((await call('PATCH','/'+ordinary.id,manager,{...triage,data:{...triage.data,description:'Do not rewrite source.'}})).statusCode,409);
    const adjusted=await call('PATCH','/'+ordinary.id,manager,triage);assert.equal(adjusted.statusCode,200,adjusted.body);assert.equal(adjusted.json().status,'reported');assert.equal(adjusted.json().data.description,'Original internal repair report.');assert.equal(adjusted.json().data.priority,'urgent');
    assert.equal((await call('PATCH','/'+ordinary.id,manager,triage)).statusCode,409);
    const triageEvidence=await databasePool.query<{data:Record<string,string>}>(`SELECT data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_ordinary_maintenance_triage_v1' AND data->>'workId'=$2`,[tenant,ordinary.id]);
    assert.equal(triageEvidence.rows.length,1);assert.equal(JSON.parse(triageEvidence.rows[0].data.before).priority,'standard');assert.equal(JSON.parse(triageEvidence.rows[0].data.after).priority,'urgent');

    assert.equal((await call('POST','',manager,exact)).statusCode,409);
    const retirement={expectedVersion:updated.version,status:'retired',data:{retiredReason:'Replaced with verified new pump'}};
    assert.equal((await call('PATCH','/'+asset.id,manager,retirement)).statusCode,409);
    assert.equal((await call('PATCH','/'+order.id,manager,{expectedVersion:order.version,data:{assetVersion:asset.version}})).statusCode,409);
    for(const [status,data] of [
      ['assigned',{assignee:'Verified maintenance staff'}],
      ['scheduled',{scheduledDate:'2026-12-30'}],
      ['awaiting_acceptance',{resolution:'Seal replaced and verified by staff'}],
      ['accepted',{reviewNote:'Independent manager reviewed completed work'}],
    ] as const){
      const changed=await call('PATCH','/'+order.id,status==='accepted'?manager:staff,{expectedVersion:order.version,status,data});
      assert.equal(changed.statusCode,200,changed.body);order=changed.json();
      assert.equal(order.data.assetId,asset.id);assert.equal(order.data.assetVersion,updated.version);
    }
    const replacementPath='/asset-intake/replacement';
    const replace={requestId:randomUUID(),unitId:area.id,unitVersion:area.version,oldAssetId:asset.id,oldVersion:updated.version,reason:'Physically replaced the original pump equipment.',replacementConfirmed:true,replacement:{title:'New circulation pump',assetTag:'PUMP-REPLACEMENT-01',manufacturer:'Synthetic manufacturer',model:'Model New',serialNumber:'PRIVATE-SERIAL-NEW',installedOn:'2026-12-30',condition:'good',conditionNote:'New pump physically verified.'}};
    assert.equal((await call('POST',replacementPath,staff,replace)).statusCode,403);
    assert.equal((await call('POST',replacementPath,portal,replace)).statusCode,403);
    assert.equal((await call('POST',replacementPath+'/recover',manager,replace)).statusCode,409);
    assert.equal((await call('POST',replacementPath,manager,{...replace,oldAssetId:imported[1].id,oldVersion:2})).statusCode,409);
    assert.equal((await call('POST',replacementPath,manager,{...replace,oldVersion:updated.version+1})).statusCode,409);
    assert.equal((await call('POST',replacementPath,manager,{...replace,replacement:{...replace.replacement,assetTag:'BATCH-01'}})).statusCode,409);
    assert.equal((await call('GET','',manager)).json().records.find((r:any)=>r.id===asset.id).status,'active');
    const replaceRace=await Promise.all([call('POST',replacementPath,manager,replace),call('POST',replacementPath,manager,replace)]);
    assert.deepEqual(replaceRace.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(replaceRace[0].json(),replaceRace[1].json());
    const proof=replaceRace[0].json().receipt;
    assert.deepEqual((await call('POST',replacementPath+'/recover',manager,replace)).json(),replaceRace[0].json());
    assert.equal((await call('POST',replacementPath+'/recover',manager,{...replace,reason:'Different physical reason for replacement.'})).statusCode,409);
    const actualReplacement=(await call('GET','',manager)).json().records;
    const retiredRow=actualReplacement.find((r:any)=>r.id===asset.id),replacementRow=actualReplacement.find((r:any)=>r.id===proof.newAssetId);
    assert.equal(retiredRow.status,'retired');assert.equal(retiredRow.version,updated.version+1);assert.equal(retiredRow.data.retiredReason,replace.reason);
    assert.equal(replacementRow.status,'active');assert.equal(replacementRow.version,1);assert.equal(replacementRow.data.assetTag,replace.replacement.assetTag);
    assert.equal(replacementRow.data.unitId,area.id);assert.equal(replacementRow.data.locationDetail,asset.data.locationDetail);assert.equal(replacementRow.data.category,asset.data.category);
    assert.equal(replacementRow.data.serialNumber,'PRIVATE-SERIAL-NEW');
    assert.ok(!actualReplacement.some((r:any)=>r.kind==='maintenance'&&r.data.assetId===replacementRow.id));
    const lineageOld=await call('POST',replacementPath+'/history',manager,{assetId:asset.id}),lineageNew=await call('POST',replacementPath+'/history',manager,{assetId:replacementRow.id});
    assert.equal(lineageOld.statusCode,200,lineageOld.body);assert.deepEqual(lineageOld.json().lineage,[proof]);assert.deepEqual(lineageNew.json().lineage,[proof]);
    assert.equal((await call('POST',replacementPath+'/history',staff,{assetId:asset.id})).statusCode,403);
    assert.equal((await call('POST',replacementPath+'/history',outsider,{assetId:asset.id},outsider.currentTenantId)).statusCode,404);
    assert.ok(!JSON.stringify(actualReplacement).includes('private_hoa_asset_replacement_v1'));
    const retired={json:()=>retiredRow};
    assert.equal((await call('POST','',manager,{...exact,data:{...exact.data,assetVersion:retired.json().version}})).statusCode,409);
    const history=await call('GET','',manager);assert.equal(history.statusCode,200,history.body);
    const rows=history.json().records as Array<{id:string;status:string;data:Record<string,unknown>}>;
    assert.equal(rows.find(row=>row.id===asset.id)?.status,'retired');
    assert.equal(rows.find(row=>row.id===order.id)?.data.assetId,asset.id);
    assert.equal(rows.find(row=>row.id===order.id)?.status,'accepted');
    assert.equal((await call('PATCH','/'+asset.id,manager,{expectedVersion:retired.json().version,title:'Rewritten retirement'})).statusCode,409);
    const closeout='/asset-intake/accepted-work-observation';
    let filterWork=inspectionWork;
    const closeoutBody={requestId:randomUUID(),unitId:area.id,unitVersion:area.version,assetId:imported[1].id,assetVersion:2,workId:filterWork.id,workVersion:filterWork.version,condition:'attention',observation:'Filter still shows a mild fictional pressure deviation after completed work.',observedAfterAcceptedWork:true};
    assert.equal((await call('POST',closeout,manager,closeoutBody)).statusCode,409);
    for(const [status,data] of [['assigned',{assignee:'Verified maintenance staff'}],['scheduled',{scheduledDate:'2026-12-30'}],['awaiting_acceptance',{resolution:'Completed filter pressure inspection and adjustment.'}],['accepted',{reviewNote:'Independent manager reviewed exact completed adjustment.'}]] as const){
      const changed=await call('PATCH','/'+filterWork.id,status==='accepted'?manager:staff,{expectedVersion:filterWork.version,status,data});
      assert.equal(changed.statusCode,200,changed.body);filterWork=changed.json();
    }
    const pinned={...closeoutBody,workVersion:filterWork.version};
    assert.equal((await call('POST',closeout,staff,pinned)).statusCode,403);
    assert.equal((await call('POST',closeout+'/recover',manager,pinned)).statusCode,409);
    assert.equal((await call('POST',closeout,manager,{...pinned,assetVersion:1})).statusCode,409);
    assert.equal((await call('POST',closeout,manager,{...pinned,assetId:imported[0].id})).statusCode,409);
    const observedWork=await Promise.all([call('POST',closeout,manager,pinned),call('POST',closeout,manager,pinned)]);
    assert.deepEqual(observedWork.map(r=>r.statusCode).sort(),[200,201],observedWork.map(r=>r.body).join('\n'));
    assert.deepEqual(observedWork[0].json(),observedWork[1].json());assert.equal(observedWork[0].json().afterVersion,3);
    assert.equal(observedWork[0].json().condition,'attention');assert.doesNotMatch(observedWork[0].body,/fictional pressure deviation/);
    assert.deepEqual((await call('POST',closeout+'/recover',manager,pinned)).json(),observedWork[0].json());
    assert.equal((await call('POST',closeout,manager,{...pinned,requestId:randomUUID(),assetVersion:3,condition:'good'})).statusCode,409);
    const afterCloseout=(await call('GET','',manager)).json().records;
    const currentAsset=afterCloseout.find((r:any)=>r.id===imported[1].id);
    assert.equal(currentAsset.version,3);assert.equal(currentAsset.data.condition,'attention');assert.equal(currentAsset.data.conditionNote,pinned.observation);
    assert.deepEqual(afterCloseout.find((r:any)=>r.id===filterWork.id).data,filterWork.data);
    const relocationPath='/asset-intake/relocation',moveAsset={requestId:randomUUID(),assetId:currentAsset.id,assetVersion:currentAsset.version,fromUnitId:area.id,fromUnitVersion:area.version,toUnitId:unit.id,toUnitVersion:unit.version,locationKind:'unit',locationDetail:'Verified equipment closet',condition:'attention',observation:'Same tagged equipment observed at the new location.',reason:'Physical equipment moved to the verified second unit.',actualMoveConfirmed:true};
    assert.equal((await call('POST',relocationPath,staff,moveAsset)).statusCode,403);
    assert.equal((await call('POST',relocationPath+'/recover',manager,moveAsset)).statusCode,409);
    assert.equal((await call('POST',relocationPath,manager,{...moveAsset,toUnitId:foreign.id,toUnitVersion:foreign.version})).statusCode,409);
    assert.equal((await call('POST',relocationPath,manager,{...moveAsset,assetVersion:currentAsset.version-1})).statusCode,409);
    assert.equal((await call('PATCH','/'+currentAsset.id,manager,{expectedVersion:currentAsset.version,data:{unitId:unit.id}})).statusCode,409);
    assert.equal((await call('POST',relocationPath,manager,{...moveAsset,assetId:replacementRow.id,assetVersion:replacementRow.version})).statusCode,409);
    const moveRace=await Promise.all([call('POST',relocationPath,manager,moveAsset),call('POST',relocationPath,manager,moveAsset)]);
    assert.deepEqual(moveRace.map(r=>r.statusCode).sort(),[200,201],moveRace.map(r=>r.body).join('\n'));assert.deepEqual(moveRace[0].json(),moveRace[1].json());
    const moveProof=moveRace[0].json().receipt;assert.equal(moveProof.fromUnitId,area.id);assert.equal(moveProof.toUnitId,unit.id);assert.equal(moveProof.fromObservation,pinned.observation);assert.equal(moveProof.afterVersion,currentAsset.version+1);
    const movedAssets=(await call('GET','',manager)).json().records;
    const relocated=movedAssets.find((r:any)=>r.id===currentAsset.id);
    assert.equal(relocated.data.unitId,unit.id);assert.equal(relocated.data.assetTag,currentAsset.data.assetTag);assert.equal(relocated.data.serialNumber,currentAsset.data.serialNumber);assert.equal(relocated.data.locationDetail,moveAsset.locationDetail);
    assert.deepEqual(movedAssets.find((r:any)=>r.id===filterWork.id).data,filterWork.data);
    assert.deepEqual((await call('POST',closeout+'/recover',manager,pinned)).json(),observedWork[0].json());
    assert.deepEqual((await call('POST',relocationPath+'/recover',manager,moveAsset)).json(),moveRace[0].json());
    assert.equal((await call('POST',relocationPath+'/history',staff,{assetId:currentAsset.id})).statusCode,403);
    assert.deepEqual((await call('POST',relocationPath+'/history',manager,{assetId:currentAsset.id})).json().movements,[moveProof]);
    const backMove={...moveAsset,requestId:randomUUID(),assetVersion:relocated.version,fromUnitId:unit.id,fromUnitVersion:unit.version,toUnitId:area.id,toUnitVersion:area.version,locationKind:'common_area',locationDetail:'Original equipment room',reason:'Verified return of the same equipment to the original location.'};
    const returnedMove=await call('POST',relocationPath,manager,backMove);assert.equal(returnedMove.statusCode,201,returnedMove.body);
    assert.deepEqual((await call('POST',relocationPath+'/history',manager,{assetId:currentAsset.id})).json().movements,[moveProof,returnedMove.json().receipt]);
    assert.deepEqual((await call('POST',relocationPath+'/recover',manager,moveAsset)).json(),moveRace[0].json());
    const postMoveWork={...workPayload,title:'Inspect relocated equipment',data:{...workPayload.data,assetId:currentAsset.id,assetVersion:returnedMove.json().receipt.afterVersion,unitId:area.id,category:currentAsset.data.category,description:'Inspect the equipment after the verified return.'}};
    assert.equal((await call('POST','',manager,{...postMoveWork,data:{...postMoveWork.data,unitId:unit.id}})).statusCode,409);
    const newMoveWork=await call('POST','',manager,postMoveWork);assert.equal(newMoveWork.statusCode,201,newMoveWork.body);
    assert.equal((await call('POST',relocationPath,manager,{...moveAsset,requestId:randomUUID(),assetVersion:returnedMove.json().receipt.afterVersion})).statusCode,409);


  }finally{
    await app?.close();
    if(tenants.length){
      await databasePool.query('DELETE FROM hoa_case_portal_principals WHERE tenant_id=ANY($1)',[tenants]);
      await databasePool.query("DELETE FROM activity_feed WHERE tenant_id=ANY($1) AND entity_type IN ('industry_v1:maintenance','industry_v1:property_asset')",[tenants]);
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
