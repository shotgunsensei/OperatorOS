import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,users} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager moves exact standalone uncredited appointments atomically under actual destination worker and room capacity',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,assigned]=await Promise.all([create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},{tenantId,userId:assigned.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);

    const house=await post('household','Synthetic home',{handoff:'PRIVATE contact'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);


    const pet2=await post('pet_profile','Synthetic Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE second pet'});
    const worker=await post('worker_qualification',assigned.name,{workerId:assigned.id,effectiveFrom:day(0),validThrough:day(30)});
    const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
    const pack=await post('visit_package','Existing visits',{petId:pet.id,credits:6,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const booking=(p:any,date:string,startTime:string,packageId?:string)=>post('service_booking','PRIVATE note visit',{petId:p.id,date,startTime,duration:30,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'Managed room',roomId:room.id,instruction:'PRIVATE note',followUp:'',...(packageId?{packageId}:{})});
    const one=await booking(pet,day(5),'09:00'),two=await booking(pet2,day(5),'10:00'),creditVisit=await booking(pet,day(5),'11:00',pack.id);
    const endpoint=ops+'/day-move',range={from:day(5),to:day(7),timeZone:'America/New_York'},query='?'+new URLSearchParams(range);
    const read=async()=>check(await req('GET',endpoint+query),200);
    const initial=await read();assert.equal(initial.entries.length,2);assert.equal(initial.excluded,1);assert.doesNotMatch(JSON.stringify(initial),/PRIVATE|householdId|workerQualificationId/);
    const choose=(v:any)=>v.entries.map((r:any)=>({visitId:r.visitId,visitVersion:r.visitVersion,reviewDigest:r.reviewDigest}));
    const p={...range,commandId:randomUUID(),selected:choose(initial),confirmed:true};
    check(await req('POST',endpoint,assigned,p),404);check(await req('POST',endpoint,otherManager,p,otherManager.currentTenantId),404);
    const conflict=await booking(pet2,day(7),'10:00');
    check(await req('POST',endpoint,manager,p),409);
    const [still]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,one.id));assert.equal(still.data.date,day(5));assert.equal(still.version,1);
    assert.equal((await read()).entries.length,1);
    const cancelledConflict=await patch(conflict,{status:'cancelled'});assert.equal(cancelledConflict.status,'cancelled');
    const nativeFacts=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,creditVisit.id,room.id,worker.id,conflict.id])).orderBy(moduleWorkflowItems.id);
    const originals=await nativeFacts(),fresh=await read();assert.equal(fresh.entries.length,2);
    const cmd={...p,commandId:randomUUID(),selected:choose(fresh)},both=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]);
    const receipt=check(both[0],200).receipt;assert.deepEqual(check(both[1],200).receipt,receipt);assert.equal(receipt.entries.length,2);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200).receipt,receipt);
    const moved=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[one.id,two.id]));
    for(const row of moved){assert.equal(row.status,'booked');assert.equal(row.version,2);assert.deepEqual(row.data,{...(row.id===one.id?one.data:two.data),date:day(7)});}
    assert.deepEqual(await nativeFacts(),originals);assert.equal((await read()).entries.length,0);
    const related=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenantId));assert.equal(related.filter(r=>r.itemType==='industry_v1:private_single_day_reschedule').length,1);
    assert.doesNotMatch(JSON.stringify(check(await req('GET',ops),200)),/private_single_day_reschedule/);
    // Explicitly selected dated package: move reserved visit without cancelling
    // or creating another reservation. Actual ledger verification before/after.
    const packageRange={from:day(5),to:day(8),timeZone:range.timeZone,packageId:pack.id,packageVersion:pack.version};
    const packageQuery='?'+new URLSearchParams({...packageRange,packageVersion:String(pack.version)});
    const packageView=await (async()=>check(await req('GET',endpoint+packageQuery),200))();
    assert.equal(packageView.entries.length,1);assert.equal(packageView.entries[0].visitId,creditVisit.id);
    assert.deepEqual(packageView.packageBalance,{issued:6,unallocated:5,reserved:1,consumed:0,released:0});
    const moveCredit={...packageRange,commandId:randomUUID(),selected:choose(packageView),confirmed:true};
    const freeze=await post('package_freeze','Frozen destination',{packageId:pack.id,from:day(8),through:day(8),reason:'client_pause'});
    const liveFreeze=await patch(freeze,{status:'active'});check(await req('POST',endpoint,manager,moveCredit),409);
    const [creditNotMoved]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,creditVisit.id));assert.equal(creditNotMoved.version,1);
    await patch(liveFreeze,{status:'thawed'});
    const freshPackage=check(await req('GET',endpoint+packageQuery),200),newCreditMove={...moveCredit,commandId:randomUUID(),selected:choose(freshPackage)};
    const outcome=check(await req('POST',endpoint,manager,newCreditMove),200).receipt;
    assert.deepEqual(outcome.packageBalance,packageView.packageBalance);assert.equal(outcome.entries.length,1);
    const [newCreditVisit]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,creditVisit.id));assert.equal(newCreditVisit.version,2);assert.deepEqual(newCreditVisit.data,{...creditVisit.data,date:day(8)});
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+newCreditMove.commandId),200).receipt,outcome);
    const [unchangedPack]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,pack.id));assert.deepEqual(unchangedPack,originals.find(r=>r.id===pack.id));
    assert.equal((await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),eq(moduleWorkflowItems.itemType,'industry_v1:package_adjustment')))).length,0);

    // Same-day weather/late opening adjustment retains each exact native appointment.
    const morning=await booking(pet,day(9),'09:00'),afternoon=await booking(pet2,day(9),'13:00');
    const shiftRange={from:day(9),to:day(9),timeZone:range.timeZone,minutes:60};
    const shiftQuery='?'+new URLSearchParams({...shiftRange,minutes:'60'});
    const shifted=check(await req('GET',endpoint+shiftQuery),200);
    assert.equal(shifted.entries.length,2);assert.equal(shifted.entries[0].targetStartTime,'10:00');assert.equal(shifted.entries[1].targetStartTime,'14:00');
    const shiftCommand={...shiftRange,commandId:randomUUID(),selected:choose(shifted),confirmed:true};
    const blockage=await booking(pet,day(9),'14:00');
    check(await req('POST',endpoint,manager,shiftCommand),409);
    const notMoved=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[morning.id,afternoon.id]));
    assert.ok(notMoved.every(r=>r.version===1));
    await patch(blockage,{status:'cancelled'});
    const adjusted=check(await req('GET',endpoint+shiftQuery),200);
    const cmd2={...shiftCommand,commandId:randomUUID(),selected:choose(adjusted)};
    const shiftReceipt=check(await req('POST',endpoint,manager,cmd2),200).receipt;
    assert.equal(shiftReceipt.minutes,60);assert.equal(shiftReceipt.entries[0].originalStartTime,'09:00');assert.equal(shiftReceipt.entries[0].startTime,'10:00');
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd2.commandId),200).receipt,shiftReceipt);
    const actual=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[morning.id,afternoon.id]));
    for(const r of actual){const orig=r.id===morning.id?morning:afternoon;assert.deepEqual(r.data,{...orig.data,startTime:r.id===morning.id?'10:00':'14:00'});assert.equal(r.version,2);}

    const backupName='Backup synthetic worker';await db.update(users).set({name:backupName}).where(eq(users.id,manager.id));
    const backup=await post('worker_qualification',backupName,{workerId:manager.id,effectiveFrom:day(0),validThrough:day(30)});
    const coverageOne=await booking(pet,day(10),'09:00'),coverageTwo=await booking(pet2,day(10),'10:00'),coverageCredit=await booking(pet,day(10),'11:00',pack.id);
    const coverage={from:day(10),to:day(10),timeZone:range.timeZone,sourceQualificationId:worker.id,replacementQualificationId:backup.id,replacementQualificationVersion:backup.version};
    const coverageQuery='?'+new URLSearchParams({...coverage,replacementQualificationVersion:String(backup.version)});
    const originalCoverage=check(await req('GET',endpoint+coverageQuery),200);assert.equal(originalCoverage.entries.length,2);assert.equal(originalCoverage.excluded,1);
    const coverageCommand={...coverage,commandId:randomUUID(),selected:choose(originalCoverage),confirmed:true};
    const thirdPet=await post('pet_profile','Synthetic third pet',{householdId:house.id,species:'Dog',handling:''});
    const backupConflict=await post('service_booking','Other backup assignment',{petId:thirdPet.id,date:day(10),startTime:'10:00',duration:30,staff:backupName,workerQualificationId:backup.id,serviceType:'walking',location:'Different location',instruction:'',followUp:''});
    check(await req('POST',endpoint,manager,coverageCommand),409);
    const beforeReplacement=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[coverageOne.id,coverageTwo.id,coverageCredit.id]));
    assert.ok(beforeReplacement.every(r=>r.version===1));
    await patch(backupConflict,{status:'cancelled'});
    const freshCoverage=check(await req('GET',endpoint+coverageQuery),200),replacementCommand={...coverageCommand,commandId:randomUUID(),selected:choose(freshCoverage)};
    const coverageReceipt=check(await req('POST',endpoint,manager,replacementCommand),200).receipt;assert.equal(coverageReceipt.entries.length,2);
    assert.equal(coverageReceipt.sourceQualificationId,worker.id);assert.equal(coverageReceipt.replacementQualificationId,backup.id);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+replacementCommand.commandId),200).receipt,coverageReceipt);
    assert.deepEqual(check(await req('POST',endpoint,manager,replacementCommand),200).receipt,coverageReceipt);
    const afterReplacement=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[coverageOne.id,coverageTwo.id,coverageCredit.id]));
    for(const r of afterReplacement){const original=beforeReplacement.find(v=>v.id===r.id)!;if(r.id===coverageCredit.id){assert.deepEqual(r,original);continue;}assert.equal(r.version,2);assert.deepEqual(r.data,{...original.data,workerQualificationId:backup.id,staff:backupName});}
    // Coverage can substitute the qualified account and explicitly shift start times in one guarded move.
    const lateOne=await booking(pet,day(14),'09:00'),lateTwo=await booking(pet2,day(14),'11:00');
    const laterCoverage={...coverage,from:day(14),to:day(14),minutes:60},laterQuery='?'+new URLSearchParams(Object.entries(laterCoverage).map(([k,v])=>[k,String(v)]));
    assert.equal(check(await req('GET',endpoint+laterQuery),200).entries.length,0); // No recorded backup hours yet.
    const backupHoursData={qualificationId:backup.id,qualificationVersion:backup.version,workerId:manager.id,from:day(14),through:day(14),weekdayMask:127,opens:'10:00',closes:'17:00'};
    const backupHours=await post('worker_availability','Synthetic backup hours',backupHoursData);
    const laterReview=check(await req('GET',endpoint+laterQuery),200);assert.equal(laterReview.entries.length,2);assert.deepEqual(laterReview.entries.map((e:any)=>e.targetStartTime),['10:00','12:00']);
    const laterCommand={...laterCoverage,commandId:randomUUID(),selected:choose(laterReview),confirmed:true};
    await patch(backupHours,{status:'released'});check(await req('POST',endpoint,manager,laterCommand),409);
    assert.ok((await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[lateOne.id,lateTwo.id]))).every(r=>r.version===1));
    await post('worker_availability','Synthetic replacement backup hours',backupHoursData);check(await req('POST',endpoint,manager,laterCommand),409);
    const freshLater=check(await req('GET',endpoint+laterQuery),200),freshLaterCommand={...laterCommand,commandId:randomUUID(),selected:choose(freshLater)};
    const laterReceipt=check(await req('POST',endpoint,manager,freshLaterCommand),200).receipt;assert.equal(laterReceipt.minutes,60);assert.equal(laterReceipt.replacementQualificationId,backup.id);assert.deepEqual(laterReceipt.entries.map((e:any)=>[e.originalStartTime,e.startTime]),[['09:00','10:00'],['11:00','12:00']]);
    assert.deepEqual(check(await req('POST',endpoint,manager,freshLaterCommand),200).receipt,laterReceipt);
    const laterRows=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[lateOne.id,lateTwo.id]));for(const r of laterRows){const old=r.id===lateOne.id?lateOne:lateTwo;assert.deepEqual(r.data,{...old.data,startTime:r.id===lateOne.id?'10:00':'12:00',workerQualificationId:backup.id,staff:backupName});assert.equal(r.version,2);}
    // Relocate exact selected uncredited visits while preserving original workers, pets and time.
    const roomOne=await booking(pet,day(11),'09:00'),roomTwo=await booking(pet2,day(11),'09:45'),roomCredit=await booking(pet,day(11),'11:00',pack.id);
    const destination=await post('pet_room','Replacement room',{roomLabel:'Replacement room',capacity:1,turnaroundMinutes:30});
    let relocation={from:day(11),to:day(11),timeZone:range.timeZone,sourceRoomId:room.id,sourceRoomVersion:room.version,replacementRoomId:destination.id,replacementRoomVersion:destination.version};
    const roomQuery=()=>'?'+new URLSearchParams(Object.entries(relocation).map(([k,v])=>[k,String(v)]));
    const available=check(await req('GET',endpoint+roomQuery()),200);assert.equal(available.entries.length,2);assert.equal(available.excluded,1);assert.ok(available.entries.every((r:any)=>r.originalRoomId===room.id&&r.replacementRoomId===destination.id&&r.targetTurnaround===30));
    const roomCommand={...relocation,commandId:randomUUID(),selected:choose(available),confirmed:true};
    check(await req('POST',endpoint,assigned,roomCommand),404);
    check(await req('POST',endpoint,manager,roomCommand),409); // combined destination turnaround conflict
    const originalRooms=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[roomOne.id,roomTwo.id,roomCredit.id]));
    assert.ok(originalRooms.every(r=>r.version===1&&r.data.roomId===room.id));
    // Room labels/capacity/turnaround are immutable. Reject the unsupported edit,
    // retire the unused destination, then select a distinct replacement room.
    check(await req('PATCH',ops+'/'+destination.id,manager,{expectedVersion:destination.version,data:{...destination.data,turnaroundMinutes:5}}),409);
    await patch(destination,{status:'retired'});
    check(await req('POST',endpoint,manager,{...roomCommand,commandId:randomUUID()}),409);
    const changedRoom=await post('pet_room','New replacement room',{roomLabel:'New replacement room',capacity:1,turnaroundMinutes:5});
    relocation={...relocation,replacementRoomId:changedRoom.id,replacementRoomVersion:changedRoom.version};
    const freshRooms=check(await req('GET',endpoint+roomQuery()),200);assert.equal(freshRooms.entries.length,2);
    const roomMove={...relocation,commandId:randomUUID(),selected:choose(freshRooms),confirmed:true};
    const roomReceipt=check(await req('POST',endpoint,manager,roomMove),200).receipt;
    assert.equal(roomReceipt.replacementRoomId,changedRoom.id);assert.equal(roomReceipt.replacementRoomVersion,changedRoom.version);
    assert.deepEqual(check(await req('POST',endpoint,manager,roomMove),200).receipt,roomReceipt);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+roomMove.commandId),200).receipt,roomReceipt);
    const relocated=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[roomOne.id,roomTwo.id,roomCredit.id]));
    for(const r of relocated){const original=originalRooms.find(v=>v.id===r.id)!;if(r.id===roomCredit.id){assert.deepEqual(r,original);continue;}assert.equal(r.version,2);assert.deepEqual(r.data,{...original.data,roomId:changedRoom.id,location:'New replacement room'});}
    // A room closure with any untouched linked/credited visit cannot proceed.
    const blockedClosure={...relocation,closureReason:'maintenance'};
    check(await req('GET',endpoint+'?'+new URLSearchParams(Object.entries(blockedClosure).map(([k,v])=>[k,String(v)]))),409);
    const closeA=await booking(pet,day(18),'09:00'),closeB=await booking(pet2,day(18),'10:00');
    const closeInput={...relocation,from:day(18),to:day(18),closureReason:'maintenance'};
    const closeQuery='?'+new URLSearchParams(Object.entries(closeInput).map(([k,v])=>[k,String(v)]));
    const closePreview=check(await req('GET',endpoint+closeQuery),200);assert.equal(closePreview.entries.length,2);
    const closeCmd={...closeInput,commandId:randomUUID(),selected:choose(closePreview),confirmed:true};
    check(await req('POST',endpoint,assigned,closeCmd),404);
    check(await req('POST',endpoint,manager,{...closeCmd,selected:closeCmd.selected.slice(0,1)}),409);
    const beforeClosure=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[closeA.id,closeB.id]));
    assert.ok(beforeClosure.every(r=>r.version===1&&r.data.roomId===room.id));
    const closureReceipt=check(await req('POST',endpoint,manager,closeCmd),200).receipt;
    assert.equal(closureReceipt.closureStatus,'closed_for_booking');assert.equal(closureReceipt.closureVersion,1);
    assert.deepEqual(check(await req('POST',endpoint,manager,closeCmd),200).receipt,closureReceipt);
    const [newClosure]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,closureReceipt.closureId));
    assert.equal(newClosure.data.roomId,room.id);assert.equal(newClosure.data.fromDate,day(18));assert.equal(newClosure.data.throughDate,day(18));
    const relocatedClosure=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[closeA.id,closeB.id]));
    assert.ok(relocatedClosure.every(r=>r.version===2&&r.data.roomId===changedRoom.id));
    check(await req('POST',ops,manager,{kind:'service_booking',title:'Blocked room appointment',data:{...closeA.data,startTime:'13:00'}}),409);
    await patch(newClosure,{status:'released'});
    const historicalClosure=check(await req('GET',endpoint+'/receipt?commandId='+closeCmd.commandId),200).receipt;
    assert.equal(historicalClosure.closureStatus,'released');assert.equal(historicalClosure.closureVersion,2);assert.equal(historicalClosure.closureId,closureReceipt.closureId);
    // Two exact same-day slots can exchange even when a sequential move would conflict.
    const slotBooking=(p:any,startTime:string,duration:number)=>post('service_booking','Synthetic slot exchange',{petId:p.id,date:day(12),startTime,duration,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'Synthetic location',instruction:'PRIVATE operational note',followUp:''});
    const swapA=await slotBooking(pet,'09:00',30),swapB=await slotBooking(pet2,'10:00',60),swapConflict=await slotBooking(thirdPet,'09:45',10);
    const swapEndpoint=ops+'/slot-swap',swapPin={first:{visitId:swapA.id,version:swapA.version},second:{visitId:swapB.id,version:swapB.version},timeZone:range.timeZone};
    check(await req('POST',swapEndpoint+'/preview',assigned,swapPin),404);
    const proposed=check(await req('POST',swapEndpoint+'/preview',manager,swapPin),200);assert.deepEqual(proposed.entries.map((r:any)=>[r.from,r.to]),[['09:00','10:00'],['10:00','09:00']]);assert.doesNotMatch(JSON.stringify(proposed),/PRIVATE operational note|workerQualificationId|householdId/);
    const swapCommand={...swapPin,reviewDigest:proposed.reviewDigest,commandId:randomUUID(),confirmed:true};
    check(await req('POST',swapEndpoint,manager,swapCommand),409); // second longer visit overlaps third only after exchange
    const beforeSwap=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[swapA.id,swapB.id]));assert.ok(beforeSwap.every(r=>r.version===1));assert.deepEqual(beforeSwap.find(r=>r.id===swapA.id)?.data,swapA.data);assert.deepEqual(beforeSwap.find(r=>r.id===swapB.id)?.data,swapB.data);
    assert.equal(check(await req('GET',swapEndpoint+'/receipt?commandId='+swapCommand.commandId),200).receipt,null);
    await patch(swapConflict,{status:'cancelled'});
    const rechecked=check(await req('POST',swapEndpoint+'/preview',manager,swapPin),200),exactSwap={...swapCommand,commandId:randomUUID(),reviewDigest:rechecked.reviewDigest};
    const swapReceipt=check(await req('POST',swapEndpoint,manager,exactSwap),200).receipt;
    assert.deepEqual(check(await req('POST',swapEndpoint,manager,exactSwap),200).receipt,swapReceipt);
    assert.deepEqual(check(await req('GET',swapEndpoint+'/receipt?commandId='+exactSwap.commandId),200).receipt,swapReceipt);
    const afterSwap=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[swapA.id,swapB.id]));
    for(const row of afterSwap){assert.equal(row.version,2);assert.equal(row.status,'booked');assert.deepEqual(row.data,{...(row.id===swapA.id?swapA.data:swapB.data),startTime:row.id===swapA.id?'10:00':'09:00'});}
    assert.doesNotMatch(JSON.stringify(check(await req('GET',ops),200)),/private_visit_slot_swap/);
    // PET-02 irregular repeat dates are actual ordinary bookings, not a weekly series or reserved preview.
    const irregular=ops+'/irregular-visits',irregularInput={householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,qualificationId:worker.id,qualificationVersion:worker.version,roomId:null,roomVersion:null,serviceType:'walking',title:'Synthetic irregular walk',duration:30,location:'Synthetic location',instruction:'PRIVATE exact staff instructions',timeZone:range.timeZone,slots:[{date:day(17),startTime:'13:00'},{date:day(13),startTime:'09:00'},{date:day(15),startTime:'11:00'}]};
    check(await req('POST',irregular+'/preview',assigned,irregularInput),404);
    check(await req('POST',irregular+'/preview',manager,{...irregularInput,slots:[irregularInput.slots[0],{...irregularInput.slots[0],startTime:'14:00'}]}),409);
    const irregularReview=check(await req('POST',irregular+'/preview',manager,irregularInput),200);assert.deepEqual(irregularReview.slots.map((s:any)=>s.date),[day(13),day(15),day(17)]);assert.doesNotMatch(JSON.stringify(irregularReview),/PRIVATE exact staff instructions/);
    assert.equal(check(await req('GET',ops),200).records.filter((r:any)=>r.title==='Synthetic irregular walk').length,0);
    const irregularCommand={...irregularInput,commandId:randomUUID(),reviewDigest:irregularReview.reviewDigest,confirmed:true};
    const conflictLater=await slotBooking(thirdPet,'14:00',10); // unrelated date; retain unchanged
    const actualConflict=await post('service_booking','Synthetic later conflict',{petId:thirdPet.id,date:day(17),startTime:'13:00',duration:30,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'Synthetic location',instruction:'',followUp:''});
    check(await req('POST',irregular,manager,irregularCommand),409);
    assert.equal(check(await req('GET',ops),200).records.filter((r:any)=>r.title==='Synthetic irregular walk').length,0);
    assert.equal(check(await req('GET',irregular+'/receipt?commandId='+irregularCommand.commandId),200).receipt,null);
    await patch(actualConflict,{status:'cancelled'});
    const freshIrregular=check(await req('POST',irregular+'/preview',manager,irregularInput),200),exactIrregular={...irregularCommand,commandId:randomUUID(),reviewDigest:freshIrregular.reviewDigest};
    const irregularReceipt=check(await req('POST',irregular,manager,exactIrregular),200).receipt;assert.equal(irregularReceipt.entries.length,3);
    assert.deepEqual(check(await req('POST',irregular,manager,exactIrregular),200).receipt,irregularReceipt);check(await req('POST',irregular,manager,{...exactIrregular,duration:45}),409);
    assert.deepEqual(check(await req('GET',irregular+'/receipt?commandId='+exactIrregular.commandId),200).receipt,irregularReceipt);
    const irregularRows=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,irregularReceipt.entries.map((r:any)=>r.visitId)));
    assert.equal(irregularRows.length,3);assert.ok(irregularRows.every(r=>r.status==='booked'&&r.version===1&&r.data.packageId===null&&r.data.visitSeriesId===undefined&&r.data.workerQualificationId===worker.id));
    const [unchangedConflict]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,conflictLater.id));assert.equal(unchangedConflict.status,'booked');




  }finally{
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
