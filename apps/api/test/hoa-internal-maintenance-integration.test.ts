import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {databasePool,db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUserModuleAccess,tenantUsers} from '../src/schema.js';
import {applyPropertyCasesSchema} from '../src/lib/industry/property-cases-db.js';
import {applyPropertyPreventiveSchema} from '../src/lib/industry/property-preventive.js';
import {applyPropertyPreventiveExceptionsSchema} from '../src/lib/industry/property-preventive-exceptions.js';
import {applyPropertyPreventiveWorkOrderSchema} from '../src/lib/industry/property-preventive-work-order.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='hoa-property-management',root='/v1/modules/'+slug,base=root+'/industry-operations',internal=base+'/internal-maintenance';
test('Signed internal scheduled maintenance binds staff, preserves portal fences and native independent preventive acceptance',async()=>{
 await ensureSchemaReady();
 await applyPropertyCasesSchema(databasePool);await applyPropertyPreventiveSchema(databasePool);
 await applyPropertyPreventiveExceptionsSchema(databasePool);await applyPropertyPreventiveWorkOrderSchema(databasePool);
 process.env.SESSION_SECRET||='hoa-internal-staff-disposable-only';
 const {signToken}=await import('../src/lib/auth.js'),{registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
 const {registerPropertyCaseRoutes}=await import('../src/routes/property-case-routes.js'),{registerPropertyPreventiveRoutes}=await import('../src/routes/property-preventive-routes.js');
 const {mountPropertyPreventiveWorkOrderIfEnabled}=await import('../src/routes/property-preventive-work-order-routes.js');
 const app=(await import('fastify')).default(),actors:Actor[]=[];
 const actor=async()=>{const u=await createTestUser();actors.push(u);return u;};let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
 try{
  const manager=await actor(),staff=await actor(),reviewer=await actor(),other=await actor(),portal=await actor(),foreign=await actor();
  const tenant=manager.currentTenantId,mod=fixture=await createTestModule(slug);
  await db.insert(tenantUsers).values([staff,reviewer,other,portal].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const})));
  await db.insert(tenantUserModuleAccess).values([staff,reviewer,other,portal].map(u=>({tenantId:tenant,userId:u.id,moduleId:mod.id,accessLevel:u===reviewer?'manager' as const:'user' as const})));
  await app.register((await import('@fastify/cookie')).default);registerPropertyCaseRoutes(app);registerPropertyPreventiveRoutes(app);
  await registerIndustryOperationsRoutes(app);
  assert.equal(await mountPropertyPreventiveWorkOrderIfEnabled(app,{OPERATOROS_HOA_PREVENTIVE_WORK_ORDER_ENABLED:'1'}),'registered');
  await app.ready();
  const call=(user:Actor,method:'GET'|'POST'|'PATCH'|'PUT',url:string,payload?:object)=>app.inject({method,url,headers:{
   authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
   'x-tenant-id':user===foreign?foreign.currentTenantId:tenant},...(payload?{payload}:{})});
  const check=(r:{statusCode:number;body:string;json():any},s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
  const create=async(kind:string,title:string,data:object)=>check(await call(manager,'POST',base,{kind,title,data}),201);
  const patch=(user:Actor,row:any,status:string,data?:object)=>call(user,'PATCH',base+'/'+row.id,{status,expectedVersion:row.version,...(data?{data}:{})});
  const unit=await create('unit','Synthetic unit',{propertyName:'Synthetic association',unitCode:'UNIT-01'});
  check(await call(manager,'PUT',root+'/private-cases/portal-only/'+portal.id,{}),200);
  check(await call(manager,'POST',internal+'/owner-lookup',{email:portal.email}),404);
  check(await call(portal,'POST',internal+'/owner-lookup',{email:staff.email}),403);
  const today=new Date().toISOString().slice(0,10),due=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
  const intakeUnitTwo=await create('unit','Synthetic second location',{propertyName:'Synthetic association',unitCode:'INTAKE-02'});
  const intakeBatchCommand={requestId:randomUUID(),units:[{unitId:unit.id,unitVersion:unit.version},{unitId:intakeUnitTwo.id,unitVersion:intakeUnitTwo.version}],title:'Synthetic shared grounds problem',category:'grounds',priority:'standard',description:'Fictional observed grounds issue at both locations.',dueDate:today,observedEachConfirmed:true};
  check(await call(staff,'POST',internal+'/intake-batch',intakeBatchCommand),404);
  check(await call(portal,'POST',internal+'/intake-batch',intakeBatchCommand),403);
  check(await call(manager,'POST',internal+'/intake-batch',{...intakeBatchCommand,units:[intakeBatchCommand.units[0],{...intakeBatchCommand.units[1],unitVersion:99}]}),404);
  const intakeCohort=check(await call(manager,'POST',internal+'/intake-batch',intakeBatchCommand),201).receipt;
  assert.equal(intakeCohort.orders.length,2);assert.notEqual(intakeCohort.orders[0].workId,intakeCohort.orders[1].workId);
  assert.deepEqual(check(await call(manager,'POST',internal+'/intake-batch',intakeBatchCommand),200).receipt,intakeCohort);
  check(await call(manager,'POST',internal+'/intake-batch',{...intakeBatchCommand,requestId:randomUUID()}),409);
  check(await call(reviewer,'GET',internal+'/intake-batch-receipts/'+intakeBatchCommand.requestId),404);
  assert.deepEqual(check(await call(manager,'GET',internal+'/intake-batch-receipts/'+intakeBatchCommand.requestId),200).receipt,intakeCohort);
  for(const order of intakeCohort.orders){const [currentOrder]=await db.select().from(items).where(eq(items.id,order.workId));assert.equal(currentOrder.data.unitId,order.unitId);assert.equal(currentOrder.status,'reported');assert.equal(currentOrder.data.assignee,null);assert.equal(currentOrder.data.resolution,null);}
  const intakeAssets=[];
  for(const tag of ['BATCH-FAN-A','BATCH-FAN-B']){
   const asset=await create('property_asset','Synthetic fan '+tag,{unitId:unit.id,assetTag:tag,locationKind:'common_area',locationDetail:'Synthetic fixture equipment',category:'electrical',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'attention',conditionNote:null,retiredReason:null,sourceConfirmed:true});
   intakeAssets.push({unitId:unit.id,unitVersion:unit.version,assetId:asset.id,assetVersion:asset.version});
  }
  const assetIntakeCommand={...intakeBatchCommand,requestId:randomUUID(),units:intakeAssets,title:'Synthetic fan ordinary work',category:'electrical'};
  check(await call(manager,'POST',internal+'/intake-batch',{...assetIntakeCommand,units:[intakeAssets[0],{...intakeAssets[1],assetVersion:99}]}),404);
  check(await call(manager,'POST',internal+'/intake-batch',{...assetIntakeCommand,units:[intakeAssets[0],intakeBatchCommand.units[1]]}),409);
  const assetIntakeProof=check(await call(manager,'POST',internal+'/intake-batch',assetIntakeCommand),201).receipt;
  assert.equal(assetIntakeProof.orders.length,2);
  for(const o of assetIntakeProof.orders){const [row]=await db.select().from(items).where(eq(items.id,o.workId));assert.equal(row.data.assetId,o.assetId);assert.equal(row.data.assetVersion,o.assetVersion);assert.equal(row.data.assetReviewConfirmed,true);assert.equal(row.data.unitId,unit.id);}
  check(await call(manager,'POST',internal+'/intake-batch',{...assetIntakeCommand,requestId:randomUUID()}),409);
  assert.deepEqual(check(await call(manager,'GET',internal+'/intake-batch-receipts/'+assetIntakeCommand.requestId),200).receipt,assetIntakeProof);
  const conditionAsset=await create('property_asset','Synthetic condition followup motor',{unitId:unit.id,assetTag:'CONDITION-FOLLOWUP-01',locationKind:'common_area',locationDetail:'Synthetic motor enclosure',category:'electrical',manufacturer:null,model:null,serialNumber:null,installedOn:null,condition:'attention',conditionNote:'Observed fictional vibration requiring ordinary maintenance.',retiredReason:null,sourceConfirmed:true});
  const conditionTarget={assetId:conditionAsset.id,assetVersion:conditionAsset.version,unitId:unit.id,unitVersion:unit.version};
  check(await call(staff,'POST',internal+'/asset-condition-followup-review',conditionTarget),404);
  check(await call(portal,'POST',internal+'/asset-condition-followup-review',conditionTarget),403);
  const conditionReview=check(await call(manager,'POST',internal+'/asset-condition-followup-review',conditionTarget),200);
  const conditionFollowupCommand={...conditionTarget,requestId:randomUUID(),observationDigest:conditionReview.observationDigest,priority:'planned',dueDate:today,reviewedRecordedCondition:true};
  check(await call(manager,'POST',internal+'/asset-condition-followup',{...conditionFollowupCommand,observationDigest:'0'.repeat(64)}),409);
  const conditionFollowupProof=check(await call(manager,'POST',internal+'/asset-condition-followup',conditionFollowupCommand),201).receipt;
  const [conditionOrder]=await db.select().from(items).where(eq(items.id,conditionFollowupProof.workId));
  assert.equal(conditionOrder.data.description,conditionReview.facts.observation);assert.equal(conditionOrder.status,'reported');assert.equal(conditionOrder.data.assetVersion,conditionAsset.version);
  check(await call(manager,'POST',internal+'/asset-condition-followup',{...conditionFollowupCommand,requestId:randomUUID()}),409);
  assert.deepEqual(check(await call(manager,'POST',internal+'/asset-condition-followup',conditionFollowupCommand),200).receipt,conditionFollowupProof);
  assert.deepEqual(check(await call(manager,'GET',internal+'/asset-condition-followup-receipts/'+conditionFollowupCommand.requestId),200).receipt,conditionFollowupProof);
  const [unchangedCondition]=await db.select().from(items).where(eq(items.id,conditionAsset.id));assert.equal(unchangedCondition.version,conditionAsset.version);
  const unitImportInput={propertyName:'Synthetic association',unitCodes:['INTAKE-101','INTAKE-102','COMMON-ROOM']};
  check(await call(staff,'POST',internal+'/unit-directory-intake-review',unitImportInput),404);
  check(await call(portal,'POST',internal+'/unit-directory-intake-review',unitImportInput),403);
  check(await call(manager,'POST',internal+'/unit-directory-intake-review',{...unitImportInput,unitCodes:['UNIT-01','INTAKE-101']}),409);
  check(await call(manager,'POST',internal+'/unit-directory-intake-review',{...unitImportInput,unitCodes:['DUPLICATE','duplicate']}),409);
  const unitImportReview=check(await call(manager,'POST',internal+'/unit-directory-intake-review',unitImportInput),200);
  const unitImportCommand={...unitImportInput,requestId:randomUUID(),expectedDigest:unitImportReview.digest,verifiedLocationCodes:true};
  check(await call(manager,'POST',internal+'/unit-directory-intake',{...unitImportCommand,expectedDigest:'0'.repeat(64)}),409);
  const unitImportProof=check(await call(manager,'POST',internal+'/unit-directory-intake',unitImportCommand),201).receipt;
  assert.equal(unitImportProof.units.length,3);assert.deepEqual(check(await call(manager,'POST',internal+'/unit-directory-intake',unitImportCommand),200).receipt,unitImportProof);
  assert.deepEqual(check(await call(manager,'GET',internal+'/unit-directory-intake-receipts/'+unitImportCommand.requestId),200).receipt,unitImportProof);
  check(await call(manager,'POST',internal+'/unit-directory-intake',{...unitImportCommand,requestId:randomUUID()}),409);
  for(const u of unitImportProof.units){const [row]=await db.select().from(items).where(eq(items.id,u.unitId));assert.equal(row.itemType,'industry_v1:unit');assert.equal(row.status,'active');assert.deepEqual(row.data,{propertyName:unitImportInput.propertyName,unitCode:u.unitCode});}
  const multiPropertyIntake={locations:[{propertyName:'Synthetic north property',unitCode:'COMMON-01'},{propertyName:'Synthetic south property',unitCode:'COMMON-01'}]};
  check(await call(manager,'POST',internal+'/unit-directory-intake-review',{locations:[multiPropertyIntake.locations[0],{...multiPropertyIntake.locations[0],propertyName:'SYNTHETIC NORTH PROPERTY'}]}),409);
  const multiPropertyReview=check(await call(manager,'POST',internal+'/unit-directory-intake-review',multiPropertyIntake),200);
  const multiPropertyCommand={...multiPropertyIntake,requestId:randomUUID(),expectedDigest:multiPropertyReview.digest,verifiedLocationCodes:true};
  const multiPropertyProof=check(await call(manager,'POST',internal+'/unit-directory-intake',multiPropertyCommand),201).receipt;
  assert.equal(multiPropertyProof.units.length,2);assert.notEqual(multiPropertyProof.units[0].unitId,multiPropertyProof.units[1].unitId);
  assert.deepEqual(check(await call(manager,'GET',internal+'/unit-directory-intake-receipts/'+multiPropertyCommand.requestId),200).receipt,multiPropertyProof);
  check(await call(manager,'POST',internal+'/unit-directory-intake-review',{locations:[multiPropertyIntake.locations[0],{propertyName:'Synthetic new property',unitCode:'NEW-02'}]}),409);
  const planId=randomUUID();
  check(await call(manager,'PUT',root+'/preventive-maintenance/'+planId,{unitId:unit.id,assetLabel:'Synthetic latch',checkScope:'Observe and test fictional latch',firstDue:due,intervalDays:14}),201);
  const occurrence=root+'/preventive-work-orders/'+planId+'/occurrences/'+due;
  const preview=check(await call(manager,'GET',occurrence),200);assert.equal(preview.status,'eligible');
  const origin=check(await call(manager,'PUT',occurrence,{sourceDigest:preview.sourceDigest,internalOrderConfirmed:true}),201);
  const list=async()=>check(await call(manager,'GET',base),200).records;
  const native=(await list()).find((r:any)=>r.id===origin.workOrderId);
  const schedule=async(row:any)=>check(await patch(manager,check(await patch(manager,row,'assigned',{assignee:'Internal staff pending verification'}),200),'scheduled',{scheduledDate:today}),200);
  const scheduled=await schedule(native);
  const pack=(work:any)=>({work,source:{unitId:unit.id,unitVersion:unit.version,workVersion:work.version},url:internal+'/'+work.id});
  const make=async(title:string)=>pack(await schedule(await create('maintenance',title,{unitId:unit.id,category:'common_area',priority:'standard',description:'Synthetic internal fixture work',
   dueDate:today,assignee:null,scheduledDate:null,resolution:null,reviewNote:null})));
  let w=pack(scheduled);
  const lookup=async(u:Actor)=>check(await call(manager,'POST',internal+'/owner-lookup',{email:u.email}),200);
  const who=await lookup(staff),me=await lookup(manager),second=await lookup(reviewer);
  const bind=(b:any,recipient=who)=>({...b.source,action:'bind',requestId:randomUUID(),confirmed:true,ownerUserId:recipient.id,ownerMembershipId:recipient.membershipId,internalStaffOnlyConfirmed:true});
  const command=(b:any,taskId:string,action:string,taskVersion:number,resolution?:string)=>({...b.source,action,taskId,taskVersion,requestId:randomUUID(),confirmed:true,...(resolution?{resolution}:{})});
  const update=(b:any,r:any)=>({...b,work:{...b.work,version:r.nativeWorkVersion,status:r.nativeStatus},source:{...b.source,workVersion:r.nativeWorkVersion}});
  const view=(u:Actor,b:any)=>call(u,'GET',b.url+'?'+new URLSearchParams(Object.entries(b.source).map(([k,v]):[string,string]=>[k,String(v)])));
  const first=bind(w);
  check(await call(manager,'POST',w.url,bind(w,me)),409);
  check(await call(manager,'POST',w.url,{...first,internalStaffOnlyConfirmed:false}),400);
  check(await call(staff,'POST',w.url,first),404);check(await call(foreign,'POST',w.url,first),404);
  check(await call(manager,'POST',w.url,{...first,unitVersion:unit.version+1}),404);
  check(await call(manager,'POST',w.url,{...first,ownerUserId:portal.id,ownerMembershipId:randomUUID()}),404);
  const race=await Promise.all([call(manager,'POST',w.url,first),call(manager,'POST',w.url,{...first,requestId:randomUUID()})]);
  // Binding advances the native version atomically; the second exact old source is absent.
  assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,404]);
  const bound=race.find(r=>r.statusCode===201)!.json().receipt;
  assert.deepEqual(check(await call(manager,'POST',w.url,{...first,requestId:bound.requestId}),200).receipt,bound);
  assert.deepEqual(check(await call(manager,'GET',w.url+'/receipt/'+bound.requestId),200).receipt,bound);
  check(await view(staff,w),404);w=update(w,bound);
  assert.equal(check(await view(staff,w),200).task.canAcknowledge,true);
  assert.equal(check(await view(other,w),200).task,null);check(await view(portal,w),403);check(await view(foreign,w),404);
  check(await patch(manager,w.work,'awaiting_acceptance',{resolution:'Generic bypass attempt'}),409);
  check(await patch(staff,w.work,'awaiting_acceptance',{resolution:'Generic bypass attempt'}),409);
  check(await call(other,'POST',w.url,command(w,bound.taskId,'acknowledge',1)),404);
  check(await call(staff,'POST',w.url,command(w,bound.taskId,'submit',1,'Fictional work done')),409);
  const ack=check(await call(staff,'POST',w.url,command(w,bound.taskId,'acknowledge',1)),201).receipt;
  assert.equal(ack.nativeWorkVersion,w.work.version);
  const resolution='Synthetic latch secured and checked through two cycles.';
  const submit=command(w,bound.taskId,'submit',2,resolution),reported=check(await call(staff,'POST',w.url,submit),201).receipt;
  assert.equal(reported.nativeStatus,'awaiting_acceptance');assert.equal(JSON.stringify(reported).includes(resolution),false);
  assert.deepEqual(check(await call(staff,'GET',w.url+'/receipt/'+submit.requestId),200).receipt,reported);w=update(w,reported);
  check(await patch(manager,w.work,'accepted',{reviewNote:'Bypass attempt'}),409);
  check(await call(staff,'POST',w.url,command(w,bound.taskId,'accept',3)),404);
  const returned=check(await call(reviewer,'POST',w.url,command(w,bound.taskId,'return',3)),201).receipt;w=update(w,returned);
  assert.equal(returned.nativeStatus,'scheduled');assert.equal(returned.taskStatus,'bound');
  const [afterReturn]=await db.select().from(items).where(eq(items.id,w.work.id));assert.equal(afterReturn.data.resolution,null);
  check(await call(staff,'POST',w.url,command(w,bound.taskId,'acknowledge',4)),201);
  const resubmit=check(await call(staff,'POST',w.url,command(w,bound.taskId,'submit',5,resolution)),201).receipt;w=update(w,resubmit);
  // Explicit existing write access removal prevents independent claim until restored.
  await db.update(tenantUserModuleAccess).set({accessLevel:'none'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,staff.id),eq(tenantUserModuleAccess.moduleId,mod.id)));
  check(await view(staff,w),403);check(await call(reviewer,'POST',w.url,command(w,bound.taskId,'accept',6)),404);
  await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,staff.id),eq(tenantUserModuleAccess.moduleId,mod.id)));
  const accept=command(w,bound.taskId,'accept',6),accepted=check(await call(reviewer,'POST',w.url,accept),201).receipt;
  assert.deepEqual(check(await call(reviewer,'GET',w.url+'/receipt/'+accept.requestId),200).receipt,accepted);
  assert.deepEqual(check(await call(reviewer,'POST',w.url,accept),200).receipt,accepted);w=update(w,accepted);
  const [saved]=await db.select().from(items).where(eq(items.id,w.work.id));
  assert.equal(saved.status,'accepted');assert.equal(saved.data.resolution,resolution);assert.equal(saved.data.unitId,unit.id);
  assert.equal(check(await view(staff,w),200).task.acceptance.receiptId,accepted.id);
  const events=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,w.work.id),eq(activityFeed.action,slug+'_industry_updated')));
  const submission=events.find(e=>e.metadata?.version===saved.version-1),review=events.find(e=>e.metadata?.version===saved.version);
  assert.equal(submission?.userId,staff.id);assert.equal(review?.userId,reviewer.id);
  assert.equal(submission?.metadata?.from,'scheduled');assert.equal(submission?.metadata?.status,'awaiting_acceptance');
  assert.equal(review?.metadata?.from,'awaiting_acceptance');assert.equal(review?.metadata?.status,'accepted');
  assert.equal((await list()).some((r:any)=>r.id===bound.taskId||r.id===accepted.id),false);
  // Actual existing preventive link consumes the ordinary native audit witness.
  const acceptedPath=occurrence+'/accepted-inspection';
  const witnessed=check(await call(manager,'GET',acceptedPath),200);assert.equal(witnessed.status,'reviewable');
  const basis=witnessed.basis;assert.equal(basis.workOrderId,w.work.id);assert.equal(basis.workVersion,saved.version);
  assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2',[tenant,planId])).rowCount,0);
  const actual=check(await call(manager,'PUT',acceptedPath,{workOrderId:basis.workOrderId,workVersion:basis.workVersion,sourceDigest:basis.sourceDigest,workDigest:basis.workDigest,
   observation:'Synthetic independently performed latch inspection.',inspectionPerformedConfirmed:true}),201);
  assert.equal(actual.workOrderId,w.work.id);
  // A manager who performs work cannot self-accept. Explicit withdrawal
  // returns the native pending work without acceptance and restores ordinary scheduling.
  let emergency=await make('Synthetic manager work'),e=check(await call(manager,'POST',emergency.url,bind(emergency,second)),201).receipt;emergency=update(emergency,e);
  check(await call(reviewer,'POST',emergency.url,command(emergency,e.taskId,'acknowledge',1)),201);
  const submitted=check(await call(reviewer,'POST',emergency.url,command(emergency,e.taskId,'submit',2,'Synthetic manager performed repair.')),201).receipt;emergency=update(emergency,submitted);
  check(await call(reviewer,'POST',emergency.url,command(emergency,e.taskId,'accept',3)),409);
  check(await patch(reviewer,emergency.work,'accepted',{reviewNote:'Same actor bypass'}),409);
  const withdrawn=check(await call(reviewer,'POST',emergency.url,command(emergency,e.taskId,'withdraw',3)),201).receipt;emergency=update(emergency,withdrawn);
  assert.equal(withdrawn.nativeStatus,'scheduled');assert.equal(withdrawn.taskStatus,'withdrawn');
  const rescheduled=check(await patch(manager,emergency.work,'scheduled',{scheduledDate:today,assignee:'New internal team'}),200);
  assert.equal(rescheduled.data.assignee,'New internal team');
  // Competing submission and manager withdrawal under the native lock: one
  // mutation wins the same work/task revision, no automatic acceptance.
  let concurrent=await make('Synthetic concurrent work'),c=check(await call(manager,'POST',concurrent.url,bind(concurrent)),201).receipt;concurrent=update(concurrent,c);
  check(await call(staff,'POST',concurrent.url,command(concurrent,c.taskId,'acknowledge',1)),201);
  const attempts=await Promise.all([call(staff,'POST',concurrent.url,command(concurrent,c.taskId,'submit',2,'Synthetic competing completion.')),
   call(manager,'POST',concurrent.url,command(concurrent,c.taskId,'withdraw',2))]);
  assert.equal(attempts.filter(r=>r.statusCode===201).length,1);
  assert.ok(attempts.some(r=>[404,409].includes(r.statusCode)),attempts.map(r=>r.body).join('\n'));
  const [current]=await db.select().from(items).where(eq(items.id,concurrent.work.id));assert.notEqual(current.status,'accepted');

  const bulkOne=await make('Synthetic east unit workload');
  const unitTwo=await create('unit','Synthetic second unit',{propertyName:'Synthetic association',unitCode:'UNIT-02'});
  const workTwo=check(await patch(manager,await create('maintenance','Synthetic west unit workload',{unitId:unitTwo.id,category:'common_area',priority:'standard',description:'Synthetic distinct unit assignment',dueDate:today,assignee:null,scheduledDate:null,resolution:null,reviewNote:null}),'assigned',{assignee:'Internal staff pending verification'}),200);
  const bulkTwo={work:workTwo,source:{unitId:unitTwo.id,unitVersion:unitTwo.version,workVersion:workTwo.version},url:internal+'/'+workTwo.id};
  const input={ownerUserId:who.id,ownerMembershipId:who.membershipId,orders:[{...bulkOne.source,workId:bulkOne.work.id},{...bulkTwo.source,workId:bulkTwo.work.id,newScheduledDate:today}]};
  const bulkReview=internal+'/batch-review',bulkBind=internal+'/batch-bind';
  check(await call(staff,'POST',bulkReview,input),404);
  check(await call(portal,'POST',bulkReview,input),403);
  check(await call(manager,'POST',bulkReview,{...input,orders:[input.orders[0],input.orders[0]]}),409);
  check(await call(manager,'POST',bulkReview,{...input,orders:[input.orders[0],{...bulkTwo.source,workId:bulkTwo.work.id}]}),409);
  check(await call(manager,'POST',bulkReview,{...input,orders:[{...input.orders[0],newScheduledDate:today},input.orders[1]]}),409);
  const reviewBulk=check(await call(manager,'POST',bulkReview,input),200).review;
  assert.equal(reviewBulk.selected.length,2);
  assert.equal(reviewBulk.selected.find((r:any)=>r.workId===bulkTwo.work.id).newScheduledDate,today);
  assert.equal(reviewBulk.selected.find((r:any)=>r.workId===bulkOne.work.id).newScheduledDate,undefined);
  assert.equal(JSON.stringify(reviewBulk).includes('Synthetic distinct unit assignment'),false);
  const staleBulk={...input,requestId:randomUUID(),expectedDigest:'0'.repeat(64),internalStaffOnlyConfirmed:true};
  check(await call(manager,'POST',bulkBind,staleBulk),409);
  assert.equal(check(await view(manager,bulkOne),200).task,null);
  assert.equal(check(await view(manager,bulkTwo),200).task,null);
  const exactBulk={...staleBulk,requestId:randomUUID(),expectedDigest:reviewBulk.digest};
  const bulkRace=await Promise.all([call(manager,'POST',bulkBind,exactBulk),call(manager,'POST',bulkBind,exactBulk)]);
  assert.deepEqual(bulkRace.map(r=>r.statusCode).sort(),[200,201]);
  const batchReceipt=bulkRace[0].json().receipt;assert.deepEqual(bulkRace[1].json().receipt,batchReceipt);
  assert.equal(batchReceipt.assigned.length,2);
  assert.equal(batchReceipt.assigned.find((r:any)=>r.workId===bulkTwo.work.id).scheduledDate,today);
  assert.equal(batchReceipt.assigned.find((r:any)=>r.workId===bulkOne.work.id).scheduledDate,undefined);
  assert.deepEqual(check(await call(manager,'GET',internal+'/batch-receipts/'+exactBulk.requestId),200).receipt,batchReceipt);
  check(await call(reviewer,'GET',internal+'/batch-receipts/'+exactBulk.requestId),404);
  for(const b of [bulkOne,bulkTwo]){
   const stored=batchReceipt.assigned.find((r:any)=>r.workId===b.work.id);
   const after={...b,source:{...b.source,workVersion:stored.workVersion}};
   assert.equal(check(await view(staff,after),200).task.canAcknowledge,true);
   const [order]=await db.select().from(items).where(eq(items.id,b.work.id));
   assert.equal(order.data.scheduledDate,today);assert.equal(order.status,'scheduled');
   check(await patch(manager,order,'awaiting_acceptance',{resolution:'Bypass blocked'}),409);
  }
  // Native acceptance cohort: explicit per-order evidence and independent manager.
  const submittedBulk=[],staffInputs=[],staffAckInputs=[];
  for(const b of [bulkOne,bulkTwo]){
   const boundNow=batchReceipt.assigned.find((r:any)=>r.workId===b.work.id);
   const current=update(b,{nativeWorkVersion:boundNow.workVersion,nativeStatus:'scheduled'});
   staffAckInputs.push({...current.source,workId:b.work.id,taskId:boundNow.taskId,taskVersion:1,requestId:randomUUID()});
   const resolution='Synthetic cohort completion '+b.work.id;
   staffInputs.push({current,entry:{...current.source,workId:b.work.id,taskId:boundNow.taskId,taskVersion:2,requestId:randomUUID(),resolution}});
  }
  const myBound=check(await call(staff,'GET',internal+'/my-bound-work'),200).ready;
  assert.ok(staffAckInputs.every(x=>myBound.some((r:any)=>r.workId===x.workId&&r.taskId===x.taskId)));
  assert.equal(check(await call(other,'GET',internal+'/my-bound-work'),200).ready.length,0);
  check(await call(portal,'GET',internal+'/my-bound-work'),403);
  const staffAckPayload={entries:staffAckInputs,reviewedScheduleConfirmed:true};
  check(await call(other,'POST',internal+'/acknowledge-staff-batch',staffAckPayload),404);
  check(await call(staff,'POST',internal+'/acknowledge-staff-batch',{...staffAckPayload,entries:[staffAckInputs[0],{...staffAckInputs[1],taskVersion:2}]}),409);
  for(const x of staffInputs)assert.equal(check(await view(staff,x.current),200).task.canAcknowledge,true);
  const staffAckResults=check(await call(staff,'POST',internal+'/acknowledge-staff-batch',staffAckPayload),201).receipts;
  for(const x of staffAckInputs){const ack=staffAckResults.find((r:any)=>r.workId===x.workId);
   assert.equal(ack.nativeWorkVersion,x.workVersion);assert.equal(ack.taskVersion,2);
   assert.deepEqual(check(await call(staff,'GET',internal+'/'+x.workId+'/receipt/'+x.requestId),200).receipt,ack);}
  const myReady=check(await call(staff,'GET',internal+'/my-ready-work'),200).ready;
  assert.ok(staffInputs.every(x=>myReady.some((r:any)=>r.workId===x.entry.workId&&r.taskId===x.entry.taskId)));
  assert.equal(check(await call(other,'GET',internal+'/my-ready-work'),200).ready.length,0);
  check(await call(portal,'GET',internal+'/my-ready-work'),403);
  const staffPayload={entries:staffInputs.map(x=>x.entry),performedWorkConfirmed:true};
  check(await call(other,'POST',internal+'/submit-staff-batch',staffPayload),404);
  check(await call(staff,'POST',internal+'/submit-staff-batch',{...staffPayload,entries:[staffPayload.entries[0],{...staffPayload.entries[1],taskVersion:1}]}),409);
  for(const x of staffInputs)assert.equal(check(await view(staff,x.current),200).task.canSubmit,true);
  const staffResults=check(await call(staff,'POST',internal+'/submit-staff-batch',staffPayload),201).receipts;
  check(await call(staff,'POST',internal+'/submit-staff-batch',staffPayload),404);
  for(const x of staffInputs){const done=staffResults.find((r:any)=>r.workId===x.entry.workId);assert.ok(done);
   assert.deepEqual(check(await call(staff,'GET',x.current.url+'/receipt/'+x.entry.requestId),200).receipt,done);
   submittedBulk.push({...update(x.current,done),completion:x.entry.resolution,taskId:x.entry.taskId});}

  // Every returned order has its own correction direction and remains the same native assignment.
  const returnInput={orders:submittedBulk.map(b=>({...b.source,workId:b.work.id}))};
  const correctionPreview=check(await call(reviewer,'POST',internal+'/accept-batch-review',returnInput),200).review;
  const correctionCommand={...returnInput,requestId:randomUUID(),expectedDigest:correctionPreview.digest,independentlyReviewed:true,
   corrections:submittedBulk.map((b,index)=>({workId:b.work.id,reason:'Synthetic correction needed for item '+(index+1)}))};
  check(await call(staff,'POST',internal+'/return-batch',correctionCommand),404);
  check(await call(reviewer,'POST',internal+'/return-batch',{...correctionCommand,expectedDigest:'0'.repeat(64)}),409);
  check(await call(reviewer,'POST',internal+'/return-batch',{...correctionCommand,corrections:[correctionCommand.corrections[0],correctionCommand.corrections[0]]}),409);
  const returnedCohort=check(await call(reviewer,'POST',internal+'/return-batch',correctionCommand),201).receipt;
  assert.deepEqual(check(await call(reviewer,'GET',internal+'/return-batch-receipts/'+correctionCommand.requestId),200).receipt,returnedCohort);
  assert.deepEqual(check(await call(reviewer,'POST',internal+'/return-batch',correctionCommand),200).receipt,returnedCohort);
  check(await call(manager,'GET',internal+'/return-batch-receipts/'+correctionCommand.requestId),404);
  assert.equal(JSON.stringify(returnedCohort).includes('Synthetic correction needed'),false);
  for(const [index,b] of submittedBulk.entries()){
   const evidence=returnedCohort.returned.find((r:any)=>r.workId===b.work.id);
   const next=update(b,{nativeWorkVersion:evidence.workVersion,nativeStatus:'scheduled'});
   assert.equal(check(await view(staff,next),200).task.canAcknowledge,true);
   const [actual]=await db.select().from(items).where(eq(items.id,b.work.id));
   assert.equal(actual.status,'scheduled');assert.equal(actual.data.resolution,null);assert.equal(actual.data.reviewNote,correctionCommand.corrections[index].reason);
   check(await call(staff,'POST',next.url,command(next,b.taskId,'acknowledge',evidence.taskVersion)),201);
   const resubmitted=check(await call(staff,'POST',next.url,command(next,b.taskId,'submit',evidence.taskVersion+1,b.completion)),201).receipt;
   submittedBulk[index]={...update(next,resubmitted),completion:b.completion,taskId:b.taskId};
  }
  const closeInput={orders:submittedBulk.map(b=>({...b.source,workId:b.work.id}))};
  const closeReview=internal+'/accept-batch-review',close=internal+'/accept-batch';
  check(await call(staff,'POST',closeReview,closeInput),404);
  check(await call(portal,'POST',closeReview,closeInput),403);
  const reviewedClose=check(await call(reviewer,'POST',closeReview,closeInput),200).review;
  assert.equal(reviewedClose.selected.length,2);
  for(const b of submittedBulk)assert.equal(reviewedClose.selected.find((r:any)=>r.workId===b.work.id).resolution,b.completion);
  const acceptInput={...closeInput,requestId:randomUUID(),expectedDigest:reviewedClose.digest,
   reviewedWorkIds:submittedBulk.map(b=>b.work.id),independentlyReviewed:true};
  check(await call(reviewer,'POST',close,{...acceptInput,expectedDigest:'0'.repeat(64)}),409);
  check(await call(reviewer,'POST',close,{...acceptInput,reviewedWorkIds:[acceptInput.reviewedWorkIds[0],acceptInput.reviewedWorkIds[0]]}),409);
  for(const b of submittedBulk)assert.equal(check(await view(reviewer,b),200).task.status,'submitted');
  const closed=await Promise.all([call(reviewer,'POST',close,acceptInput),call(reviewer,'POST',close,acceptInput)]);
  assert.deepEqual(closed.map(r=>r.statusCode).sort(),[200,201]);
  const cohort=closed[0].json().receipt;assert.deepEqual(closed[1].json().receipt,cohort);
  assert.equal(cohort.accepted.length,2);
  assert.equal(JSON.stringify(cohort).includes('Synthetic cohort completion'),false);
  assert.deepEqual(check(await call(reviewer,'GET',internal+'/accept-batch-receipts/'+acceptInput.requestId),200).receipt,cohort);
  check(await call(manager,'GET',internal+'/accept-batch-receipts/'+acceptInput.requestId),404);
  for(const b of submittedBulk){
   const evidence=cohort.accepted.find((r:any)=>r.workId===b.work.id);
   const next=update(b,{nativeWorkVersion:evidence.workVersion,nativeStatus:'accepted'});
   assert.equal(check(await view(reviewer,next),200).task.acceptance.receiptId,evidence.receiptId);
   const [actual]=await db.select().from(items).where(eq(items.id,b.work.id));
   assert.equal(actual.status,'accepted');assert.equal(actual.data.resolution,b.completion);
   const changes=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,b.work.id),eq(activityFeed.action,slug+'_industry_updated')));
   assert.equal(changes.filter(e=>e.metadata?.status==='accepted'&&e.userId===reviewer.id).length,1);
  }
  const acceptedEntries=[];
  for(let index=0;index<2;index++){
   const nextPlan=randomUUID(),nextOccurrence=root+'/preventive-work-orders/'+nextPlan+'/occurrences/'+due;
   check(await call(manager,'PUT',root+'/preventive-maintenance/'+nextPlan,{unitId:unit.id,assetLabel:'Synthetic batch preventive '+index,checkScope:'Observe fictional maintenance condition.',firstDue:due,intervalDays:14}),201);
   const preview=check(await call(manager,'GET',nextOccurrence),200);
   const origin=check(await call(manager,'PUT',nextOccurrence,{sourceDigest:preview.sourceDigest,internalOrderConfirmed:true}),201);
   let order=pack(await schedule((await list()).find((r:any)=>r.id===origin.workOrderId)));
   const assigned=check(await call(manager,'POST',order.url,bind(order)),201).receipt;order=update(order,assigned);
   check(await call(staff,'POST',order.url,command(order,assigned.taskId,'acknowledge',1)),201);
   const submitted=check(await call(staff,'POST',order.url,command(order,assigned.taskId,'submit',2,'Performed the fictional inspection correctly.')),201).receipt;order=update(order,submitted);
   check(await call(reviewer,'POST',order.url,command(order,assigned.taskId,'accept',3)),201);
   const path=nextOccurrence+'/accepted-inspection',basis=check(await call(manager,'GET',path),200).basis;
   acceptedEntries.push({planId:nextPlan,dueOn:due,inspection:{workOrderId:basis.workOrderId,workVersion:basis.workVersion,sourceDigest:basis.sourceDigest,workDigest:basis.workDigest,observation:'Independently verified performed inspection '+index,inspectionPerformedConfirmed:true},path});
  }
  const acceptedBatchPath=root+'/preventive-work-orders/accepted-inspections/batch',batchPayload={entries:acceptedEntries.map(({path:_,...entry})=>entry)};
  check(await call(staff,'PUT',acceptedBatchPath,batchPayload),403);
  check(await call(manager,'PUT',acceptedBatchPath,{entries:[batchPayload.entries[0],{...batchPayload.entries[1],inspection:{...batchPayload.entries[1].inspection,workDigest:'0'.repeat(64)}}]}),409);
  for(const e of acceptedEntries)assert.equal(check(await call(manager,'GET',e.path),200).status,'reviewable');
  const completedBatch=check(await call(manager,'PUT',acceptedBatchPath,batchPayload),201).receipts;assert.equal(completedBatch.length,2);
  for(const e of acceptedEntries){const r=completedBatch.find((r:any)=>r.planId===e.planId);assert.deepEqual(check(await call(manager,'POST',e.path+'/recover',e.inspection),200),r);assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_completions WHERE tenant_id=$1 AND plan_id=$2',[tenant,e.planId])).rowCount,1);}
  check(await call(manager,'PUT',acceptedBatchPath,batchPayload),409);
  let shifted=await make('Synthetic rescheduled internal work');
  const shiftBinding=check(await call(manager,'POST',shifted.url,bind(shifted)),201).receipt;shifted=update(shifted,shiftBinding);
  const originalAck=check(await call(staff,'POST',shifted.url,command(shifted,shiftBinding.taskId,'acknowledge',1)),201).receipt;
  const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const shift={...command(shifted,shiftBinding.taskId,'reschedule',2),previousScheduledDate:today,newScheduledDate:tomorrow};
  check(await call(staff,'POST',shifted.url,shift),404);
  check(await call(manager,'POST',shifted.url,{...shift,previousScheduledDate:tomorrow}),409);
  check(await call(manager,'POST',shifted.url,{...shift,newScheduledDate:due}),409);
  const shiftedResults=await Promise.all([call(manager,'POST',shifted.url,shift),call(manager,'POST',shifted.url,shift)]);
  assert.deepEqual(shiftedResults.map(r=>r.statusCode).sort(),[200,201]);const moved=shiftedResults[0].json().receipt;
  assert.deepEqual(shiftedResults[1].json().receipt,moved);assert.equal(moved.taskStatus,'bound');assert.equal(moved.newScheduledDate,tomorrow);
  assert.equal(moved.previousScheduledDate,today);assert.equal(moved.taskVersion,3);
  assert.deepEqual(check(await call(manager,'GET',shifted.url+'/receipt/'+shift.requestId),200).receipt,moved);
  check(await call(staff,'GET',shifted.url+'/receipt/'+shift.requestId),404);
  assert.deepEqual(check(await call(staff,'GET',shifted.url+'/receipt/'+originalAck.requestId),200).receipt,originalAck);
  shifted=update(shifted,moved);
  const [shiftedNative]=await db.select().from(items).where(eq(items.id,shifted.work.id));
  assert.equal(shiftedNative.data.scheduledDate,tomorrow);assert.equal(shiftedNative.data.dueDate,today);assert.equal(shiftedNative.data.resolution,null);
  assert.equal(check(await view(staff,shifted),200).task.canAcknowledge,true);
  check(await call(staff,'POST',shifted.url,command(shifted,shiftBinding.taskId,'submit',3,'Unacknowledged new date work.')),409);
  check(await call(staff,'POST',shifted.url,command(shifted,shiftBinding.taskId,'acknowledge',3)),201);
  const movedSubmit=check(await call(staff,'POST',shifted.url,command(shifted,shiftBinding.taskId,'submit',4,'Fictional completed rescheduled work.')),201).receipt;shifted=update(shifted,movedSubmit);
  check(await call(manager,'POST',shifted.url,{...command(shifted,shiftBinding.taskId,'reschedule',5),previousScheduledDate:tomorrow,newScheduledDate:today}),409);
  check(await call(reviewer,'POST',shifted.url,command(shifted,shiftBinding.taskId,'accept',5)),201);
  const rescheduleCohortInputs=[];
  for(const label of ['One','Two']){
   let visit=await make('Synthetic interrupted visit '+label);
   const binding=check(await call(manager,'POST',visit.url,bind(visit)),201).receipt;visit=update(visit,binding);
   const ack=check(await call(staff,'POST',visit.url,command(visit,binding.taskId,'acknowledge',1)),201).receipt;
   rescheduleCohortInputs.push({visit,ack,entry:{...visit.source,workId:visit.work.id,taskId:binding.taskId,taskVersion:ack.taskVersion,previousScheduledDate:today,requestId:randomUUID()}});
  }
  check(await call(staff,'GET',internal+'/reschedulable-staff-work'),404);
  const rescheduleEligible=check(await call(manager,'GET',internal+'/reschedulable-staff-work'),200).ready;
  assert.ok(rescheduleCohortInputs.every(x=>rescheduleEligible.some((r:any)=>r.workId===x.entry.workId)));
  const rescheduleCohortPayload={entries:rescheduleCohortInputs.map(x=>x.entry),newScheduledDate:tomorrow,reviewedSchedulesConfirmed:true};
  check(await call(staff,'POST',internal+'/reschedule-staff-batch',rescheduleCohortPayload),404);
  check(await call(manager,'POST',internal+'/reschedule-staff-batch',{...rescheduleCohortPayload,entries:[rescheduleCohortPayload.entries[0],{...rescheduleCohortPayload.entries[1],previousScheduledDate:tomorrow}]}),409);
  for(const x of rescheduleCohortInputs)assert.equal(check(await view(staff,x.visit),200).task.canSubmit,true);
  const movedCohort=check(await call(manager,'POST',internal+'/reschedule-staff-batch',rescheduleCohortPayload),201).receipts;
  for(const x of rescheduleCohortInputs){
   const result=movedCohort.find((r:any)=>r.workId===x.entry.workId);assert.equal(result.newScheduledDate,tomorrow);
   const updated=update(x.visit,result);assert.equal(check(await view(staff,updated),200).task.canAcknowledge,true);
   const [currentVisit]=await db.select().from(items).where(eq(items.id,x.entry.workId));assert.equal(currentVisit.data.dueDate,today);assert.equal(currentVisit.data.scheduledDate,tomorrow);
   assert.deepEqual(check(await call(manager,'GET',x.visit.url+'/receipt/'+x.entry.requestId),200).receipt,result);
   assert.deepEqual(check(await call(staff,'GET',x.visit.url+'/receipt/'+x.ack.requestId),200).receipt,x.ack);
  }
  let staffReturned=await make('Synthetic incomplete work returned by assigned staff');
  const releaseBinding=check(await call(manager,'POST',staffReturned.url,bind(staffReturned)),201).receipt;staffReturned=update(staffReturned,releaseBinding);
  const releaseAck=check(await call(staff,'POST',staffReturned.url,command(staffReturned,releaseBinding.taskId,'acknowledge',1)),201).receipt;
  assert.equal(check(await view(staff,staffReturned),200).task.canRelease,true);
  const staffCheckpointCommand={...command(staffReturned,releaseBinding.taskId,'checkpoint',releaseAck.taskVersion),checkpointState:'parts_needed',checkpointNote:'Replacement component needed before work can continue.'};
  check(await call(manager,'POST',staffReturned.url,staffCheckpointCommand),409);
  check(await call(portal,'POST',staffReturned.url,staffCheckpointCommand),403);
  check(await call(staff,'POST',staffReturned.url,{...staffCheckpointCommand,taskVersion:1}),409);
  const staffCheckpointProof=check(await call(staff,'POST',staffReturned.url,staffCheckpointCommand),201).receipt;
  assert.equal(staffCheckpointProof.nativeWorkVersion,staffReturned.work.version);
  assert.equal(staffCheckpointProof.taskStatus,'acknowledged');
  assert.deepEqual(check(await call(staff,'POST',staffReturned.url,staffCheckpointCommand),200).receipt,staffCheckpointProof);
  assert.equal(check(await view(manager,staffReturned),200).checkpoint.state,'parts_needed');
  const checkpointDeskPath=internal+'/staff-checkpoints-awaiting-response';
  check(await call(staff,'GET',checkpointDeskPath),404);check(await call(portal,'GET',checkpointDeskPath),403);
  const checkpointDeskWork=check(await call(manager,'GET',checkpointDeskPath),200).ready.find((r:any)=>r.workId===staffReturned.work.id);
  assert.equal(checkpointDeskWork.taskVersion,staffCheckpointProof.taskVersion);assert.equal(checkpointDeskWork.checkpoint.receiptId,staffCheckpointProof.id);assert.equal(checkpointDeskWork.checkpoint.note,staffCheckpointCommand.checkpointNote);
  const checkpointDirection={...command(staffReturned,releaseBinding.taskId,'direction',staffCheckpointProof.taskVersion),checkpointReceiptId:staffCheckpointProof.id,directionNote:'Continue only with the component already available in the internal stockroom.'};
  check(await call(staff,'POST',staffReturned.url,checkpointDirection),404);
  check(await call(manager,'POST',staffReturned.url,{...checkpointDirection,checkpointReceiptId:randomUUID()}),409);
  const checkpointDirectionProof=check(await call(manager,'POST',staffReturned.url,checkpointDirection),201).receipt;
  assert.equal(checkpointDirectionProof.nativeWorkVersion,staffReturned.work.version);
  const workerDirected=check(await view(staff,staffReturned),200);assert.equal(workerDirected.checkpoint.receiptId,staffCheckpointProof.id);assert.equal(workerDirected.direction.note,checkpointDirection.directionNote);assert.equal(workerDirected.task.canSubmit,true);
  assert.equal(check(await view(manager,staffReturned),200).canDirect,undefined);
  assert.ok(!check(await call(manager,'GET',checkpointDeskPath),200).ready.some((r:any)=>r.workId===staffReturned.work.id));
  const employeeCheckpointDesk=internal+'/my-active-checkpoint-work';
  const employeeDeskRow=check(await call(staff,'GET',employeeCheckpointDesk),200).ready.find((r:any)=>r.workId===staffReturned.work.id);
  assert.equal(employeeDeskRow.taskVersion,checkpointDirectionProof.taskVersion);assert.equal(employeeDeskRow.direction.note,checkpointDirection.directionNote);
  assert.ok(!check(await call(other,'GET',employeeCheckpointDesk),200).ready.some((r:any)=>r.workId===staffReturned.work.id));
  check(await call(portal,'GET',employeeCheckpointDesk),403);
  const nextWorkerCheckpoint={...command(staffReturned,releaseBinding.taskId,'checkpoint',employeeDeskRow.taskVersion),checkpointState:'verification_pending',checkpointNote:'Replacement fitted; operational verification still pending.'};
  const nextWorkerProof=check(await call(staff,'POST',staffReturned.url,nextWorkerCheckpoint),201).receipt;
  const updatedEmployeeDesk=check(await call(staff,'GET',employeeCheckpointDesk),200).ready.find((r:any)=>r.workId===staffReturned.work.id);
  assert.equal(updatedEmployeeDesk.checkpoint.receiptId,nextWorkerProof.id);assert.equal(updatedEmployeeDesk.direction,undefined);

  check(await call(manager,'POST',staffReturned.url,{...checkpointDirection,requestId:randomUUID(),taskVersion:checkpointDirectionProof.taskVersion}),409);
  const releaseCommand={...command(staffReturned,releaseBinding.taskId,'release',nextWorkerProof.taskVersion),releaseReason:'Verified internal worker cannot continue the current scheduled work.'};
  check(await call(manager,'POST',staffReturned.url,releaseCommand),409);
  check(await call(portal,'POST',staffReturned.url,releaseCommand),403);
  check(await call(staff,'POST',staffReturned.url,{...releaseCommand,taskVersion:1}),409);
  const releaseRace=await Promise.all([call(staff,'POST',staffReturned.url,releaseCommand),call(staff,'POST',staffReturned.url,releaseCommand)]);
  assert.deepEqual(releaseRace.map(r=>r.statusCode).sort(),[200,201],releaseRace.map(r=>r.body).join('\n'));
  const releaseProof=releaseRace[0].json().receipt;assert.deepEqual(releaseRace[1].json().receipt,releaseProof);
  assert.equal(releaseProof.action,'release');assert.equal(releaseProof.taskStatus,'withdrawn');assert.equal(releaseProof.nativeStatus,'scheduled');assert.equal(releaseProof.nativeWorkVersion,staffReturned.work.version);assert.equal(releaseProof.releaseReason,releaseCommand.releaseReason);
  assert.deepEqual(check(await call(staff,'GET',staffReturned.url+'/receipt/'+releaseCommand.requestId),200).receipt,releaseProof);
  assert.deepEqual(check(await call(staff,'GET',staffReturned.url+'/receipt/'+releaseAck.requestId),200).receipt,releaseAck);
  assert.deepEqual(check(await call(staff,'GET',staffReturned.url+'/receipt/'+staffCheckpointCommand.requestId),200).receipt,staffCheckpointProof);
  assert.deepEqual(check(await call(manager,'GET',staffReturned.url+'/receipt/'+checkpointDirection.requestId),200).receipt,checkpointDirectionProof);
  check(await call(staff,'POST',staffReturned.url,command(staffReturned,releaseBinding.taskId,'submit',releaseProof.taskVersion,'Cannot submit after returning incomplete work.')),409);
  const releasedNative=(await list()).find((r:any)=>r.id===staffReturned.work.id);assert.equal(releasedNative.version,staffReturned.work.version);assert.equal(releasedNative.status,'scheduled');assert.equal(releasedNative.data.scheduledDate,today);assert.equal(releasedNative.data.resolution,null);
  const managerReleased=check(await view(manager,staffReturned),200);assert.equal(managerReleased.canBind,true);assert.equal(managerReleased.task,null);assert.equal(managerReleased.checkpoint,undefined);assert.equal(managerReleased.direction,undefined);assert.equal(managerReleased.staffRelease.reason,releaseCommand.releaseReason);
  const releaseQueue=internal+'/released-staff-work';
  check(await call(staff,'GET',releaseQueue),404);
  const queuedRelease=check(await call(manager,'GET',releaseQueue),200).released.find((r:any)=>r.workId===staffReturned.work.id);
  assert.equal(queuedRelease.receiptId,releaseProof.id);assert.equal(queuedRelease.workVersion,staffReturned.work.version);assert.equal(queuedRelease.releaseReason,releaseCommand.releaseReason);
  const rebound=check(await call(manager,'POST',staffReturned.url,bind(staffReturned,second)),201).receipt;staffReturned=update(staffReturned,rebound);
  assert.notEqual(rebound.taskId,releaseBinding.taskId);assert.equal(check(await view(reviewer,staffReturned),200).task.canAcknowledge,true);
  assert.ok(!check(await call(manager,'GET',releaseQueue),200).released.some((r:any)=>r.workId===staffReturned.work.id));
  assert.deepEqual(check(await call(staff,'GET',staffReturned.url+'/receipt/'+releaseCommand.requestId),200).receipt,releaseProof);

  // The exact multi-location intake can be scheduled without separately reentering each assignment.
  const reportedWorkload={ownerUserId:who.id,ownerMembershipId:who.membershipId,orders:intakeCohort.orders.map((o:any)=>({workId:o.workId,unitId:o.unitId,unitVersion:o.unitVersion,workVersion:o.workVersion,newScheduledDate:today}))};
  check(await call(manager,'POST',bulkReview,{...reportedWorkload,orders:[reportedWorkload.orders[0],{workId:reportedWorkload.orders[1].workId,unitId:reportedWorkload.orders[1].unitId,unitVersion:reportedWorkload.orders[1].unitVersion,workVersion:reportedWorkload.orders[1].workVersion}]}),409);
  const reportedReview=check(await call(manager,'POST',bulkReview,reportedWorkload),200).review;assert.ok(reportedReview.selected.every((o:any)=>o.previousStatus==='reported'&&o.currentAssignee===''));
  const reportedCommand={...reportedWorkload,requestId:randomUUID(),expectedDigest:reportedReview.digest,internalStaffOnlyConfirmed:true};
  const reportedResult=check(await call(manager,'POST',bulkBind,reportedCommand),201).receipt;
  assert.deepEqual(check(await call(manager,'POST',bulkBind,reportedCommand),200).receipt,reportedResult);
  for(const o of reportedWorkload.orders){
   const r=reportedResult.assigned.find((item:any)=>item.workId===o.workId);assert.equal(r.workVersion,o.workVersion+2);assert.equal(r.previousStatus,'reported');
   const [savedOrder]=await db.select().from(items).where(eq(items.id,o.workId));assert.equal(savedOrder.status,'scheduled');assert.equal(savedOrder.data.scheduledDate,today);assert.equal(savedOrder.data.dueDate,today);
   const changes=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,tenant),eq(activityFeed.entityId,o.workId),eq(activityFeed.action,slug+'_industry_updated')));
   assert.ok(changes.some(e=>e.metadata?.from==='reported'&&e.metadata?.status==='assigned'&&e.metadata?.version===o.workVersion+1));
   assert.ok(changes.some(e=>e.metadata?.from==='assigned'&&e.metadata?.status==='scheduled'&&e.metadata?.version===o.workVersion+2));
   const scheduledSource={unitId:o.unitId,unitVersion:o.unitVersion,workVersion:r.workVersion};
   assert.equal(check(await view(staff,{source:scheduledSource,url:internal+'/'+o.workId}),200).task.canAcknowledge,true);
  }
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,staff.id)));
  check(await call(staff,'GET',w.url+'/receipt/'+resubmit.requestId),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
  check(await call(staff,'GET',w.url+'/receipt/'+resubmit.requestId),404);
 }finally{
  await app.close();const ids=actors.map(a=>a.currentTenantId);
  if(ids.length){
   for(const table of ['hoa_preventive_work_order_receipts','hoa_preventive_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals'])await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[ids]);
   await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(items).where(inArray(items.tenantId,ids));
   if(fixture){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,fixture.id)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,fixture.id)));}}
  for(const a of actors.reverse())await cleanupUser(a.id);if(fixture)await cleanupModule(fixture.id);
 }
});
