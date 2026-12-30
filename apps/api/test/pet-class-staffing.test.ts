import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet confirms and atomically replaces class staffing without reserving seats or changing the occurrence',async()=>{
  await ensureSchemaReady();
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
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const date='2027-06-10';
    const worker=await post('worker_qualification','Synthetic trainer',{workerId:workerAccount.id,effectiveFrom:date,validThrough:'2027-06-30'});
    const classSeries=async(classLabel:string,startTime:string)=>{
      const series=await post('class_series',classLabel,{classLabel,startsOn:date,startTime,duration:45,capacity:2,sessions:2,timeZone:'America/New_York'});
      await patch(series,{status:'published'});
      return check(await req('GET',ops),200).records.find((row:any)=>row.kind==='group_class'&&row.data.seriesId===series.id&&row.data.date===date);
    };
    const first=await classSeries('Synthetic first session','09:00');
    const second=await classSeries('Synthetic overlapping session','09:30');
    const exact=(cls:any,version=cls.version)=>({classId:cls.id,classVersion:version});
    const url=(cls:any,version=cls.version)=>ops+'/class-staffing?'+new URLSearchParams({classId:cls.id,classVersion:String(version)});
    const endpoint=ops+'/class-staffing';
    const confirm=(cls:any,qualificationVersion=worker.version,actor=manager)=>req('POST',endpoint,actor,{
      ...exact(cls),action:'confirm',qualificationId:worker.id,qualificationVersion});
    check(await req('GET',url(first),otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url(first),viewer)).statusCode));
    check(await req('GET',url(first),otherManager,undefined,otherManager.currentTenantId),404);
    check(await req('GET',url(first,999)),409);
    const initial=await req('GET',url(first));
    assert.equal(initial.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(initial,200),{...exact(first),state:'unconfirmed',staffingId:null,qualificationId:null,canReplace:false,
      localDate:date,localTime:'09:00',timeZone:'America/New_York'});
    check(await confirm(first,worker.version+1),409);
    const legacy=await post('group_class','Synthetic legacy occurrence',{classLabel:'Synthetic legacy occurrence',date,startTime:'15:00',duration:30,capacity:1});
    assert.equal(check(await req('GET',url(legacy)),200).state,'unverified_time');
    check(await confirm(legacy),409);
    const absenceDraft=(fromTime:string,throughTime:string)=>post('worker_time_off','Synthetic trainer absence',{
      qualificationId:worker.id,from:date,through:date,fromTime,throughTime,privateReason:'Synthetic absence'});
    const beforeStaffing=await absenceDraft('09:05','09:30');
    assert.equal(beforeStaffing.data.reviewCount,0);
    const race=await Promise.all([confirm(first),confirm(first)]);
    assert.deepEqual(race.map(x=>x.statusCode).sort(),[200,201]);
    const receipt=race[0].json();
    assert.equal(receipt.staffingId,race[1].json().staffingId);
    assert.equal(receipt.classId,first.id);
    assert.equal(receipt.qualificationId,worker.id);
    assert.doesNotMatch(race[0].body,/workerId|email|household|trainerAccount/);
    const mine=endpoint+'/mine',dayQuery=mine+'?date='+date;
    const assigned=check(await req('GET',dayQuery,workerAccount),200).assignments;
    assert.equal(assigned.length,1);assert.equal(assigned[0].staffingId,receipt.staffingId);assert.equal(assigned[0].response,null);
    assert.doesNotMatch(JSON.stringify(assigned),/workerId|email|household|qualificationId/);
    assert.deepEqual(check(await req('GET',dayQuery,otherWorker),200).assignments,[]);
    const response={...exact(first),staffingId:receipt.staffingId,decision:'unavailable',confirmed:true};
    check(await req('POST',mine,otherWorker,response),409);
    const answered=check(await req('POST',mine,workerAccount,response),200);assert.equal(answered.assignments[0].response.decision,'unavailable');
    assert.deepEqual(check(await req('POST',mine,workerAccount,response),200),answered);
    check(await req('POST',mine,workerAccount,{...response,decision:'acknowledged'}),409);
    assert.equal(check(await req('GET',url(first)),200).response.decision,'unavailable');
    const activation=(row:any)=>req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,status:'active'});
    assert.match(check(await activation(beforeStaffing),409).error,/overlapping confirmed class staffing/);
    const blockedAbsence=await absenceDraft('09:05','09:30');
    assert.equal(blockedAbsence.data.reviewCount,1);
    assert.deepEqual(JSON.parse(blockedAbsence.data.reviewVisits),[{date,time:'09:00',title:'Synthetic first session',kind:'class'}]);
    assert.match(check(await activation(blockedAbsence),409).error,/overlapping confirmed class staffing/);
    assert.equal(check(await req('GET',url(first)),200).staffingId,receipt.staffingId);
    const boundary=await absenceDraft('09:45','10:00');
    assert.equal(boundary.data.reviewCount,0);
    await patch(check(await activation(boundary),200),{status:'withdrawn'});
    check(await confirm(second),409);
    const home=await post('household','Synthetic household',{handoff:'PRIVATE handoff'});
    const pet=await post('pet_profile','Synthetic pet',{householdId:home.id,species:'Dog',handling:'PRIVATE handling'});
    const book=(startTime:string)=>req('POST',ops,manager,{kind:'service_booking',title:'Synthetic visit',data:{petId:pet.id,date,startTime,
      duration:30,staff:workerAccount.name,workerQualificationId:worker.id,location:'Synthetic location',instruction:'',followUp:''}});
    check(await book('09:15'),409);
    check(await book('09:45'),201);
    const release={...exact(first),action:'release',staffingId:receipt.staffingId};
    const releases=await Promise.all([req('POST',endpoint,manager,release),req('POST',endpoint,manager,release)]);
    assert.deepEqual(releases.map(x=>x.statusCode).sort(),[200,201]);
    assert.equal(check(await req('GET',url(first)),200).state,'unconfirmed');
    assert.deepEqual(check(await req('GET',dayQuery,workerAccount),200).assignments,[]);
    check(await req('POST',mine,workerAccount,response),409);
    const clearedAbsence=check(await activation(blockedAbsence),200);
    await patch(clearedAbsence,{status:'withdrawn'});
    check(await book('09:00'),201);
    check(await confirm(first),409);
    check(await confirm(second),409); // Overlaps the legitimate 09:45 visit, not the released claim.
    const replacementClass=await classSeries('Synthetic trainer handoff','15:30');
    const original=check(await confirm(replacementClass),201);
    const backup=await post('worker_qualification','Backup trainer',{workerId:otherWorker.id,effectiveFrom:date,validThrough:'2027-06-30'});
    const replace={...exact(replacementClass),action:'replace',staffingId:original.staffingId,qualificationId:backup.id,
      qualificationVersion:backup.version,reason:'trainer_unavailable'};
    const native=(input=replace,actor=manager)=>req('POST',endpoint,actor,input);
    const assignBackup=()=>req('POST',ops,manager,{kind:'service_booking',title:'Synthetic backup visit',data:{petId:pet.id,date,startTime:'15:45',
      duration:30,staff:otherWorker.name,workerQualificationId:backup.id,location:'Synthetic location',instruction:'',followUp:''}});
    check(await native(replace,otherWorker),404);
    check(await native({...replace,reason:'arbitrary reason'}),400);
    check(await native({...replace,staffingId:receipt.staffingId}),409);
    check(await native({...replace,qualificationId:worker.id,qualificationVersion:worker.version}),409);
    const backupConflict=check(await assignBackup(),201);
    check(await native(),409);
    check(await native({...replace,qualificationVersion:backup.version+1}),409);
    assert.equal(check(await req('GET',url(replacementClass)),200).staffingId,original.staffingId);
    await patch(backupConflict,{status:'cancelled'});
    const replacements=await Promise.all([native(),native()]);
    assert.deepEqual(replacements.map(r=>r.statusCode).sort(),[200,201]);
    const successor=replacements[0].json();
    assert.equal(successor.staffingId,replacements[1].json().staffingId);
    assert.notEqual(successor.staffingId,original.staffingId);
    assert.equal(successor.qualificationId,backup.id);
    assert.equal(successor.classId,replacementClass.id);
    const successorView=check(await req('GET',dayQuery,otherWorker),200).assignments.find((x:any)=>x.staffingId===successor.staffingId);
    assert.ok(successorView);assert.equal(successorView.response,null);
    check(await req('POST',mine,otherWorker,{...exact(replacementClass),staffingId:successor.staffingId,decision:'acknowledged',confirmed:true}),200);
    assert.equal(check(await req('GET',url(replacementClass)),200).response.decision,'acknowledged');
    check(await native({...replace,reason:'schedule_change'}),409);
    check(await req('POST',endpoint,manager,{...exact(replacementClass),action:'release',staffingId:original.staffingId}),409);
    const [unchangedHandoff]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,replacementClass.id));
    assert.deepEqual(unchangedHandoff.data,replacementClass.data);
    assert.equal(unchangedHandoff.version,replacementClass.version);
    check(await assignBackup(),409);
    check(await book('15:45'),201);
    const records=check(await req('GET',ops),200).records;
    assert.equal(records.some((row:any)=>row.kind==='class_enrollment'||String(row.kind).startsWith('private_class_staffing')),false);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,first.id));
    assert.deepEqual(unchanged.data,first.data);
    assert.equal(unchanged.version,first.version);
    const ledger=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:private_class_staffing','industry_v1:private_class_staffing_release'])));
    assert.equal(ledger.length,5);
    const immutable=ledger.find(row=>row.id===original.staffingId)!;
    assert.equal(immutable.status,'confirmed');
    const releaseLink=ledger.find(row=>row.data.replacementStaffingId===successor.staffingId)!;
    assert.equal(releaseLink.data.staffingId,original.staffingId);
    assert.equal(releaseLink.data.replacementReason,'trainer_unavailable');
    assert.equal(ledger.find(row=>row.id===successor.staffingId)?.data.replacesStaffingId,original.staffingId);
    assert.equal(ledger.find(row=>row.id===receipt.staffingId)?.status,'confirmed');
    const laterA=await classSeries('Synthetic workday coverage A','11:00'),laterB=await classSeries('Synthetic workday coverage B','12:00');
    const claimA=check(await confirm(laterA),201),claimB=check(await confirm(laterB),201);
    const selection=[{...exact(laterA),staffingId:claimA.staffingId,decision:'acknowledged'},{...exact(laterB),staffingId:claimB.staffingId,decision:'clarification_needed'}];
    const cohort={date,selection,confirmed:true},respond=mine+'/respond-day';
    check(await req('POST',respond,otherWorker,cohort),409);
    check(await req('POST',respond,workerAccount,{...cohort,selection:[selection[0],{...selection[1],classVersion:laterB.version+1}]}),409);
    assert.equal(check(await req('GET',url(laterA)),200).response,undefined);
    assert.equal(check(await req('GET',url(laterB)),200).response,undefined);
    const batch=check(await req('POST',respond,workerAccount,cohort),200);
    assert.deepEqual(batch.assignments.map((a:any)=>a.response.decision),['acknowledged','clarification_needed']);
    assert.deepEqual(check(await req('POST',respond,workerAccount,cohort),200),batch);
    assert.equal(check(await req('GET',url(laterA)),200).response.decision,'acknowledged');
    assert.equal(check(await req('GET',url(laterB)),200).response.decision,'clarification_needed');
    const laterC=await classSeries('Synthetic unchanged class','13:00'),claimC=check(await confirm(laterC),201);
    check(await req('POST',respond,workerAccount,{...cohort,selection:[selection[0],{...exact(laterC),staffingId:claimC.staffingId,decision:'acknowledged'}]}),409);
    assert.equal(check(await req('GET',url(laterC)),200).response,undefined);

    // One manager can replace a trainer on the exact selected workday classes
    // without partially changing the day if the backup schedule changes.
    const dayReplace=endpoint+'/replace-day',dayPin={date,sourceQualificationId:worker.id,replacementQualificationId:backup.id,replacementQualificationVersion:backup.version,reason:'trainer_unavailable'};
    check(await req('POST',dayReplace+'/preview',otherWorker,dayPin),404);
    const dayPreview=check(await req('POST',dayReplace+'/preview',manager,dayPin),200);
    const daySelected=dayPreview.entries.filter((r:any)=>[laterA.id,laterB.id].includes(r.classId)).map(({classId,classVersion,staffingId}:any)=>({classId,classVersion,staffingId}));
    assert.equal(daySelected.length,2);assert.ok(dayPreview.entries.filter((r:any)=>daySelected.some((s:any)=>s.classId===r.classId)).every((r:any)=>r.verified));
    const dayCmd={...dayPin,commandId:randomUUID(),selection:daySelected,confirmed:true};
    const competingVisit=check(await req('POST',ops,manager,{kind:'service_booking',title:'Synthetic coverage conflict',data:{petId:pet.id,date,startTime:'12:10',duration:20,staff:otherWorker.name,workerQualificationId:backup.id,location:'Synthetic',instruction:'',followUp:''}}),201);
    check(await req('POST',dayReplace,manager,dayCmd),409);
    assert.equal(check(await req('GET',url(laterA)),200).staffingId,claimA.staffingId);assert.equal(check(await req('GET',url(laterB)),200).staffingId,claimB.staffingId);
    await patch(competingVisit,{status:'cancelled'});
    const daySuccess=check(await req('POST',dayReplace,manager,dayCmd),200).receipt;
    assert.equal(daySuccess.entries.length,2);assert.deepEqual(check(await req('POST',dayReplace,manager,dayCmd),200).receipt,daySuccess);
    assert.deepEqual(check(await req('GET',dayReplace+'/receipt?commandId='+dayCmd.commandId),200).receipt,daySuccess);
    for(const cls of [laterA,laterB]){const chosen=daySuccess.entries.find((r:any)=>r.classId===cls.id);const current=check(await req('GET',url(cls)),200);assert.equal(current.staffingId,chosen.replacementStaffingId);assert.equal(current.qualificationId,backup.id);assert.equal(current.response,undefined);const [nativeClass]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,cls.id));assert.deepEqual(nativeClass.data,cls.data);assert.equal(nativeClass.version,cls.version);}
    assert.equal(check(await req('GET',url(laterC)),200).staffingId,claimC.staffingId);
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
