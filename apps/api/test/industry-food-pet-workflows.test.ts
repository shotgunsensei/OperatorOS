import { test } from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess, users as userAccounts } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

const food = 'food-truck-ops', pet = 'pet-service-manager';
const endpoint = (slug: string) => '/v1/modules/' + slug + '/industry-operations';

test('Food Truck and Pet Service workflows persist using authenticated tenant-scoped APIs', async () => {
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'operatoros-industry-food-pet-integration-test';
  const fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { signToken } = await import('../src/lib/auth.js');
  const { registerIndustryOperationsRoutes } = await import('../src/routes/industry-operations-routes.js');
  const users: Awaited<ReturnType<typeof createTestUser>>[] = [];
  const modules: Awaited<ReturnType<typeof createTestModule>>[] = [];
  const app = fastify();
  try {
    const owner = await createTestUser(); users.push(owner);
    const other = await createTestUser(); users.push(other);
    const staffAccount = await createTestUser(); users.push(staffAccount);
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:staffAccount.id,role:'member'});
    const staff = {...staffAccount,currentTenantId:owner.currentTenantId};
    for (const slug of [food, pet]) {
      const m = await createTestModule(slug); modules.push(m);
      await db.insert(tenantUserModuleAccess).values({tenantId:owner.currentTenantId,userId:staff.id,moduleId:m.id,accessLevel:'user'});
      await db.insert(tenantModules).values(users.map(u => ({
        tenantId: u.currentTenantId, moduleId: m.id, status: 'enabled' as const,
        source: 'admin' as const, allowAllMembers: true,
      })));
    }
    const headers = (u: typeof owner) => ({
      authorization: 'Bearer ' + signToken({ userId: u.id, email: u.email, role: u.role, tokenVersion: u.tokenVersion, sessionType: 'platform' }),
      'x-tenant-id': u.currentTenantId,
    });
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post = (slug: string, payload: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'POST', url: endpoint(slug), headers: headers(u), payload });
    const patch = (slug: string, row: { id: string; version: number }, payload: Record<string, unknown>, u = owner) =>
      app.inject({ method: 'PATCH', url: endpoint(slug) + '/' + row.id, headers: headers(u), payload: { ...payload, expectedVersion: row.version } });
    const list = (slug: string, u = owner) => app.inject({ method: 'GET', url: endpoint(slug), headers: headers(u) });
    function check(r: { statusCode: number; body: string; json: () => any }, status: number) {
      assert.equal(r.statusCode, status, r.body);
      return r.json();
    }

    const stop = check(await post(food, { kind: 'service_event', title: 'Community market', data: {
      date: '2027-04-09', startTime: '11:30', location: 'Fictional green', lead: 'Ash', brief: 'Use north loading bay.', ordersServed: null, closeout: '',
    } }), 201);
    const newBrief = (revision:number,instructions:string)=>({kind:'crew_brief',title:'Line call '+revision,data:{eventId:stop.id,revision,instructions}});
    const edition = check(await post(food,newBrief(1,'Meet at the north gate.')),201);
    const receipt=(briefId:string)=>({kind:'crew_ack',title:'Crew acknowledgement',data:{briefId}});
    check(await post(food,receipt(edition.id),other),404);
    const crewAck=check(await post(food,receipt(edition.id),staff),201);
    assert.equal(crewAck.data.acknowledgedByMe,true);
    assert.equal(check(await list(food),200).records.find((r:{id:string})=>r.id===crewAck.id).data.acknowledgedByMe,undefined);
    check(await post(food,receipt(edition.id),staff),409);
    check(await patch(food,edition,{title:'Rewritten'}),409);
    const parallel=await Promise.all([post(food,newBrief(2,'Meet at gate two.')),post(food,newBrief(2,'Meet at gate three.'))]);
    assert.deepEqual(parallel.map(r=>r.statusCode).sort(),[201,409]);
    const edition2=parallel.find(r=>r.statusCode===201)!.json();
    check(await post(food,receipt(edition.id)),409);
    check(await post(food,receipt(edition2.id),staff),201);
    check(await post(food,{...receipt(edition2.id),data:{briefId:edition2.id,acknowledgedByMe:true}}),400);
    const prep = check(await patch(food, stop, { status: 'prepping' }), 200);
    assert.equal(check(await patch(food, stop, { title: 'Stale stop' }), 409).code, 'INDUSTRY_VERSION_CONFLICT');
    check(await patch(food, prep, { status: 'serving' }), 409);
    const line = { kind: 'prep_item', title: 'Corn portions', data: { eventId: stop.id, quantity: 48, unit: 'portions', assignedTo: 'Lee', handoff: '' } };
    check(await post(food, line, other), 404);
    const item = check(await post(food, line), 201);
    check(await patch(food, item, { status: 'blocked' }), 409);
    const blocked = check(await patch(food, item, { status: 'blocked', data: { handoff: 'Waiting for trays' } }), 200);
    check(await patch(food, prep, { status: 'serving' }), 409);
    const ready = check(await patch(food, blocked, { status: 'ready', data: { handoff: 'Trays packed' } }), 200);
    const serving = check(await patch(food, prep, { status: 'serving' }), 200);
    check(await patch(food, ready, { status: 'pending' }), 409);
    check(await patch(food, serving, { status: 'closed' }), 409);
    const closed = check(await patch(food, serving, { status: 'closed', data: { ordersServed: 46, closeout: 'Restock two trays.' } }), 200);
    const costs={kind:'event_actuals',title:'Manager actuals',data:{eventId:closed.id,salesCents:154600,foodCents:27350,laborCents:null,feesCents:0}};
    check(await post(food,costs,staff),403);
    const actuals=check(await post(food,costs),201);
    check(await post(food,costs),409);
    const settled=check(await patch(food,actuals,{data:{laborCents:18000}}),200);
    assert.deepEqual([settled.data.foodCents,settled.data.laborCents,settled.data.feesCents],[27350,18000,0]);
    assert.equal(check(await list(food,staff),200).records.some((r:{kind:string})=>r.kind==='event_actuals'),false);
    check(await patch(food,actuals,{title:'No access'},staff),404);
    check(await post(food,newBrief(3,'Late revision')),409);
    const saved = check(await list(food), 200).records;
    assert.equal(saved.find((r: { id: string }) => r.id === closed.id)?.data.ordersServed, 46);
    assert.equal(saved.find((r: { id: string }) => r.id === ready.id)?.status, 'ready');
    assert.deepEqual(check(await list(food, other), 200).records, []);

    const batchStop=check(await post(food,{kind:'service_event',title:'Prep batch stop',data:{date:'2027-04-10',startTime:'11:30',location:'Fictional market',lead:'Ash',brief:'',ordersServed:null,closeout:''}}),201);
    // Atomic weekly return stops preserve only original venue/start/title and new reviewed crew notes.
    const seriesPath=endpoint(food)+'/service-stop-series/'+batchStop.id;
    const seriesCommand={requestId:randomUUID(),expectedActorId:owner.id,serviceVersion:batchStop.version,firstDate:'2027-04-17',count:2,crewLead:'New crew lead',brief:'Reviewed weekly venue',confirmed:true};
    const makeSeries=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:seriesPath,headers:headers(u),payload});
    check(await makeSeries(seriesCommand,staff),404);check(await makeSeries(seriesCommand,other),404);
    check(await makeSeries({...seriesCommand,serviceVersion:batchStop.version+1}),409);
    const stopSeriesReceipt=check(await makeSeries(seriesCommand),201);
    assert.deepEqual(stopSeriesReceipt.entries.map((r:any)=>[r.date,r.title,r.startTime,r.location,r.lead,r.status,r.version]),[['2027-04-17','Prep batch stop','11:30','Fictional market','New crew lead','planned',1],['2027-04-24','Prep batch stop','11:30','Fictional market','New crew lead','planned',1]]);
    assert.deepEqual(check(await makeSeries(seriesCommand),200),stopSeriesReceipt);
    check(await makeSeries({...seriesCommand,requestId:randomUUID(),firstDate:'2027-04-24'}),409);
    assert.deepEqual(check(await app.inject({method:'GET',url:seriesPath+'/receipts/'+seriesCommand.requestId,headers:headers(owner)}),200),stopSeriesReceipt);
    check(await app.inject({method:'GET',url:seriesPath+'/receipts/'+seriesCommand.requestId,headers:headers(staff)}),404);
    const seriesRecords=check(await list(food),200).records;
    for(const e of stopSeriesReceipt.entries){const row=seriesRecords.find((r:any)=>r.id===e.id);assert.equal(row.data.ordersServed,null);assert.equal(row.data.closeout,'');assert.equal(row.data.brief,'Reviewed weekly venue');assert.equal(seriesRecords.some((r:any)=>r.kind==='prep_item'&&r.data.eventId===e.id),false);}
    assert.equal(seriesRecords.some((r:any)=>r.kind==='service_event'&&r.data.date==='2027-05-01'),false);
    const multiPath=endpoint(food)+'/multi-stop-prep';
    const sharedLine={title:'Load cooler',quantity:2,unit:'tubs',assignedTo:'New crew lead',handoff:'Check clean tubs'};
    const multiCmd={requestId:randomUUID(),expectedActorId:owner.id,confirmed:true,stops:stopSeriesReceipt.entries.map((e:any)=>({id:e.id,version:e.version})),lines:[sharedLine]};
    const multi=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:multiPath,headers:headers(u),payload});
    check(await multi(multiCmd,staff),404);check(await multi(multiCmd,other),404);
    check(await multi({...multiCmd,stops:[multiCmd.stops[0],{...multiCmd.stops[1],version:2}]}),409);
    const multiSaved=check(await multi(multiCmd),201);assert.equal(multiSaved.stops.length,2);
    assert.ok(multiSaved.stops.every((s:any)=>s.tasks.length===1&&s.tasks[0].status==='pending'&&s.tasks[0].quantity===2));
    assert.deepEqual(check(await multi(multiCmd),200),multiSaved);
    check(await multi({...multiCmd,requestId:randomUUID()}),409);
    assert.deepEqual(check(await app.inject({method:'GET',url:multiPath+'/receipts/'+multiCmd.requestId,headers:headers(owner)}),200),multiSaved);
    check(await app.inject({method:'GET',url:multiPath+'/receipts/'+multiCmd.requestId,headers:headers(staff)}),404);
    const multiRecords=check(await list(food),200).records;
    for(const s of multiSaved.stops){const tasks=multiRecords.filter((r:any)=>r.kind==='prep_item'&&r.data.eventId===s.id);assert.equal(tasks.length,1);assert.deepEqual(tasks[0].data,{eventId:s.id,quantity:2,unit:'tubs',assignedTo:'New crew lead',handoff:'Check clean tubs'});assert.equal(tasks[0].status,'pending');}

    const batchPath=endpoint(food)+'/prep-item-batch/'+batchStop.id;
    const readBatch=(suffix='',u=owner)=>app.inject({method:'GET',url:batchPath+suffix,headers:headers(u)});
    const writeBatch=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:batchPath,headers:headers(u),payload});
    const basis=check(await readBatch(),200);
    check(await readBatch('',staff),404);check(await readBatch('',other),404);
    const tasks=[{title:'Shells',quantity:40,unit:'portions',assignedTo:'Lee',handoff:'Use clean tray'},{title:'Ice',quantity:2,unit:'bags',assignedTo:'Ash',handoff:''}];
    const command={requestId:randomUUID(),serviceVersion:basis.serviceVersion,sheetSha256:basis.sheetSha256,confirmed:true,lines:tasks};
    check(await writeBatch({...command,lines:[tasks[0],tasks[0]]}),409);
    assert.equal(check(await readBatch(),200).taskCount,0);
    const prepReceipt=check(await writeBatch(command),201);
    assert.deepEqual(prepReceipt.lines.map(({id,version,status,...data}:{id:string;version:number;status:string}&typeof tasks[number])=>({version,status,...data})),tasks.map(task=>({version:1,status:'pending',...task})));
    assert.deepEqual(check(await writeBatch(command),200),prepReceipt);
    check(await writeBatch({...command,requestId:randomUUID()}),409);
    assert.deepEqual(check(await readBatch('/receipts/'+command.requestId),200),prepReceipt);
    check(await readBatch('/receipts/'+command.requestId,staff),404);
    const batchRecords=check(await list(food),200).records.filter((r:{kind:string;data:{eventId:string}})=>r.kind==='prep_item'&&r.data.eventId===batchStop.id);
    assert.equal(batchRecords.length,2);assert.ok(batchRecords.every((r:{status:string})=>r.status==='pending'));
    const crewPath=endpoint(food)+'/crew-prep-brief/'+batchStop.id;
    const previewCrew=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:crewPath+'/preview',headers:headers(u),payload});
    const publishCrew=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:crewPath,headers:headers(u),payload});
    const sourceCrew={stopVersion:batchStop.version,previousRevision:0,tasks:prepReceipt.lines.map((l:{id:string;version:number})=>({id:l.id,version:l.version})),extra:'Bring spare trays'};
    check(await previewCrew(sourceCrew,staff),404);check(await previewCrew(sourceCrew,other),404);
    const firstCrew=check(await previewCrew(sourceCrew),200);assert.match(firstCrew.instructions,/TO PREP: Shells · 40 portions · Lee/);
    const firstPrep=batchRecords.find((r:{title:string})=>r.title==='Shells');
    const revisedPrep=check(await patch(food,firstPrep,{status:'ready',data:{handoff:'Clean trays packed'}}),200);
    check(await publishCrew({...sourceCrew,requestId:randomUUID(),basis:firstCrew.basis,reviewed:true}),409);
    const sourceCurrent={...sourceCrew,tasks:sourceCrew.tasks.map((t:{id:string;version:number})=>t.id===revisedPrep.id?{id:t.id,version:revisedPrep.version}:t)};
    const currentCrew=check(await previewCrew(sourceCurrent),200);assert.match(currentCrew.instructions,/PACKED AND READY: Shells · 40 portions · Lee · Clean trays packed/);
    const exactCrew={...sourceCurrent,requestId:randomUUID(),basis:currentCrew.basis,reviewed:true};
    const crewSaved=check(await publishCrew(exactCrew),201);assert.equal(crewSaved.instructions,currentCrew.instructions);assert.equal(crewSaved.revision,1);
    assert.deepEqual(check(await publishCrew(exactCrew),200),crewSaved);
    assert.deepEqual(check(await app.inject({method:'GET',url:crewPath+'/receipts/'+exactCrew.requestId,headers:headers(owner)}),200),crewSaved);
    check(await app.inject({method:'GET',url:crewPath+'/receipts/'+exactCrew.requestId,headers:headers(staff)}),404);
    const liveBrief=check(await list(food),200).records.find((r:{id:string})=>r.id===exactCrew.requestId);assert.equal(liveBrief.kind,'crew_brief');assert.equal(liveBrief.data.instructions,currentCrew.instructions);
    check(await post(food,{kind:'crew_ack',title:'Crew acknowledgement',data:{briefId:liveBrief.id}},staff),201);
    const preppedBatchStop=check(await patch(food,batchStop,{status:'prepping'}),200);
    check(await patch(food,preppedBatchStop,{status:'serving'}),409);
    const thirdPrep=check(await post(food,{kind:'prep_item',title:'Water jugs',data:{eventId:batchStop.id,quantity:3,unit:'jugs',assignedTo:'Lee',handoff:'Keep sealed'}}),201);
    const ice=batchRecords.find((r:{title:string})=>r.title==='Ice');
    const markReady=(payload:Record<string,unknown>,u=owner)=>app.inject({method:'POST',url:batchPath+'/ready',headers:headers(u),payload});
    const readyCommand={requestId:randomUUID(),serviceVersion:preppedBatchStop.version,expectedActorId:owner.id,confirmedPhysicalReady:true,tasks:[{id:ice.id,version:ice.version},{id:thirdPrep.id,version:thirdPrep.version}]};
    check(await markReady(readyCommand,staff),404);check(await markReady(readyCommand,other),404);
    check(await markReady({...readyCommand,tasks:[readyCommand.tasks[0],{...readyCommand.tasks[1],version:thirdPrep.version+1}]}),409);
    const afterStale=check(await list(food),200).records;assert.equal(afterStale.find((r:{id:string})=>r.id===ice.id).status,'pending');
    const readyBatch=check(await markReady(readyCommand),201);
    assert.deepEqual(readyBatch.tasks.map((r:{title:string;quantity:number;status:string;version:number})=>[r.title,r.quantity,r.status,r.version]),[['Ice',2,'ready',ice.version+1],['Water jugs',3,'ready',thirdPrep.version+1]]);
    assert.deepEqual(check(await markReady(readyCommand),200),readyBatch);
    assert.deepEqual(check(await readBatch('/ready/receipts/'+readyCommand.requestId),200),readyBatch);
    check(await readBatch('/ready/receipts/'+readyCommand.requestId,staff),404);
    check(await readBatch('/ready/receipts/'+readyCommand.requestId,other),404);
    const afterPacked=check(await list(food),200).records;
    assert.equal(afterPacked.find((r:{id:string})=>r.id===thirdPrep.id).data.handoff,'Keep sealed');
    check(await patch(food,preppedBatchStop,{status:'serving'}),200);

    const house = check(await post(pet, { kind: 'household', title: 'Fictional Willow Household', data: { handoff: '' } }), 201);
    const profile = check(await post(pet, { kind: 'pet_profile', title: 'Moss', data: { householdId: house.id, species: 'Dog', handling: 'Use the quiet entrance.' } }), 201);
    const visit = { kind: 'service_booking', title: 'Private session', data: {
      petId: profile.id, date: '2027-04-09', startTime: '13:00', duration: 45, staff: 'Nina', location: 'Studio', instruction: 'Bring familiar lead.', followUp: '',
    } };
    check(await post(pet, visit, other), 404);
    const booking = check(await post(pet, visit), 201);
    check(await post(pet, { ...visit, data: { ...visit.data, startTime: '13:30' } }), 409);
    const moved = check(await patch(pet, booking, { data: { startTime: '14:00' } }), 200);
    const arrived = check(await patch(pet, moved, { status: 'arrived' }), 200);
    check(await patch(pet, arrived, { data: { startTime: '15:00' } }), 409);
    check(await patch(pet, arrived, { status: 'completed' }), 409);
    const report = { careOutcome: 'adapted', ownerSummary: 'Shorter leash practice today.' };
    check(await patch(pet, arrived, { data: report }), 409);
    check(await patch(pet, arrived, { status: 'completed', data: report }, other), 404);
    const done = check(await patch(pet, arrived, { status: 'completed', data: {
      followUp: 'Review loose lead handling next time.', ...report,
    } }), 200);
    check(await patch(pet, done, { data: { ownerSummary: 'Rewrite after completion.' } }), 409);
    const savedReport = check(await list(pet), 200).records.find((r: { id: string }) => r.id === done.id)?.data;
    assert.equal(savedReport.followUp, 'Review loose lead handling next time.');
    assert.equal(savedReport.careOutcome, report.careOutcome);
    assert.equal(savedReport.ownerSummary, report.ownerSummary);
    const cohortVisit=(startTime:string)=>({...visit,data:{...visit.data,date:'2027-04-10',startTime,serviceType:'training'}});
    const cancelA=check(await post(pet,cohortVisit('08:00')),201),cancelB=check(await post(pet,cohortVisit('09:00')),201),preserveC=check(await post(pet,cohortVisit('10:00')),201);
    const householdCancellationPath=endpoint(pet)+'/household-cancellation',cancelCommand={householdId:house.id,householdVersion:house.version,timeZone:'UTC',visits:[{visitId:cancelA.id,version:cancelA.version},{visitId:cancelB.id,version:cancelB.version}],commandId:'e97226ec-dd6a-4ecb-a767-7b063bb45b51',confirmed:true};
    const cancelCohort=(payload:typeof cancelCommand,u=owner)=>app.inject({method:'POST',url:householdCancellationPath,headers:headers(u),payload});
    check(await cancelCohort(cancelCommand,staff),404);
    check(await cancelCohort(cancelCommand,other),404);
    check(await cancelCohort({...cancelCommand,visits:[cancelCommand.visits[0],{...cancelCommand.visits[1],version:cancelB.version+1}]}),409);
    assert.equal(check(await list(pet),200).records.find((r:{id:string})=>r.id===cancelA.id).status,'booked');
    const cancelledCohort=check(await cancelCohort(cancelCommand),200).receipt;
    assert.equal(cancelledCohort.entries.length,2);
    assert.equal(check(await cancelCohort(cancelCommand),200).receipt.id,cancelledCohort.id);
    check(await cancelCohort({...cancelCommand,visits:[cancelCommand.visits[0],{visitId:preserveC.id,version:preserveC.version}]}),409);
    assert.equal(check(await app.inject({method:'GET',url:householdCancellationPath+'/receipt?commandId='+cancelCommand.commandId,headers:headers(owner)}),200).receipt.id,cancelledCohort.id);
    const bookingRows=check(await list(pet),200).records;
    assert.equal(bookingRows.find((r:{id:string})=>r.id===cancelA.id).status,'cancelled');assert.equal(bookingRows.find((r:{id:string})=>r.id===cancelB.id).status,'cancelled');assert.equal(bookingRows.find((r:{id:string})=>r.id===preserveC.id).status,'booked');
    check(await patch(pet,preserveC,{status:'cancelled'}),200);

    assert.deepEqual(check(await list(pet, other), 200).records, []);
    const issue = (policy:'release'|'consume') => ({kind:'visit_package',title:'Single studio visit',data:{petId:profile.id,credits:1,noShowPolicy:policy}});
    check(await post(pet,issue('release'),staff),403);
    const pack = check(await post(pet,issue('release')),201);
    check(await patch(pet,pack,{data:{credits:99}}),409);
    const using = (time:string,packageId=pack.id) => ({...visit,data:{...visit.data,startTime:time,packageId}});
    const race=await Promise.all([post(pet,using('08:00'),staff),post(pet,using('09:00'),staff)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const first=race.find(r=>r.statusCode===201)!.json();
    check(await patch(pet,first,{data:{packageId:null}}),409);
    const rescheduled=check(await patch(pet,first,{data:{startTime:'07:00'}},staff),200);
    check(await post(pet,using('10:00'),staff),409);
    check(await patch(pet,rescheduled,{status:'cancelled'},staff),200);
    const again=check(await post(pet,using('10:00'),staff),201);
    const noShow=check(await patch(pet,again,{status:'no_show'},staff),200);
    const final=check(await post(pet,using('10:00'),staff),201);
    const checked=check(await patch(pet,final,{status:'arrived'},staff),200);
    const complete={status:'completed',data:{followUp:'Continue leash practice.'}};
    const finish=await Promise.all([patch(pet,checked,complete,staff),patch(pet,checked,complete,staff)]);
    assert.deepEqual(finish.map(r=>r.statusCode).sort(),[200,409]);
    check(await post(pet,using('12:00'),staff),409);
    const ledger=check(await list(pet,staff),200).records.filter((r:{data:{packageId?:string}})=>r.data.packageId===pack.id);
    assert.deepEqual(ledger.map((r:{status:string})=>r.status).sort(),['cancelled','completed','no_show']);
    assert.equal(ledger.filter((r:{id:string})=>r.id===noShow.id).length,1);
    const penalized=check(await post(pet,issue('consume')),201);
    const foreignPet=check(await post(pet,{kind:'pet_profile',title:'Cedar',data:{householdId:house.id,species:'Dog',handling:''}}),201);
    const mismatched=using('16:00',penalized.id);
    check(await post(pet,{...mismatched,data:{...mismatched.data,petId:foreignPet.id}}),409);
    const n=check(await post(pet,using('16:00',penalized.id)),201);
    check(await patch(pet,n,{status:'no_show'}),200);
    check(await post(pet,using('17:00',penalized.id)),409);
    assert.deepEqual(check(await list(pet, other), 200).records, []);
    const review = (effectiveFrom:string, validThrough:string|null, decision:'cleared'|'hold'='cleared') => ({
      kind:'eligibility_review',title:'Eligibility review',data:{petId:profile.id,effectiveFrom,validThrough,decision,reviewNote:'Manager-only synthetic reference.'},
    });
    check(await post(pet,review('2027-05-01','2027-05-03'),staff),403);
    check(await post(pet,review('2027-05-01','2027-05-03'),other),404);
    const clear = check(await post(pet,review('2027-05-01','2027-05-03')),201);
    check(await post(pet,review('2027-05-01','2027-05-07')),409);
    check(await patch(pet,clear,{data:{reviewNote:'Rewrite'}}),409);
    check(await patch(pet,clear,{data:{reviewNote:'Discover'}} ,staff),404);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='eligibility_review'),false);
    const future = (date:string,startTime='15:00')=>({...visit,data:{...visit.data,date,startTime}});
    check(await post(pet,future('2027-04-30'),staff),409);
    check(await post(pet,future('2027-05-04'),staff),409);
    const allowed = check(await post(pet,future('2027-05-03'),staff),201);
    check(await patch(pet,allowed,{data:{date:'2027-05-04'}},staff),409);
    check(await post(pet,review('2027-05-01',null,'hold')),201);
    check(await patch(pet,allowed,{status:'arrived'},staff),409);
    check(await post(pet,review('2027-05-03','2027-05-03')),201);
    check(await patch(pet,allowed,{status:'arrived'},staff),200);
    check(await post(pet,future('2027-05-04'),staff),409);


    const helperAccount=await createTestUser(); users.push(helperAccount);
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:helperAccount.id,role:'member'});
    const helper={...helperAccount,currentTenantId:owner.currentTenantId};
    const candidate=(u:typeof owner,email:string)=>app.inject({method:'POST',url:endpoint(pet)+'/worker-lookup',headers:headers(u),payload:{email}});
    check(await candidate(staff,staff.email),404);
    check(await candidate(owner,other.email),404);
    const worker=check(await candidate(owner,staff.email),200);
    assert.equal(worker.id,staff.id);
    assert.equal(worker.email,undefined);
    const qualification=(workerId:string,title:string)=>({kind:'worker_qualification',title,
      data:{workerId,effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}});
    check(await post(pet,qualification(staff.id,worker.name),staff),403);
    check(await post(pet,qualification(other.id,'Outside worker')),404);
    const workerPass=check(await post(pet,qualification(staff.id,worker.name)),201);
    check(await post(pet,qualification(staff.id,worker.name)),409);
    const linked=(date:string,startTime:string,workerQualificationId=workerPass.id)=>({...visit,data:{...visit.data,
      petId:foreignPet.id,date,startTime,staff:worker.name,workerQualificationId}});
    const hourInput={kind:'worker_availability',title:'Synthetic weekly hours',data:{qualificationId:workerPass.id,qualificationVersion:workerPass.version,workerId:staff.id,from:'2027-06-07',through:'2027-06-13',weekdayMask:62,opens:'08:00',closes:'17:00'}};
    check(await post(pet,hourInput,staff),403);
    const conflictsWithHours=check(await post(pet,linked('2027-06-07','18:00')),201);
    check(await post(pet,hourInput),409);
    check(await patch(pet,conflictsWithHours,{status:'cancelled'}),200);
    const workerHours=check(await post(pet,hourInput),201);
    check(await post(pet,hourInput),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===workerHours.id),false);
    check(await post(pet,linked('2027-06-07','18:00')),409);
    check(await post(pet,linked('2027-06-13','09:00')),409);
    const withinHours=check(await post(pet,linked('2027-06-07','09:00')),201);
    check(await patch(pet,withinHours,{data:{startTime:'16:30'}}),409); // 45-minute visit extends past closing.
    check(await patch(pet,withinHours,{status:'cancelled'}),200);
    const searchPath=endpoint(pet)+'/find-visit-slot',searchSource={householdId:house.id,householdVersion:house.version,petId:foreignPet.id,petVersion:foreignPet.version,roomId:null,roomVersion:null,serviceType:'training',date:'2027-06-07',duration:45,title:'Synthetic appointment search',location:'Studio',instruction:'',timeZone:'UTC'};
    const searchWorker={qualificationId:workerPass.id,qualificationVersion:workerPass.version};
    const searchInput={...searchSource,workers:[searchWorker],times:['09:00','18:00']};
    const search=(payload:typeof searchInput,u=owner)=>app.inject({method:'POST',url:searchPath+'/preview',headers:headers(u),payload});
    check(await search(searchInput,staff),404);const options=check(await search(searchInput),200).options;assert.equal(options.length,1);assert.equal(options[0].startTime,'09:00');
    const selectCommand={...searchSource,selection:{...searchWorker,startTime:'09:00'},reviewDigest:options[0].reviewDigest,commandId:'e7b8285d-d720-49ce-b491-363c6d37d59d',confirmed:true};
    const selectFound=(payload:typeof selectCommand,u=owner)=>app.inject({method:'POST',url:searchPath,headers:headers(u),payload});
    const raced=check(await post(pet,linked('2027-06-07','09:00')),201);check(await selectFound(selectCommand),409);check(await patch(pet,raced,{status:'cancelled'}),200);
    const found=check(await selectFound(selectCommand),200).receipt;assert.equal(check(await selectFound(selectCommand),200).receipt.visitId,found.visitId);check(await selectFound({...selectCommand,selection:{...searchWorker,startTime:'18:00'}}),409);
    const bookedViaSearch=check(await list(pet),200).records.find((r:{id:string})=>r.id===found.visitId);assert.equal(bookedViaSearch.status,'booked');assert.equal(bookedViaSearch.data.startTime,'09:00');assert.equal(bookedViaSearch.data.packageId,null);check(await patch(pet,bookedViaSearch,{status:'cancelled'}),200);

    check(await patch(pet,workerHours,{status:'released',data:{opens:'07:00'}}),409);
    check(await patch(pet,workerHours,{status:'released'}),200);
    const ordinaryAfterRelease=check(await post(pet,linked('2027-06-07','18:00')),201);
    check(await patch(pet,ordinaryAfterRelease,{status:'cancelled'}),200);
    const originalHours=check(await post(pet,hourInput),201),coveredVisit=check(await post(pet,linked('2027-06-07','09:00')),201);
    const replacementPath=endpoint(pet)+'/worker-hours-replacement',hoursReplacementCommand={sourceId:originalHours.id,sourceVersion:originalHours.version,commandId:'cc1859cc-bfd5-4c6e-b82e-b8deebd94f8f',weekdayMask:62,opens:'10:00',closes:'18:00',confirmed:true};
    const replace=(payload:typeof hoursReplacementCommand,u=owner)=>app.inject({method:'POST',url:replacementPath,headers:headers(u),payload});
    check(await replace(hoursReplacementCommand,staff),404);check(await replace(hoursReplacementCommand),409);
    const [unchangedHours]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,originalHours.id));assert.equal(unchangedHours.status,'active');assert.equal(unchangedHours.version,originalHours.version);
    const altered={...hoursReplacementCommand,opens:'08:00',closes:'18:00'},replacementReceipt=check(await replace(altered),200).receipt;
    assert.deepEqual(check(await replace(altered),200).receipt,replacementReceipt);check(await replace({...altered,closes:'19:00'}),409);
    const currentSchedule=check(await list(pet),200).records.find((r:{id:string})=>r.id===replacementReceipt.replacementId);assert.equal(currentSchedule.status,'active');assert.equal(currentSchedule.data.closes,'18:00');
    const [stillCovered]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,coveredVisit.id));assert.equal(stillCovered.version,coveredVisit.version);assert.equal(stillCovered.status,'booked');
    const dayVisit=check(await post(pet,linked('2027-06-09','09:00')),201);
    const adjustment={sourceId:currentSchedule.id,sourceVersion:currentSchedule.version,commandId:'91f0de1f-0402-4675-bdbc-4ee721a2b508',date:'2027-06-09',opens:'10:00',closes:'16:00',confirmed:true};
    const adjust=(payload:typeof adjustment,u=owner)=>app.inject({method:'POST',url:replacementPath+'/day',headers:headers(u),payload});
    check(await adjust(adjustment,staff),404);check(await adjust(adjustment),409);
    const [untouchedPattern]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,currentSchedule.id));assert.equal(untouchedPattern.status,'active');
    check(await patch(pet,dayVisit,{status:'cancelled'}),200);
    const split=check(await adjust(adjustment),200).receipt;assert.deepEqual(split.segments.map((x:any)=>[x.from,x.through,x.weekdayMask,x.opens,x.closes]),[['2027-06-07','2027-06-08',62,'08:00','18:00'],['2027-06-09','2027-06-09',8,'10:00','16:00'],['2027-06-10','2027-06-13',62,'08:00','18:00']]);
    assert.deepEqual(check(await adjust(adjustment),200).receipt,split);check(await adjust({...adjustment,opens:'11:00'}),409);
    check(await post(pet,linked('2027-06-09','09:00')),409);
    const adjacentVisit=check(await post(pet,linked('2027-06-10','09:00')),201);check(await patch(pet,adjacentVisit,{status:'cancelled'}),200);
    check(await patch(pet,coveredVisit,{status:'cancelled'}),200);
    for(const segment of split.segments){const pattern=check(await list(pet),200).records.find((r:{id:string})=>r.id===segment.id);check(await patch(pet,pattern,{status:'released'}),200);}

    check(await post(pet,linked('2027-06-04','10:00'),staff),409);
    check(await post(pet,linked('2027-06-16','10:00')),409);
    const assigned=check(await post(pet,linked('2027-06-04','10:00')),201);
    check(await post(pet,linked('2027-06-04','10:15')),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===assigned.id),true);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===workerPass.id),false);
    assert.equal(check(await list(pet,helper),200).records.some((r:{id:string})=>r.id===assigned.id),false);
    check(await patch(pet,assigned,{status:'arrived'},helper),404);
    check(await patch(pet,assigned,{data:{startTime:'11:00'}},staff),409);
    check(await patch(pet,assigned,{status:'arrived'},owner),404);
    check(await patch(pet,assigned,{data:{workerQualificationId:null}},owner),409);
    const attended=check(await patch(pet,assigned,{status:'arrived'},staff),200);
    const recorded=check(await patch(pet,attended,{status:'completed',data:{followUp:'No follow-up needed.'}},staff),200);
    assert.equal(recorded.status,'completed');
    const awaiting=check(await post(pet,linked('2027-06-04','12:00')),201);
    check(await patch(pet,workerPass,{status:'revoked'},owner),200);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===awaiting.id),false);
    check(await patch(pet,awaiting,{status:'arrived'},staff),409);
    const replacement=check(await post(pet,qualification(staff.id,worker.name)),201);
    check(await post(pet,linked('2027-06-04','12:30',replacement.id)),409);
    const reassigned=check(await patch(pet,awaiting,{data:{workerQualificationId:replacement.id}},owner),200);
    check(await patch(pet,reassigned,{status:'arrived'},staff),200);

    const roomData={roomLabel:'Quiet Room',capacity:2,turnaroundMinutes:10};
    const roomInput={kind:'pet_room',title:roomData.roomLabel,data:roomData};
    check(await post(pet,roomInput,staff),403);
    const room=check(await post(pet,roomInput),201);
    check(await post(pet,{...roomInput,data:{...roomData,roomLabel:'quiet room'}}),409);
    const extra=async(title:string)=>check(await post(pet,{kind:'pet_profile',title,data:{
      householdId:house.id,species:'Dog',handling:'',
    }}),201);
    const [roomPet1,roomPet2,roomPet3]=await Promise.all([extra('Birch'),extra('Pine'),extra('Ash')]);
    const inRoom=(petId:string,staffName:string,startTime:string,roomId:string|null=room.id)=>({...visit,data:{...visit.data,
      petId,staff:staffName,startTime,location:roomData.roomLabel,roomId,date:'2027-07-08',duration:30}});
    check(await post(pet,inRoom(roomPet1.id,'Room staff one','10:00',null),staff),409);
    check(await post(pet,inRoom(roomPet1.id,'Room staff one','23:30'),staff),409);
    const raceRoom=await Promise.all([post(pet,inRoom(roomPet1.id,'Room staff one','10:00'),staff),
      post(pet,inRoom(roomPet2.id,'Room staff two','10:00'),staff),
      post(pet,inRoom(roomPet3.id,'Room staff three','10:00'),staff)]);
    assert.deepEqual(raceRoom.map(r=>r.statusCode).sort(),[201,201,409]);
    const slots=raceRoom.filter(r=>r.statusCode===201).map(r=>r.json());
    const packet=[[roomPet1,'Room staff one'],[roomPet2,'Room staff two'],[roomPet3,'Room staff three']] as const;
    const [blockedPet,unassigned]=packet[raceRoom.findIndex(r=>r.statusCode===409)];
    check(await post(pet,inRoom(blockedPet.id,unassigned,'10:30'),staff),409);
    const atBoundary=check(await post(pet,inRoom(blockedPet.id,unassigned,'10:40'),staff),201);
    check(await patch(pet,atBoundary,{data:{startTime:'10:39'}},staff),409);
    check(await patch(pet,room,{status:'retired'}),409);
    const closureInput={kind:'pet_room_closure',title:'Synthetic maintenance closure',data:{roomId:room.id,roomVersion:room.version,fromDate:'2027-07-08',throughDate:'2027-07-09',reason:'maintenance'}};
    check(await post(pet,closureInput,staff),403);
    check(await post(pet,closureInput),409); // Open room appointments must be resolved first.

    check(await patch(pet,slots[0],{status:'cancelled'},staff),200);
    const movedEarlier=check(await patch(pet,atBoundary,{data:{startTime:'10:30'}},staff),200);
    assert.equal(movedEarlier.data.startTime,'10:30');
    const outsiderHouse=check(await post(pet,{kind:'household',title:'Other household',data:{handoff:''}},other),201);
    const outsiderPet=check(await post(pet,{kind:'pet_profile',title:'Other pet',data:{
      householdId:outsiderHouse.id,species:'Dog',handling:'',
    }},other),201);
    check(await post(pet,inRoom(outsiderPet.id,'Outside staff','14:00'),other),404);
    assert.equal(check(await list(pet,other),200).records.some((r:{id:string})=>r.id===room.id),false);
    check(await patch(pet,slots[1],{status:'cancelled'},staff),200);
    check(await patch(pet,movedEarlier,{status:'cancelled'},staff),200);
    const closure=check(await post(pet,closureInput),201);
    check(await post(pet,closureInput),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===closure.id),false);
    check(await post(pet,inRoom(blockedPet.id,unassigned,'14:00'),staff),409);
    check(await post(pet,{...inRoom(blockedPet.id,unassigned,'14:00'),data:{...inRoom(blockedPet.id,unassigned,'14:00').data,date:'2027-07-09'}},staff),409);
    const otherDay=check(await post(pet,{...inRoom(blockedPet.id,unassigned,'14:00'),data:{...inRoom(blockedPet.id,unassigned,'14:00').data,date:'2027-07-10'}},staff),201);
    check(await patch(pet,otherDay,{data:{date:'2027-07-09'}},staff),409);
    check(await patch(pet,otherDay,{status:'cancelled'},staff),200);
    check(await patch(pet,room,{status:'retired'}),409);
    check(await patch(pet,closure,{status:'released',data:{throughDate:'2027-07-10'}}),409);
    check(await patch(pet,closure,{status:'released'}),200);
    const reopened=check(await post(pet,inRoom(blockedPet.id,unassigned,'14:00'),staff),201);
    check(await patch(pet,reopened,{status:'cancelled'},staff),200);
    // A bounded future local maintenance window blocks only its overlapping
    // service and turnaround intervals, never unrelated same-day appointments.
    const partial={...closureInput,data:{...closureInput.data,throughDate:'2027-07-08',fromTime:'14:00',throughTime:'15:00'}};
    const obstructing=check(await post(pet,inRoom(blockedPet.id,unassigned,'13:30'),staff),201);
    check(await post(pet,partial),409); // turnaround alone overlaps maintenance
    check(await patch(pet,obstructing,{status:'cancelled'},staff),200);
    check(await post(pet,{...partial,data:{...partial.data,throughDate:'2027-07-09'}}),400);
    check(await post(pet,partial,staff),403);
    const partialClosed=check(await post(pet,partial),201);
    check(await post(pet,{...partial,data:{...partial.data,fromTime:'14:30',throughTime:'15:30'}}),409);
    check(await post(pet,closureInput),409);
    check(await post(pet,inRoom(blockedPet.id,unassigned,'13:21'),staff),409);
    const boundaryBefore=check(await post(pet,inRoom(blockedPet.id,unassigned,'13:20'),staff),201);
    const boundaryAfter=check(await post(pet,inRoom(blockedPet.id,unassigned,'15:00'),staff),201);
    check(await patch(pet,boundaryAfter,{data:{startTime:'14:59'}},staff),409);
    check(await patch(pet,partialClosed,{status:'released',data:{fromTime:'14:05'}}),409);
    check(await patch(pet,boundaryBefore,{status:'cancelled'},staff),200);
    check(await patch(pet,boundaryAfter,{status:'cancelled'},staff),200);
    const adjacent=check(await post(pet,{...partial,data:{...partial.data,fromTime:'15:00',throughTime:'15:30'}},),201);
    check(await patch(pet,partialClosed,{status:'released'}),200);
    check(await post(pet,inRoom(blockedPet.id,unassigned,'15:00'),staff),409); // adjacent closure remains active
    const newlyOpen=check(await post(pet,inRoom(blockedPet.id,unassigned,'14:00'),staff),201);
    check(await patch(pet,newlyOpen,{status:'cancelled'},staff),200);
    check(await patch(pet,adjacent,{status:'released'}),200);
    check(await patch(pet,room,{status:'retired'}),200);
    check(await post(pet,inRoom(blockedPet.id,unassigned,'14:00'),staff),409);

    const group=(startTime:string, label='Beginner class')=>({kind:'group_class',title:label,data:{
      classLabel:label,date:'2027-08-02',startTime,duration:45,capacity:2,
    }});
    check(await post(pet,group('10:00'),staff),403);
    const session=check(await post(pet,group('10:00')),201);
    const overlap=check(await post(pet,group('10:15','Adjacent class')),201);
    const candidateSeat=(petId:string,classId=session.id)=>({kind:'class_enrollment',title:'Class reservation',data:{classId,petId}});
    check(await post(pet,candidateSeat(outsiderPet.id),other),404);
    check(await post(pet,candidateSeat(outsiderPet.id),staff),404);
    check(await post(pet,candidateSeat(profile.id),staff),409); // An expired private clearance protects classes too.
    const classRace=await Promise.all([post(pet,candidateSeat(roomPet1.id),staff),
      post(pet,candidateSeat(roomPet2.id),staff),post(pet,candidateSeat(roomPet3.id),helper)]);
    assert.deepEqual(classRace.map(r=>r.statusCode).sort(),[201,201,409]);
    const classSeats=classRace.filter(r=>r.statusCode===201).map(r=>r.json());
    const rejectedPet=[roomPet1,roomPet2,roomPet3][classRace.findIndex(r=>r.statusCode===409)];
    const classPet=classSeats[0].data.petId;
    check(await post(pet,candidateSeat(classPet),staff),409);
    check(await post(pet,candidateSeat(classPet,overlap.id),staff),409);
    const privateVisit={...visit,data:{...visit.data,petId:classPet,date:'2027-08-02',startTime:'10:15',staff:'Unrelated instructor'}};
    check(await post(pet,privateVisit,staff),409);
    const oppositeVisit=check(await post(pet,{...privateVisit,data:{...privateVisit.data,petId:rejectedPet.id}},staff),201);
    check(await post(pet,candidateSeat(rejectedPet.id,overlap.id),staff),409);
    check(await patch(pet,oppositeVisit,{status:'cancelled'},staff),200);
    check(await patch(pet,session,{status:'completed'}),409);
    const cancelSeat=check(await patch(pet,classSeats[0],{status:'cancelled'},staff),200);
    check(await patch(pet,cancelSeat,{status:'attended'},staff),409);
    const replacementSeat=check(await post(pet,candidateSeat(rejectedPet.id),staff),201);
    const presented=await db.select().from(moduleWorkflowItems);
    assert.equal(presented.filter(row=>row.id===replacementSeat.id).length,1);
    check(await patch(pet,classSeats[1],{status:'attended'},staff),200);
    check(await patch(pet,replacementSeat,{status:'no_show'},staff),200);
    check(await post(pet,candidateSeat(classPet),staff),409); // Attendance/no-show remains in the seat ledger.
    check(await patch(pet,session,{status:'cancelled'}),409);
    check(await patch(pet,session,{status:'completed'},staff),403);
    check(await patch(pet,session,{status:'completed'}),200);
    check(await post(pet,candidateSeat(classPet),staff),409);

    const queuedClass=check(await post(pet,group('14:00','Waitlist group')),201);
    const reserve=(petId:string)=>candidateSeat(petId,queuedClass.id);
    const queue=(petId:string)=>({kind:'class_waitlist',title:'Waitlist entry',data:{classId:queuedClass.id,petId}});
    const qSeat1=check(await post(pet,reserve(roomPet1.id),staff),201);
    const qSeat2=check(await post(pet,reserve(roomPet2.id),staff),201);
    check(await post(pet,queue(outsiderPet.id),other),404);
    check(await post(pet,{...queue(roomPet3.id),data:{...queue(roomPet3.id).data,queuePosition:1}},staff),409);
    const qFirst=check(await post(pet,queue(roomPet3.id),staff),201);
    const qSecond=check(await post(pet,queue(foreignPet.id),staff),201);
    assert.deepEqual([qFirst.data.queuePosition,qSecond.data.queuePosition],[1,2]);
    check(await post(pet,queue(roomPet3.id),staff),409);
    check(await patch(pet,qFirst,{status:'offered'},staff),409);
    check(await patch(pet,qSeat1,{status:'cancelled'},staff),200);
    check(await patch(pet,qSecond,{status:'offered'},staff),409);
    const offer=check(await patch(pet,qFirst,{status:'offered'},staff),200);
    assert.ok(Date.parse(offer.data.offerExpiresAt)>Date.now());
    check(await patch(pet,qSecond,{status:'offered'},staff),409);
    check(await post(pet,reserve(foreignPet.id),staff),409);
    check(await patch(pet,offer,{status:'accepted',data:{offerExpiresAt:'2099-01-01T00:00:00.000Z'}},staff),409);
    await db.update(moduleWorkflowItems).set({data:{...offer.data,offerExpiresAt:'2000-01-01T00:00:00.000Z'}})
      .where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.id,offer.id)));
    check(await patch(pet,offer,{status:'accepted'},staff),409);
    const nextOffer=check(await patch(pet,qSecond,{status:'offered'},staff),200); // An expired stored offer does not require cleanup.
    check(await patch(pet,offer,{status:'expired'},staff),200);
    const accepts=await Promise.all([patch(pet,nextOffer,{status:'accepted'},staff),patch(pet,nextOffer,{status:'accepted'},staff)]);
    assert.deepEqual(accepts.map(r=>r.statusCode).sort(),[200,409]);
    const acceptance=accepts.find(r=>r.statusCode===200)!.json();
    const held=check(await list(pet,staff),200).records.filter((r:{kind:string;data:{classId?:string;petId?:string}})=>
      r.kind==='class_enrollment'&&r.data.classId===queuedClass.id&&r.data.petId===foreignPet.id);
    assert.deepEqual(held.map((r:{id:string})=>r.id),[acceptance.data.enrollmentId]);
    check(await post(pet,reserve(roomPet3.id),staff),409);
    const pending=check(await post(pet,queue(roomPet3.id),staff),201);
    check(await patch(pet,held[0],{status:'attended'},staff),200);
    check(await patch(pet,qSeat2,{status:'no_show'},staff),200);
    check(await patch(pet,queuedClass,{status:'completed'}),200);
    const closedQueue=check(await list(pet,staff),200).records.find((r:{id:string})=>r.id===pending.id);
    assert.equal(closedQueue.status,'withdrawn');

    const seriesTerms={classLabel:'Spring skills',startsOn:'2026-03-01',startTime:'10:00',duration:45,
      capacity:2,sessions:2,timeZone:'America/New_York'};
    const seriesInput={kind:'class_series',title:'Spring skills series',data:seriesTerms};
    check(await post(pet,seriesInput,staff),403);
    check(await post(pet,{...seriesInput,data:{...seriesTerms,startTime:'02:30'}}),409);
    check(await post(pet,{...seriesInput,data:{...seriesTerms,preview:'[]'}}),409);
    const series=check(await post(pet,seriesInput),201);
    const parsed=JSON.parse(series.data.preview);
    assert.deepEqual(parsed.map((n:{startsAtUtc:string})=>n.startsAtUtc),['2026-03-01T15:00:00.000Z','2026-03-08T14:00:00.000Z']);
    const copies=async()=>check(await list(pet,staff),200).records.filter((r:{kind:string;data:{seriesId?:string}})=>
      r.kind==='group_class'&&r.data.seriesId===series.id);
    assert.equal((await copies()).length,0);
    check(await patch(pet,series,{status:'published'},staff),404);
    check(await patch(pet,series,{status:'published',data:{capacity:3}}),409);
    check(await post(pet,{...seriesInput,data:{...seriesTerms,timeZone:'America/Chicago'}}),409);
    const conflicting={kind:'group_class',title:'Existing class',data:{classLabel:seriesTerms.classLabel,date:'2026-03-08',
      startTime:'10:00',duration:45,capacity:2}};
    check(await post(pet,{...conflicting,data:{...conflicting.data,seriesId:series.id,timeZone:seriesTerms.timeZone,startsAtUtc:'2026-03-08T14:00:00.000Z'}}),409);
    const existingClass=check(await post(pet,conflicting),201);
    check(await patch(pet,series,{status:'published'}),409);
    assert.equal((await copies()).length,0);
    check(await patch(pet,existingClass,{status:'cancelled'}),200);
    const seriesRace=await Promise.all([patch(pet,series,{status:'published'}),patch(pet,series,{status:'published'})]);
    assert.deepEqual(seriesRace.map(r=>r.statusCode).sort(),[200,409]);
    const generated=await copies();
    assert.equal(generated.length,2);
    assert.deepEqual(generated.map((row:{data:{date:string}})=>row.data.date).sort(),['2026-03-01','2026-03-08']);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===series.id),false);
    assert.equal(check(await list(pet,other),200).records.some((r:{data:{seriesId?:string}})=>r.data.seriesId===series.id),false);
    check(await post(pet,conflicting),409);
    const generatedSeat=check(await post(pet,candidateSeat(roomPet3.id,generated[0].id),staff),201);
    check(await patch(pet,generatedSeat,{status:'attended'},staff),200);

    const goalInput={kind:'training_goal',title:'Calm doorway',data:{petId:roomPet1.id,goalLabel:'Calm doorway',targetPercent:80,minimumTrials:5}};
    check(await post(pet,goalInput,staff),403);
    check(await post(pet,goalInput,other),404);
    const goal=check(await post(pet,goalInput),201);
    const wrongGoal=check(await post(pet,{...goalInput,data:{...goalInput.data,petId:roomPet2.id}}),201);
    check(await patch(pet,goal,{status:'achieved'}),409);
    check(await patch(pet,goal,{data:{targetPercent:10}}),409);
    const practice=(startTime:string)=>({...visit,data:{...visit.data,petId:roomPet1.id,date:'2027-06-05',
      startTime,staff:worker.name,workerQualificationId:replacement.id}});
    const firstPractice=check(await post(pet,practice('09:00')),201);
    const measurement={trainingGoalId:goal.id,observedAttempts:4,observedSuccesses:4,shareProgress:false};
    check(await patch(pet,firstPractice,{data:measurement},owner),409);
    const checkedPractice=check(await patch(pet,firstPractice,{status:'arrived'},staff),200);
    const progress={status:'completed',data:{...measurement,followUp:'Internal-only appointment note.'}};
    check(await patch(pet,checkedPractice,progress,helper),404);
    check(await patch(pet,checkedPractice,{...progress,data:{...progress.data,trainingGoalId:wrongGoal.id}},staff),404);
    check(await patch(pet,checkedPractice,{...progress,data:{...progress.data,shareProgress:true}},staff),400);
    check(await patch(pet,checkedPractice,{...progress,data:{...progress.data,goalLabelSnapshot:'Forged label',
      targetPercentSnapshot:5,minimumTrialsSnapshot:1}},staff),409);
    const observed=check(await patch(pet,checkedPractice,progress,staff),200);
    assert.equal(observed.data.goalLabelSnapshot,'Calm doorway');
    assert.equal(observed.data.shareProgress,false);
    assert.equal(observed.data.targetPercentSnapshot,80);
    assert.equal(observed.data.minimumTrialsSnapshot,5);
    assert.equal(check(await list(pet,helper),200).records.some((r:{id:string})=>r.id===observed.id),false);
    check(await patch(pet,goal,{status:'achieved'}),409);
    const secondPractice=check(await post(pet,practice('10:00')),201);
    const checkedSecond=check(await patch(pet,secondPractice,{status:'arrived'},staff),200);
    const shared=check(await patch(pet,checkedSecond,{status:'completed',data:{...progress.data,observedAttempts:5,
      shareProgress:true,careOutcome:'as_planned',ownerSummary:'We practiced calm waits by the door.'}},staff),200);
    assert.equal(shared.data.shareProgress,true);
    check(await patch(pet,shared,{data:{shareProgress:false}},staff),409);
    check(await patch(pet,goal,{status:'achieved'},staff),403);
    const approveMeasure=(row:{id:string;version:number})=>({status:'achieved',data:{achievementVisitId:row.id,achievementVisitVersion:row.version}});
    check(await patch(pet,goal,{status:'achieved'}),409);
    check(await patch(pet,goal,approveMeasure(observed)),409);
    check(await patch(pet,goal,approveMeasure({...shared,version:shared.version-1})),409);
    const achievedGoal=check(await patch(pet,goal,approveMeasure(shared)),200);
    assert.equal(achievedGoal.data.achievementVisitId,undefined);
    const [achievement]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:private_training_goal_achievement'),
      sql`${moduleWorkflowItems.data}->>'goalId'=${goal.id}`));
    assert.deepEqual([achievement.data.goalVersion,achievement.data.visitId,achievement.data.visitVersion],
      [achievedGoal.version,shared.id,shared.version]);
    assert.equal(check(await list(pet),200).records.some((r:{id:string})=>r.id===achievement.id),false);
    const successorPath=endpoint(pet)+'/training-goal-successor';
    const successorCommand={goalId:wrongGoal.id,goalVersion:wrongGoal.version,terms:{goalLabel:'Calm doorway with visitors',targetPercent:90,minimumTrials:8},commandId:'9a13e0b9-560b-4c78-8025-b3520ef2935c',confirmed:true};
    const replaceGoal=(payload:typeof successorCommand,u=owner)=>app.inject({method:'POST',url:successorPath,headers:headers(u),payload});
    check(await replaceGoal(successorCommand,staff),404);
    check(await replaceGoal(successorCommand,other),404);
    check(await replaceGoal({...successorCommand,goalVersion:wrongGoal.version+1}),409);
    check(await replaceGoal({...successorCommand,goalId:goal.id,goalVersion:achievedGoal.version}),409);
    const revised=check(await replaceGoal(successorCommand),200).receipt;
    assert.equal(check(await replaceGoal(successorCommand),200).receipt.successorId,revised.successorId);
    check(await replaceGoal({...successorCommand,terms:{...successorCommand.terms,targetPercent:95}}),409);
    const revisionRead=check(await app.inject({method:'GET',url:successorPath+'/receipt?commandId='+successorCommand.commandId,headers:headers(owner)}),200);
    assert.equal(revisionRead.receipt.successorId,revised.successorId);
    const goalRecords=check(await list(pet),200).records;
    assert.equal(goalRecords.find((r:{id:string})=>r.id===wrongGoal.id).status,'retired');
    assert.equal(goalRecords.find((r:{id:string})=>r.id===revised.successorId).status,'working');
    assert.equal(goalRecords.find((r:{id:string})=>r.id===revised.successorId).data.targetPercent,90);
    assert.equal(goalRecords.find((r:{id:string})=>r.id===shared.id).data.trainingGoalId,goal.id);


    const backupAccount=await createTestUser(); users.push(backupAccount);
    await db.update(userAccounts).set({name:'Backup Jules'}).where(eq(userAccounts.id,backupAccount.id));
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:backupAccount.id,role:'member'});
    const backupActor={...backupAccount,currentTenantId:owner.currentTenantId};
    const backupPass=check(await post(pet,qualification(backupActor.id,'Backup Jules')),201);
    const unusablePass=qualification(helper.id,'Unavailable account');
    const expiredPass=check(await post(pet,{...unusablePass,data:{...unusablePass.data,validThrough:'2027-06-01'}}),201);
    const dispatchVisit=(startTime:string)=>({...practice(startTime),data:{...practice(startTime).data,date:'2027-06-08'}});
    const atRisk=check(await post(pet,dispatchVisit('09:30')),201);
    const reportDispatch=(visitId:string,incident:'late'|'missed'='late')=>({kind:'visit_dispatch',title:'Visit dispatch incident',
      data:{visitId,incident,incidentNote:'Assigned worker reported delayed.'}});
    check(await post(pet,reportDispatch(atRisk.id),staff),403);
    check(await post(pet,reportDispatch(atRisk.id),other),404);
    const fromAgenda=reportDispatch(atRisk.id);
    assert.match(check(await post(pet,{...fromAgenda,data:{...fromAgenda.data,expectedVisitVersion:atRisk.version+1}}),409).error,
      /exact appointment changed/);
    const dispatch=check(await post(pet,{...fromAgenda,data:{...fromAgenda.data,expectedVisitVersion:atRisk.version}}),201);
    assert.equal(dispatch.data.originalBookingVersion,atRisk.version);
    assert.equal(dispatch.data.expectedVisitVersion,undefined);
    check(await post(pet,reportDispatch(atRisk.id)),409);
    assert.equal(dispatch.data.originalWorkerId,staff.id);
    assert.equal(dispatch.data.originalQualificationId,replacement.id);
    assert.equal(dispatch.data.originalBookingVersion,atRisk.version);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===dispatch.id),false);
    const decision=(replacementQualificationId:string)=>({status:'reassigned',
      data:{replacementQualificationId,resolutionNote:'Backup confirmed by manager.'}});
    check(await patch(pet,dispatch,decision(backupPass.id),staff),404);
    check(await patch(pet,dispatch,decision(replacement.id)),409);
    check(await patch(pet,dispatch,decision(expiredPass.id)),409);
    check(await patch(pet,dispatch,{...decision(backupPass.id),data:{...decision(backupPass.id).data,originalStaff:'Forged'}}),409);
    const overlapVisit=dispatchVisit('09:45');
    const conflictVisit=check(await post(pet,{...overlapVisit,data:{...overlapVisit.data,
      petId:roomPet2.id,staff:'Backup Jules',workerQualificationId:null}},staff),201);
    check(await patch(pet,dispatch,decision(backupPass.id)),409);
    check(await patch(pet,conflictVisit,{status:'cancelled'},staff),200);
    const raceDispatch=await Promise.all([patch(pet,dispatch,decision(backupPass.id)),patch(pet,dispatch,decision(backupPass.id))]);
    assert.deepEqual(raceDispatch.map(r=>r.statusCode).sort(),[200,409]);
    const dispatchReceipt=raceDispatch.find(r=>r.statusCode===200)!.json();
    assert.equal(dispatchReceipt.data.originalQualificationId,replacement.id);
    assert.equal(dispatchReceipt.data.replacementWorkerId,backupActor.id);
    assert.equal(dispatchReceipt.data.reassignedBookingVersion,atRisk.version+1);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===atRisk.id),false);
    const assignedBackup=check(await list(pet,backupActor),200).records.find((r:{id:string})=>r.id===atRisk.id);
    assert.deepEqual([assignedBackup.data.staff,assignedBackup.data.petId,assignedBackup.data.startTime],
      ['Backup Jules',atRisk.data.petId,atRisk.data.startTime]);
    check(await patch(pet,assignedBackup,{status:'arrived'},staff),404);
    check(await patch(pet,assignedBackup,{status:'arrived'},backupActor),200);
    check(await patch(pet,dispatchReceipt,{data:{resolutionNote:'Rewrite'}},owner),409);
    const changedVisit=check(await post(pet,dispatchVisit('13:30')),201);
    const staleIncident=check(await post(pet,reportDispatch(changedVisit.id,'missed')),201);
    check(await patch(pet,changedVisit,{data:{startTime:'14:00'}},owner),200);
    check(await patch(pet,staleIncident,decision(backupPass.id)),409);
    check(await patch(pet,staleIncident,{status:'closed_no_change',data:{replacementQualificationId:null,
      resolutionNote:'Original visit was rescheduled by the desk.'}}),200);
    const deferInput=group('15:00','Clearance desk');
    const deferClass=check(await post(pet,{...deferInput,data:{...deferInput.data,date:'2027-09-05',capacity:1}}),201);
    const deferQueue=(petId:string)=>({...queue(petId),data:{classId:deferClass.id,petId}});
    const affected=check(await post(pet,deferQueue(roomPet3.id),staff),201);
    const nextPet=check(await post(pet,deferQueue(roomPet2.id),staff),201);
    check(await patch(pet,nextPet,{status:'deferred'},staff),409);
    check(await patch(pet,affected,{status:'deferred'},staff),409);
    const activeOffer=check(await patch(pet,affected,{status:'offered'},staff),200);
    const holdInput=review('2027-09-05',null,'hold');
    check(await post(pet,{...holdInput,data:{...holdInput.data,petId:roomPet3.id}}),201);
    check(await patch(pet,activeOffer,{status:'accepted'},staff),409);
    check(await patch(pet,activeOffer,{status:'deferred'},other),404);
    const deferRace=await Promise.all([patch(pet,activeOffer,{status:'deferred'},staff),patch(pet,activeOffer,{status:'deferred'},staff)]);
    assert.deepEqual(deferRace.map(r=>r.statusCode).sort(),[200,409]);
    const deferred=deferRace.find(r=>r.statusCode===200)!.json();
    assert.equal(deferred.data.offerExpiresAt,activeOffer.data.offerExpiresAt);
    assert.equal(deferred.data.enrollmentId,undefined);
    assert.equal(JSON.stringify(deferred).includes(holdInput.data.reviewNote),false);
    check(await post(pet,deferQueue(roomPet3.id),staff),409);
    const releasedOffer=check(await patch(pet,nextPet,{status:'offered'},staff),200);
    check(await patch(pet,releasedOffer,{status:'accepted'},staff),200);
    const waiverPayload=(revision:number,terms:string)=>({kind:'waiver_edition',title:'Test waiver waiverPayload',data:{revision,terms}});
    const terms='Synthetic terms: review the quiet entry procedure.';
    check(await post(pet,waiverPayload(1,terms),staff),403);
    const waiverRace=await Promise.all([post(pet,waiverPayload(1,terms)),post(pet,waiverPayload(1,terms))]);
    assert.deepEqual(waiverRace.map(r=>r.statusCode).sort(),[201,409]);
    const v1=waiverRace.find(r=>r.statusCode===201)!.json();
    check(await patch(pet,v1,{data:{terms:'Cannot replace original terms'}},owner),409);
    const [intakeA,intakeB,intakeC]=await Promise.all([extra('Fiction one'),extra('Fiction two'),extra('Fiction unrelated')]);
    const intakeFor=(waiverId:string,pets:string[])=>({kind:'household_intake',title:'Synthetic intake',data:{
      householdId:house.id,waiverId,petIds:JSON.stringify(pets),service:'training',contactName:'Synthetic emergency contact',
      contactPhone:'+1 202 555 0103',privateNote:'Private synthetic intake marker',
    }});
    check(await post(pet,intakeFor(v1.id,[intakeA.id,intakeA.id])),400);
    check(await post(pet,intakeFor(v1.id,[intakeA.id,outsiderPet.id])),404);
    const input=intakeFor(v1.id,[intakeA.id,intakeB.id]);
    check(await post(pet,input,staff),403);
    const intakeVisit=(petId:string,time:string)=>({...visit,data:{...visit.data,petId,date:'2027-11-08',startTime:time}});
    const pendingArrival=check(await post(pet,intakeVisit(intakeA.id,'12:30'),staff),201);
    const firstIntake=check(await post(pet,input),201);
    check(await post(pet,intakeFor(v1.id,[intakeB.id,intakeA.id])),409);
    check(await post(pet,intakeVisit(intakeB.id,'13:45'),staff),409);
    const blockedArrival=await patch(pet,pendingArrival,{status:'arrived'},staff);
    check(blockedArrival,409);
    assert.equal(blockedArrival.body.includes(input.data.privateNote),false);
    check(await post(pet,intakeVisit(intakeC.id,'15:30'),staff),201);
    const intakeAck={status:'acknowledged',data:{acknowledger:'Synthetic owner',ackSource:'written_record',ackReference:'Private local record F-23'}};
    check(await patch(pet,firstIntake,intakeAck,staff),404);
    check(await patch(pet,firstIntake,intakeAck,other),404);
    check(await patch(pet,firstIntake,{...intakeAck,data:{...intakeAck.data,contactPhone:'202 555 0119'}},owner),409);
    check(await patch(pet,firstIntake,{...intakeAck,data:{...intakeAck.data,ackActorId:staff.id,ackAt:'2027-11-08T10:00:00Z'}},owner),409);
    const ackRace=await Promise.all([patch(pet,firstIntake,intakeAck),patch(pet,firstIntake,intakeAck)]);
    assert.deepEqual(ackRace.map(r=>r.statusCode).sort(),[200,409]);
    const waiverReceipt=ackRace.find(r=>r.statusCode===200)!.json();
    assert.deepEqual([waiverReceipt.data.waiverId,waiverReceipt.data.ackActorId],[v1.id,owner.id]);
    assert.ok(Date.parse(waiverReceipt.data.ackAt));
    check(await patch(pet,waiverReceipt,{status:'voided'}),409);
    check(await patch(pet,pendingArrival,{status:'arrived'},staff),200);
    const v2=check(await post(pet,waiverPayload(2,'Synthetic revised terms: review both entry procedures.')),201);
    check(await post(pet,input),409);
    check(await post(pet,intakeVisit(intakeB.id,'13:45'),staff),409);
    const followUp=intakeFor(v2.id,[intakeA.id,intakeB.id]);
    const linkedIntake={...followUp,data:{...followUp.data,contactName:'Fresh synthetic confirmation',supersedesIntakeId:waiverReceipt.id,
      supersedesIntakeVersion:waiverReceipt.version}};
    check(await post(pet,{...linkedIntake,data:{...linkedIntake.data,supersedesIntakeVersion:waiverReceipt.version-1}}),409);
    check(await post(pet,{...linkedIntake,data:{...linkedIntake.data,petIds:JSON.stringify([intakeA.id])}}),409);
    check(await post(pet,{...linkedIntake,data:{...linkedIntake.data,service:'classes'}}),409);
    const linkedReview=check(await post(pet,linkedIntake),201);
    assert.equal(linkedReview.status,'pending');
    assert.equal(linkedReview.data.ackActorId,undefined);
    assert.equal(linkedReview.data.contactName,'Fresh synthetic confirmation');
    assert.equal(linkedReview.data.supersedesIntakeId,waiverReceipt.id);
    check(await post(pet,linkedIntake),409);
    check(await post(pet,intakeVisit(intakeB.id,'13:45'),staff),409);
    check(await patch(pet,linkedReview,{status:'voided'}),200);
    const onlyA=intakeFor(v2.id,[intakeA.id]);
    const mistake=check(await post(pet,onlyA),201);
    check(await patch(pet,mistake,{status:'voided'}),200);
    const renewed=check(await post(pet,onlyA),201);
    await db.update(moduleWorkflowItems).set({status:'inactive'}).where(eq(moduleWorkflowItems.id,intakeA.id));
    check(await patch(pet,renewed,intakeAck),404);
    await db.update(moduleWorkflowItems).set({status:'active'}).where(eq(moduleWorkflowItems.id,intakeA.id));
    check(await patch(pet,renewed,intakeAck),200);
    check(await post(pet,intakeVisit(intakeA.id,'14:15'),staff),201);
    check(await post(pet,intakeVisit(intakeB.id,'13:45'),staff),409);
    const privateManager=check(await list(pet),200).records;
    const kept=privateManager.find((r:{id:string})=>r.id===v1.id);
    assert.equal(kept.data.terms,terms);
    assert.equal(privateManager.find((r:{id:string})=>r.id===waiverReceipt.id).data.waiverId,v1.id);
    const staffList=check(await list(pet,staff),200).records;
    assert.equal(staffList.some((r:{kind:string})=>['household_intake','waiver_edition'].includes(r.kind)),false);
    const practiceTopic=(revision:number,instructions:string,video='https://www.youtube.com/watch?v=AbCdEfGhI01')=>({
      kind:'homework_edition',title:'Lead practice',data:{topic:'loose-lead',label:'Lead practice',revision,instructions,video},
    });
    check(await post(pet,practiceTopic(1,'Practice one calm step.'),staff),403);
    for(const video of ['https://youtube.com/watch?v=AbCdEfGhI01','https://www.youtube.com/watch?v=AbCdEfGhI01&token=private',
      'https://www.youtube.com.attacker.invalid/watch?v=AbCdEfGhI01','https://person@vimeo.com/123456','javascript:alert(1)'])
      check(await post(pet,practiceTopic(1,'Practice one calm step.',video)),400);
    const versionRace=await Promise.all([post(pet,practiceTopic(1,'Practice one calm step.')),post(pet,practiceTopic(1,'Practice one calm step.'))]);
    assert.deepEqual(versionRace.map(r=>r.statusCode).sort(),[201,409]);
    const practice1=versionRace.find(r=>r.statusCode===201)!.json();
    check(await patch(pet,practice1,{data:{instructions:'Cannot change the original instructions.'}}),409);
    const foreignEdition=check(await post(pet,practiceTopic(1,'Not visible across tenants.'),other),201);
    const practicePet=await extra('Synthetic practice pet');
    const practiceVisit=(startTime:string)=>({...visit,data:{...visit.data,petId:practicePet.id,date:'2027-12-01',startTime}});
    const appointment=check(await post(pet,practiceVisit('10:00'),staff),201);
    const checkedIn=check(await patch(pet,appointment,{status:'arrived'},staff),200);
    const materialReport=(id:string)=>({status:'completed',data:{followUp:'Private synthetic trainer memo',careOutcome:'as_planned',
      ownerSummary:'Short lead practice.',homeworkEditionId:id}});
    check(await patch(pet,checkedIn,{status:'completed',data:{followUp:'Not shared',homeworkEditionId:practice1.id}},staff),400);
    check(await patch(pet,checkedIn,materialReport(foreignEdition.id),staff),404);
    check(await patch(pet,checkedIn,{...materialReport(practice1.id),data:{...materialReport(practice1.id).data,
      homeworkLabelSnapshot:'Forged',homeworkRevisionSnapshot:9,homeworkInstructionsSnapshot:'Forged',homeworkVideoSnapshot:''}},staff),409);
    const firstMaterialReport=check(await patch(pet,checkedIn,materialReport(practice1.id),staff),200);
    assert.deepEqual([firstMaterialReport.data.homeworkLabelSnapshot,firstMaterialReport.data.homeworkRevisionSnapshot,firstMaterialReport.data.homeworkInstructionsSnapshot,
      firstMaterialReport.data.homeworkVideoSnapshot],['Lead practice',1,'Practice one calm step.','https://www.youtube.com/watch?v=AbCdEfGhI01']);
    const practice2=check(await post(pet,practiceTopic(2,'Practice two calm steps.','https://vimeo.com/123456')),201);
    assert.equal(check(await list(pet,staff),200).records.find((r:{id:string})=>r.id===firstMaterialReport.id).data.homeworkRevisionSnapshot,1);
    const scheduledAgain=check(await post(pet,practiceVisit('11:20'),staff),201);
    const checkedAgain=check(await patch(pet,scheduledAgain,{status:'arrived'},staff),200);
    check(await patch(pet,checkedAgain,materialReport(practice1.id),staff),409);
    check(await patch(pet,practice2,{status:'retired'},staff),403);
    check(await patch(pet,practice2,{status:'retired'}),200);
    check(await patch(pet,checkedAgain,materialReport(practice2.id),staff),409);
    check(await patch(pet,firstMaterialReport,{data:{homeworkEditionId:practice2.id}},staff),409);
    const policyPet=await extra('Synthetic dated wallet pet');
    const datedWallet={kind:'visit_package',title:'Dated private training',data:{petId:policyPet.id,credits:1,noShowPolicy:'consume',
      serviceType:'training',validFrom:'2027-12-01',validThrough:'2027-12-31'}};
    check(await post(pet,datedWallet,staff),403);
    check(await post(pet,{...datedWallet,data:{...datedWallet.data,validFrom:'2028-01-01'}},owner),400);
    const datedPack=check(await post(pet,datedWallet),201);
    check(await patch(pet,datedPack,{data:{validThrough:'2028-01-01'}},owner),409);
    const useDated=(date:string,startTime:string,serviceType='training')=>({...visit,data:{...visit.data,petId:policyPet.id,
      packageId:datedPack.id,date,startTime,serviceType}});
    check(await post(pet,useDated('2027-11-30','16:00'),staff),409);
    check(await post(pet,useDated('2028-01-01','16:00'),staff),409);
    check(await post(pet,useDated('2027-12-01','16:00','walking'),staff),409);
    const requestDated=useDated('2027-12-01','16:00');
    const {serviceType:_service,...withoutService}=requestDated.data;
    check(await post(pet,{...requestDated,data:withoutService},staff),409);
    const datedUse=check(await post(pet,requestDated,staff),201);
    check(await patch(pet,datedUse,{data:{date:'2028-01-01'}},staff),409);
    check(await patch(pet,datedUse,{data:{serviceType:'walking'}},staff),409);
    let reviewedVersion=datedUse.version;
    const correction=(action:'restore'|'reverse',visitId=datedUse.id,packageId=datedPack.id)=>({
      kind:'package_adjustment',title:'Synthetic package correction',data:{packageId,visitId,visitVersion:reviewedVersion,action,reason:action==='restore'?'service_recovery':'reverse_error'},
    });
    check(await post(pet,correction('restore'),staff),403);
    check(await post(pet,correction('restore'),other),404);
    check(await post(pet,correction('restore'),owner),409);
    const chargedNoShow=check(await patch(pet,datedUse,{status:'no_show'},staff),200);
    check(await post(pet,correction('restore'),owner),409);
    reviewedVersion=chargedNoShow.version;
    const {visitVersion:_pin,...unpinned}=correction('restore').data;
    check(await post(pet,{...correction('restore'),data:unpinned},owner),409);
    check(await post(pet,correction('reverse'),owner),409);
    check(await post(pet,correction('restore',datedUse.id,pack.id),owner),409);
    check(await post(pet,useDated('2027-12-31','16:05'),staff),409);
    const compensationRace=await Promise.all([post(pet,correction('restore')),post(pet,correction('restore'))]);
    assert.deepEqual(compensationRace.map(r=>r.statusCode).sort(),[201,409]);
    const compensation=compensationRace.find(r=>r.statusCode===201)!.json();
    assert.equal(compensation.data.visitVersion,chargedNoShow.version);
    check(await patch(pet,compensation,{data:{reason:'recording_correction'}},owner),409);
    const finalDay=check(await post(pet,useDated('2027-12-31','16:05'),staff),201);
    check(await post(pet,correction('reverse'),owner),409);
    check(await patch(pet,finalDay,{status:'cancelled'},staff),200);
    const reversalVsBooking=await Promise.all([post(pet,correction('reverse')),post(pet,useDated('2027-12-31','16:20'),staff)]);
    assert.deepEqual(reversalVsBooking.map(r=>r.statusCode).sort(),[201,409]);
    if(reversalVsBooking[1].statusCode===201){
      check(await patch(pet,reversalVsBooking[1].json(),{status:'cancelled'},staff),200);
      check(await post(pet,correction('reverse'),owner),201);
    }
    check(await post(pet,correction('reverse'),owner),409);
    check(await post(pet,correction('restore'),owner),409);
    check(await post(pet,useDated('2027-12-31','16:25'),staff),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='package_adjustment'),false);
    const endRecords=check(await list(pet),200).records;
    const original=endRecords.find((r:{id:string})=>r.id===chargedNoShow.id);
    assert.deepEqual([original.status,original.version,original.data.packageId],['no_show',chargedNoShow.version,datedPack.id]);
    assert.deepEqual(endRecords.filter((r:{kind:string;data:{packageId:string}})=>r.kind==='package_adjustment'&&r.data.packageId===datedPack.id)
      .map((r:{data:{action:string}})=>r.data.action).sort(),['restore','reverse']);
    const workerTimeOff=(from:string,through:string,qualificationId=backupPass.id)=>({
      kind:'worker_time_off',title:'Synthetic time off',data:{qualificationId,from,through,privateReason:'Manager-only scheduling marker'},
    });
    const designated=(date:string,startTime:string)=>({...visit,data:{...visit.data,petId:practicePet.id,date,startTime,
      staff:'Backup Jules',workerQualificationId:backupPass.id}});
    check(await post(pet,workerTimeOff('2027-06-01','2027-10-02')),400);
    check(await post(pet,workerTimeOff('2027-06-12','2027-06-13'),staff),403);
    check(await post(pet,workerTimeOff('2027-06-12','2027-06-13'),other),404);
    const reviewInput=workerTimeOff('2027-06-12','2027-06-13');
    check(await post(pet,{...reviewInput,data:{...reviewInput.data,workerId:backupActor.id,workerLabel:'Forged',reviewCount:0,reviewVisits:'[]'}}),409);
    const conflictBooking=check(await post(pet,designated('2027-06-12','09:00')),201);
    const reviewedAbsence=check(await post(pet,reviewInput),201);
    assert.equal(reviewedAbsence.data.reviewCount,1);
    assert.deepEqual(JSON.parse(reviewedAbsence.data.reviewVisits).map((item:{date:string;time:string})=>[item.date,item.time]),[['2027-06-12','09:00']]);
    check(await patch(pet,reviewedAbsence,{status:'active'},staff),404);
    check(await patch(pet,reviewedAbsence,{status:'active'}),409);
    check(await patch(pet,conflictBooking,{status:'cancelled'}),200);
    const competingBooking=check(await post(pet,designated('2027-06-13','12:45')),201);
    check(await patch(pet,reviewedAbsence,{status:'active'}),409);
    check(await patch(pet,competingBooking,{data:{date:'2027-06-14'}}),200);
    const absenceRace=await Promise.all([patch(pet,reviewedAbsence,{status:'active'}),patch(pet,reviewedAbsence,{status:'active'})]);
    assert.deepEqual(absenceRace.map(r=>r.statusCode).sort(),[200,409]);
    const activeAbsence=absenceRace.find(r=>r.statusCode===200)!.json();
    assert.equal(activeAbsence.data.workerId,backupActor.id);
    assert.equal(activeAbsence.data.reviewVisits,reviewedAbsence.data.reviewVisits);
    const unavailable=await post(pet,designated('2027-06-12','09:15'));
    check(unavailable,409);
    assert.equal(unavailable.body.includes(reviewInput.data.privateReason),false);
    check(await post(pet,designated('2027-06-13','09:15')),409);
    const neighbouring=check(await post(pet,designated('2027-06-11','09:15')),201);
    check(await patch(pet,neighbouring,{data:{date:'2027-06-12'}}),409);
    const otherAssigned=check(await post(pet,{...designated('2027-06-12','10:15'),
      data:{...designated('2027-06-12','10:15').data,workerQualificationId:replacement.id,staff:worker.name}}),201);
    const backupUnavailable=check(await post(pet,reportDispatch(otherAssigned.id)),201);
    check(await patch(pet,backupUnavailable,decision(backupPass.id)),409);
    const overlapsAbsence=check(await post(pet,workerTimeOff('2027-06-13','2027-06-13')),201);
    check(await patch(pet,overlapsAbsence,{status:'active'}),409);
    check(await patch(pet,activeAbsence,{status:'withdrawn',data:{privateReason:'Rewrite note'}},owner),409);
    check(await patch(pet,activeAbsence,{status:'withdrawn'}),200);
    check(await patch(pet,backupUnavailable,decision(backupPass.id)),200);
    assert.equal(check(await list(pet,backupActor),200).records.some((r:{kind:string})=>r.kind==='worker_time_off'),false);
    const emptyReview=check(await post(pet,workerTimeOff('2027-06-15','2027-06-15')),201);
    assert.equal(emptyReview.data.reviewCount,0);
    const bookingVsAbsence=await Promise.all([patch(pet,emptyReview,{status:'active'}),post(pet,designated('2027-06-15','09:00'))]);
    assert.equal(bookingVsAbsence.filter(r=>r.statusCode===409).length,1);
    assert.equal(bookingVsAbsence.filter(r=>r.statusCode===200||r.statusCode===201).length,1);
    const draftInvoice=(visitId:string,unitCents=1005)=>({kind:'visit_invoice',title:'Private draft invoice',
      data:{visitId,lineLabel:'Private training visit',quantity:3,unitCents,discountCents:17}});
    const invoiceInput=draftInvoice(done.id);
    check(await post(pet,invoiceInput,staff),403);
    check(await post(pet,invoiceInput,other),404);
    check(await post(pet,draftInvoice(final.id)),409);
    check(await post(pet,draftInvoice(neighbouring.id)),409);
    check(await post(pet,draftInvoice(done.id,10.05)),400);
    check(await post(pet,{...invoiceInput,data:{...invoiceInput.data,discountCents:3015}}),400);
    check(await post(pet,{...invoiceInput,data:{...invoiceInput.data,invoiceRevision:1,subtotalCents:3015,
      totalCents:1,petName:'Forged',visitDate:'2027-04-09'}}),409);
    const invoiceCreateRace=await Promise.all([post(pet,invoiceInput),post(pet,invoiceInput)]);
    assert.deepEqual(invoiceCreateRace.map(r=>r.statusCode).sort(),[201,409]);
    const invoice1=invoiceCreateRace.find(r=>r.statusCode===201)!.json();
    assert.deepEqual([invoice1.status,invoice1.data.invoiceRevision,invoice1.data.subtotalCents,invoice1.data.totalCents,
      invoice1.data.petName,invoice1.data.visitDate],['draft',1,3015,2998,'Moss','2027-04-09']);
    check(await patch(pet,invoice1,{status:'approved'},staff),404);
    check(await patch(pet,invoice1,{status:'approved',data:{discountCents:18}}),409);
    check(await patch(pet,invoice1,{status:'voided'}),200);
    const invoice2=check(await post(pet,draftInvoice(done.id,1006)),201);
    assert.equal(invoice2.data.invoiceRevision,2);
    assert.equal(invoice2.data.totalCents,3001);
    check(await patch(pet,invoice2,{status:'approved',data:{approvedAt:'2027-04-09T12:00:00.000Z',approvedBy:staff.id}}),409);
    const approveInvoiceRace=await Promise.all([patch(pet,invoice2,{status:'approved'}),patch(pet,invoice2,{status:'approved'})]);
    assert.deepEqual(approveInvoiceRace.map(r=>r.statusCode).sort(),[200,409]);
    const invoiceApproval=approveInvoiceRace.find(r=>r.statusCode===200)!.json();
    assert.equal(invoiceApproval.data.approvedBy,owner.id);
    assert.ok(Date.parse(invoiceApproval.data.approvedAt));
    check(await patch(pet,invoiceApproval,{status:'voided'}),409);
    check(await post(pet,invoiceInput),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='visit_invoice'),false);
    const invoiceHistory=check(await list(pet),200).records.filter((r:{kind:string})=>r.kind==='visit_invoice');
    assert.deepEqual(invoiceHistory.map((r:{status:string})=>r.status).sort(),['approved','voided']);
    assert.equal(JSON.stringify(invoiceHistory).includes('Review loose lead handling next time.'),false);
    const prerequisiteClass=(name:string,date:string,capacity:number,prerequisiteId?:string)=>({
      kind:'group_class',title:name,data:{classLabel:name,date,startTime:'14:00',duration:45,capacity,
        ...(prerequisiteId?{prerequisiteId}:{})},
    });
    const entryClass=check(await post(pet,prerequisiteClass('Entry skills','2027-10-01',4)),201);
    const entrySeat=(petId:string)=>candidateSeat(petId,entryClass.id);
    const [passedPet,passedAlternate,missedPrerequisite]=await Promise.all([extra('Entry passed'),extra('Alternate passed'),extra('Entry missed')]);
    const [entryA,entryB,entryMissed]=await Promise.all([passedPet,passedAlternate,missedPrerequisite].map(async item=>
      check(await post(pet,entrySeat(item.id),staff),201)));
    check(await patch(pet,entryA,{status:'attended'},staff),200);
    check(await patch(pet,entryB,{status:'attended'},staff),200);
    check(await patch(pet,entryMissed,{status:'no_show'},staff),200);
    const advancedInput=prerequisiteClass('Advanced skills','2027-10-04',1,entryClass.id);
    check(await post(pet,advancedInput),409);
    check(await patch(pet,entryClass,{status:'completed'}),200);
    check(await post(pet,prerequisiteClass('Same date','2027-10-01',2,entryClass.id)),409);
    check(await post(pet,advancedInput,other),404);
    const advancedClass=check(await post(pet,advancedInput),201);
    check(await post(pet,candidateSeat(missedPrerequisite.id,advancedClass.id),staff),409);
    check(await post(pet,candidateSeat(practicePet.id,advancedClass.id),staff),409);
    const savedSeat=check(await post(pet,candidateSeat(passedPet.id,advancedClass.id),staff),201);
    const advancedQueue=(petId:string)=>({...queue(petId),data:{classId:advancedClass.id,petId}});
    check(await post(pet,advancedQueue(missedPrerequisite.id),staff),409);
    const waitingAlternate=check(await post(pet,advancedQueue(passedAlternate.id),staff),201);
    check(await patch(pet,advancedClass,{status:'cancelled',data:{prerequisiteId:entryMissed.id}},owner),409);
    check(await patch(pet,savedSeat,{status:'cancelled'},staff),200);
    const alternateOffer=check(await patch(pet,waitingAlternate,{status:'offered'},staff),200);
    const prerequisitesAccept=await Promise.all([patch(pet,alternateOffer,{status:'accepted'},staff),patch(pet,alternateOffer,{status:'accepted'},staff)]);
    assert.deepEqual(prerequisitesAccept.map(r=>r.statusCode).sort(),[200,409]);
    const earned=prerequisitesAccept.find(r=>r.statusCode===200)!.json();
    const enrolledAdvanced=check(await list(pet,staff),200).records.find((r:{id:string})=>r.id===earned.data.enrollmentId);
    check(await patch(pet,enrolledAdvanced,{status:'attended',data:{petId:missedPrerequisite.id}},staff),409);
    check(await patch(pet,enrolledAdvanced,{status:'attended'},staff),200);
    const recurringPrereq=check(await post(pet,{...seriesInput,data:{...seriesInput.data,classLabel:'Advanced weekly',
      startsOn:'2027-10-10',sessions:2,prerequisiteId:entryClass.id}}),201);
    check(await patch(pet,recurringPrereq,{status:'published',data:{prerequisiteId:advancedClass.id}}),409);
    check(await patch(pet,recurringPrereq,{status:'published'}),200);
    const advancedCopies=check(await list(pet,staff),200).records.filter((r:{data:{seriesId?:string}})=>r.data.seriesId===recurringPrereq.id);
    assert.equal(advancedCopies.length,2);
    assert.ok(advancedCopies.every((r:{data:{prerequisiteId?:string}})=>r.data.prerequisiteId===entryClass.id));
    check(await post(pet,candidateSeat(missedPrerequisite.id,advancedCopies[0].id),staff),409);
    check(await post(pet,candidateSeat(passedPet.id,advancedCopies[0].id),staff),201);
    const freezeWallet=check(await post(pet,{...datedWallet,title:'Freeze testing wallet',data:{...datedWallet.data,credits:3}}),201);
    const freezeTerms=(from:string,through:string,packageId=freezeWallet.id)=>({kind:'package_freeze',title:'Synthetic package pause',
      data:{packageId,from,through,reason:'client_pause'}});
    const frozenBooking=(date:string,startTime:string)=>({...useDated(date,startTime),data:{...useDated(date,startTime).data,packageId:freezeWallet.id}});
    check(await post(pet,freezeTerms('2027-12-05','2027-12-06'),staff),403);
    check(await post(pet,freezeTerms('2027-12-05','2027-12-06'),other),404);
    check(await post(pet,freezeTerms('2027-11-01','2027-12-06')),409);
    check(await post(pet,freezeTerms('2027-12-06','2027-12-05')),400);
    const freezeDraft=check(await post(pet,freezeTerms('2027-12-05','2027-12-06')),201);
    const competingFreezeVisit=check(await post(pet,frozenBooking('2027-12-05','18:00'),staff),201);
    check(await patch(pet,freezeDraft,{status:'active'},staff),403);
    check(await patch(pet,freezeDraft,{status:'active'},owner),409);
    check(await patch(pet,competingFreezeVisit,{status:'cancelled'},staff),200);
    const periodRace=await Promise.all([patch(pet,freezeDraft,{status:'active'}),patch(pet,freezeDraft,{status:'active'})]);
    assert.deepEqual(periodRace.map(r=>r.statusCode).sort(),[200,409]);
    const activeFreeze=periodRace.find(r=>r.statusCode===200)!.json();
    const overlapFreeze=check(await post(pet,freezeTerms('2027-12-06','2027-12-07')),201);
    check(await patch(pet,overlapFreeze,{status:'active'}),409);
    check(await post(pet,frozenBooking('2027-12-05','18:00'),staff),409);
    check(await post(pet,frozenBooking('2027-12-06','18:00'),staff),409);
    const beforeFreeze=check(await post(pet,frozenBooking('2027-12-04','18:00'),staff),201);
    check(await patch(pet,beforeFreeze,{data:{date:'2027-12-06'}},staff),409);
    check(await patch(pet,activeFreeze,{status:'thawed',data:{from:'2027-12-06'}},owner),409);
    check(await patch(pet,activeFreeze,{status:'thawed'}),200);
    check(await post(pet,frozenBooking('2027-12-06','18:00'),staff),201);
    check(await post(pet,frozenBooking('2028-01-01','18:00'),staff),409);
    const simultaneousFreeze=check(await post(pet,freezeTerms('2027-12-10','2027-12-10')),201);
    const activateOrReserve=await Promise.all([patch(pet,simultaneousFreeze,{status:'active'}),post(pet,frozenBooking('2027-12-10','18:15'),staff)]);
    assert.equal(activateOrReserve.filter(r=>r.statusCode===409).length,1);
    assert.equal(activateOrReserve.filter(r=>[200,201].includes(r.statusCode)).length,1);
    const walletRows=check(await list(pet),200).records;
    const canonicalWallet=walletRows.find((r:{id:string})=>r.id===freezeWallet.id);
    assert.deepEqual([canonicalWallet.data.credits,canonicalWallet.data.validThrough,canonicalWallet.version],[3,'2027-12-31',freezeWallet.version]);
    const priorFreeze=walletRows.find((r:{id:string})=>r.id===activeFreeze.id);
    assert.deepEqual([priorFreeze.status,priorFreeze.data.from,priorFreeze.data.through,priorFreeze.data.reason],
      ['thawed','2027-12-05','2027-12-06','client_pause']);
    const careVisit=(startTime:string,assignedWorker=true)=>({...visit,data:{...visit.data,petId:practicePet.id,date:'2027-06-09',
      startTime,staff:assignedWorker?'Backup Jules':'Named worker',
      ...(assignedWorker?{workerQualificationId:backupPass.id}:{})}});
    const activeCare={careWater:'offered',careActivity:'adapted',careCondition:'needs_followup',shareCareChecklist:false};
    const finishCare={status:'completed',data:{followUp:'Private synthetic care detail',...activeCare}};
    const signedBooking=check(await post(pet,careVisit('09:00')),201);
    check(await patch(pet,signedBooking,{status:'arrived',data:activeCare},backupActor),409);
    const signedArrival=check(await patch(pet,signedBooking,{status:'arrived'},backupActor),200);
    check(await patch(pet,signedArrival,finishCare,staff),404);
    check(await patch(pet,signedArrival,finishCare,owner),404);
    check(await patch(pet,signedArrival,{...finishCare,data:{...finishCare.data,careWater:'unsupported'}},backupActor),400);
    check(await patch(pet,signedArrival,{...finishCare,data:{...finishCare.data,shareCareChecklist:true}},backupActor),400);
    check(await patch(pet,signedArrival,{...finishCare,data:{...finishCare.data,careRecordedBy:staff.id,
      careRecordedAt:'2027-06-09T09:45:00.000Z'}},backupActor),409);
    const signRace=await Promise.all([patch(pet,signedArrival,finishCare,backupActor),patch(pet,signedArrival,finishCare,backupActor)]);
    assert.deepEqual(signRace.map(r=>r.statusCode).sort(),[200,409]);
    const careReceipt=signRace.find(r=>r.statusCode===200)!.json();
    assert.equal(careReceipt.data.careRecordedBy,backupActor.id);
    assert.ok(Date.parse(careReceipt.data.careRecordedAt));
    assert.deepEqual([careReceipt.data.careWater,careReceipt.data.careActivity,careReceipt.data.careCondition,
      careReceipt.data.shareCareChecklist],['offered','adapted','needs_followup',false]);
    check(await patch(pet,careReceipt,{data:{careCondition:'settled'}},backupActor),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===careReceipt.id),false);
    const secondCareBooking=check(await post(pet,careVisit('10:00')),201);
    const secondArrival=check(await patch(pet,secondCareBooking,{status:'arrived'},backupActor),200);
    const reported=check(await patch(pet,secondArrival,{...finishCare,data:{...finishCare.data,shareCareChecklist:true,
      careOutcome:'adapted',ownerSummary:'We followed the shorter care plan.'}},backupActor),200);
    assert.equal(reported.data.shareCareChecklist,true);
    const namedCare=check(await post(pet,careVisit('11:00',false),staff),201);
    const namedArrival=check(await patch(pet,namedCare,{status:'arrived'},staff),200);
    check(await patch(pet,namedArrival,finishCare,staff),409);
    check(await patch(pet,namedArrival,{status:'completed',data:{followUp:'Legacy completion without attestation'}},staff),200);
    const clockSpoof={actualArrivedAt:'2027-06-09T12:00:00.000Z',actualArrivalWorkerId:backupActor.id};
    const clockSeam=careVisit('12:30');
    check(await post(pet,{...clockSeam,data:{...clockSeam.data,...clockSpoof}}),409);
    const witnessed=check(await post(pet,clockSeam),201);
    assert.equal(witnessed.data.actualArrivedAt,undefined);
    check(await patch(pet,witnessed,{status:'arrived',data:clockSpoof},backupActor),409);
    const checkedRangeStart=Date.now()-1000;
    const arrivalRace=await Promise.all([patch(pet,witnessed,{status:'arrived'},backupActor),patch(pet,witnessed,{status:'arrived'},backupActor)]);
    assert.deepEqual(arrivalRace.map(r=>r.statusCode).sort(),[200,409]);
    const actualArrival=arrivalRace.find(r=>r.statusCode===200)!.json();
    assert.equal(actualArrival.data.actualArrivalWorkerId,backupActor.id);
    assert.ok(Date.parse(actualArrival.data.actualArrivedAt)>=checkedRangeStart);
    assert.equal(actualArrival.data.actualCompletedAt,undefined);
    assert.deepEqual([actualArrival.data.date,actualArrival.data.startTime,actualArrival.data.duration],['2027-06-09','12:30',45]);
    const finalizeClock={status:'completed',data:{followUp:'No follow-up needed'}};
    check(await patch(pet,actualArrival,finalizeClock,staff),404);
    check(await patch(pet,actualArrival,{...finalizeClock,data:{...finalizeClock.data,actualArrivalWorkerId:staff.id}},backupActor),409);
    check(await patch(pet,actualArrival,{...finalizeClock,data:{...finalizeClock.data,actualCompletedAt:'2027-06-09T12:45:00.000Z',
      actualCompletionWorkerId:backupActor.id}},backupActor),409);
    const actualVisit=check(await patch(pet,actualArrival,finalizeClock,backupActor),200);
    assert.equal(actualVisit.data.actualArrivedAt,actualArrival.data.actualArrivedAt);
    assert.equal(actualVisit.data.actualCompletionWorkerId,backupActor.id);
    assert.ok(Date.parse(actualVisit.data.actualCompletedAt)>=Date.parse(actualVisit.data.actualArrivedAt));
    assert.ok(Date.parse(actualVisit.data.actualCompletedAt)<=Date.now()+1000);
    check(await patch(pet,actualVisit,{data:{actualCompletedAt:'2027-06-09T13:00:00.000Z'}},backupActor),409);
    const legacyArrival=check(await post(pet,careVisit('14:00')),201);
    // Mimic a before-upgrade arrived record with no authoritative check-in clock.
    await db.update(moduleWorkflowItems).set({status:'arrived'}).where(eq(moduleWorkflowItems.id,legacyArrival.id));
    const legacyFinish=check(await patch(pet,legacyArrival,finalizeClock,backupActor),200);
    assert.equal(legacyFinish.data.actualArrivedAt,undefined);
    assert.equal(legacyFinish.data.actualArrivalWorkerId,undefined);
    assert.equal(legacyFinish.data.actualCompletionWorkerId,backupActor.id);
    assert.ok(Date.parse(legacyFinish.data.actualCompletedAt));
    assert.equal(check(await list(pet,staff),200).records.some((r:{id:string})=>r.id===actualVisit.id),false);
    const noteTemplate=(revision:number,body='Reminder for {{pet}} on {{date}} at {{time}}.')=>({
      kind:'reminder_template',title:'Synthetic reminder wording',data:{channel:'email',revision,body},
    });
    const templateRace=await Promise.all([post(pet,noteTemplate(1)),post(pet,noteTemplate(1))]);
    assert.deepEqual(templateRace.map(r=>r.statusCode).sort(),[201,409]);
    const wording=templateRace.find(r=>r.statusCode===201)!.json();
    check(await post(pet,noteTemplate(2,'Do not render {{staffNote}}.'),owner),400);
    check(await patch(pet,wording,{data:{body:'Rewrite.'}},owner),409);
    const reminderTarget=check(await post(pet,{...careVisit('16:00',false),data:{...careVisit('16:00',false).data,
      location:'Private synthetic location',instruction:'Private synthetic handling instruction'}},staff),201);
    const workflowReview=(visitId:string,templateId=wording.id)=>({kind:'reminder_review',title:'Private synthetic review',data:{visitId,templateId}});
    const reminderInput=workflowReview(reminderTarget.id);
    check(await post(pet,reminderInput,staff),403);
    check(await post(pet,reminderInput,other),404);
    const withoutConsent=check(await post(pet,reminderInput),201);
    assert.equal(withoutConsent.data.decision,'excluded_no_preference');
    assert.equal(withoutConsent.data.preview,'');
    const contactPreference=(preference:'allowed'|'declined'|'unknown')=>({kind:'reminder_preference',title:'Synthetic contact preference',
      data:{householdId:house.id,channel:'email',preference,source:preference==='unknown'?'not_confirmed':'written_record'}});
    check(await post(pet,contactPreference('allowed'),staff),403);
    check(await post(pet,contactPreference('allowed'),other),404);
    const contact=check(await post(pet,contactPreference('allowed')),201);
    assert.equal(contact.data.preferenceRevision,1);
    check(await post(pet,contactPreference('allowed')),409);
    const reviewConsentRace=await Promise.all([post(pet,reminderInput),post(pet,reminderInput)]);
    assert.deepEqual(reviewConsentRace.map(r=>r.statusCode).sort(),[201,409]);
    const withConsent=reviewConsentRace.find(r=>r.statusCode===201)!.json();
    assert.equal(withConsent.data.decision,'reviewed_no_send');
    assert.equal(withConsent.data.preview,'Reminder for Synthetic practice pet on 2027-06-09 at 16:00.');
    assert.equal(withConsent.data.preferenceId,contact.id);
    assert.equal(withConsent.data.visitVersion,reminderTarget.version);
    assert.equal(JSON.stringify(withConsent).includes('Private synthetic handling instruction'),false);
    check(await patch(pet,withConsent,{data:{preview:'Edited'}},owner),409);
    const optOut=check(await post(pet,contactPreference('declined')),201);
    assert.equal(optOut.data.preferenceRevision,2);
    const excluded=check(await post(pet,reminderInput),201);
    assert.deepEqual([excluded.data.decision,excluded.data.preview],['excluded_opt_out','']);
    const wording2=check(await post(pet,noteTemplate(2,'Appointment for {{pet}} is {{date}} at {{time}}.')),201);
    check(await post(pet,reminderInput),409);
    check(await patch(pet,reminderTarget,{status:'cancelled'},staff),200);
    const cancelledReminder=check(await post(pet,workflowReview(reminderTarget.id,wording2.id)),201);
    assert.deepEqual([cancelledReminder.data.decision,cancelledReminder.data.preview],['excluded_not_booked','']);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind.startsWith('reminder_')),false);
    const history=check(await list(pet),200).records;
    assert.equal(history.find((r:{id:string})=>r.id===withConsent.id).data.preview,withConsent.data.preview);
    // The client-only migration preview trusts the same server-issued manager capability as other private Pet desks.
    assert.equal(check(await list(pet,owner),200).capabilities.manager,true);
    assert.equal(check(await list(pet,staff),200).capabilities.manager,false);
    const renewalPet=await extra('Synthetic renewal pet');
    const draftPackage=(title:string,from:string,through:string)=>({...datedWallet,title,data:{...datedWallet.data,
      petId:renewalPet.id,credits:3,validFrom:from,validThrough:through}});
    const originalCycle=check(await post(pet,draftPackage('Original July cycle','2027-07-01','2027-07-31')),201);
    const renewalDraft=(from:string,through:string,packageId=originalCycle.id)=>({kind:'package_renewal',title:'Synthetic renewal',
      data:{packageId,successorLabel:'Next dated cycle',credits:2,validFrom:from,validThrough:through}});
    const namedCycle=renewalDraft('2027-08-01','2027-08-31');
    check(await post(pet,namedCycle,staff),403);
    check(await post(pet,namedCycle,other),404);
    check(await post(pet,renewalDraft('2027-07-31','2027-08-31')),409);
    check(await post(pet,renewalDraft('2027-08-01','2027-08-31',pack.id)),409);
    const walletUseFor=(packageId:string,date:string,startTime:string)=>({...visit,data:{...visit.data,petId:renewalPet.id,packageId,
      date,startTime,serviceType:'training'}});
    const usedOriginal=check(await post(pet,walletUseFor(originalCycle.id,'2027-07-10','18:15'),staff),201);
    const oldAttendance=check(await patch(pet,usedOriginal,{status:'no_show'},staff),200);
    const misdated=check(await post(pet,renewalDraft('2027-08-15','2027-09-15')),201);
    check(await post(pet,namedCycle),409);
    check(await patch(pet,misdated,{status:'approved',data:{credits:3}}),409);
    const competingPackage=check(await post(pet,draftPackage('Separate September package','2027-09-01','2027-09-30')),201);
    check(await patch(pet,misdated,{status:'approved'}),409);
    const pausedConflict=check(await patch(pet,misdated,{status:'paused'}),200);
    check(await patch(pet,pausedConflict,{status:'draft'}),409);
    check(await patch(pet,pausedConflict,{status:'voided'}),200);
    const renewalCreation=await Promise.all([post(pet,namedCycle),post(pet,namedCycle)]);
    assert.deepEqual(renewalCreation.map(r=>r.statusCode).sort(),[201,409]);
    const cycleReview=renewalCreation.find(r=>r.statusCode===201)!.json();
    assert.deepEqual([cycleReview.data.serviceType,cycleReview.data.noShowPolicy,cycleReview.data.previousValidThrough],
      ['training','consume','2027-07-31']);
    assert.equal(cycleReview.data.successorPackageId,undefined);
    check(await patch(pet,cycleReview,{status:'approved'},staff),404);
    check(await patch(pet,cycleReview,{status:'approved',data:{successorPackageId:competingPackage.id}}),409);
    check(await patch(pet,cycleReview,{status:'paused'},staff),404);
    check(await patch(pet,cycleReview,{status:'paused',data:{credits:3}}),409);
    const pausedCycle=check(await patch(pet,cycleReview,{status:'paused'}),200);
    assert.deepEqual(pausedCycle.data,cycleReview.data);
    check(await post(pet,namedCycle),409);
    check(await patch(pet,pausedCycle,{status:'approved'}),409);
    check(await patch(pet,cycleReview,{status:'approved'}),409);
    const resumedCycle=check(await patch(pet,pausedCycle,{status:'draft'}),200);
    assert.deepEqual(resumedCycle.data,cycleReview.data);
    check(await patch(pet,pausedCycle,{status:'draft'}),409);
    const receiptURL=endpoint(pet)+'/renewal-receipt?';
    const renewalReceipt=(renewal=resumedCycle,actor=owner,packageId=originalCycle.id,includeCurrent=false)=>app.inject({method:'GET',
      url:receiptURL+new URLSearchParams({packageId,renewalId:renewal.id,expectedVersion:String(renewal.version),expectedStatus:renewal.status,
        ...(includeCurrent?{includeCurrent:'1'}:{})}),headers:headers(actor)});
    const pendingReceipt=check(await renewalReceipt(),200);
    assert.deepEqual(pendingReceipt,{state:'not_issued',packageId:originalCycle.id,renewalId:resumedCycle.id,renewalVersion:resumedCycle.version});
    assert.deepEqual(check(await renewalReceipt(resumedCycle,owner,originalCycle.id,true),200),pendingReceipt);
    check(await renewalReceipt(resumedCycle,staff),404);
    check(await renewalReceipt(resumedCycle,other),404);
    check(await renewalReceipt(resumedCycle,owner,competingPackage.id),404);
    check(await renewalReceipt(cycleReview),409);
    const approvalCycle=await Promise.all([patch(pet,resumedCycle,{status:'approved'}),patch(pet,resumedCycle,{status:'approved'})]);
    assert.deepEqual(approvalCycle.map(r=>r.statusCode).sort(),[200,409]);
    const issuedCycle=approvalCycle.find(r=>r.statusCode===200)!.json();
    const checkedRenewalReceipt=await renewalReceipt();
    assert.equal(checkedRenewalReceipt.headers['cache-control'],'private, no-store');
    const expectedReceipt={state:'issued',packageId:originalCycle.id,renewalId:issuedCycle.id,renewalVersion:issuedCycle.version,
      successorPackageId:issuedCycle.data.successorPackageId,credits:2,validFrom:'2027-08-01',validThrough:'2027-08-31'};
    assert.deepEqual(check(checkedRenewalReceipt,200),expectedReceipt);
    assert.deepEqual(check(await renewalReceipt(issuedCycle),200),expectedReceipt);
    check(await post(pet,renewalDraft('2027-10-01','2027-10-31')),409);
    const successorRecord=check(await list(pet,staff),200).records.filter((r:{kind:string;id:string})=>r.kind==='visit_package'&&r.id===issuedCycle.data.successorPackageId);
    assert.equal(successorRecord.length,1);
    assert.deepEqual(successorRecord[0].data,{petId:renewalPet.id,serviceType:'training',noShowPolicy:'consume',credits:2,
      validFrom:'2027-08-01',validThrough:'2027-08-31'});
    check(await post(pet,walletUseFor(issuedCycle.data.successorPackageId,'2027-07-31','18:10'),staff),409);
    check(await post(pet,walletUseFor(originalCycle.id,'2027-08-01','18:10'),staff),409);
    check(await post(pet,walletUseFor(issuedCycle.data.successorPackageId,'2027-08-01','18:10'),staff),201);
    check(await post(pet,walletUseFor(issuedCycle.data.successorPackageId,'2027-08-31','18:10'),staff),201);
    check(await post(pet,walletUseFor(issuedCycle.data.successorPackageId,'2027-08-30','18:10'),staff),409);
    const withBalance=await renewalReceipt(issuedCycle,owner,originalCycle.id,true);
    assert.equal(withBalance.headers['cache-control'],'private, no-store');
    const {creditBalance,...issuance}=check(withBalance,200);
    assert.deepEqual(issuance,expectedReceipt);
    assert.deepEqual(creditBalance,{state:'verified',packageId:issuedCycle.data.successorPackageId,packageVersion:1,
      asOf:creditBalance.asOf,unallocated:0,reserved:2,consumed:0});
    assert.match(creditBalance.asOf,/^\d{4}-\d{2}-\d{2}$/);
    assert.doesNotMatch(withBalance.body,/petId|householdId|visitId|worker|email/);
    check(await renewalReceipt(issuedCycle,staff,originalCycle.id,true),404);
    check(await renewalReceipt(issuedCycle,other,originalCycle.id,true),404);
    const missingIssueEvidence=await db.delete(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.entityId,issuedCycle.data.successorPackageId),eq(activityFeed.action,'pet-service-manager_industry_created'))).returning();
    assert.equal(missingIssueEvidence.length,1);
    try{
      const {creditBalance:incomplete,...originalIssuance}=check(await renewalReceipt(issuedCycle,owner,originalCycle.id,true),200);
      assert.deepEqual(originalIssuance,expectedReceipt);
      assert.deepEqual(incomplete,{state:'unverified',packageId:issuedCycle.data.successorPackageId,packageVersion:1});
    }finally{
      await db.insert(activityFeed).values(missingIssueEvidence);
    }

    const preservedCycle=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,originalCycle.id));
    const preservedAttendance=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,oldAttendance.id));
    assert.equal(preservedCycle[0].version,originalCycle.version);
    assert.equal(preservedCycle[0].data.credits,3);
    assert.equal(preservedAttendance[0].version,oldAttendance.version);
    assert.equal(preservedAttendance[0].status,'no_show');
    const recurrencePet=await extra('Synthetic recurring pet');
    const managedSeriesRoom=check(await post(pet,{kind:'pet_room',title:'Recurring Studio',
      data:{roomLabel:'Recurring Studio',capacity:1,turnaroundMinutes:15}}),201);
    const seriesCredit=async(credits:number)=>check(await post(pet,{kind:'visit_package',title:'Synthetic series credits',data:{
      petId:recurrencePet.id,credits,noShowPolicy:'release',serviceType:'training',validFrom:'2027-06-01',validThrough:'2027-06-15'
    }}),201);
    const tooFewCredits=await seriesCredit(1),seriesPass=await seriesCredit(2);
    const privatePlan=(packageId:string|null,startsOn='2027-06-06',startTime='08:30')=>({
      kind:'private_visit_series',title:'Private weekly lesson',data:{label:'Private weekly lesson',petId:recurrencePet.id,
        workerQualificationId:backupPass.id,roomId:managedSeriesRoom.id,packageId,serviceType:'training',
        startsOn,startTime,duration:30,sessions:2,timeZone:'America/New_York'},
    });
    const recInput=privatePlan(seriesPass.id);
    check(await post(pet,recInput,staff),403);
    check(await post(pet,recInput,other),404);
    check(await post(pet,{...recInput,data:{...recInput.data,timeZone:'UTC'}}),409);
    check(await post(pet,privatePlan(null,'2027-03-07','02:30')),409);
    check(await post(pet,{...recInput,data:{...recInput.data,preview:'[]',roomLabel:'Forged',workerLabel:'Forged'}}),409);
    const noCreditDraft=check(await post(pet,privatePlan(tooFewCredits.id)),201);
    const children=async(seriesId:string)=>db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:service_booking'),sql`${moduleWorkflowItems.data}->>'visitSeriesId'=${seriesId}`));
    assert.equal((await children(noCreditDraft.id)).length,0);
    const insufficient=await patch(pet,noCreditDraft,{status:'published'},owner);
    check(insufficient,409);
    assert.match(insufficient.body,/2027-06-13.*No available visits/);
    assert.equal((await children(noCreditDraft.id)).length,0);
    check(await patch(pet,noCreditDraft,{status:'voided'}),200);
    const recDraft=check(await post(pet,recInput),201);
    assert.deepEqual(JSON.parse(recDraft.data.preview).map((item:{date:string})=>item.date),['2027-06-06','2027-06-13']);
    check(await patch(pet,recDraft,{status:'published'},staff),404);
    check(await patch(pet,recDraft,{status:'published',data:{sessions:3}},owner),409);
    const workerBlock=check(await post(pet,{...visit,data:{...visit.data,petId:practicePet.id,date:'2027-06-13',
      startTime:'08:40',staff:'Backup Jules',location:'Legacy external studio'}}),201);
    const workerClash=await patch(pet,recDraft,{status:'published'},owner);
    check(workerClash,409);
    assert.match(workerClash.body,/2027-06-13.*overlapping visit/);
    assert.equal((await children(recDraft.id)).length,0);
    check(await patch(pet,workerBlock,{status:'cancelled'}),200);
    const roomBlock=check(await post(pet,{...visit,data:{...visit.data,petId:practicePet.id,date:'2027-06-13',
      startTime:'07:55',duration:25,staff:'Synthetic named worker',roomId:managedSeriesRoom.id,location:'Recurring Studio'}}),201);
    const roomClash=await patch(pet,recDraft,{status:'published'},owner);
    check(roomClash,409);
    assert.match(roomClash.body,/2027-06-13.*turnaround/);
    assert.equal((await children(recDraft.id)).length,0);
    check(await patch(pet,roomBlock,{status:'cancelled'}),200);
    const publishPrivate=await Promise.all([patch(pet,recDraft,{status:'published'}),patch(pet,recDraft,{status:'published'})]);
    assert.deepEqual(publishPrivate.map(r=>r.statusCode).sort(),[200,409]);
    const occurrences=(await children(recDraft.id)).sort((a,b)=>String(a.data.date).localeCompare(String(b.data.date)));
    assert.equal(occurrences.length,2);
    assert.ok(occurrences.every(row=>row.data.packageId===seriesPass.id&&row.data.workerQualificationId===backupPass.id&&
      row.data.roomId===managedSeriesRoom.id));
    const firstOccurrence=occurrences[0],secondOccurrence=occurrences[1];
    const lostCredit=await post(pet,{...visit,data:{...visit.data,petId:recurrencePet.id,date:'2027-06-08',
      startTime:'07:00',serviceType:'training',packageId:seriesPass.id}});
    check(lostCredit,409);
    assert.match(lostCredit.body,/No available visits/);
    // A different series has no package-date boundary and uses a qualified worker on all target dates.
    // The clock policy, not another business rule, must refuse these otherwise eligible moves.
    const clockWorkerAccount=await createTestUser(); users.push(clockWorkerAccount);
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:clockWorkerAccount.id,role:'member'});
    const clockWorker=check(await post(pet,{...qualification(clockWorkerAccount.id,'Synthetic clock-qualified worker'),
      data:{workerId:clockWorkerAccount.id,effectiveFrom:'2027-01-01',validThrough:'2027-12-31'}}),201);
    const clockPet=await extra('Synthetic clock review pet');
    const clockDraft=check(await post(pet,{...privatePlan(null,'2027-06-06','06:30'),data:{
      ...privatePlan(null,'2027-06-06','06:30').data,petId:clockPet.id,workerQualificationId:clockWorker.id}}),201);
    check(await patch(pet,clockDraft,{status:'published'}),200);
    const clockChildren=(await children(clockDraft.id)).sort((a,b)=>String(a.data.date).localeCompare(String(b.data.date)));
    assert.equal(clockChildren.length,2);
    const clockOccurrence=clockChildren[0];
    for(const [date,startTime,pattern] of [
      ['2027-03-14','02:30',/does not exist/],['2027-11-07','01:30',/occurs twice/],
      ['2027-03-14','01:15',/crosses a daylight-saving/],
    ] as const){
      assert.match(check(await patch(pet,clockOccurrence,{data:{date,startTime}}),409).error,pattern);
      const unchanged=(await children(clockDraft.id)).find(row=>row.id===clockOccurrence.id);
      assert.deepEqual(unchanged?.data,clockOccurrence.data);
      assert.equal(unchanged?.version,clockOccurrence.version);
    }
    const shiftedClock=check(await patch(pet,clockOccurrence,{data:{date:'2027-03-14',startTime:'03:30'}}),200);
    assert.equal(shiftedClock.data.date,'2027-03-14');
    assert.equal(shiftedClock.data.seriesOriginalDate,'2027-06-06');
    const clockPeer=(await children(clockDraft.id)).find(row=>row.id===clockChildren[1].id);
    assert.deepEqual(clockPeer?.data,clockChildren[1].data);
    const carried=check(await patch(pet,firstOccurrence,{data:{date:'2027-06-07',startTime:'08:45'}}),200);
    assert.deepEqual([carried.data.date,carried.data.seriesOriginalDate,carried.data.visitSeriesId,carried.data.packageId],
      ['2027-06-07','2027-06-06',recDraft.id,seriesPass.id]);
    check(await patch(pet,carried,{data:{seriesOriginalDate:'2027-06-07'}}),409);
    const unchanged=(await children(recDraft.id)).find(row=>row.id===secondOccurrence.id);
    assert.deepEqual([unchanged?.data.date,unchanged?.version],['2027-06-13',secondOccurrence.version]);
    check(await patch(pet,carried,{status:'cancelled'}),200);
    check(await post(pet,{...visit,data:{...visit.data,petId:recurrencePet.id,date:'2027-06-08',startTime:'07:00',
      serviceType:'training',packageId:seriesPass.id}}),201);
    const seriesGoal=check(await post(pet,{kind:'training_goal',title:'Synthetic series goal',
      data:{petId:recurrencePet.id,goalLabel:'Calm doorway practice',targetPercent:70,minimumTrials:3}}),201);
    const seriesMaterial=check(await post(pet,practiceTopic(3,'Work up to three calm steps.')),201);
    const checkedOccurrence=check(await patch(pet,secondOccurrence,{status:'arrived'},backupActor),200);
    const completedOccurrence=check(await patch(pet,checkedOccurrence,{status:'completed',data:{
      ...activeCare,shareCareChecklist:true,followUp:'Internal reminder',ownerHomework:'Review the doorway cue privately.',
      careOutcome:'adapted',ownerSummary:'Practice adapted to the pet.',trainingGoalId:seriesGoal.id,
      observedAttempts:3,observedSuccesses:2,shareProgress:true,homeworkEditionId:seriesMaterial.id,
    }},backupActor),200);
    assert.deepEqual([completedOccurrence.data.visitSeriesId,completedOccurrence.data.seriesOriginalDate,completedOccurrence.data.packageId,
      completedOccurrence.data.careRecordedBy,completedOccurrence.data.actualCompletionWorkerId,
      completedOccurrence.data.trainingGoalId,completedOccurrence.data.homeworkRevisionSnapshot],
      [recDraft.id,'2027-06-13',seriesPass.id,backupActor.id,backupActor.id,seriesGoal.id,3]);
    const [makeupPet,waitingPet,existingPet,secondMissedPet]=await Promise.all([extra('Makeup dog'),extra('Waiting dog'),extra('Existing attendee'),extra('Second no-show')]);
    const makeupCourse=(name:string,date:string,capacity:number)=>prerequisiteClass(name,date,capacity);
    const originalMakeupClass=check(await post(pet,makeupCourse('Leash foundations','2027-11-21',4)),201);
    const replacementClass=check(await post(pet,makeupCourse('Leash foundations','2027-11-28',1)),201);
    const thirdClass=check(await post(pet,makeupCourse('Leash foundations','2027-12-05',2)),201);
    const wrongCourse=check(await post(pet,makeupCourse('Different course','2027-11-28',2)),201);
    const earlyClass=check(await post(pet,makeupCourse('Leash foundations','2027-11-20',2)),201);
    const originSeat=check(await post(pet,candidateSeat(makeupPet.id,originalMakeupClass.id),staff),201);
    const originSeen=check(await post(pet,candidateSeat(existingPet.id,originalMakeupClass.id),staff),201);
    const secondMissed=check(await post(pet,candidateSeat(secondMissedPet.id,originalMakeupClass.id),staff),201);
    const noShowMakeup=check(await patch(pet,originSeat,{status:'no_show'},staff),200);
    const seenMakeup=check(await patch(pet,originSeen,{status:'attended'},staff),200);
    check(await patch(pet,secondMissed,{status:'no_show'},staff),200);
    const makeupClaim=(sourceEnrollmentId:string,targetClassId:string)=>({kind:'class_makeup',title:'Synthetic makeup',
      data:{sourceEnrollmentId,targetClassId,reason:'manager_exception'}});
    const makeupInput=makeupClaim(noShowMakeup.id,replacementClass.id);
    check(await post(pet,makeupInput),409);
    check(await patch(pet,originalMakeupClass,{status:'completed'}),200);
    check(await post(pet,makeupClaim(seenMakeup.id,replacementClass.id)),409);
    check(await post(pet,makeupClaim(noShowMakeup.id,earlyClass.id)),409);
    check(await post(pet,makeupClaim(noShowMakeup.id,wrongCourse.id)),409);
    check(await post(pet,makeupInput,staff),403);
    check(await post(pet,makeupInput,other),404);
    const guardedTarget=check(await post(pet,prerequisiteClass('Leash foundations','2027-12-12',2,originalMakeupClass.id)),201);
    const prerequisiteReview=check(await post(pet,makeupClaim(noShowMakeup.id,guardedTarget.id)),201);
    const prerequisiteDenial=await patch(pet,prerequisiteReview,{status:'approved'},owner);
    check(prerequisiteDenial,409);
    assert.match(prerequisiteDenial.body,/required prerequisite class/);
    check(await patch(pet,prerequisiteReview,{status:'voided'}),200);
    const occupied=check(await post(pet,candidateSeat(existingPet.id,replacementClass.id),staff),201);
    const makeupDraft=check(await post(pet,makeupInput),201);
    assert.equal(makeupDraft.data.petId,makeupPet.id);
    assert.equal(makeupDraft.data.enrollmentId,undefined);
    check(await post(pet,makeupInput),409);
    check(await patch(pet,makeupDraft,{status:'approved'},staff),404);
    check(await patch(pet,makeupDraft,{status:'approved',data:{enrollmentId:occupied.id}},owner),409);
    const makeupFull=await patch(pet,makeupDraft,{status:'approved'},owner);
    check(makeupFull,409);
    assert.match(makeupFull.body,/class is full/);
    const queuedFirst=check(await post(pet,{...queue(waitingPet.id),data:{classId:replacementClass.id,petId:waitingPet.id}},staff),201);
    check(await patch(pet,occupied,{status:'cancelled'},staff),200);
    const makeupBehind=await patch(pet,makeupDraft,{status:'approved'},owner);
    check(makeupBehind,409);
    assert.match(makeupBehind.body,/Use the class waitlist/);
    check(await patch(pet,queuedFirst,{status:'withdrawn'},staff),200);
    const makeupRace=await Promise.all([patch(pet,makeupDraft,{status:'approved'}),patch(pet,makeupDraft,{status:'approved'})]);
    assert.deepEqual(makeupRace.map(r=>r.statusCode).sort(),[200,409]);
    const makeupReceipt=makeupRace.find(r=>r.statusCode===200)!.json();
    const [replacementSeatRecord]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,makeupReceipt.data.enrollmentId));
    assert.deepEqual([replacementSeatRecord.status,replacementSeatRecord.data],['reserved',{classId:replacementClass.id,petId:makeupPet.id}]);
    const otherMakeup=check(await post(pet,makeupClaim(secondMissed.id,replacementClass.id)),201);
    check(await patch(pet,otherMakeup,{status:'approved'}),409);
    check(await patch(pet,otherMakeup,{status:'voided'}),200);
    check(await patch(pet,{id:replacementSeatRecord.id,version:replacementSeatRecord.version},{status:'no_show'},staff),200);
    check(await patch(pet,replacementClass,{status:'completed'}),200);
    check(await post(pet,makeupClaim(noShowMakeup.id,thirdClass.id)),409);
    check(await post(pet,makeupClaim(replacementSeatRecord.id,thirdClass.id)),409);
    const [keptMissed]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,noShowMakeup.id));
    assert.deepEqual([keptMissed.status,keptMissed.version],['no_show',noShowMakeup.version]);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='class_makeup'),false);
    const timedAbsence=(fromTime:string,throughTime:string,date='2027-06-10',through=date)=>({
      ...workerTimeOff(date,through),data:{...workerTimeOff(date,through).data,fromTime,throughTime},
    });
    const shortTeamVisit=(date:string,startTime:string)=>({...designated(date,startTime),data:{...designated(date,startTime).data,duration:30}});
    const straddle=check(await post(pet,shortTeamVisit('2027-06-10','09:45')),201);
    const outsideWindow=check(await post(pet,shortTeamVisit('2027-06-10','12:10')),201);
    check(await post(pet,timedAbsence('10:00','11:00','2027-06-10','2027-06-11')),400);
    check(await post(pet,timedAbsence('11:00','10:00')),400);
    check(await post(pet,timedAbsence('10:00','11:00'),staff),403);
    const timedReview=check(await post(pet,timedAbsence('10:00','11:00')),201);
    assert.equal(timedReview.data.reviewCount,1);
    assert.deepEqual(JSON.parse(timedReview.data.reviewVisits).map((r:{time:string})=>r.time),['09:45']);
    check(await patch(pet,timedReview,{status:'active'},owner),409);
    check(await patch(pet,straddle,{status:'cancelled'}),200);
    const timedRace=await Promise.all([patch(pet,timedReview,{status:'active'}),patch(pet,timedReview,{status:'active'})]);
    assert.deepEqual(timedRace.map(r=>r.statusCode).sort(),[200,409]);
    const activeTimed=timedRace.find(r=>r.statusCode===200)!.json();
    check(await post(pet,shortTeamVisit('2027-06-10','09:45')),409);
    check(await post(pet,shortTeamVisit('2027-06-10','10:00')),409);
    check(await post(pet,shortTeamVisit('2027-06-10','09:30')),201);
    const afterTimed=check(await post(pet,shortTeamVisit('2027-06-10','11:00')),201);
    check(await patch(pet,afterTimed,{data:{startTime:'10:45'}},owner),409);
    check(await patch(pet,afterTimed,{status:'cancelled'}),200);
    const adjacentTimed=check(await post(pet,timedAbsence('11:00','11:15')),201);
    check(await patch(pet,adjacentTimed,{status:'active'}),200);
    check(await post(pet,shortTeamVisit('2027-06-10','11:15')),201);
    const sameDateFull=check(await post(pet,workerTimeOff('2027-06-10','2027-06-10')),201);
    check(await patch(pet,sameDateFull,{status:'active',data:{fromTime:'12:00',throughTime:'12:10'}},owner),409);
    check(await patch(pet,sameDateFull,{status:'active'},owner),409);
    const overlappingTimed=check(await post(pet,timedAbsence('10:50','11:05')),201);
    check(await patch(pet,overlappingTimed,{status:'active'}),409);
    const replacementNeed=check(await post(pet,{...shortTeamVisit('2027-06-10','10:20'),data:{
      ...shortTeamVisit('2027-06-10','10:20').data,workerQualificationId:replacement.id,staff:worker.name}}),201);
    const timedDispatch=check(await post(pet,reportDispatch(replacementNeed.id)),201);
    check(await patch(pet,timedDispatch,decision(backupPass.id)),409);
    check(await patch(pet,activeTimed,{status:'withdrawn',data:{throughTime:'10:55'}},owner),409);
    check(await patch(pet,activeTimed,{status:'withdrawn'}),200);
    check(await patch(pet,timedDispatch,decision(backupPass.id)),200);
    const [keptOutside]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,outsideWindow.id));
    assert.deepEqual([keptOutside.data.startTime,keptOutside.version,keptOutside.status],['12:10',outsideWindow.version,'booked']);
    const anotherWindow=check(await post(pet,timedAbsence('16:00','17:00','2027-06-11')),201);
    const timedVsVisit=await Promise.all([patch(pet,anotherWindow,{status:'active'}),post(pet,shortTeamVisit('2027-06-11','16:00'))]);
    assert.equal(timedVsVisit.filter(r=>r.statusCode===409).length,1);
    assert.equal(timedVsVisit.filter(r=>[200,201].includes(r.statusCode)).length,1);
    const [gradPet,missedGradPet]=await Promise.all([extra('Synthetic graduate'),extra('Incomplete graduation')]);
    const courseDraft=check(await post(pet,{...seriesInput,data:{...seriesInput.data,classLabel:'Graduation course',
      startsOn:'2026-01-04',startTime:'17:15',sessions:2}}),201);
    const courseReady=check(await patch(pet,courseDraft,{status:'published'}),200);
    const futureCourse=check(await post(pet,{...seriesInput,data:{...seriesInput.data,classLabel:'Future attendance guard',
      startsOn:'2099-04-05',startTime:'17:15',sessions:2}}),201);
    check(await patch(pet,futureCourse,{status:'published'}),200);
    const futureSessions=await db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.itemType,'industry_v1:group_class'),
      sql`${moduleWorkflowItems.data}->>'seriesId'=${futureCourse.id}`));
    assert.equal(futureSessions.length,2);
    const futureSeat=check(await post(pet,candidateSeat(gradPet.id,futureSessions[0].id),staff),201);
    assert.match(check(await patch(pet,futureSeat,{status:'attended'},staff),409).error,/published class start/);
    assert.match(check(await patch(pet,futureSeat,{status:'no_show'},staff),409).error,/published class end/);
    assert.match(check(await patch(pet,futureSessions[1],{status:'completed'},owner),409).error,/published class end/);
    check(await patch(pet,futureSeat,{status:'cancelled'},staff),200);
    check(await patch(pet,futureSessions[1],{status:'cancelled'},owner),200);
    const gradeGoal=(petId:string)=>({kind:'training_goal',title:'Synthetic graduation measurement',
      data:{petId,goalLabel:'Steady lead work',targetPercent:80,minimumTrials:5}});
    const grade=check(await post(pet,gradeGoal(gradPet.id)),201);
    const otherGrade=check(await post(pet,gradeGoal(missedGradPet.id)),201);
    const assess=(petId=gradPet.id,goalId=grade.id,seriesId=courseReady.id)=>({
      kind:'class_graduation',title:'Synthetic graduation review',data:{petId,goalId,seriesId},
    });
    check(await post(pet,assess(gradPet.id,grade.id,recDraft.id)),404);
    check(await post(pet,assess(gradPet.id,otherGrade.id)),409);
    check(await post(pet,assess(),staff),403);
    check(await post(pet,assess(),other),404);
    const [gradedFirst,gradedSecond]=(await db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.itemType,'industry_v1:group_class'),
      sql`${moduleWorkflowItems.data}->>'seriesId'=${courseReady.id}`))).sort((a,b)=>String(a.data.date).localeCompare(String(b.data.date)));
    const firstPresence=check(await post(pet,candidateSeat(gradPet.id,gradedFirst.id),staff),201);
    const secondPresence=check(await post(pet,candidateSeat(gradPet.id,gradedSecond.id),staff),201);
    const unrelatedNoShow=check(await post(pet,candidateSeat(missedGradPet.id,gradedFirst.id),staff),201);
    const stayPartial=check(await post(pet,assess()),201);
    assert.deepEqual([stayPartial.data.attendedCount,stayPartial.data.requiredCount,stayPartial.data.metRequirements],[0,2,false]);
    check(await patch(pet,stayPartial,{status:'approved'},owner),409);
    check(await patch(pet,stayPartial,{status:'voided'}),200);
    check(await patch(pet,firstPresence,{status:'attended'},staff),200);
    check(await patch(pet,secondPresence,{status:'attended'},staff),200);
    check(await patch(pet,unrelatedNoShow,{status:'no_show'},staff),200);
    check(await patch(pet,gradedFirst,{status:'completed'},owner),200);
    check(await patch(pet,gradedSecond,{status:'completed'},owner),200);
    const fakeRoster=check(await post(pet,prerequisiteClass('Graduation course','2027-12-20',1)),201);
    check(await patch(pet,fakeRoster,{status:'completed',data:{seriesId:courseReady.id,timeZone:'America/New_York',
      startsAtUtc:'2027-12-20T22:15:00.000Z'}},owner),409);
    check(await patch(pet,grade,{status:'achieved'}),409);
    const measurementVisit=check(await post(pet,{...visit,data:{...visit.data,petId:gradPet.id,date:'2027-10-26',startTime:'17:10'}},staff),201);
    const measurementArrived=check(await patch(pet,measurementVisit,{status:'arrived'},staff),200);
    const measuredGrade=check(await patch(pet,measurementArrived,{status:'completed',data:{followUp:'Private synthetic graduation note',
      trainingGoalId:grade.id,observedAttempts:5,observedSuccesses:4,shareProgress:false}},staff),200);
    const withoutApproval=check(await post(pet,assess()),201);
    assert.deepEqual([withoutApproval.data.attendedCount,withoutApproval.data.goalVisitId,withoutApproval.data.metRequirements],[2,null,false]);
    check(await patch(pet,withoutApproval,{status:'approved'}),409);
    check(await patch(pet,grade,approveMeasure(measuredGrade)),200);
    check(await patch(pet,withoutApproval,{status:'approved'}),409);
    check(await patch(pet,withoutApproval,{status:'voided'}),200);
    const notGraduated=check(await post(pet,assess(missedGradPet.id,otherGrade.id)),201);
    assert.deepEqual([notGraduated.data.attendedCount,notGraduated.data.metRequirements],[0,false]);
    const graduationDraft=check(await post(pet,assess()),201);
    assert.deepEqual([graduationDraft.data.goalVisitId,graduationDraft.data.observedSuccesses,graduationDraft.data.observedAttempts,
      graduationDraft.data.metRequirements],[measuredGrade.id,4,5,true]);
    assert.deepEqual(JSON.parse(graduationDraft.data.attendance).map((item:{seatId:string})=>item.seatId),[firstPresence.id,secondPresence.id]);
    check(await post(pet,assess()),409);
    check(await patch(pet,graduationDraft,{status:'approved'},staff),404);
    check(await patch(pet,graduationDraft,{status:'approved',data:{attendance:'[]'}},owner),409);
    const gradeApproval=await Promise.all([patch(pet,graduationDraft,{status:'approved'}),patch(pet,graduationDraft,{status:'approved'})]);
    assert.deepEqual(gradeApproval.map(r=>r.statusCode).sort(),[200,409]);
    const approvedGrade=gradeApproval.find(r=>r.statusCode===200)!.json();
    assert.equal(approvedGrade.data.approvedBy,owner.id);
    assert.ok(Date.parse(approvedGrade.data.approvedAt));
    assert.equal(approvedGrade.data.attendance,graduationDraft.data.attendance);
    assert.equal(JSON.stringify(approvedGrade).includes('Private synthetic graduation note'),false);
    check(await patch(pet,approvedGrade,{status:'voided'}),409);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='class_graduation'),false);
    const usageRoom=check(await post(pet,{kind:'pet_room',title:'Synthetic usage room',
      data:{roomLabel:'Synthetic usage room',capacity:1,turnaroundMinutes:10}}),201);
    const roomUsageBooking=(startTime:string)=>({...visit,data:{...visit.data,petId:practicePet.id,date:'2027-12-20',
      startTime,duration:30,staff:'Synthetic capacity staff',location:'Synthetic usage room',roomId:usageRoom.id}});
    const reportBooked=check(await post(pet,roomUsageBooking('09:00'),staff),201);
    const bookingLookup=await post(pet,roomUsageBooking('09:35'),staff);
    check(bookingLookup,409);
    assert.match(bookingLookup.body,/turnaround/);
    const reportArrived=check(await post(pet,roomUsageBooking('09:40'),staff),201);
    check(await patch(pet,reportArrived,{status:'arrived'},staff),200);
    const reportComplete=check(await post(pet,roomUsageBooking('10:20'),staff),201);
    const reportStarted=check(await patch(pet,reportComplete,{status:'arrived'},staff),200);
    check(await patch(pet,reportStarted,{status:'completed',data:{followUp:'Synthetic internal note not shown in report'}},staff),200);
    const reportCancelled=check(await post(pet,roomUsageBooking('11:00'),staff),201);
    check(await patch(pet,reportCancelled,{status:'cancelled'},staff),200);
    const reportNoShow=check(await post(pet,roomUsageBooking('11:00'),staff),201);
    check(await patch(pet,reportNoShow,{status:'no_show'},staff),200);
    const expectedRoom=[reportBooked.id,reportArrived.id,reportComplete.id,reportCancelled.id,reportNoShow.id];
    const withRoom: {id:string;status:string}[]=[];
    let after:string|undefined;
    do{
      const result=check(await app.inject({method:'GET',url:endpoint(pet)+(after?'?after='+encodeURIComponent(after):''),headers:headers(owner)}),200);
      assert.equal(result.capabilities.manager,true);
      withRoom.push(...result.records.filter((r:{id:string;data:{roomId?:string}})=>expectedRoom.includes(r.id)&&r.data.roomId===usageRoom.id));
      after=result.nextCursor??undefined;
    }while(after);
    assert.equal(withRoom.length,5);
    assert.deepEqual(withRoom.map(r=>r.status).sort(),['arrived','booked','cancelled','completed','no_show']);
    assert.equal(check(await list(pet,staff),200).capabilities.manager,false);
    const practiceHandoff=(visitId=firstMaterialReport.id)=>({kind:'homework_handoff',title:'Synthetic handoff review',data:{visitId}});
    check(await post(pet,practiceHandoff(done.id)),409);
    check(await post(pet,practiceHandoff(witnessed.id)),409);
    check(await post(pet,practiceHandoff(),staff),403);
    check(await post(pet,practiceHandoff(),other),404);
    const racedHandoff=await Promise.all([post(pet,practiceHandoff()),post(pet,practiceHandoff())]);
    assert.deepEqual(racedHandoff.map(r=>r.statusCode).sort(),[201,409]);
    const handoffReview=racedHandoff.find(r=>r.statusCode===201)!.json();
    assert.deepEqual([handoffReview.data.reviewRevision,handoffReview.data.visitVersion,handoffReview.data.homeworkEditionId,
      handoffReview.data.homeworkRevision,handoffReview.data.practiceInstructions],
      [1,firstMaterialReport.version,practice1.id,1,'Practice one calm step.']);
    assert.doesNotMatch(JSON.stringify(handoffReview),/Private synthetic trainer memo|Short lead practice/);
    check(await patch(pet,handoffReview,{status:'acknowledged'},staff),404);
    check(await patch(pet,handoffReview,{status:'acknowledged',data:{practiceInstructions:'Forged exact edition.'}},owner),409);
    check(await patch(pet,handoffReview,{status:'acknowledged',data:{acknowledgedBy:staff.id,acknowledgedAt:'2027-12-01T13:00:00Z'}},owner),409);
    const handoffApproval=await Promise.all([patch(pet,handoffReview,{status:'acknowledged'}),patch(pet,handoffReview,{status:'acknowledged'})]);
    assert.deepEqual(handoffApproval.map(r=>r.statusCode).sort(),[200,409]);
    const approvedHandoff=handoffApproval.find(r=>r.statusCode===200)!.json();
    assert.equal(approvedHandoff.data.acknowledgedBy,owner.id);
    assert.ok(Date.parse(approvedHandoff.data.acknowledgedAt));
    check(await post(pet,practiceHandoff()),409);
    check(await patch(pet,approvedHandoff,{status:'withdrawn'}),409);
    const withdrawnHandoff=check(await patch(pet,approvedHandoff,{status:'withdrawn',data:{withdrawalReason:'needs_review'}}),200);
    assert.deepEqual([withdrawnHandoff.data.acknowledgedBy,withdrawnHandoff.data.withdrawnBy,withdrawnHandoff.data.acknowledgedAt,
      withdrawnHandoff.data.withdrawalReason],[owner.id,owner.id,approvedHandoff.data.acknowledgedAt,'needs_review']);
    assert.ok(Date.parse(withdrawnHandoff.data.withdrawnAt));
    check(await patch(pet,withdrawnHandoff,{status:'acknowledged'}),409);
    const secondHandoff=check(await post(pet,practiceHandoff()),201);
    assert.deepEqual([secondHandoff.data.reviewRevision,secondHandoff.data.homeworkEditionId,secondHandoff.data.homeworkRevision],[2,practice1.id,1]);
    const [currentPracticePet]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,practicePet.id));
    check(await patch(pet,currentPracticePet,{title:'Synthetic practice pet renamed'},owner),200);
    const stalePractice=await patch(pet,secondHandoff,{status:'acknowledged'},owner);
    check(stalePractice,409);
    assert.match(stalePractice.body,/reviewed visit evidence changed/);
    const [pristineVisit]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,firstMaterialReport.id));
    assert.deepEqual([pristineVisit.version,pristineVisit.data.homeworkEditionId],[firstMaterialReport.version,practice1.id]);
    assert.equal(check(await list(pet,staff),200).records.some((r:{kind:string})=>r.kind==='homework_handoff'),false);
  } finally {
    await app.close();
    const ids = users.map(u => u.currentTenantId);
    if (ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId, ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId, ids));
      if (modules.length) await db.delete(tenantModules).where(and(
        inArray(tenantModules.tenantId, ids), inArray(tenantModules.moduleId, modules.map(m => m.id)),
      ));
    }
    for (const u of users.reverse()) await cleanupUser(u.id);
    for (const m of modules) await cleanupModule(m.id);
  }
});
