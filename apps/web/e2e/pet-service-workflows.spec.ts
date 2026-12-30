import {test,expect, type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
let bundle:string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import Pet from './src/components/industry/PetServiceOperations';
 import AuthProvider from './src/components/AuthProvider';
 const App=Pet;localStorage.setItem('activeTenantId','tenant-sample');
 const widget=<App tenantId="tenant-sample" canWrite={true}/>;
 createRoot(document.getElementById('root')).render(location.search==='?signed=1'?<AuthProvider>{widget}</AuthProvider>:widget);
 `},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],bundle:true,write:false,outfile:'pet-service-browser-fixture.js',
 format:'iife',platform:'browser',jsx:'automatic',external:['/app-brand/*'],define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 bundle=result.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
});
type Row={id:string;tenantId:string;kind:string;title:string;status:string;version:number;updatedAt:string;data:Record<string,string|number|boolean|null>};
const row=(id:string,kind:string,title:string,status:string,data:Row['data']):Row=>({id,kind,title,status,data,version:1,updatedAt:'2026-12-06T09:30:00Z',tenantId:'tenant-sample'});
function fixtureEligibilityThrough(url:URL,start:string){
  return new Date(Date.parse(start+'T00:00:00Z')+(Number(url.searchParams.get('days'))-1)*86400000).toISOString().slice(0,10);
}

async function openFixture(page:Page,app:'food'|'pet',rows:Row[],session?:{userId:string;manager?:boolean;secure?:boolean;restartSeal?:string;restartSeals?:Record<string,string|null>; timeSnapshotFault?:'after_commit'|'before_first_commit'|'wrong_intent'; reminderReviewWrongVersion?:boolean; makeupCancelWrongReceipt?:boolean; reconciliationWrongPackageOnce?:boolean; graduationWrongWitness?:boolean; timeOffWrongWorker?:boolean; dispatchOpeningWrongNote?:boolean; invoiceWrongReceipt?:'draft'|'approved'}){
 let wrongReconciliation=session?.reconciliationWrongPackageOnce;
 await page.route('**/*',async r=>{
   const u=new URL(r.request().url());if(u.hostname!=='daily.invalid')return r.abort();
   if(u.pathname==='/'+app)return r.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><div id="root"></div></body></html>'});
   if(u.pathname==='/api/auth/me'&&session)return r.fulfill({json:{user:{id:session.userId,email:'worker@example.invalid',
     name:'Morgan',role:'member',status:'active',createdAt:'2026-12-01T00:00:00.000Z',currentTenantId:'tenant-sample'}}});
   if(!u.pathname.includes('/industry-operations'))return r.abort();
   expect(r.request().headers()['x-tenant-id']).toBe('tenant-sample');
   if(u.pathname.endsWith('/eligibility-desk')){
     const start=u.searchParams.get('start')??'', reviewed=rows.find(row=>row.kind==='eligibility_desk_receipt');
     expect(u.searchParams.get('days')).toBe('7');
     return r.fulfill({json:{start,through:fixtureEligibilityThrough(u,start),complete:true,items:[{visitId:'sample-booking',visitVersion:2,pet:'Synthetic Moss',
       date:start,localTime:'10:00',code:'expiring_after_visit',validThrough:start,proof:'a'.repeat(64),
       reviewed:reviewed?{disposition:reviewed.data.disposition,recordedAt:'2027-04-09T12:00:00Z'}:null}]}});
   }
   if(u.pathname.endsWith('/class-readiness')){
     expect(r.request().method()).toBe('GET');
     const slot=rows.find(item=>item.kind==='group_class'&&item.id===u.searchParams.get('classId'));
     if(!slot)return r.fulfill({status:404,json:{error:'Not found'}});
     expect(u.searchParams.get('expectedVersion')).toBe(String(slot.version));
     if(slot.id==='unknown-class')return r.fulfill({json:{state:'unverified',classId:slot.id,version:slot.version,reason:'occurrence_time'}});
     return r.fulfill({json:{state:'checked',classId:slot.id,version:slot.version,time:{date:slot.data.date,localTime:slot.data.startTime,timeZone:null},
       entries:[{reservationId:'first-seat',reservationVersion:2,pet:'Moss',verdict:'blocked',reasons:['eligibility_not_clear','prior_attendance_missing']},
         {reservationId:'other-seat',reservationVersion:1,pet:'Pine',verdict:'checks_passed',reasons:[]}]}});
   }
   if(u.pathname.endsWith('/package-reconciliation')){
     expect(r.request().method()).toBe('GET');
     const pack=rows.find(item=>item.kind==='visit_package'&&item.id===u.searchParams.get('packageId'));
     if(!pack)return r.fulfill({status:404,json:{error:'Not found'}});
     expect(u.searchParams.get('expectedVersion')).toBe(String(pack.version));
     const from=u.searchParams.get('from'),through=u.searchParams.get('through'),checkedOn='2027-09-10';
     if(String(through)>checkedOn)return r.fulfill({json:{state:'prospective',packageId:pack.id,version:pack.version,from,through,checkedOn}});
     const complete=pack.id==='audit-pack';
     const packageId=wrongReconciliation?'other-pack':pack.id;
     wrongReconciliation=false;
     return r.fulfill({json:{state:'checked',packageId,complete,version:pack.version,from,through,checkedOn,
       period:{issued:0,reserved:3,consumed:1,released:1,restored:1,reversed:1},current:{reserved:1,consumed:1,released:1},
       excludes:{issue:0,visit:complete?0:1,adjustment:0},invalidTotals:false,issuedCredits:5,
       openingCredits:complete?5:null,closingCredits:complete?3:null,currentUnallocated:complete?3:null}});
   }
   if(u.pathname.endsWith('/visit-time-export-scope')){
     expect(r.request().method()).toBe('GET');
     const snapshot=rows.find(row=>row.kind==='visit_time_export_review'&&row.id===u.searchParams.get('id'));
     if(!session?.manager||!snapshot||String(snapshot.version)!==u.searchParams.get('expectedVersion')||
       ['workerId','from','through'].some(key=>snapshot.data[key]!==u.searchParams.get(key))||snapshot.data.state!=='recorded')
       return r.fulfill({status:404,json:{error:'Not verified'}});
     const {from,through,state,snapshotJson,unplaced}=snapshot.data;
     return r.fulfill({json:{id:snapshot.id,version:snapshot.version,from,through,state,snapshotJson,unplaced}});
   }
   if(u.pathname.endsWith('/practice-export-scope')){
     expect(r.request().method()).toBe('GET');
     const kind=u.searchParams.get('kind'),record=rows.find(row=>row.id===u.searchParams.get('id')&&row.kind===kind);
     if(!session?.manager||!record||String(record.version)!==u.searchParams.get('expectedVersion')||
       record.status!==(kind==='homework_handoff'?'acknowledged':'recorded'))
       return r.fulfill({status:404,json:{error:'Scope not verified'}});
     return r.fulfill({json:{id:record.id,kind:record.kind,version:record.version}});
   }
   if(u.pathname.endsWith('/care-recovery-scope')){
     const visit=rows.find(row=>row.kind==='service_booking'&&row.id===u.searchParams.get('visitId'));
     const seal=visit&&session?.restartSeals ? session.restartSeals[visit.id] : session?.restartSeal;
     if(!seal||!visit||visit.data.actualArrivalWorkerId!==session?.userId||visit.version!==Number(u.searchParams.get('expectedVersion')))
       return r.fulfill({status:404,json:{error:'No current scope'}});
     return r.fulfill({json:{scopeSeal:seal},headers:{'Cache-Control':'private, no-store'}});
   }
   if(r.request().method()==='GET')return r.fulfill({json:{records:rows,nextCursor:null,capabilities:{manager:session?.manager??true}}});
   const body=r.request().postDataJSON();
   if(u.pathname.endsWith('/worker-lookup')){
     expect(r.request().method()).toBe('POST');
     expect(u.search).toBe('');
     expect(body).toEqual({email:'morgan@example.invalid'});
     return r.fulfill({json:{id:'morgan-id',name:'Morgan'}});
   }
   if(r.request().method()==='POST'){
     if(body.kind==='visit_time_export_review'&&session?.timeSnapshotFault==='before_first_commit'){
       session.timeSnapshotFault=undefined;return r.abort();
     }
     const status:Record<string,string>={household:'active',pet_profile:'active',crew_brief:'published',crew_ack:'acknowledged',visit_package:'issued',package_renewal:'draft',package_freeze:'draft',package_adjustment:'recorded',service_booking:'booked',worker_qualification:'qualified',worker_time_off:'draft',visit_time_export_review:'recorded',visit_dispatch:'open',visit_invoice:'draft',visit_invoice_evidence:'recorded',reminder_template:'approved',reminder_preference:'recorded',reminder_review:'recorded',waiver_edition:'published',household_intake:'pending',homework_edition:'approved',homework_handoff:'draft',homework_correction:'recorded',pet_room:'available',training_goal:'working',group_class:'open',private_visit_series:'draft',class_series:'draft',class_enrollment:'reserved',class_makeup:'draft',class_makeup_cancel:'recorded',class_drop_in:'recorded',staff_request_intake:'pending',request_slot_review:'recorded',eligibility_desk_receipt:'recorded',class_graduation:'draft',class_waitlist:'queued',eligibility_review:'recorded',event_actuals:'recorded'};
     const saved=row('new-'+rows.length,body.kind,body.title,status[body.kind],{...body.data,...(body.kind==='crew_ack'?{acknowledgedByMe:true}:{})});rows.push(saved);
     if(body.kind==='visit_dispatch'&&typeof body.data.expectedVisitVersion==='number'){
       const visit=rows.find(row=>row.kind==='service_booking'&&row.id===body.data.visitId);
       expect(visit).toMatchObject({status:'booked',version:body.data.expectedVisitVersion});
       saved.data.originalBookingVersion=body.data.expectedVisitVersion;
       delete saved.data.expectedVisitVersion;
     }
     if(body.kind==='class_makeup_cancel'){
       const original=rows.find(item=>item.id===body.data.enrollmentId)!;
       expect(original.version).toBe(body.data.enrollmentVersion);
       original.status='cancelled';original.version+=1;
       const review=rows.find(item=>item.id===body.data.makeupId)!;
       Object.assign(saved.data,{targetClassId:review.data.targetClassId,originalEnrollmentId:review.data.sourceEnrollmentId,
         releasedSeatVersion:original.version,recordedAt:'2027-09-01T10:00:00Z',recordedBy:session?.userId??'manager'});
       if(session?.makeupCancelWrongReceipt)return r.fulfill({status:201,json:{...saved,data:{...saved.data,releasedSeatVersion:original.version+1}}});
     }
     if(body.kind==='request_slot_review'){
       const request=rows.find(row=>row.id===body.data.requestId)!;
       expect(body.data.requestVersion).toBe(request.version);
       expect(body.data.reviewIntentId).toMatch(/^[a-f0-9-]{36}$/);
       const hasPackage=rows.find(row=>row.id===request.data.visitId)?.data.packageId==='slot-coverage-package';
       const packageEvidence=hasPackage?{packageCoverage:{state:'existing_reservation',validThrough:'2027-06-12',unreservedCredits:0}}:{};
       Object.assign(saved.data,{visitVersion:request.data.visitVersion,checkedAt:'2027-06-10T12:00:00.000Z',
         results:JSON.stringify([{time:body.data.firstTime,verdict:'blocked',blocked:['room_blocked'],unknown:[],...packageEvidence},
         {time:body.data.secondTime,verdict:'recorded_checks_passed',blocked:[],unknown:[],...packageEvidence}])});
     }
     if(body.kind==='visit_time_export_review'){
       expect(body.data.reviewIntentId).toMatch(/^[a-f0-9-]{36}$/);
       Object.assign(saved.data,{state:'recorded',unplaced:0,reviewedAt:'2027-06-10T12:00:00.000Z',
         snapshotJson:JSON.stringify([[body.data.from,1,1801250,1]])});
     }
     if(body.kind==='staff_request_intake'){
       const visit=rows.find(row=>row.id===body.data.visitId)!;
       Object.assign(saved.data,{originalDate:visit.data.date,originalTime:visit.data.startTime});
     }
     if(body.kind==='group_class'&&body.data.timeZone==='UTC')saved.data.startsAtUtc=body.data.date+'T'+body.data.startTime+':00.000Z';
     if(body.kind==='class_drop_in'){
       rows.push(row('new-seat-'+rows.length,'class_enrollment','Same-day drop-in','attended',{classId:body.data.classId,petId:body.data.petId}));
     }
     if(body.kind==='homework_correction'){
       const source=rows.find(row=>row.id===body.data.handoffId)!;
       const edition=rows.find(row=>row.id===body.data.editionId)!;
       Object.assign(saved.data,{petLabel:source.data.petLabel,visitDate:source.data.visitDate,originalEdition:source.data.homeworkRevision,
         correctedEdition:edition.data.revision,homeworkLabel:edition.data.label,practiceInstructions:edition.data.instructions,
         publicVideo:edition.data.video,recordedAt:'2027-12-01T12:00:00Z',recordedBy:'PRIVATE actor'});
     }
     if(body.kind==='homework_handoff'){
       const visit=rows.find(item=>item.id===body.data.visitId)!;
       const pet=rows.find(item=>item.id===visit.data.petId)!;
       Object.assign(saved.data,{reviewRevision:rows.filter(item=>item.kind==='homework_handoff'&&item.data.visitId===visit.id).length,
         visitVersion:visit.version,visitDate:visit.data.date,petLabel:pet.title,homeworkEditionId:visit.data.homeworkEditionId,
         homeworkRevision:visit.data.homeworkRevisionSnapshot,homeworkLabel:visit.data.homeworkLabelSnapshot,
         practiceInstructions:visit.data.homeworkInstructionsSnapshot,publicVideo:visit.data.homeworkVideoSnapshot});
     }
     if(body.kind==='package_renewal'){
       const pack=rows.find(item=>item.id===body.data.packageId)!;
       Object.assign(saved.data,{petId:pack.data.petId,serviceType:pack.data.serviceType,noShowPolicy:pack.data.noShowPolicy,
         previousValidThrough:pack.data.validThrough});
     }
     if(body.kind==='reminder_preference')
       saved.data.preferenceRevision=rows.filter(item=>item.kind==='reminder_preference'&&item.data.householdId===body.data.householdId&&item.data.channel===body.data.channel).length;
     if(body.kind==='reminder_review'){
       const visit=rows.find(item=>item.id===body.data.visitId)!;
       const pet=rows.find(item=>item.id===visit.data.petId)!;
       const template=rows.find(item=>item.id===body.data.templateId)!;
       const known=rows.filter(item=>item.kind==='reminder_preference'&&item.data.householdId===pet.data.householdId&&
         item.data.channel===template.data.channel).at(-1);
       const decision=visit.status!=='booked'?'excluded_not_booked':known?.data.preference==='allowed'?'reviewed_no_send':known?.data.preference==='declined'?'excluded_opt_out':'excluded_no_preference';
       Object.assign(saved.data,{channel:template.data.channel,templateRevision:template.data.revision,visitVersion:visit.version,
         visitDate:visit.data.date,visitTime:visit.data.startTime,preferenceId:known?.id??null,decision,preview:decision==='reviewed_no_send'?
           String(template.data.body).replace('{{pet}}',pet.title).replace('{{date}}',String(visit.data.date)).replace('{{time}}',String(visit.data.startTime)):''});
     }
     if(body.kind==='reminder_review'&&session?.reminderReviewWrongVersion)
       return r.fulfill({status:201,json:{...saved,data:{...saved.data,visitVersion:Number(saved.data.visitVersion)+1,preview:'Unverified reminder response'}}});
     if(body.kind==='visit_invoice_evidence'){
       const invoice=rows.find(item=>item.id===body.data.invoiceId)!;
       expect(body.data.invoiceVersion).toBe(invoice.version);
       const referenceDigest=createHash('sha256').update(JSON.stringify([
         'pet-invoice-ref-v1',invoice.tenantId,String(body.data.externalReference).toLowerCase(),
       ])).digest('hex');
       delete saved.data.externalReference;
       Object.assign(saved.data,{sequence:rows.filter(item=>item.kind==='visit_invoice_evidence'&&item.data.invoiceId===invoice.id).length,
         invoiceRevision:invoice.data.invoiceRevision,invoiceTotalCents:invoice.data.totalCents,referenceDigest,
         recordedAt:'2026-12-06T09:30:00.000Z'});
     }
     if(body.kind==='visit_invoice'){
       const visit=rows.find(item=>item.id===body.data.visitId)!;
       const pet=rows.find(item=>item.id===visit.data.petId)!;
       const subtotal=body.data.unitCents*body.data.quantity;
       Object.assign(saved.data,{invoiceRevision:rows.filter(item=>item.kind==='visit_invoice'&&item.data.visitId===visit.id).length,
         subtotalCents:subtotal,totalCents:subtotal-body.data.discountCents,petName:pet.title,visitDate:visit.data.date});
     }
     if(body.kind==='worker_time_off'){
       const worker=rows.find(item=>item.id===body.data.qualificationId)!;
       const minutes=(raw:unknown)=>{const [h,m]=String(raw).split(':').map(Number);return h*60+m;};
       const matched=rows.filter(item=>item.kind==='service_booking'&&item.data.workerQualificationId===worker.id&&
         String(item.data.date)>=body.data.from&&String(item.data.date)<=body.data.through&&['booked','arrived'].includes(item.status)&&
         (!body.data.fromTime||(minutes(item.data.startTime)<minutes(body.data.throughTime)&&
           minutes(item.data.startTime)+Number(item.data.duration)>minutes(body.data.fromTime))));

       Object.assign(saved.data,{workerId:worker.data.workerId,workerLabel:worker.title,reviewCount:matched.length,
         reviewVisits:JSON.stringify(matched.map(item=>({date:item.data.date,time:item.data.startTime,title:item.title})))});
       if(session?.timeOffWrongWorker)return r.fulfill({status:201,json:{...saved,
         data:{...saved.data,workerId:'different-worker',workerLabel:'Unverified worker'}}});
     }
     if(body.kind==='visit_dispatch'){
       const visit=rows.find(r=>r.id===body.data.visitId)!;
       const original=rows.find(r=>r.id===visit.data.workerQualificationId)!;
       Object.assign(saved.data,{originalQualificationId:original.id,originalWorkerId:original.data.workerId,
         originalStaff:visit.data.staff,originalBookingVersion:visit.version,visitDate:visit.data.date,visitTime:visit.data.startTime});
     }
     if(body.kind==='class_graduation'){
       const pet=rows.find(item=>item.id===body.data.petId)!;
       const series=rows.find(item=>item.id===body.data.seriesId)!;
       const goal=rows.find(item=>item.id===body.data.goalId)!;
       const group=rows.filter(item=>item.kind==='group_class'&&item.data.seriesId===series.id);
       const attendance=group.map(item=>({date:item.data.date,state:item.status==='completed'&&rows.some(seat=>
         seat.kind==='class_enrollment'&&seat.data.classId===item.id&&seat.data.petId===pet.id&&seat.status==='attended')?'attended':'no_attendance'}));
       const proof=rows.find(item=>item.kind==='service_booking'&&item.data.trainingGoalId===goal.id&&item.status==='completed');
       const attendedCount=attendance.filter(item=>item.state==='attended').length;
       Object.assign(saved.data,{petLabel:pet.title,seriesLabel:series.data.classLabel,attendance:JSON.stringify(attendance),
         attendedCount,requiredCount:series.data.sessions,goalLabel:goal.data.goalLabel,goalStatus:goal.status,goalVisitId:proof?.id??null,
         observedAttempts:proof?.data.observedAttempts??null,observedSuccesses:proof?.data.observedSuccesses??null,
         targetPercent:goal.data.targetPercent,minimumTrials:goal.data.minimumTrials,
         metRequirements:attendedCount===series.data.sessions&&goal.status==='achieved'&&Boolean(proof)});
     }
     if(body.kind==='class_makeup'){
       const missed=rows.find(item=>item.id===body.data.sourceEnrollmentId)!;
       const start=rows.find(item=>item.id===missed.data.classId)!;
       const next=rows.find(item=>item.id===body.data.targetClassId)!;
       Object.assign(saved.data,{petId:missed.data.petId,sourceClassId:start.id,sourceDate:start.data.date,
         targetDate:next.data.date,classLabel:next.data.classLabel});
     }
     if(body.kind==='class_waitlist')saved.data.queuePosition=rows.filter(r=>r.kind==='class_waitlist').length;
     if(body.kind==='private_visit_series'){
       const assigned=rows.find(item=>item.id===body.data.workerQualificationId)!;
       const room=rows.find(item=>item.id===body.data.roomId)!;
       Object.assign(saved.data,{workerLabel:assigned.title,roomLabel:room.data.roomLabel,preview:JSON.stringify([
         {date:'2027-06-06',startsAtUtc:'2027-06-06T12:30:00.000Z'},
         {date:'2027-06-13',startsAtUtc:'2027-06-13T12:30:00.000Z'}
       ])});
     }
     if(body.kind==='class_series'){
       expect(body.data.timeZone).toBe('America/New_York');
       saved.data.preview=JSON.stringify([
         {date:'2027-03-07',startsAtUtc:'2027-03-07T15:00:00.000Z'},
         {date:'2027-03-14',startsAtUtc:'2027-03-14T14:00:00.000Z'},
       ]);
     }
     if(body.kind==='visit_dispatch'&&session?.dispatchOpeningWrongNote)
       return r.fulfill({status:201,json:{...saved,data:{...saved.data,incidentNote:'Unrelated incident note'}}});
     if(body.kind==='visit_time_export_review'&&session?.timeSnapshotFault==='after_commit')return r.abort();
     if(body.kind==='visit_time_export_review'&&session?.timeSnapshotFault==='wrong_intent')return r.fulfill({status:201,json:{
       ...saved,id:'unrelated-time-receipt',data:{...saved.data,reviewIntentId:'unrelated-intent',snapshotJson:JSON.stringify([[body.data.from,1,5940000,0]])},
     }});

     if(body.kind==='visit_invoice'&&session?.invoiceWrongReceipt==='draft')
       return r.fulfill({status:201,json:{...saved,data:{...saved.data,totalCents:Number(saved.data.totalCents)+1}}});
     return r.fulfill({status:201,json:saved});
   }
   if(r.request().method()==='PATCH'){
      const at=rows.findIndex(x=>u.pathname.endsWith('/'+x.id));if(at<0)return r.abort();
      const old=rows[at];expect(body.expectedVersion).toBe(old.version);
      const saved={...old,data:{...old.data,...body.data},status:body.status??old.status,version:old.version+1};rows[at]=saved;
      if(saved.kind==='training_goal'&&body.status==='achieved'){
        const measure=rows.find(row=>row.id===body.data.achievementVisitId&&row.kind==='service_booking');
        expect(measure).toMatchObject({status:'completed',version:body.data.achievementVisitVersion,data:{trainingGoalId:old.id}});
        delete saved.data.achievementVisitId;delete saved.data.achievementVisitVersion;
      }
      if(saved.kind==='service_booking'&&body.data?.applyRequestReviewId){
        const review=rows.find(row=>row.id===body.data.applyRequestReviewId&&row.kind==='request_slot_review')!;
        expect(body.data.applyRequestReviewVersion).toBe(review.version);
        expect(body.data.date).toBe(review.data.checkedDate);
        delete saved.data.applyRequestReviewId;delete saved.data.applyRequestReviewVersion;
        rows.push(row('new-apply-receipt','request_slot_apply_receipt','Internal timing move','recorded',{
          requestId:review.data.requestId,requestVersion:review.data.requestVersion,visitId:old.id,slotReviewId:review.id,
          slotReviewVersion:review.version,previousVisitVersion:old.version,appliedVisitVersion:saved.version,
          originalDate:old.data.date,originalTime:old.data.startTime,newDate:saved.data.date,newTime:saved.data.startTime}));
      }
      if(saved.kind==='service_booking'&&body.status==='completed'&&body.data?.trainingGoalId){
        const goal=rows.find(r=>r.id===body.data.trainingGoalId&&r.kind==='training_goal');
        if(goal)Object.assign(saved.data,{goalLabelSnapshot:goal.data.goalLabel,targetPercentSnapshot:goal.data.targetPercent,
          minimumTrialsSnapshot:goal.data.minimumTrials});
      }

      if(saved.kind==='service_booking'&&body.status==='completed'&&body.data?.careWater)
        Object.assign(saved.data,{careRecordedAt:'2027-06-09T13:45:00.000Z',careRecordedBy:'not-for-owner-export'});
      if(saved.kind==='service_booking'&&body.status==='completed'&&body.data?.homeworkEditionId){
        const edition=rows.find(r=>r.id===body.data.homeworkEditionId&&r.kind==='homework_edition');
        if(edition)Object.assign(saved.data,{homeworkLabelSnapshot:edition.data.label,homeworkRevisionSnapshot:edition.data.revision,
          homeworkInstructionsSnapshot:edition.data.instructions,homeworkVideoSnapshot:edition.data.video});
      }
      if(saved.kind==='homework_handoff'&&body.status==='acknowledged')
        Object.assign(saved.data,{acknowledgedBy:'manager',acknowledgedAt:'2027-12-02T12:00:00.000Z'});
      if(saved.kind==='homework_handoff'&&body.status==='withdrawn')
        Object.assign(saved.data,{withdrawnBy:'manager',withdrawnAt:'2027-12-02T12:15:00.000Z'});
      if(saved.kind==='package_renewal'&&body.status==='approved'){
        const issued=row('new-'+rows.length,'visit_package',String(old.data.successorLabel),'issued',{petId:old.data.petId,
          serviceType:old.data.serviceType,noShowPolicy:old.data.noShowPolicy,credits:old.data.credits,
          validFrom:old.data.validFrom,validThrough:old.data.validThrough});
        rows.push(issued);
        saved.data.successorPackageId=issued.id;
      }
      if(saved.kind==='visit_invoice'&&body.status==='approved')
        Object.assign(saved.data,{approvedAt:'2027-12-02T12:00:00.000Z',approvedBy:'manager'});
      if(old.kind==='visit_dispatch'&&body.status==='reassigned'){
        const backup=rows.find(r=>r.id===body.data.replacementQualificationId)!;
        const booking=rows.find(r=>r.id===old.data.visitId)!;
        Object.assign(booking.data,{staff:backup.title,workerQualificationId:backup.id});
        booking.version+=1;
        Object.assign(saved.data,{replacementWorkerId:backup.data.workerId,replacementStaff:backup.title,
          reassignedBookingVersion:booking.version});
      }
      if(old.kind==='private_visit_series'&&body.status==='published'){
        for(const slot of JSON.parse(String(old.data.preview))){
          rows.push(row('new-'+rows.length,'service_booking',old.title,'booked',{date:slot.date,startTime:old.data.startTime,
            duration:old.data.duration,staff:old.data.workerLabel,location:old.data.roomLabel,petId:old.data.petId,
            packageId:old.data.packageId,roomId:old.data.roomId,workerQualificationId:old.data.workerQualificationId,
            serviceType:old.data.serviceType,visitSeriesId:old.id,seriesOriginalDate:slot.date,instruction:'',followUp:''}));
        }
      }
      if(old.kind==='class_series'&&body.status==='published'){
        if(body.data?.trainerQualificationId){
          const trainer=rows.find(row=>row.id===body.data.trainerQualificationId);
          expect(body.data.trainerQualificationVersion).toBe(trainer?.version);
          Object.assign(saved.data,{initialStaffingCount:old.data.sessions,initialStaffingAt:'2026-12-13T12:00:00.000Z'});
        }
        for(const entry of JSON.parse(String(old.data.preview))){
          rows.push(row('new-'+rows.length,'group_class',old.title,'open',{...entry,
            classLabel:old.data.classLabel,startTime:old.data.startTime,duration:old.data.duration,
            capacity:old.data.capacity,timeZone:old.data.timeZone,seriesId:old.id,
          }));
        }
      }
      if(old.kind==='class_graduation'&&body.status==='approved'){
        Object.assign(saved.data,{approvedAt:'2027-11-22T14:30:00.000Z',approvedBy:'synthetic-manager'});
        if(session?.graduationWrongWitness)
          return r.fulfill({json:{...saved,data:{...saved.data,goalVisitId:'different-unreviewed-visit'}}});
      }
      if(old.kind==='class_makeup'&&body.status==='approved'){
        const seat=row('new-'+rows.length,'class_enrollment','Makeup class reservation','reserved',
          {classId:old.data.targetClassId,petId:old.data.petId});
        rows.push(seat);saved.data.enrollmentId=seat.id;
      }
      if(old.kind==='class_waitlist'&&body.status==='offered')saved.data.offerExpiresAt=new Date(Date.now()+15*60*1000).toISOString();
      if(old.kind==='class_waitlist'&&body.status==='accepted'){
        const enrollment=row('new-'+rows.length,'class_enrollment','Class reservation','reserved',
          {classId:old.data.classId,petId:old.data.petId});
        saved.data.enrollmentId=enrollment.id;
        rows.push(enrollment);
      }

      if(saved.kind==='visit_invoice'&&body.status==='approved'&&session?.invoiceWrongReceipt==='approved')
        return r.fulfill({json:{...saved,id:'different-invoice'}});
      return r.fulfill({json:saved});
   }
   return r.abort();
 });
 await page.goto((session?.secure?'https':'http')+'://daily.invalid/'+app+(session?'?signed=1':''));await page.addScriptTag({content:bundle});
}
test('pet issuer and booking desk reflect one credit across reservation, completed attendance and reload',async({page},info)=>{
 await page.setViewportSize({width:1024,height:768});
 await openFixture(page,'pet',[row('house','household','Willow household','active',{handoff:''}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Use a quiet entrance.'}),row('goal','training_goal','Staff tracking goal','working',{petId:'pet',goalLabel:'Staff tracking goal',targetPercent:80,minimumTrials:5})],{userId:'synthetic-manager',manager:true});
 await page.getByRole('button',{name:'Issue visit package'}).click();await page.getByLabel('Package name').fill('Studio pass');
 await page.getByLabel('Number of visits').fill('2');await page.getByLabel('If the pet does not show').selectOption('release');
 await page.getByRole('button',{name:'Issue credits to Moss'}).click();await expect(page.getByRole('region',{name:'Pet visit packages'}).getByRole('article').getByText('Studio pass',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Book service'}).click();
 const f=page.getByRole('form',{name:'Book service'});
 await f.getByLabel('Service',{exact:true}).fill('Leash skills');await f.getByLabel('Visit date').fill('2026-12-06');
 await f.getByLabel('Use a visit package').selectOption({label:'Studio pass · 2 available'});
 await f.getByLabel('Local start time').fill('14:00');await f.getByLabel('Assigned staff member').fill('Jules');await f.getByLabel('Service location').fill('Blue studio');
 await f.getByRole('button',{name:'Save appointment'}).click();await expect(page.getByText('Studio pass · Credit reserved')).toBeVisible();
 await page.getByRole('button',{name:'Check in'}).click();await page.getByRole('button',{name:'Record completion'}).click();
 await page.getByLabel('Follow-up for staff').fill('Repeat calm entry next session.');
 await page.getByLabel('Record progress on a training goal').selectOption({label:'Staff tracking goal'});
 await page.getByLabel('Observed attempts',{exact:true}).fill('4');
 await page.getByLabel('Successful attempts',{exact:true}).fill('3');
 await page.getByLabel('At-home practice for the pet owner (optional)').fill('Practice a calm sit twice before opening the door.');
 await page.getByLabel('Add an owner-facing visit report').check();
 await page.getByLabel('Visit outcome').selectOption('adapted');
 await page.getByLabel('Summary to share with owner').fill('We practiced shorter leash sessions today.');
 await expect(page.getByLabel('Include this goal name and measurement on the owner report')).not.toBeChecked();
 await page.getByRole('button',{name:'Complete visit'}).click();
 await expect(page.getByText('Studio pass · Credit used')).toBeVisible();
 await page.getByRole('button',{name:'Refresh'}).click();await page.getByText('Booking ledger (1)').click();
 await expect(page.getByText(/Leash skills: Used \(completed\)/)).toBeVisible();
 await page.setViewportSize({width:390,height:844});
 await page.getByText('At-home practice handouts',{exact:true}).click();
 const practice = page.getByRole('article',{name:'Practice note from 2026-12-06'});
 await expect(practice.getByText('Practice a calm sit twice before opening the door.')).toBeVisible();
 const [download] = await Promise.all([page.waitForEvent('download'),practice.getByRole('button',{name:'Download practice note'}).click()]);
 expect(download.suggestedFilename()).toBe('pet-practice-2026-12-06.txt');
 const stream = await download.createReadStream();
 const pieces:Buffer[] = [];
 for await (const piece of stream) pieces.push(Buffer.from(piece));
 expect(Buffer.concat(pieces).toString('utf8')).toBe('At-home practice for Moss\nVisit date: 2026-12-06\n\nPractice a calm sit twice before opening the door.\n');
 await page.getByText('Owner visit reports',{exact:true}).click();
 const report = page.getByRole('article',{name:'Visit report from 2026-12-06'});
 await expect(report.getByText('We practiced shorter leash sessions today.')).toBeVisible();
 const [ownerReport] = await Promise.all([page.waitForEvent('download'),report.getByRole('button',{name:'Download owner report'}).click()]);
 expect(ownerReport.suggestedFilename()).toBe('pet-visit-2026-12-06.txt');
 const shared:Buffer[] = [];
 for await (const part of await ownerReport.createReadStream()) shared.push(Buffer.from(part));
 expect(Buffer.concat(shared).toString('utf8')).toBe('Visit report for Moss\nVisit date: 2026-12-06\nOutcome: Completed with adjustments\n\nWe practiced shorter leash sessions today.\n');
 await page.getByRole('region',{name:'Pet visit packages'}).screenshot({path:info.outputPath('pet-visit-wallet.png')});
});
test('Pet phone finds released credits in one package without changing balances',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const linked={petId:'pet',packageId:'target-package',date:'2027-02-06',startTime:'09:30',duration:30};
 const writes:string[]=[];
 page.on('request',req=>{if(req.url().includes('/industry-operations')&&req.method()!=='GET')writes.push(req.method());});
 await openFixture(page,'pet',[
   row('house','household','Willow household','active',{handoff:''}),
   row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''}),
   row('target-package','visit_package','Studio training pass','issued',{petId:'pet',credits:5,noShowPolicy:'release'}),
   row('other-package','visit_package','Old training pass','issued',{petId:'pet',credits:4,noShowPolicy:'release'}),
   row('cancelled','service_booking','Café leash practice','cancelled',linked),
   row('completed','service_booking','Café leash practice','completed',{...linked,startTime:'10:30'}),
   row('reserved','service_booking','Settling practice','booked',{...linked,date:'2027-02-07'}),
   row('other','service_booking','Café other-package visit','cancelled',{...linked,packageId:'other-package'}),
 ]);
 const wallet=page.getByRole('region',{name:'Pet visit packages'});
 await wallet.getByText('Booking ledger (3)',{exact:true}).click();
 const ledger=wallet.getByRole('region',{name:'Studio training pass booking ledger',exact:true});
 const available=wallet.getByRole('article',{name:'Studio training pass visit package',exact:true})
   .getByText('Available',{exact:true}).locator('..');
 await expect(available.locator('strong')).toHaveText('3');
 const search=ledger.getByRole('searchbox',{name:'Find a package visit'});
 const status=ledger.getByRole('combobox',{name:'Credit status'});
 await status.selectOption('released');
 await search.fill('cafe 2027-02-06');
 await expect(ledger.getByRole('listitem')).toHaveCount(1);
 await expect(ledger.getByText(/09:30 · Café leash practice: Released/)).toBeVisible();
 await expect(ledger).not.toContainText('other-package');
 await expect(ledger.getByRole('status')).toContainText('1 of 3 loaded visits shown. Package balances are unchanged.');
 await search.fill('settling');
 await expect(ledger.getByText('No loaded visits match these filters.')).toBeVisible();
 await ledger.getByRole('button',{name:'Clear booking ledger filters'}).click();
 await expect(search).toBeFocused();
 await expect(status).toHaveValue('');
 await expect(ledger.getByRole('listitem')).toHaveCount(3);
 await expect(available.locator('strong')).toHaveText('3');
 expect(writes).toEqual([]);
});

test('pet manager records and reloads a dated eligibility review', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await openFixture(page,'pet',[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''})]);
  await page.getByText('Private eligibility reviews',{exact:true}).click();
  await page.getByRole('button',{name:'Add eligibility review'}).click();
  const form=page.getByRole('form',{name:'Record eligibility review'});
  await form.getByLabel('Effective date').fill('2027-01-01');
  await form.getByLabel('Clear through (inclusive)').fill('2027-04-01');
  await form.getByLabel('Private review note').fill('Intake approval 42');
  await form.getByRole('button',{name:'Save eligibility review'}).click();
  await expect(page.getByText('Cleared from 2027-01-01 through 2027-04-01')).toBeVisible();
  await page.getByRole('button',{name:'Refresh'}).click();
  const marker=page.getByText('Private eligibility reviews',{exact:true});
  await expect(marker).toBeVisible();
  if (!await marker.evaluate(element=>element.parentElement?.hasAttribute('open'))) await marker.click();
  await expect(page.getByText('Intake approval 42',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('pet manager qualifies a workspace account and uses it on a visit',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''})];
  await openFixture(page,'pet',records);
  await page.getByText('Qualified worker roster',{exact:true}).click();
  const roster=page.getByRole('form',{name:'Qualify worker'});
  await roster.getByLabel('Worker work email').fill('morgan@example.invalid');
  await roster.getByLabel('Qualifies from').fill('2027-01-01');
  await roster.getByLabel('Qualifies through').fill('2027-02-01');
  await roster.getByRole('button',{name:'Qualify worker'}).click();
  await expect(page.getByText('Morgan · Qualified',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Book service'}).click();
  const f=page.getByRole('form',{name:'Book service'});
  await f.getByLabel('Service',{exact:true}).fill('Private training');
  await f.getByLabel('Visit date').fill('2027-01-22');
  await f.getByLabel('Local start time').fill('14:00');
  await f.getByLabel('Qualified account').selectOption({label:'Morgan · through 2027-02-01'});
  await f.getByLabel('Service location').fill('Blue studio');
  await f.getByRole('button',{name:'Save appointment'}).click();
  await expect(page.getByText('Morgan · Blue studio',{exact:true})).toBeVisible();
  const saved=records.find(r=>r.kind==='service_booking');
  expect(saved?.data).toMatchObject({staff:'Morgan',workerQualificationId:records.find(r=>r.kind==='worker_qualification')?.id});
});


test('pet manager opens a room and the front desk reserves its capacity by room ID',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''})];
  await openFixture(page,'pet',records);
  await page.getByText('Room capacity & turnaround',{exact:true}).click();
  await page.getByRole('button',{name:'Add room'}).click();
  const setup=page.getByRole('form',{name:'Set up a room'});
  await setup.getByLabel('Room name').fill('Quiet Room');
  await setup.getByLabel('Simultaneous visits').fill('2');
  await setup.getByRole('button',{name:'Save room'}).click();
  await expect(page.getByText('Quiet Room · Available',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Book service'}).click();
  const f=page.getByRole('form',{name:'Book service'});
  await f.getByLabel('Service',{exact:true}).fill('Leash practice');
  await f.getByLabel('Visit date').fill('2027-07-08');
  await f.getByLabel('Local start time').fill('14:00');
  await f.getByLabel('Assigned staff member').fill('Morgan');
  await f.getByLabel('Reserve room').selectOption({label:'Quiet Room'});
  await f.getByRole('button',{name:'Save appointment'}).click();
  await expect(page.getByText('Morgan (name only) · Quiet Room',{exact:true})).toBeVisible();
  expect(records.find(r=>r.kind==='service_booking')?.data).toMatchObject({
    roomId:records.find(r=>r.kind==='pet_room')?.id,location:'Quiet Room',
  });
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('Pet phone guides an empty shop from household to pet to the first visit without an automatic booking',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records:Row[]=[];
  await openFixture(page,'pet',records);
  const start=page.getByRole('button',{name:'Set up first visit',exact:true});
  await expect(start).toBeInViewport();
  await start.focus();
  await page.keyboard.press('Enter');
  const household=page.getByRole('form',{name:'Add household',exact:true});
  await expect(household.getByLabel('Household name')).toBeFocused();
  expect(records).toEqual([]);
  await household.getByLabel('Household name').fill('Exact first household');
  await household.getByRole('button',{name:'Save household',exact:true}).click();
  const pet=page.getByRole('form',{name:'Add pet',exact:true});
  await expect(pet.getByLabel('Pet name')).toBeFocused();
  expect(records.map(row=>row.kind)).toEqual(['household']);
  await pet.getByLabel('Pet name').fill('Synthetic first dog');
  await pet.getByRole('button',{name:'Save pet',exact:true}).click();
  const visit=page.getByRole('form',{name:'Book service',exact:true});
  await expect(visit.getByLabel('Service',{exact:true})).toBeFocused();
  expect(records.map(row=>row.kind)).toEqual(['household','pet_profile']);
  const newPet=records[1];
  expect(newPet.data.householdId).toBe(records[0].id);
  await expect(visit.getByLabel('Pet and household')).toHaveValue(newPet.id);
  await visit.getByLabel('Service',{exact:true}).fill('Introductory care');
  await visit.getByLabel('Visit date').fill('2027-07-08');
  await visit.getByLabel('Local start time').fill('14:00');
  await visit.getByLabel('Assigned staff member').fill('Synthetic worker');
  await visit.getByLabel('Service location').fill('Synthetic studio');
  await visit.getByRole('button',{name:'Save appointment',exact:true}).click();
  await expect(page.getByRole('article',{name:'Introductory care',exact:true})).toContainText('Booked');
  expect(records.filter(row=>row.kind==='service_booking').map(row=>row.data.petId)).toEqual([newPet.id]);
});

test('Pet first-visit setup requires choosing among existing households and never auto-saves',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house-a','household','Synthetic North household','active',{}),
    row('house-b','household','Synthetic South household','active',{})];
  await openFixture(page,'pet',records);
  await page.getByRole('button',{name:'Set up first visit',exact:true}).click();
  const choice=page.getByRole('combobox',{name:'Household for first pet',exact:true});
  await expect(choice).toBeFocused();
  await expect(choice).toHaveValue('');
  await expect(page.getByRole('form',{name:'Add pet',exact:true})).toHaveCount(0);
  await choice.selectOption('house-b');
  const pet=page.getByRole('form',{name:'Add pet',exact:true});
  await expect(pet.getByLabel('Pet name')).toBeFocused();
  await pet.getByLabel('Pet name').fill('Synthetic Southern dog');
  await pet.getByRole('button',{name:'Save pet',exact:true}).click();
  await expect(page.getByRole('form',{name:'Book service',exact:true})).toBeVisible();
  expect(records.map(row=>row.kind)).toEqual(['household','household','pet_profile']);
  expect(records.find(row=>row.kind==='pet_profile')?.data.householdId).toBe('house-b');
});

test('Pet phone opens on daily work before administration and keeps the existing booking flow',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await openFixture(page,'pet',[
    row('house','household','Synthetic household','active',{}),
    row('pet','pet_profile','Synthetic pet','active',{householdId:'house',species:'Dog'}),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  const dispatch=page.getByText('Visit dispatch',{exact:true});
  const book=page.getByRole('button',{name:'Book service',exact:true});
  await expect(agenda).toBeInViewport();
  await expect(book).toBeInViewport();
  expect((await agenda.boundingBox())!.y).toBeLessThan((await dispatch.boundingBox())!.y);
  await book.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('form',{name:'Book service',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Book service',exact:true})).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('pet class desk schedules a group session, reserves a seat and closes recorded attendance',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''})];
  await openFixture(page,'pet',records);
  const desk=page.getByRole('region',{name:'Group class desk'});
  await desk.getByRole('button',{name:'Schedule class'}).click();
  const f=desk.getByRole('form',{name:'Schedule group class'});
  await f.getByLabel('Class name').fill('Beginner puppy skills');
  await f.getByLabel('Class date').fill('2027-08-02');
  await f.getByLabel('Local class time').fill('10:00');
  await f.getByLabel('Seat limit').fill('1');
  await f.getByRole('button',{name:'Open class roster'}).click();
  const roster=desk.getByRole('article',{name:'Beginner puppy skills'});
  await roster.getByLabel('Pet for class').selectOption({label:'Moss'});
  await roster.getByRole('button',{name:'Reserve seat'}).click();
  await expect(roster.getByText('Moss · Reserved',{exact:true})).toBeVisible();
  await expect(roster.getByRole('button',{name:'Complete class'})).toBeDisabled();
  await roster.getByRole('button',{name:'Mark attended'}).click();
  await expect(roster.getByText('Moss · Attended',{exact:true})).toBeVisible();
  await roster.getByRole('button',{name:'Complete class'}).click();
  await expect(roster.getByText('Completed',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('Pet class phone roster finds duplicate-name pets by the loaded household without changing closeout',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('willow','household','Willow household','active',{}),row('birch','household','Birch household','active',{}),
    row('pet-a','pet_profile','Moss','active',{householdId:'willow',species:'Dog',handling:'Private note not searchable'}),
    row('pet-b','pet_profile','Moss','active',{householdId:'birch',species:'Dog'}),
    row('session-a','group_class','Orientation','open',{classLabel:'Orientation',date:'2027-08-02',startTime:'10:00',duration:45,capacity:2}),
    row('session-b','group_class','Follow-up','open',{classLabel:'Follow-up',date:'2027-08-03',startTime:'10:00',duration:45,capacity:2}),
    row('seat-a','class_enrollment','Class reservation','reserved',{classId:'session-a',petId:'pet-a'}),
    row('seat-b','class_enrollment','Class reservation','attended',{classId:'session-a',petId:'pet-b'}),
    row('seat-c','class_enrollment','Class reservation','reserved',{classId:'session-b',petId:'pet-b'}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{
    if(request.url().includes('/industry-operations')&&request.method()!=='GET')writes.push(request.method());
  });
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const first=page.getByRole('article',{name:'Orientation',exact:true});
  await first.getByRole('button',{name:'Show class roster'}).click();
  const search=first.getByRole('searchbox',{name:'Find class reservation'});
  await expect(search).toBeVisible({timeout:5000});
  const roster=first.getByRole('region',{name:'Class reservations'});
  await search.fill('  MOSS  ');
  await expect(roster.getByRole('group',{name:'Moss reservation'})).toHaveCount(2);
  await expect(roster).toContainText('Willow household');
  await expect(roster).toContainText('Birch household');
  await search.fill('birch MOS');
  await expect(roster.getByRole('group',{name:'Moss reservation'})).toHaveCount(1);
  await expect(roster).not.toContainText('Willow household');
  await expect(first.getByRole('button',{name:'Complete class'})).toBeDisabled();
  await expect(first.getByRole('region',{name:'Attendance closeout'})).toContainText('1 unresolved · 1 attended');
  await first.getByRole('checkbox',{name:'Show only unresolved reservations'}).check();
  await expect(roster).toContainText('No loaded reservations match this search and attendance filter.');
  await first.getByRole('button',{name:'Clear reservation search'}).click();
  await expect(search).toBeFocused();
  await expect(roster.getByRole('group',{name:'Moss reservation'})).toHaveCount(1);
  await expect(roster).toContainText('Willow household');
  await search.fill('private note');
  await expect(roster).toContainText('No loaded reservations match this search and attendance filter.');
  const next=page.getByRole('article',{name:'Follow-up',exact:true});
  await next.getByRole('button',{name:'Show class roster'}).click();
  await expect(next.getByRole('searchbox',{name:'Find class reservation'})).toHaveValue('');
  await expect(next.getByRole('group',{name:'Moss reservation'})).toHaveCount(1);
  expect(writes).toEqual([]);
  expect(records.filter(row=>row.kind==='class_enrollment').map(row=>row.status)).toEqual(['reserved','attended','reserved']);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('pet class waitlist releases an old seat, holds one offer, and records a real replacement reservation',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog',handling:''}),
    row('class','group_class','Beginner puppy skills','open',{classLabel:'Beginner puppy skills',date:'2027-08-02',startTime:'10:00',duration:45,capacity:1}),
    row('seat','class_enrollment','Class reservation','reserved',{classId:'class',petId:'moss'})];
  await openFixture(page,'pet',records);
  const roster=page.getByRole('article',{name:'Beginner puppy skills'});
  await roster.getByRole('button',{name:'Show class roster'}).click();
  await roster.getByLabel('Waitlist pet').selectOption({label:'Birch'});
  await roster.getByRole('button',{name:'Add to waitlist'}).click();
  await expect(roster.getByText('Birch · Waiting',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>void dialog.accept());
  await roster.getByRole('button',{name:'Release seat'}).click();
  await roster.getByRole('button',{name:'Offer seat'}).click();
  await expect(roster.getByText('Birch · Offered',{exact:true})).toBeVisible();
  await expect(roster.getByText(/0 seat\(s\) available/)).toBeVisible();
  await roster.getByRole('button',{name:'Record acceptance'}).click();
  await expect(roster.getByText('Birch · Reserved',{exact:true})).toBeVisible();
  await expect(roster.getByText('Birch · Accepted',{exact:true})).toBeVisible();
  expect(records.filter(r=>r.kind==='class_enrollment'&&r.data.petId==='birch')).toHaveLength(1);
});


test('pet manager reviews a weekly series before publishing dated attendance rosters',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''})];
  await openFixture(page,'pet',records);
  const series=page.getByRole('region',{name:'Weekly class series'});
  await series.getByRole('button',{name:'Preview a series'}).click();
  const f=series.getByRole('form',{name:'Preview weekly class series'});
  await f.getByLabel('Series name').fill('Spring skills');
  await f.getByLabel('First class date').fill('2027-03-07');
  await f.getByLabel('Weekly local start').fill('10:00');
  await f.getByLabel('Number of sessions').fill('2');
  await f.getByLabel('Business time zone').fill('America/New_York');
  await f.getByRole('button',{name:'Save schedule preview'}).click();
  const draft=series.getByRole('article',{name:'Spring skills series'});
  await expect(draft.getByText('Draft',{exact:true})).toBeVisible();
  await expect(draft.getByText('2027-03-14 at 10:00',{exact:true})).toBeVisible();
  expect(records.filter(row=>row.kind==='group_class')).toHaveLength(0);
  await draft.getByRole('button',{name:'Publish all sessions'}).click();
  const desk=page.getByRole('region',{name:'Group class desk'});
  await expect(desk.getByRole('article',{name:'Spring skills'})).toHaveCount(2);
  const later=desk.getByRole('article',{name:'Spring skills'}).filter({hasText:'2027-03-14'});
  await expect(later.getByText(/2027-03-14 at 10:00 America\/New_York/)).toBeVisible();
  await later.getByRole('button',{name:'Show class roster'}).click();
  await later.getByLabel('Pet for class').selectOption({label:'Moss'});
  await later.getByRole('button',{name:'Reserve seat'}).click();
  await later.getByRole('button',{name:'Mark attended'}).click();
  await expect(later.getByText('Moss · Attended',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('Pet manager publishes every verified class occurrence with a trainer on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10',later='2027-06-17';
  const records=[
    row('trainer','worker_qualification','Synthetic trainer','qualified',{workerId:'synthetic',effectiveFrom:date,validThrough:later}),
    row('course','class_series','Staffed course','draft',{classLabel:'Staffed course',startsOn:date,startTime:'10:00',duration:30,
      capacity:2,sessions:2,timeZone:'America/New_York',preview:JSON.stringify([{date,startsAtUtc:date+'T14:00:00.000Z'},
        {date:later,startsAtUtc:later+'T14:00:00.000Z'}])}),
  ];
  const writes:unknown[]=[];
  page.on('request',req=>{if(req.method()==='PATCH'&&req.url().endsWith('/industry-operations/course'))writes.push(req.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByRole('region',{name:'Weekly class series'});
  const course=desk.getByRole('article',{name:'Staffed course series'});
  await course.getByRole('button',{name:'Review schedule'}).click();
  const form=course.getByRole('form',{name:'Publish staffed class series'});
  await expect(form.getByRole('button',{name:'Publish with trainer'})).toBeDisabled();
  await form.getByLabel('Trainer for all occurrences').selectOption('trainer');
  await expect(course.getByRole('button',{name:'Publish all sessions'})).toBeDisabled();
  expect(records.filter(row=>row.kind==='group_class')).toHaveLength(0);
  await form.getByRole('button',{name:'Publish with trainer'}).click();
  await expect(course.getByText(/All 2 sessions had a trainer confirmed at publication/)).toBeVisible();
  expect(writes).toEqual([{expectedVersion:1,status:'published',data:{trainerQualificationId:'trainer',trainerQualificationVersion:1}}]);
  expect(records.filter(row=>row.kind==='group_class')).toHaveLength(2);
  expect(records.some(row=>row.kind==='class_enrollment')).toBe(false);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('pet progress can go on an owner report only after an explicit share choice',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling note'}),
    row('visit','service_booking','Private practice','arrived',{petId:'pet',date:'2027-11-02',startTime:'10:00',
      duration:45,staff:'Morgan',location:'North studio',instruction:'Internal instructions',followUp:''})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const goals=page.getByText('Training goals & progress',{exact:true});
  await goals.click();
  await page.getByRole('button',{name:'Add training goal'}).click();
  const form=page.getByRole('form',{name:'Set training goal'});
  await form.getByLabel('Owner-friendly goal name').fill('Calm doorway');
  await form.getByRole('button',{name:'Save goal'}).click();
  await expect(page.getByRole('button',{name:'Mark goal achieved'})).toBeDisabled();
  await page.getByLabel('Agenda date').fill('2027-11-02');
  await page.getByRole('button',{name:'Record completion'}).click();
  const completion=page.getByRole('form',{name:'Complete visit'});
  await completion.getByLabel('Follow-up for staff').fill('Internal-only progress detail');
  await completion.getByLabel('Record progress on a training goal').selectOption({label:'Calm doorway'});
  await expect(completion.getByLabel('Observed attempts',{exact:true})).toHaveValue('');
  await completion.getByRole('button',{name:'+ Successful attempt'}).click();
  await completion.getByRole('button',{name:'Clear unsaved attempt tally'}).click();
  await expect(completion.getByLabel('Observed attempts',{exact:true})).toHaveValue('');
  for(let i=0;i<4;i++)await completion.getByRole('button',{name:'+ Successful attempt'}).click();
  await completion.getByRole('button',{name:'+ Unsuccessful attempt'}).click();
  await expect(completion.getByLabel('Observed attempts',{exact:true})).toHaveValue('5');
  await expect(completion.getByLabel('Successful attempts',{exact:true})).toHaveValue('4');
  expect(records.find(item=>item.id==='visit')?.status).toBe('arrived');
  await completion.getByLabel('Add an owner-facing visit report').check();
  await completion.getByLabel('Visit outcome').selectOption('as_planned');
  await expect(completion.getByLabel('Include this goal name and measurement on the owner report')).not.toBeChecked();
  await completion.getByLabel('Include this goal name and measurement on the owner report').check();
  await completion.getByLabel('Summary to share with owner').fill('We practiced calm waits at the door.');
  await completion.getByRole('button',{name:'Complete visit'}).click();
  await expect(page.getByText('2027-11-02 · 4/5 successful · Included in owner report',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Mark goal achieved'})).toBeDisabled();
  await page.getByLabel('Reviewed completed measurement').selectOption({label:'2027-11-02 10:00 · 4/5'});
  await page.getByRole('button',{name:'Mark goal achieved'}).click();
  await expect(page.getByRole('article',{name:'Calm doorway'}).getByText('Achieved',{exact:true})).toBeVisible();
  await page.getByText('Owner visit reports',{exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download owner report'}).click()]);
  const result:Buffer[]=[];
  for await(const part of await download.createReadStream())result.push(Buffer.from(part));
  expect(Buffer.concat(result).toString('utf8')).toBe(
    'Visit report for Moss\nVisit date: 2027-11-02\nOutcome: Completed as planned\n\nWe practiced calm waits at the door.\n\nTraining progress: Calm doorway · 4 of 5 successful attempts\n');
});


test('Pet dispatch recovers the exact saved decision after a lost response on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const terms={effectiveFrom:'2027-07-01',validThrough:'2027-07-31'};
  const data={visitDate:'2027-07-09',visitTime:'10:00',incident:'late',originalWorkerId:'morgan',originalStaff:'Morgan',originalQualificationId:'primary',originalBookingVersion:1};
  const original=row('target-incident','visit_dispatch','Visit dispatch incident','open',{...data,visitId:'affected'});
  const records=[row('backup','worker_qualification','Casey','qualified',{...terms,workerId:'casey'}),
    row('affected','service_booking','Synthetic scheduled visit','booked',{date:data.visitDate,startTime:data.visitTime,staff:'Morgan',workerQualificationId:'primary'}),original,row('another-incident','visit_dispatch','Visit dispatch incident','reassigned',
      {...data,visitId:'another',replacementStaff:'Decoy worker'})];
  await openFixture(page,'pet',records);
  let writes=0;
  await page.route('**/target-incident**',async route=>{
    if(route.request().method()!=='PATCH')return route.fallback();
    writes++;
    expect(route.request().postDataJSON()).toMatchObject({expectedVersion:1,status:'reassigned',
      data:{replacementQualificationId:'backup',resolutionNote:'Synthetic coverage confirmed'}});
    original.version=2;
    original.status='reassigned';
    original.data.replacementStaff='Decoy backup';
    original.data.replacementQualificationId='different-backup';
    original.data.resolutionNote='A different saved decision';
    await route.abort('connectionreset');
  });
  await page.getByText('Visit dispatch',{exact:true}).click();
  const decision=page.getByRole('form',{name:'Resolve dispatch incident'});
  await decision.getByLabel('Backup worker').selectOption('backup');
  await decision.getByLabel('Decision reason').fill('Synthetic coverage confirmed');
  const submit=decision.getByRole('button',{name:'Record dispatch decision'});
  await submit.click();
  const recovery=page.getByRole('region',{name:'Dispatch decision recovery'});
  await expect(recovery.getByRole('status')).toContainText('was not confirmed');
  await expect(submit).toBeDisabled();
  await recovery.getByRole('button',{name:'Check exact incident'}).click();
  await expect(recovery.getByRole('status')).toContainText('The latest decision does not match your original submission.',{timeout:2500});
  await expect(recovery.getByText(/Decoy backup|A different saved decision/)).toHaveCount(0);
  Object.assign(original.data,{replacementStaff:'Casey',replacementQualificationId:'backup',resolutionNote:'Synthetic coverage confirmed'});
  await recovery.getByRole('button',{name:'Check exact incident'}).click();
  await expect(recovery.getByRole('status')).toContainText('reassignment to Casey');
  await expect(recovery.getByRole('status')).not.toContainText('Decoy worker');
  await expect(recovery.getByRole('status')).not.toContainText('Synthetic coverage confirmed');
  await recovery.getByRole('button',{name:'Return to dispatch'}).click();
  await expect(recovery).toHaveCount(0);
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('pet manager records a coverage incident and assigns a qualified backup on the original visit',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const terms={effectiveFrom:'2027-07-01',validThrough:'2027-07-31'};
  const records=[row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:''}),
    row('primary','worker_qualification','Morgan','qualified',{...terms,workerId:'morgan'}),
    row('backup','worker_qualification','Casey','qualified',{...terms,workerId:'casey'}),
    row('affected','service_booking','Private training','booked',{petId:'pet',date:'2027-07-09',startTime:'10:00',duration:45,
      staff:'Morgan',workerQualificationId:'primary',location:'Blue studio',instruction:'',followUp:''})];
  await openFixture(page,'pet',records);
  const panel=page.getByText('Visit dispatch',{exact:true});
  await panel.click();
  await page.getByRole('button',{name:'Report coverage issue'}).click();
  const opening=page.getByRole('form',{name:'Report visit dispatch incident'});
  await opening.getByLabel('Affected visit').selectOption({label:'2027-07-09 10:00 · Private training · Morgan'});
  await opening.getByLabel('Coverage issue').selectOption('missed');
  await opening.getByLabel('Private incident note').fill('Morgan was unable to attend.');
  const request=page.waitForRequest(r=>r.method()==='POST'&&r.postDataJSON()?.kind==='visit_dispatch');
  await opening.getByRole('button',{name:'Open dispatch incident'}).click();
  expect((await request).postDataJSON().data).toEqual({visitId:'affected',expectedVisitVersion:1,
    incident:'missed',incidentNote:'Morgan was unable to attend.'});
  const incident=page.getByRole('article',{name:'2027-07-09 dispatch'});
  await expect(incident.getByText('Original worker: Morgan',{exact:true})).toBeVisible();
  const form=incident.getByRole('form',{name:'Resolve dispatch incident'});
  await form.getByLabel('Backup worker').selectOption({label:'Casey'});
  await form.getByLabel('Decision reason').fill('Casey confirmed coverage.');
  await form.getByRole('button',{name:'Record dispatch decision'}).click();
  await expect(page.getByRole('button',{name:'Refresh'})).toBeEnabled();
  await expect(panel).toBeVisible();
  if(!await panel.evaluate(element=>element.parentElement?.hasAttribute('open')))await panel.click();
  await expect(incident.getByText('Reassigned to Casey',{exact:true})).toBeVisible();
  await expect(incident.getByText('Original worker: Morgan',{exact:true})).toBeVisible();
  await page.getByLabel('Agenda date').fill('2027-07-09');
  await expect(page.getByText('Casey · Blue studio',{exact:true})).toBeVisible();
  expect(records.filter(r=>r.kind==='service_booking').map(r=>r.id)).toEqual(['affected']);
});

test('390px Pet dispatch report rejects a changed appointment until it is explicitly selected again',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const terms={effectiveFrom:'2027-07-01',validThrough:'2027-07-31'};
  const visit=row('coverage-visit','service_booking','Changed visit','booked',{
    date:'2027-07-09',startTime:'10:00',staff:'Morgan',workerQualificationId:'primary'});
  const records=[visit,row('primary','worker_qualification','Morgan','qualified',{...terms,workerId:'morgan'})];
  const writes:unknown[]=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.postDataJSON()?.kind==='visit_dispatch')writes.push(r.postDataJSON().data);});
  await openFixture(page,'pet',records);
  await page.getByText('Visit dispatch',{exact:true}).click();
  await page.getByRole('button',{name:'Report coverage issue'}).click();
  const form=page.getByRole('form',{name:'Report visit dispatch incident'});
  const pick=form.getByLabel('Affected visit');
  const send=form.getByRole('button',{name:'Open dispatch incident'});
  await pick.selectOption({label:'2027-07-09 10:00 · Changed visit · Morgan'});
  await form.getByLabel('Private incident note').fill('First appointment record.');
  await expect(send).toBeEnabled();
  visit.version=2;visit.data.startTime='11:00';
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(form.getByRole('status')).toContainText('The selected appointment changed');
  await expect(send).toBeDisabled();
  await expect(pick).toHaveValue('');
  expect(writes).toEqual([]);
  await pick.selectOption({label:'2027-07-09 11:00 · Changed visit · Morgan'});
  await form.getByLabel('Private incident note').fill('Checked the revised appointment.');
  await send.click();
  const card=page.getByRole('article',{name:'2027-07-09 dispatch'});
  await expect(card).toContainText('Late · 2027-07-09 at 11:00');
  expect(writes).toEqual([{visitId:'coverage-visit',expectedVisitVersion:2,
    incident:'late',incidentNote:'Checked the revised appointment.'}]);
  expect(visit.version).toBe(2);
});

test('Pet manager records exact elapsed offer and the next pet can reserve on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const expires=new Date(Date.now()-60_000).toISOString();
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),
    row('class','group_class','Expiry desk','open',{classLabel:'Expiry desk',date:'2027-09-05',startTime:'15:00',duration:45,capacity:1}),
    row('elapsed-offer','class_waitlist','Waitlist entry','offered',{classId:'class',petId:'moss',queuePosition:1,offerExpiresAt:expires}),
    row('queued','class_waitlist','Waitlist entry','queued',{classId:'class',petId:'birch',queuePosition:2})];
  await openFixture(page,'pet',records);
  const roster=page.getByRole('article',{name:'Expiry desk'});
  await roster.getByRole('button',{name:'Show class roster'}).click();
  await expect(roster.getByText('Moss · Offer elapsed · not booked',{exact:true})).toBeVisible();
  await expect(roster.getByRole('button',{name:'Record acceptance'})).toHaveCount(0);
  await expect(roster.getByRole('button',{name:'Offer seat'})).toBeEnabled();
  const [saved]=await Promise.all([page.waitForResponse(response=>response.request().method()==='PATCH'
    &&new URL(response.url()).pathname.endsWith('/elapsed-offer')),
    roster.getByRole('button',{name:'Record offer expiry'}).click()]);
  expect(saved.request().postDataJSON()).toEqual({status:'expired',expectedVersion:1});
  expect(records.find(r=>r.id==='elapsed-offer')).toMatchObject({status:'expired',version:2,data:{offerExpiresAt:expires,queuePosition:1}});
  await expect(roster.getByText('Moss · Expiry recorded',{exact:true})).toBeVisible();
  await expect(roster.getByRole('button',{name:'Record offer expiry'})).toHaveCount(0);
  expect(records.filter(r=>r.kind==='class_enrollment')).toEqual([]);
  await roster.getByRole('button',{name:'Offer seat'}).click();
  await roster.getByRole('button',{name:'Record acceptance'}).click();
  await expect(roster.getByText('Birch · Reserved',{exact:true})).toBeVisible();
  expect(records.filter(r=>r.kind==='class_enrollment').map(r=>r.data.petId)).toEqual(['birch']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('pet class desk defers a live clearance hold and offers the next pet the seat',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),
    row('class','group_class','Clearance desk','open',{classLabel:'Clearance desk',date:'2027-09-05',startTime:'15:00',duration:45,capacity:1}),
    row('offer','class_waitlist','Waitlist entry','offered',{classId:'class',petId:'moss',queuePosition:1,
      offerExpiresAt:new Date(Date.now()+15*60*1000).toISOString()}),
    row('queued','class_waitlist','Waitlist entry','queued',{classId:'class',petId:'birch',queuePosition:2})];
  await openFixture(page,'pet',records);
  const roster=page.getByRole('article',{name:'Clearance desk'});
  await roster.getByRole('button',{name:'Show class roster'}).click();
  await expect(roster.getByRole('button',{name:'Offer seat'})).toHaveCount(0);
  const offer=roster.getByText('Moss · Offered',{exact:true}).locator('..');
  await expect(roster.getByRole('button',{name:'Record offer expiry'})).toHaveCount(0);
  await offer.getByRole('button',{name:'Check clearance and defer'}).click();
  await expect(roster.getByText('Moss · Deferred · clearance pending',{exact:true})).toBeVisible();
  await expect(roster.getByText(/1 seat\(s\) available/)).toBeVisible();
  await roster.getByRole('button',{name:'Offer seat'}).click();
  await roster.getByRole('button',{name:'Record acceptance'}).click();
  await expect(roster.getByText('Birch · Reserved',{exact:true})).toBeVisible();
  expect(records.filter(r=>r.kind==='class_enrollment').map(r=>r.data.petId)).toEqual(['birch']);
});

test('pet manager records two pets against exact waiver terms and keeps private history',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private household intake');
  await desk.getByText('Household intake and waiver',{exact:true}).click();
  await desk.getByRole('button',{name:'Prepare waiver edition'}).click();
  await desk.getByLabel('Waiver terms').fill('Synthetic edition: use the quiet entry.');
  await desk.getByLabel(/I understand this replaces/).check();
  await desk.getByRole('button',{name:'Publish edition 1'}).click();
  await desk.getByLabel('Intake household').selectOption('house');
  await desk.getByRole('checkbox',{name:'Birch',exact:true}).check();
  await desk.getByRole('checkbox',{name:'Moss',exact:true}).check();
  await desk.getByLabel('Emergency contact name').fill('Synthetic contact');
  await desk.getByLabel('Emergency contact phone').fill('+1 202 555 0102');
  await desk.getByLabel('Private intake note').fill('Synthetic private notes');
  await desk.getByRole('button',{name:'Record intake for edition 1'}).click();
  const intake=desk.getByRole('article',{name:'Birch, Moss intake'});
  await intake.getByText('Review these exact terms',{exact:true}).click();
  await expect(intake.getByText('Synthetic edition: use the quiet entry.')).toBeVisible();
  await intake.getByLabel('Person who acknowledged').fill('Synthetic owner');
  await intake.getByLabel('Evidence source').selectOption('written_record');
  await intake.getByLabel('Evidence reference').fill('Local synthetic reference D01');
  await intake.getByLabel(/I reviewed the edition/).check();
  await intake.getByRole('button',{name:'Record acknowledgement'}).click();
  await expect(intake.getByText('Acknowledgement recorded')).toBeVisible();
  await intake.getByText('Private intake record',{exact:true}).click();
  await expect(intake.getByText('Synthetic private notes')).toBeVisible();
  expect(records.find(item=>item.kind==='household_intake')?.data.waiverId).toBe(records.find(item=>item.kind==='waiver_edition')?.id);
});

test('pet manager prepares an exact replacement intake with no copied contact or acknowledgement on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('pine','pet_profile','Pine','active',{householdId:'house',species:'Cat'}),
    row('other','pet_profile','Other pet','active',{householdId:'house',species:'Cat'}),
    row('edition-one','waiver_edition','Edition one','published',{revision:1,terms:'Recorded first terms'}),
    row('edition-two','waiver_edition','Edition two','published',{revision:2,terms:'Current exact terms'}),
    row('source','household_intake','Historical record','acknowledged',{householdId:'house',waiverId:'edition-one',
      petIds:'["moss","pine"]',service:'classes',contactName:'Prior contact',contactPhone:'555-555-0123',privateNote:'Prior note'})];
  const writes:unknown[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Private household intake');
  await desk.getByText('Household intake and waiver',{exact:true}).click();
  await desk.getByLabel('Intake household').selectOption('house');
  const historical=desk.getByRole('article',{name:'Moss, Pine intake',exact:true});
  await historical.getByRole('button',{name:'Prepare current-edition replacement'}).click();
  const form=desk.getByRole('form',{name:'Record multi-pet intake'});
  await expect(form).toContainText('Service: Group classes');
  await expect(form).not.toContainText('Other pet');
  await expect(form.getByLabel('Emergency contact name')).toBeFocused();
  await expect(form.getByLabel('Emergency contact name')).toHaveValue('');
  await expect(form.getByLabel('Emergency contact phone')).toHaveValue('');
  await expect(form.getByLabel('Private intake note')).toHaveValue('');
  expect(writes).toEqual([]);
  await form.getByLabel('Emergency contact name').fill('Current synthetic contact');
  await form.getByLabel('Emergency contact phone').fill('555-555-0199');
  await form.getByRole('button',{name:'Record intake for edition 2'}).click();
  await expect(desk.getByText('Pending acknowledgement',{exact:true})).toBeVisible();
  expect(writes).toEqual([expect.objectContaining({kind:'household_intake',status:'pending',data:{householdId:'house',
    waiverId:'edition-two',petIds:'["moss","pine"]',service:'classes',contactName:'Current synthetic contact',
    contactPhone:'555-555-0199',privateNote:'',supersedesIntakeId:'source',supersedesIntakeVersion:1}})]);
  expect(records.find(row=>row.id==='source')).toMatchObject({status:'acknowledged',version:1});
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('pet intake keeps incomplete historical evidence from blocking the manager desk',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const shared={householdId:'house',service:'training',waiverId:'edition'};
  const records=[row('house','household','Willow household','active',{}),
    row('other','household','Other household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('foreign','pet_profile','Foreign pet profile','active',{householdId:'other',species:'Dog'}),
    row('edition','waiver_edition','Waiver edition 1','published',{revision:1,terms:'Synthetic exact terms'}),
    row('malformed','household_intake','Household intake','pending',{...shared,petIds:'['}),
    row('foreign-intake','household_intake','Household intake','pending',{...shared,petIds:'["foreign"]'}),
    row('duplicate','household_intake','Household intake','pending',{...shared,petIds:'["moss","moss"]'}),
    row('missing','household_intake','Household intake','pending',{...shared,waiverId:'lost',petIds:'["moss"]'}),
    row('valid','household_intake','Household intake','pending',{...shared,petIds:'["moss"]'})];
  const writes:string[]=[];
  page.on('request',req=>{
    if(req.url().includes('/industry-operations')&&['POST','PATCH','DELETE','PUT'].includes(req.method()))writes.push(req.method());
  });
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private household intake');
  await desk.getByText('Household intake and waiver',{exact:true}).click();
  await desk.getByLabel('Intake household').selectOption('house');
  const incomplete=desk.getByRole('article',{name:'Intake history with incomplete evidence'});
  await expect(incomplete).toHaveCount(4);
  await expect(incomplete.getByRole('form',{name:'Record received acknowledgement'})).toHaveCount(0);
  await expect(incomplete.getByText('Foreign pet profile')).toHaveCount(0);
  await expect(desk.getByRole('article',{name:'Moss intake'}).getByRole('form',{name:'Record received acknowledgement'})).toBeVisible();
  expect(writes).toEqual([]);
});

test('pet owner report downloads pinned approved practice without staff notes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('old-greeting','homework_edition','Settle mat','approved',{topic:'mat-work',label:'Settle mat',revision:1,instructions:'Prior mat routine.'}),
    row('retired-greeting','homework_edition','Settle mat','retired',{topic:'mat-work',label:'Settle mat',revision:2,instructions:'Archived mat routine.'}),
    row('house','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling detail'}),
    row('visit','service_booking','Practice visit','arrived',{petId:'pet',date:'2027-12-01',startTime:'10:00',
      duration:45,staff:'Morgan',location:'North studio',instruction:'Private staff instruction',followUp:''})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const library=page.getByLabel('Approved practice library');
  await library.getByText('Approved practice library',{exact:true}).click();
  await library.getByLabel('New topic key').fill('quiet-door');
  await library.getByLabel('Practice title').fill('Calm doorway');
  await library.getByLabel('Owner-safe practice instructions').fill('Take one calm step at the doorway.');
  await library.getByLabel(/Public YouTube/).fill('https://www.youtube.com/watch?v=AbCdEfGhI01');
  await library.getByRole('button',{name:'Approve edition 1'}).click();
  await page.getByLabel('Agenda date').fill('2027-12-01');
  await page.getByRole('button',{name:'Record completion'}).click();
  const completion=page.getByRole('form',{name:'Complete visit'});
  await expect(completion.getByLabel('Include approved practice')).toHaveCount(0);
  await completion.getByLabel('Follow-up for staff').fill('Internal-only practice memo');
  await completion.getByLabel('Add an owner-facing visit report').check();
  await completion.getByLabel('Visit outcome').selectOption('as_planned');
  await completion.getByLabel('Summary to share with owner').fill('We practiced waiting at the door.');
  await completion.getByLabel('Include approved practice').selectOption({label:'Calm doorway · edition 1'});
  await completion.getByRole('button',{name:'Complete visit'}).click();
  await library.getByLabel('Practice topic').selectOption('quiet-door');
  await library.getByLabel('Owner-safe practice instructions').fill('Take two calm steps at the doorway.');
  const status=library.getByRole('combobox',{name:'Practice list status',exact:true});
  await expect(status).toBeVisible({timeout:2000});
  await status.selectOption('retired');
  const search=library.getByRole('searchbox',{name:'Find a practice by title or topic'});
  await search.fill('door');
  await expect(library.getByText('No practices match these filters.')).toBeVisible();
  await search.fill('MAT-WORK');
  await expect(library.getByRole('article',{name:'Settle mat'})).toContainText('edition 2 · Retired');
  await expect(library.getByText('Prior mat routine.')).not.toBeVisible();
  const mat=library.getByRole('article',{name:'Settle mat'});
  await mat.getByText('Earlier editions (1)',{exact:true}).click();
  await expect(mat.getByText('Prior mat routine.',{exact:true})).toBeVisible();
  await expect(mat.getByText('Settle mat · Earlier edition 1',{exact:true})).toBeVisible();
  await mat.getByText('Earlier editions (1)',{exact:true}).click();
  await expect(mat.getByText('Prior mat routine.',{exact:true})).not.toBeVisible();
  await expect(library.getByLabel('Owner-safe practice instructions')).toHaveValue('Take two calm steps at the doorway.');
  await library.getByRole('button',{name:'Clear practice filters'}).click();
  await expect(status).toHaveValue('all');
  await library.getByRole('button',{name:'Approve edition 2'}).click();
  await expect(library.getByText(/edition 2 · Current/)).toBeVisible();
  await page.getByText('Owner visit reports',{exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download owner report'}).click()]);
  const chunks:Buffer[]=[];
  for await(const chunk of await download.createReadStream())chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString('utf8')).toBe(
    'Visit report for Moss\nVisit date: 2027-12-01\nOutcome: Completed as planned\n\nWe practiced waiting at the door.\n\nAt-home practice: Calm doorway (edition 1)\nTake one calm step at the doorway.\nPublic video reference: https://www.youtube.com/watch?v=AbCdEfGhI01\n');
});

test('pet dated wallet offers only a matching booking and records a separate correction',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('package','visit_package','Winter training','issued',{petId:'pet',credits:1,noShowPolicy:'consume',
      serviceType:'training',validFrom:'2027-12-01',validThrough:'2027-12-31'}),
    row('visit','service_booking','Original training','no_show',{petId:'pet',packageId:'package',serviceType:'training',date:'2027-12-01',startTime:'10:00',
      duration:45,staff:'Morgan',location:'North studio',instruction:'',followUp:''})];
  await openFixture(page,'pet',records);
  const wallet=page.getByRole('region',{name:'Pet visit packages'});
  await wallet.getByText('Correct a used credit',{exact:true}).click();
  await wallet.getByLabel('Original used visit').selectOption('visit:1');
  await wallet.getByRole('button',{name:'Restore one credit'}).click();
  await wallet.getByText('Credit corrections (1)',{exact:true}).click();
  await expect(wallet.getByText(/\+1 restored · service recovery/)).toBeVisible();
  await page.getByRole('button',{name:'Book service',exact:true}).click();
  const form=page.getByRole('form',{name:'Book service'});
  const choices=form.getByLabel('Use a visit package');
  await form.getByLabel('Visit date').fill('2028-01-01');
  await form.getByLabel('Visit service category').selectOption('training');
  await expect(choices.getByRole('option',{name:/Winter training/})).toHaveCount(0);
  await form.getByLabel('Visit date').fill('2027-12-31');
  await form.getByLabel('Visit service category').selectOption('walking');
  await expect(choices.getByRole('option',{name:/Winter training/})).toHaveCount(0);
  await form.getByLabel('Visit service category').selectOption('training');
  await expect(choices.getByRole('option',{name:'Winter training · 1 available'})).toHaveCount(1);
  await page.getByRole('button',{name:'Book service',exact:true}).click();
  await wallet.getByLabel('Original used visit').selectOption('visit:1');
  await wallet.getByRole('button',{name:'Reverse restored credit'}).click();
  await expect(wallet.getByText('Credit corrections (2)',{exact:true})).toBeVisible();
  expect(records.find(item=>item.id==='visit')?.status).toBe('no_show');
  expect(records.filter(item=>item.kind==='package_adjustment').map(item=>[item.data.action,item.data.visitVersion])).toEqual([['restore',1],['reverse',1]]);
});

test('pet time-off review states the confirmed class to resolve on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('pass','worker_qualification','Synthetic trainer','qualified',{workerId:'worker-a'}),
    row('absence','worker_time_off','Synthetic time off','draft',{qualificationId:'pass',workerId:'worker-a',
      workerLabel:'Synthetic trainer',from:'2027-06-10',through:'2027-06-10',privateReason:'Synthetic note',reviewCount:1,
      reviewVisits:JSON.stringify([{date:'2027-06-10',time:'09:00',title:'Synthetic class',kind:'class'}])}),
    row('active-absence','worker_time_off','Synthetic active time off','active',{workerId:'worker-b',workerLabel:'Synthetic sitter',
      from:'2027-06-12',through:'2027-06-13',privateReason:'Other private note',reviewCount:0,reviewVisits:'[]'})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Worker time off',{exact:true});
  await desk.locator('summary').first().click();
  const requests:string[]=[];
  page.on('request',request=>requests.push(request.url()));
  const worker=desk.getByLabel('Filter time off by worker');
  const state=desk.getByLabel('Filter time off by status');
  await expect(worker).toBeVisible({timeout:3000});
  const date=desk.getByLabel('Filter time off by appointment day');
  await desk.getByLabel('Private scheduling note').fill('Keep this new request draft.');
  await date.fill('2027-06-13');
  await expect(desk.getByRole('article',{name:'Synthetic sitter time off'})).toBeVisible();
  await expect(desk.getByRole('article',{name:'Synthetic trainer time off'})).toHaveCount(0);
  await date.fill('2027-06-14');
  await expect(desk.getByText('No time-off records match these filters.')).toBeVisible();
  await desk.getByRole('button',{name:'Clear time-off day'}).click();
  await expect(date).toBeFocused();
  await expect(date).toHaveValue('');
  await expect(desk.getByLabel('Private scheduling note')).toHaveValue('Keep this new request draft.');
  await state.selectOption('active');
  await expect(desk.getByText('Showing 1 of 2 time-off records.')).toBeVisible();
  await expect(desk.getByRole('article',{name:'Synthetic trainer time off'})).toHaveCount(0);
  await expect(desk.getByRole('article',{name:'Synthetic sitter time off'})).toBeVisible();
  await worker.selectOption('worker-a');
  await expect(desk.getByText('No time-off records match these filters.')).toBeVisible();
  await state.selectOption('draft');
  await expect(desk.getByRole('article',{name:'Synthetic sitter time off'})).toHaveCount(0);
  const review=desk.getByRole('article',{name:'Synthetic trainer time off'});
  await review.getByText('Private note and original review (1)',{exact:true}).click();
  await expect(review.getByText('2027-06-10 · 09:00 · Confirmed class: Synthetic class',{exact:true})).toBeVisible();
  await expect(desk).toContainText('replace or release overlapping class assignments before activating');
  expect(requests).toEqual([]);
  expect(await review.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('pet manager reviews an assigned appointment before blocking worker time off',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'account',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    row('visit','service_booking','Assigned visit','booked',{petId:'pet',workerQualificationId:'worker',date:'2027-06-12',
      startTime:'10:00',duration:45,staff:'Morgan',location:'North studio',instruction:'',followUp:''})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Worker time off');
  await desk.getByText('Worker time off',{exact:true}).click();
  await desk.getByLabel('Qualified worker').selectOption('worker');
  await desk.getByLabel('First day off').fill('2027-06-12');
  await desk.getByLabel('Last day off').fill('2027-06-13');
  await desk.getByLabel('Private scheduling note').fill('Synthetic private schedule note');
  await desk.getByRole('button',{name:'Review assigned visits'}).click();
  const record=desk.getByRole('article',{name:'Morgan time off'});
  await expect(record.getByLabel('Current assigned visit conflicts').getByText(/Assigned visit/)).toBeVisible();
  await expect(record.getByRole('button',{name:'Activate time off'})).toBeDisabled();
  await page.getByLabel('Agenda date').fill('2027-06-12');
  await page.getByRole('button',{name:'Cancel visit',exact:true}).click();
  await page.getByRole('region',{name:'Review visit cancellation'}).getByRole('button',{name:'Confirm cancellation'}).click();
  await record.getByRole('button',{name:'Activate time off'}).click();
  await expect(record.getByText(/Blocked for assignments/)).toBeVisible();
  await record.getByText('Private note and original review (1)',{exact:true}).click();
  await expect(record.getByText('Synthetic private schedule note')).toBeVisible();
  await expect(record.getByText(/Assigned visit/)).toBeVisible();
  await record.getByRole('button',{name:'Withdraw time off'}).click();
  await expect(record.getByText(/Withdrawn/)).toBeVisible();
});

test('pet manager approves an exact-cent internal invoice and downloads only billing details',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Synthetic private handling details'}),
    row('visit','service_booking','Standalone visit','completed',{petId:'pet',date:'2027-12-01',startTime:'10:00',
      duration:45,staff:'Morgan',location:'North studio',instruction:'Private entrance instructions',followUp:'Private trainer notes'}),
    row('package-visit','service_booking','Package visit','completed',{petId:'pet',packageId:'package',date:'2027-12-01',startTime:'11:00',
      duration:45,staff:'Morgan',location:'North studio',instruction:'',followUp:'No follow-up'})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Pet visit invoices');
  await desk.getByText('Visit invoices',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Draft visit invoice'});
  await expect(form.getByRole('option',{name:/Package visit/})).toHaveCount(0);
  await form.getByLabel('Completed visit').selectOption('visit');
  await form.getByLabel('Billing description').fill('Private training');
  await form.getByLabel('Units').fill('3');
  await form.getByLabel('Unit price in USD').fill('10.05');
  const discount=form.getByLabel('Discount in USD (optional)');
  const preview=form.getByRole('region',{name:'Draft totals preview'});
  await discount.fill('0.17');
  await expect(preview).toContainText('Subtotal $30.15',{timeout:3500});
  await expect(preview).toContainText('Discount $0.17');
  await expect(preview).toContainText('Total before any applicable tax: $29.98');
  await discount.fill('30.15');
  await expect(preview).not.toContainText('$29.98');
  await discount.fill('0.17');
  await expect(preview).toContainText('$29.98');
  expect(records.filter(item=>item.kind==='visit_invoice')).toHaveLength(0);
  await form.getByRole('button',{name:'Create invoice draft'}).click();
  const record=desk.getByRole('article',{name:'Moss invoice 1'});
  await expect(record.getByText('Draft for internal review')).toBeVisible();
  await expect(record.getByRole('button',{name:'Download approved record'})).toHaveCount(0);
  page.once('dialog',dialog=>void dialog.accept());
  await record.getByRole('button',{name:'Approve invoice'}).click();
  await expect(record.getByText('Approved for handoff')).toBeVisible();
  const [file]=await Promise.all([page.waitForEvent('download'),record.getByRole('button',{name:'Download approved record'}).click()]);
  const chunks:Buffer[]=[];
  for await(const chunk of await file.createReadStream())chunks.push(Buffer.from(chunk));
  const exported=Buffer.concat(chunks).toString('utf8');
  expect(exported.split('\n')).toEqual([
    'Approved internal visit invoice','Not sent or paid by OperatorOS. Tax is not calculated here.',
    'Invoice reference: '+records.find(item=>item.kind==='visit_invoice')?.id,
    'Revision: 1','Approved at: 2027-12-02T12:00:00.000Z','Pet: Moss','Service date: 2027-12-01','',
    'Private training · 3 × $10.05','Subtotal: $30.15','Discount: $0.17','Total before any applicable tax: $29.98','Currency: USD','',
  ]);
});

for(const invoiceWrongReceipt of ['draft','approved'] as const){
  test('390px Pet visit invoice waits for the exact '+invoiceWrongReceipt+' receipt',async({page})=>{
    await page.setViewportSize({width:390,height:844});
    const records=[row('house','household','Synthetic household','active',{}),
      row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog'}),
      row('visit','service_booking','Standalone visit','completed',{petId:'pet',date:'2027-12-01',startTime:'10:00',
        duration:45,staff:'Morgan',location:'North studio',instruction:'',followUp:''})];
    await openFixture(page,'pet',records,{userId:'test-manager',invoiceWrongReceipt});
    const desk=page.getByLabel('Pet visit invoices');
    await desk.getByText('Visit invoices',{exact:true}).click();
    const form=desk.getByRole('form',{name:'Draft visit invoice'});
    await form.getByLabel('Completed visit').selectOption('visit');
    await form.getByLabel('Billing description').fill('Synthetic private training');
    await form.getByLabel('Unit price in USD').fill('75.00');
    await form.getByLabel('Discount in USD (optional)').fill('5.00');
    await form.getByRole('button',{name:'Create invoice draft'}).click();
    const article=desk.getByRole('article',{name:'Synthetic Moss invoice 1'});
    if(invoiceWrongReceipt==='draft'){
      await expect(form.getByRole('alert')).toContainText('Invoice draft not confirmed');
      await expect(form.getByLabel('Completed visit')).toHaveValue('visit');
      await expect(form.getByLabel('Billing description')).toHaveValue('Synthetic private training');
      await expect(form.getByRole('region',{name:'Draft totals preview'})).toContainText('$70.00');
      await expect(form.getByRole('button',{name:'Create invoice draft'})).toBeDisabled();
      await expect(article).toHaveCount(0);
    } else{
      await expect(article.getByText('Draft for internal review')).toBeVisible();
      page.once('dialog',dialog=>void dialog.accept());
      await article.getByRole('button',{name:'Approve invoice'}).click();
      await expect(desk.getByRole('alert').filter({hasText:'Invoice change not confirmed'})).toBeVisible();
      await expect(article.getByText('Draft for internal review')).toBeVisible();
      await expect(article.getByRole('button',{name:'Approve invoice'})).toBeDisabled();
      await expect(desk.getByRole('button',{name:'Download approved record'})).toHaveCount(0);
    }
    expect(records.filter(item=>item.kind==='visit_invoice')).toHaveLength(1);
  });
}

test('Pet manager records linked historical invoice evidence and downloads a redacted CSV on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('invoice','visit_invoice','Approved sample','approved',{visitId:'private-visit',visitDate:'2026-12-01',invoiceRevision:1,
      petName:'PRIVATE pet name',lineLabel:'PRIVATE service description',quantity:1,unitCents:10000,subtotalCents:10000,discountCents:0,totalCents:10000}),
    row('original','visit_invoice_evidence','Earlier evidence','recorded',{invoiceId:'invoice',invoiceVersion:1,invoiceRevision:1,invoiceTotalCents:10000,
      event:'payment',amountCents:6000,externalDate:'2026-12-02',sourcePaymentId:null,sequence:1,referenceDigest:'c'.repeat(64),externalEvidenceVerified:true}),
  ];
  const requests:unknown[]=[];
  page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/industry-operations'))requests.push(req.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,secure:true});
  const panel=page.getByLabel('Pet visit invoices');
  await panel.getByText('Visit invoices',{exact:true}).click();
  const evidence=panel.getByRole('region',{name:'Historical external invoice evidence'});
  const form=evidence.getByRole('form',{name:'Record exact external evidence'});
  await form.getByLabel('Evidence type').selectOption('refund');
  await form.getByLabel('Exact original payment').selectOption('original');
  await form.getByLabel('Recorded amount in USD').fill('5.25');
  await form.getByLabel('External record date').fill('2026-12-03');
  await form.getByLabel('Opaque external reference').fill('Synthetic-Refund-525');
  await form.getByRole('button',{name:'Record historical evidence'}).click();
  expect(requests).toHaveLength(0);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record historical evidence'}).click();
  await expect(evidence.getByText('Record 2 · External refund evidence · 2026-12-03 · $5.25',{exact:true})).toBeVisible();
  expect(requests).toEqual([{kind:'visit_invoice_evidence',status:'recorded',title:'External refund evidence',data:{invoiceId:'invoice',
    invoiceVersion:1,event:'refund',amountCents:525,externalDate:'2026-12-03',externalReference:'Synthetic-Refund-525',sourcePaymentId:'original',
    externalEvidenceVerified:true}}]);
  const download=page.waitForEvent('download');
  await evidence.getByRole('button',{name:'Download redacted evidence CSV'}).click();
  const body=await readFile((await (await download).path())!,'utf-8');
  expect(body).toBe('sequence,event,external_date,amount_cents,source_payment_sequence\r\n1,payment,2026-12-02,6000,\r\n2,refund,2026-12-03,525,1\r\n');
  expect(body).not.toMatch(/PRIVATE|Synthetic-Refund|invoice|settled|balance/);
  expect(records[0]).toMatchObject({status:'approved',version:1,data:{totalCents:10000}});
  expect(await evidence.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('pet class desk reserves prerequisite seats only for pets marked attended',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),
    row('entry','group_class','Entry skills','completed',{classLabel:'Entry skills',date:'2027-10-01',startTime:'14:00',duration:45,capacity:3}),
    row('moss-entry','class_enrollment','Class reservation','attended',{classId:'entry',petId:'moss'}),
    row('birch-entry','class_enrollment','Class reservation','no_show',{classId:'entry',petId:'birch'})];
  await openFixture(page,'pet',records);
  await page.getByRole('button',{name:'Schedule class'}).click();
  const form=page.getByRole('form',{name:'Schedule group class'});
  await form.getByLabel('Class name').fill('Advanced skills');
  await form.getByLabel('Class date').fill('2027-10-04');
  await form.getByLabel('Local class time').fill('14:00');
  await form.getByLabel('Required prior class').selectOption('entry');
  await form.getByRole('button',{name:'Open class roster'}).click();
  const roster=page.getByRole('article',{name:'Advanced skills'});
  await expect(roster.getByText(/Required attendance: Entry skills/)).toBeVisible();
  const pets=roster.getByLabel('Pet for class');
  await expect(pets.getByRole('option',{name:'Birch'})).toHaveCount(0);
  await pets.selectOption({label:'Moss'});
  await roster.getByRole('button',{name:'Reserve seat'}).click();
  await expect(roster.getByText('Moss · Reserved',{exact:true})).toBeVisible();
  expect(records.find(item=>item.title==='Advanced skills')?.data.prerequisiteId).toBe('entry');
});

test('pet manager freezes and thaws package dates without changing available credits',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('package','visit_package','Winter training','issued',{petId:'pet',credits:3,noShowPolicy:'consume',
      serviceType:'training',validFrom:'2027-12-01',validThrough:'2027-12-31'})];
  await openFixture(page,'pet',records);
  const wallet=page.getByRole('region',{name:'Pet visit packages'});
  await wallet.getByText('Package freezes',{exact:true}).click();
  const form=wallet.getByRole('form',{name:'Review freeze for Winter training'});
  await form.getByLabel('Freeze from').fill('2027-12-05');
  await form.getByLabel('Freeze through').fill('2027-12-06');
  await form.getByRole('button',{name:'Review package freeze'}).click();
  const status=wallet.getByRole('article',{name:'Freeze 2027-12-05 to 2027-12-06'});
  await status.getByRole('button',{name:'Activate package freeze'}).click();
  await expect(status.getByText(/Active freeze/)).toBeVisible();
  await page.getByRole('button',{name:'Book service',exact:true}).click();
  const booking=page.getByRole('form',{name:'Book service'});
  await booking.getByLabel('Visit service category').selectOption('training');
  await booking.getByLabel('Visit date').fill('2027-12-06');
  const choices=booking.getByLabel('Use a visit package');
  await expect(choices.getByRole('option',{name:/Winter training/})).toHaveCount(0);
  await booking.getByLabel('Visit date').fill('2027-12-07');
  await expect(choices.getByRole('option',{name:'Winter training · 3 available'})).toHaveCount(1);
  await booking.getByLabel('Visit date').fill('2027-12-06');
  page.once('dialog',dialog=>void dialog.accept());
  await status.getByRole('button',{name:'Thaw package'}).click();
  await expect(status.getByText(/Thawed/)).toBeVisible();
  await expect(choices.getByRole('option',{name:'Winter training · 3 available'})).toHaveCount(1);
  expect(records.find(item=>item.kind==='visit_package')?.data.validThrough).toBe('2027-12-31');
});

test('pet assigned care checklist is timestamped and only explicitly shared observations export',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling detail'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'not-for-owner-export',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    row('visit','service_booking','Assigned care visit','arrived',{petId:'pet',workerQualificationId:'worker',
      date:'2027-06-09',startTime:'09:00',duration:45,staff:'Morgan',location:'North studio',instruction:'Private care instructions',followUp:''}),
    row('prior','service_booking','Previously completed visit','completed',{petId:'pet',workerQualificationId:'worker',
      date:'2027-06-08',startTime:'09:00',duration:45,staff:'Morgan',location:'North studio',instruction:'',followUp:'Private prior notes',
      careOutcome:'as_planned',ownerSummary:'Prior owner summary.',careWater:'not_needed',careActivity:'completed',careCondition:'settled',
      careRecordedAt:'2027-06-08T13:45:00.000Z',careRecordedBy:'not-for-owner-export',shareCareChecklist:false})];
  await openFixture(page,'pet',records,{userId:'not-for-owner-export',manager:false});
  await page.getByLabel('Agenda date').fill('2027-06-09');
  await page.getByRole('button',{name:'Record completion'}).click();
  const form=page.getByRole('form',{name:'Complete visit'});
  await form.getByLabel('Record the care I provided on this visit').check();
  await form.getByRole('button',{name:'Water: Offered'}).click();
  await form.getByRole('button',{name:'Planned activity: Adapted'}).click();
  await form.getByRole('button',{name:'End-of-visit observation: Needs follow-up'}).click();
  await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
  await expect(form.getByLabel('Planned activity',{exact:true})).toHaveValue('adapted');
  await expect(form.getByLabel('End-of-visit observation',{exact:true})).toHaveValue('needs_followup');
  expect(records.find(item=>item.id==='visit')?.status).toBe('arrived');
  await form.getByLabel('Follow-up for staff').fill('Internal care memo');
  await form.getByLabel('Add an owner-facing visit report').check();
  await form.getByLabel('Visit outcome').selectOption('adapted');
  await form.getByLabel('Summary to share with owner').fill('We followed the shorter care plan.');
  const share=form.getByLabel('Include these observations and the timestamp in the owner report');
  await expect(share).not.toBeChecked();
  await share.check();
  await form.getByRole('button',{name:'Complete visit'}).click();
  await page.getByText('Internal care checklist history',{exact:true}).click();
  await expect(page.getByRole('article',{name:'Care checklist from 2027-06-08'}).getByText('Internal checklist only',{exact:true})).toBeVisible();
  await page.getByText('Owner visit reports',{exact:true}).click();
  const fresh=page.getByRole('article',{name:'Visit report from 2027-06-09'});
  const prior=page.getByRole('article',{name:'Visit report from 2027-06-08'});
  for(const [report,expected] of [
    [fresh,'Visit report for Moss\nVisit date: 2027-06-09\nOutcome: Completed with adjustments\n\nWe followed the shorter care plan.\n\nCare checklist\nWater: Offered\nPlanned activity: Adapted\nEnd-of-visit observation: Needs follow-up\nRecorded by the assigned worker at 2027-06-09T13:45:00.000Z (UTC)\n'],
    [prior,'Visit report for Moss\nVisit date: 2027-06-08\nOutcome: Completed as planned\n\nPrior owner summary.\n'],
  ] as const){
    const [file]=await Promise.all([page.waitForEvent('download'),report.getByRole('button',{name:'Download owner report'}).click()]);
    const chunks:Buffer[]=[];
    for await(const chunk of await file.createReadStream())chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8')).toBe(expected);
  }
});

test('pet visit utilization counts only complete nonoverlapping actual evidence',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const timedRow=(id:string,title:string,start:string,end:string,actor='account',qualification='worker',status='completed')=>
    row(id,'service_booking',title,status,{petId:'pet',workerQualificationId:qualification,date:'2027-06-09',startTime:'09:00',duration:5,
      staff:qualification==='worker'?'Morgan':'Jules',location:'North studio',instruction:'',followUp:'Private note',
      ...(start?{actualArrivedAt:'2027-06-09T'+start+':00.000Z',actualArrivalWorkerId:actor}:{}),
      ...(end?{actualCompletedAt:'2027-06-09T'+end+':00.000Z',actualCompletionWorkerId:actor}:{})});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'account',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    row('backup','worker_qualification','Jules','qualified',{workerId:'backup-account',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    timedRow('valid','Verified first','13:00','13:45'),timedRow('touch','Verified next','13:45','14:15'),
    timedRow('missing','Unverified old visit','','11:10'),timedRow('ongoing','Still checked in','09:00','','account','worker','arrived'),
    timedRow('reverse','Reversed clocks','12:15','12:00'),timedRow('mismatch','Wrong actor','08:00','09:00','different-account'),
    timedRow('over-1','Overlap first','10:00','10:30'),timedRow('over-2','Overlap middle','10:20','10:50'),
    timedRow('over-3','Overlap last','10:48','11:00'),timedRow('independent','Second worker','13:15','13:30','backup-account','backup')];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private assigned visit time');
  await desk.getByText('Assigned visit time review',{exact:true}).click();
  await desk.getByLabel('Review from').fill('2027-06-09');
  await desk.getByLabel('Review through').fill('2027-06-09');
  await expect(desk.getByText('Observed total: 1h 30m 0s')).toBeVisible();
  await expect(desk.getByText('3 locally complete · 7 need review')).toBeVisible();
  const issues=desk.getByRole('region',{name:'Visit evidence needing review'});
  await expect(issues.getByRole("list").getByText(/Missing verified check-in/)).toBeVisible();
  await expect(issues.getByRole("list").getByText(/Finish not recorded/)).toBeVisible();
  await expect(issues.getByRole("list").getByText(/Finish precedes check-in/)).toBeVisible();
  await expect(issues.getByRole("list").getByText(/Worker evidence does not match the assignment/)).toBeVisible();
  await expect(issues.getByRole("list").getByText(/Overlapping observed visits for this worker/)).toHaveCount(3);
  const reason=issues.getByLabel('Review reason');
  await reason.selectOption('Overlapping observed visits for this worker');
  await expect(issues.getByRole('listitem')).toHaveCount(3);
  await expect(issues.getByText('2027-06-09T10:20:00.000Z to 2027-06-09T10:50:00.000Z')).toBeVisible();
  await expect(issues.getByText('Compare these intervals with the other recorded visits for this worker before using any of them as time evidence.')).toBeVisible();
  await expect(issues.getByText('Private note')).toHaveCount(0);
  await expect(desk.getByText('3 locally complete · 7 need review')).toBeVisible();
  await reason.selectOption('Finish not recorded');
  await expect(issues.getByRole('listitem')).toHaveCount(1);
  await expect(issues.getByRole('listitem')).toContainText('Still checked in');
  await expect(issues.getByText('2027-06-09T09:00:00.000Z to Not recorded')).toBeVisible();
  await reason.selectOption('');

  await desk.getByLabel('Review worker').selectOption('account');
  await expect(desk.getByText('Observed total: 1h 15m 0s')).toBeVisible();
  await expect(desk.getByText('2 locally complete · 7 need review')).toBeVisible();
});

test('pet reminder review books no sends and records channel opt-out evidence',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling instructions'}),
    row('visit','service_booking','Training','booked',{petId:'pet',date:'2027-06-09',startTime:'09:00',
      duration:45,staff:'Morgan',location:'Private location',instruction:'Lab-only instructions',followUp:''})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private reminder review');
  await desk.getByText('Private reminder review',{exact:true}).click();
  await desk.getByText('Manage reminder wording',{exact:true}).click();
  await desk.getByRole('textbox',{name:'Reminder wording',exact:true}).fill('Reminder for {{pet}} on {{date}} at {{time}}.');
  await desk.getByRole('button',{name:'Approve wording edition 1'}).click();
  const review=desk.getByRole('form',{name:'Review an appointment reminder'});
  async function preview(){
    await review.getByLabel('Reminder visit').selectOption('visit');
    await review.getByLabel('Approved wording').selectOption({label:'Email · edition 1'});
    await review.getByRole('button',{name:'Record no-send review'}).click();
  }
  await preview();
  await expect(desk.getByText('Excluded · channel permission not confirmed')).toBeVisible();
  await desk.getByText('Record household preference',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Record contact preference'});
  const preference=form.getByLabel('Recorded preference');
  await expect(preference).toHaveValue('');
  await form.getByLabel('Preference household').selectOption('house');
  await preference.selectOption('allowed');
  await form.getByLabel('Preference source').selectOption('written_record');
  await form.getByLabel('Contact channel').selectOption('sms');
  await expect(preference).toHaveValue('');
  await expect(form.getByLabel('Preference source')).toHaveCount(0);
  await expect(form.getByRole('button',{name:'Record preference'})).toBeDisabled();
  await form.getByLabel('Contact channel').selectOption('email');
  await preference.selectOption('allowed');
  await form.getByLabel('Preference source').selectOption('written_record');
  await form.getByRole('button',{name:'Record preference'}).click();
  await expect(preference).toHaveValue('');
  await expect(form.getByLabel('Preference household')).toHaveValue('');
  await expect(form.getByLabel('Preference source')).toHaveCount(0);
  await preview();
  await expect(desk.getByText('Reviewed only · nothing sent')).toBeVisible();
  await expect(desk.getByText('Reminder for Moss on 2027-06-09 at 09:00.')).toBeVisible();
  await expect(desk.getByText(/Lab-only|Private location|Private handling/)).toHaveCount(0);
  await form.getByLabel('Preference household').selectOption('house');
  await form.getByLabel('Recorded preference').selectOption('declined');
  await form.getByLabel('Preference source').selectOption('written_record');
  await form.getByRole('button',{name:'Record preference'}).click();
  await preview();
  await expect(desk.getByText('Excluded · household declined this channel')).toBeVisible();
  expect(records.filter(item=>item.kind==='reminder_review').map(item=>item.data.decision))
    .toEqual(['excluded_no_preference','reviewed_no_send','excluded_opt_out']);
});

test('pet no-send reminder withholds a mismatched review receipt and preserves the selected appointment',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('visit','service_booking','Training','booked',{petId:'pet',date:'2027-06-09',startTime:'09:00',duration:45}),
    row('wording','reminder_template','Reminder wording','approved',{channel:'email',revision:1,body:'Reminder for {{pet}}.'})];
  await openFixture(page,'pet',records,{userId:'manager-fixture',manager:true,reminderReviewWrongVersion:true});
  const desk=page.getByLabel('Private reminder review');
  await desk.getByText('Private reminder review',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Review an appointment reminder'});
  await form.getByLabel('Reminder visit').selectOption('visit');
  await form.getByLabel('Approved wording').selectOption('wording');
  await form.getByRole('button',{name:'Record no-send review'}).click();
  await expect(page.getByText('The exact saved record could not be verified. Refresh before trying again.')).toBeVisible();
  await expect(desk.getByText('Unverified reminder response')).toHaveCount(0);
  await expect(form.getByLabel('Reminder visit')).toHaveValue('visit');
  await expect(form.getByLabel('Approved wording')).toHaveValue('wording');
  await expect(form.getByRole('button',{name:'Record no-send review'})).toBeDisabled();
  expect(records.filter(item=>item.kind==='reminder_review')).toHaveLength(1);
});

test('pet reminder review worklist selects exact unreviewed bookings and never queues a send',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('first','service_booking','Training first','booked',{petId:'pet',date:'2027-06-09',startTime:'09:00',duration:45}),
    row('second','service_booking','Training second','booked',{petId:'pet',date:'2027-06-10',startTime:'10:00',duration:45}),
    row('cancelled','service_booking','Cancelled training','cancelled',{petId:'pet',date:'2027-06-10',startTime:'08:00',duration:45}),
    row('wording','reminder_template','Reminder wording','approved',{channel:'email',revision:1,body:'Reminder for {{pet}}.'}),
    row('allowed','reminder_preference','Contact preference','recorded',{householdId:'house',channel:'email',preference:'allowed',source:'written_record',preferenceRevision:1})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private reminder review');
  await desk.getByText('Private reminder review',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Review an appointment reminder'});
  await form.getByLabel('Approved wording').selectOption('wording');
  await form.getByLabel('Review visit date').selectOption('2027-06-10');
  const next=form.getByRole('button',{name:'Select next unreviewed booked visit'});
  const visit=form.getByLabel('Reminder visit');
  await next.click();
  await expect(visit).toHaveValue('second');
  expect(records.filter(item=>item.kind==='reminder_review')).toHaveLength(0);
  await form.getByRole('button',{name:'Record no-send review'}).click();
  await expect(desk.getByText('Current exact review',{exact:true})).toBeVisible();
  await expect(next).toBeDisabled();
  await visit.selectOption('second');
  await expect(form.getByText('This exact visit, wording and preference were already reviewed.')).toBeVisible();
  await expect(form.getByRole('button',{name:'Record no-send review'})).toBeDisabled();
  await desk.getByText('Record household preference',{exact:true}).click();
  const prefs=desk.getByRole('form',{name:'Record contact preference'});
  await prefs.getByLabel('Preference household').selectOption('house');
  await prefs.getByLabel('Recorded preference').selectOption('declined');
  await prefs.getByLabel('Preference source').selectOption('written_record');
  await prefs.getByRole('button',{name:'Record preference'}).click();
  await expect(desk.getByText(/Historical review —/)).toBeVisible();
  await next.click();
  await expect(visit).toHaveValue('second');
  await form.getByRole('button',{name:'Record no-send review'}).click();
  await expect(desk.getByText('Excluded · household declined this channel')).toBeVisible();
  const reviews=records.filter(item=>item.kind==='reminder_review');
  expect(reviews).toHaveLength(2);
  expect(reviews.map(item=>item.data.visitId)).toEqual(['second','second']);
  expect(reviews[0].data.preferenceId).toBe('allowed');
  expect(reviews[1].data.preferenceId).not.toBe('allowed');
});

test('pet interrupted care choices stay only in tab and require explicit live recovery',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const session={userId:'active-worker'};
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('visit','service_booking','Assigned care visit','arrived',{petId:'pet',workerQualificationId:'worker',date:'2027-06-09',
      startTime:'09:00',duration:45,staff:'Morgan',location:'Private location',instruction:'Internal instructions',followUp:'',
      actualArrivalWorkerId:session.userId,actualArrivedAt:'2027-06-09T13:00:00.000Z'})];
  let writes=0;
  page.on('request',r=>{if(r.method()==='PATCH'&&r.url().includes('/industry-operations'))writes++;});
  await openFixture(page,'pet',records,session);
  await page.getByLabel('Agenda date').fill('2027-06-09');
  await page.getByRole('button',{name:'Record completion'}).click();
  const form=page.getByRole('form',{name:'Complete visit'});
  const controls=form.getByRole('region',{name:'Interrupted checklist recovery'});
  await expect(controls).toBeVisible();
  await form.getByLabel('Record the care I provided on this visit').check();
  await form.getByLabel('Water',{exact:true}).selectOption('offered');
  await form.getByLabel('Planned activity').selectOption('adapted');
  await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
  await form.getByLabel('Follow-up for staff').fill('Private transient note');
  await page.context().setOffline(true);
  await controls.getByRole('button',{name:'Keep checklist in this tab'}).click();
  await expect(controls.getByText(/Nothing was submitted or attested/)).toBeVisible();
  expect(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)])).toEqual(['tenant-sample']);
  await form.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:'Record completion'}).click();
  await controls.getByRole('button',{name:'Recover checklist'}).click();
  await expect(controls.getByText(/Reconnect and then choose Recover checklist/)).toBeVisible();
  await page.context().setOffline(false);
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  await controls.getByRole('button',{name:'Recover checklist'}).click();
  await expect(controls.getByText(/Choices recovered/)).toBeVisible();
  await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
  await expect(form.getByLabel('Planned activity')).toHaveValue('adapted');
  await expect(form.getByLabel('End-of-visit observation')).toHaveValue('needs_followup');
  await expect(form.getByLabel('Follow-up for staff')).toHaveValue('');
  await expect(form.getByLabel('Add an owner-facing visit report')).not.toBeChecked();
  expect(writes).toBe(0);
  expect(records.find(item=>item.id==='visit')?.data.careWater).toBeUndefined();
  await form.getByLabel('Follow-up for staff').fill('Freshly reviewed note');
  await form.getByRole('button',{name:'Complete visit'}).click();
  await expect(page.getByText('Completed',{exact:true}).last()).toBeVisible();
  expect(writes).toBe(1);
  expect(records.find(item=>item.id==='visit')?.data.careWater).toBe('offered');
});

test('pet interrupted care choices are discarded when the live visit version changes',async({page})=>{
  const session={userId:'active-worker'};
  const visit=row('visit','service_booking','Assigned care visit','arrived',{petId:'pet',workerQualificationId:'worker',
    date:'2027-06-09',startTime:'09:00',duration:45,staff:'Morgan',actualArrivalWorkerId:session.userId,
    actualArrivedAt:'2027-06-09T13:00:00.000Z'});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),visit];
  await openFixture(page,'pet',records,session);
  await page.getByLabel('Agenda date').fill('2027-06-09');
  await page.getByRole('button',{name:'Record completion'}).click();
  const form=page.getByRole('form',{name:'Complete visit'});
  await form.getByLabel('Record the care I provided on this visit').check();
  await form.getByLabel('Water',{exact:true}).selectOption('offered');
  await form.getByLabel('Planned activity').selectOption('adapted');
  await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
  await form.getByRole('button',{name:'Keep checklist in this tab'}).click();
  await form.getByRole('button',{name:'Cancel',exact:true}).click();
  visit.version++;
  await page.getByRole('button',{name:'Record completion'}).click();
  await form.getByRole('button',{name:'Recover checklist'}).click();
  await expect(form.getByText(/The visit changed or is no longer assigned/)).toBeVisible();
  await expect(form.getByRole('button',{name:'Recover checklist'})).toHaveCount(0);
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  expect(visit.data.careWater).toBeUndefined();
});

test('pet interrupted care choices never recover under a different live account',async({page})=>{
  const session={userId:'active-worker'};
  const visit=row('visit','service_booking','Assigned care visit','arrived',{petId:'pet',workerQualificationId:'worker',
    date:'2027-06-09',startTime:'09:00',duration:45,staff:'Morgan',actualArrivalWorkerId:session.userId,
    actualArrivedAt:'2027-06-09T13:00:00.000Z'});
  await openFixture(page,'pet',[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),visit],session);
  await page.getByLabel('Agenda date').fill('2027-06-09');
  await page.getByRole('button',{name:'Record completion'}).click();
  const form=page.getByRole('form',{name:'Complete visit'});
  await form.getByLabel('Record the care I provided on this visit').check();
  await form.getByLabel('Water',{exact:true}).selectOption('offered');
  await form.getByLabel('Planned activity').selectOption('adapted');
  await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
  await form.getByRole('button',{name:'Keep checklist in this tab'}).click();
  await form.getByRole('button',{name:'Cancel',exact:true}).click();
  session.userId='different-worker';
  await page.getByRole('button',{name:'Record completion'}).click();
  await form.getByRole('button',{name:'Recover checklist'}).click();
  await expect(form.getByText(/The signed-in account changed/)).toBeVisible();
  await expect(form.getByRole('button',{name:'Recover checklist'})).toHaveCount(0);
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  expect(visit.data.careWater).toBeUndefined();
});

test('pet signed manager previews local migration rows without network or record writes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const session={userId:'synthetic-manager',manager:true};
  const records=[row('existing','household','Existing synthetic household','active',{})];
  let network=0;
  await openFixture(page,'pet',records,session);
  const desk=page.getByLabel('Private Pet migration preview');
  await desk.getByText('Migration dry run',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Preview a local migration file'});
  const csv=[
    'record_type,external_ref,household_reference,pet_reference,display_name,pet_species,open_credits',
    'household,H-A,,,"Synthetic house, East",,',
    'pet,P-A,H-A,,Synthetic pet,Dog,',
    'open_credit,C-A,,P-A,,,6',
    'open_credit,C-A,,P-A,,,6',
    'pet,P-B,missing,,Other pet,Cat,',
    'open_credit,C-B,,P-B,,,3',
    'open_credit,C-C,,P-A,,,3.5',
  ].join('\r\n');
  const count=()=>{network++;};
  page.on('request',count);
  await form.getByLabel('Local CSV file').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await form.getByRole('button',{name:'Validate locally'}).click();
  const preview=desk.getByRole('region',{name:'Migration preview results'});
  await expect(preview.getByText('3 ready to review · 1 exact repeats · 1 blocked · 2 incomplete')).toBeVisible();
  await expect(preview.getByText('1 households · 1 pets · 6 opening credits in consistent rows (not posted)')).toBeVisible();
  await expect(preview.getByText(/Synthetic house|Synthetic pet/)).toHaveCount(0);
  await preview.getByText('Applied header mapping',{exact:true}).click();
  await expect(preview.getByText('external_ref → reference',{exact:true})).toBeVisible();
  await preview.getByLabel('Show migration rows').selectOption('incomplete');
  await expect(preview.getByText(/Line 6 · P-B · pet · Incomplete evidence/)).toBeVisible();
  await expect(preview.getByText(/Line 2 · H-A/)).toHaveCount(0);
  await preview.getByRole('button',{name:'Clear preview'}).click();
  await expect(preview).toHaveCount(0);
  expect(records).toHaveLength(1);
  expect(network).toBe(0);
  page.off('request',count);
});

test('pet authenticated staff without manager capability cannot open the migration desk',async({page})=>{
  await openFixture(page,'pet',[row('existing','household','Existing synthetic household','active',{})],
    {userId:'synthetic-worker',manager:false});
  await expect(page.getByRole('button',{name:'Set up first visit',exact:true})).toBeVisible();
  await expect(page.getByLabel('Private Pet migration preview')).toHaveCount(0);
});

test('pet manager explicitly issues one next package cycle with no credit rollover',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('package','visit_package','July cycle','issued',{petId:'pet',credits:3,noShowPolicy:'consume',
      serviceType:'training',validFrom:'2027-07-01',validThrough:'2027-07-31'})];
  await openFixture(page,'pet',records);
  const wallet=page.getByRole('region',{name:'Pet visit packages'});
  let desk=wallet.getByLabel('Renew July cycle');
  await desk.getByText('Review next package cycle',{exact:true}).click();
  const draft=desk.getByRole('form',{name:'Draft renewal for July cycle'});
  await draft.getByLabel('Next package name').fill('August cycle');
  await draft.getByLabel('New cycle credits').fill('2');
  await draft.getByLabel('Next cycle starts').fill('2027-08-01');
  await draft.getByLabel('Next cycle ends').fill('2027-08-31');
  await draft.getByRole('button',{name:'Preview next cycle'}).click();
  const summary=desk.getByRole('article',{name:'August cycle renewal'});
  await expect(summary.getByText(/2 new credits/)).toBeVisible();
  await expect(summary.getByText(/No-show credit: consumed/)).toBeVisible();
  expect(records.filter(item=>item.kind==='visit_package')).toHaveLength(1);
  const original=structuredClone(records.find(item=>item.kind==='package_renewal')!.data);
  await summary.getByRole('button',{name:'Pause renewal',exact:true}).click();
  await expect(summary.getByRole('button',{name:'Resume renewal review'})).toBeVisible();
  await expect(summary.getByRole('button',{name:'Approve and issue successor'})).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  expect(records.filter(item=>item.kind==='visit_package')).toHaveLength(1);
  expect(records.find(item=>item.kind==='package_renewal')?.data).toEqual(original);
  await summary.getByRole('button',{name:'Resume renewal review'}).click();
  await expect(summary.getByRole('button',{name:'Approve and issue successor'})).toBeVisible();
  expect(records.filter(item=>item.kind==='visit_package')).toHaveLength(1);
  expect(records.find(item=>item.kind==='package_renewal')?.data).toEqual(original);
  page.once('dialog',dialog=>void dialog.accept());
  await summary.getByRole('button',{name:'Approve and issue successor'}).click();
  await expect(wallet.getByRole('article').getByText('August cycle',{exact:true})).toBeVisible();
  await expect(wallet.getByRole('article').getByText('July cycle',{exact:true})).toBeVisible();
  expect(records.filter(item=>item.kind==='visit_package').map(item=>[item.title,item.data.credits]))
    .toEqual([['July cycle',3],['August cycle',2]]);
  const approved=records.find(item=>item.kind==='package_renewal')!;
  const successor=records.find(item=>item.kind==='visit_package'&&item.title==='August cycle')!;
  expect(approved.status).toBe('approved');
  const checkedFrom=structuredClone(records);
  let attempts=0;
  await page.route('**/industry-operations/renewal-receipt?*',async route=>{
    const request=route.request(),query=new URL(request.url()).searchParams;
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-tenant-id']).toBe('tenant-sample');
    expect(Object.fromEntries(query)).toEqual({packageId:'package',renewalId:approved.id,
      expectedVersion:String(approved.version),expectedStatus:'approved',includeCurrent:'1'});
    attempts++;
    const creditBalance=attempts===2?{state:'unverified',packageId:successor.id,packageVersion:1}:
      {state:'verified',packageId:attempts===1?'same-version-wrong-package':successor.id,packageVersion:1,
        asOf:'2027-07-13',unallocated:1,reserved:1,consumed:0};
    return route.fulfill({json:{state:'issued',packageId:'package',renewalId:approved.id,renewalVersion:approved.version,
      successorPackageId:successor.id,credits:2,validFrom:'2027-08-01',validThrough:'2027-08-31',creditBalance}});
  });
  await desk.getByText('Review next package cycle',{exact:true}).click();
  const balance=summary.getByRole('button',{name:'Check successor credit balance'});
  await balance.click();
  await expect(summary.getByRole('status')).toContainText('exact successor balance could not be verified');
  await expect(summary.getByText(/unallocated/)).toHaveCount(0);
  await balance.click();
  await expect(summary.getByRole('status')).toContainText('Current balance unavailable');
  await expect(summary.getByText(/unallocated/)).toHaveCount(0);
  await balance.click();
  await expect(summary.getByRole('status')).toContainText('2 originally issued · 1 unallocated · 1 reserved · 0 consumed');
  expect(attempts).toBe(3);
  expect(records).toEqual(checkedFrom);
});

test('pet private weekly series previews dates then edits only one confirmed occurrence',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'assigned-account',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    row('room','pet_room','Quiet studio','available',{roomLabel:'Quiet studio',capacity:1,turnaroundMinutes:15}),
    row('package','visit_package','June package','issued',{petId:'pet',credits:2,noShowPolicy:'release',serviceType:'training',
      validFrom:'2027-06-01',validThrough:'2027-06-15'})];
  await openFixture(page,'pet',records);
  const desk=page.getByRole('region',{name:'Weekly private visit planner'});
  await desk.getByRole('button',{name:'Plan weekly private visits'}).click();
  const form=desk.getByRole('form',{name:'Preview a private visit series'});
  await form.getByLabel('Series label').fill('Private weekly lesson');
  await form.getByLabel('Series pet').selectOption('pet');
  await form.getByLabel('Series qualified worker').selectOption('worker');
  await form.getByLabel('Series room').selectOption('room');
  await form.getByLabel('Optional series credits').selectOption('package');
  await form.getByLabel('First private visit date').fill('2027-06-06');
  await form.getByLabel('Weekly visit time').fill('08:30');
  await form.getByLabel('Total private visits').fill('2');
  await form.getByLabel('Series time zone').fill('America/New_York');
  await form.getByRole('button',{name:'Preview private dates'}).click();
  const preview=desk.getByRole('article',{name:'Private weekly lesson private series'});
  await expect(preview.getByText('2027-06-13 at 08:30',{exact:true})).toBeVisible();
  expect(records.filter(item=>item.kind==='service_booking')).toHaveLength(0);
  await preview.getByRole('button',{name:'Confirm all private visits'}).click();
  await expect(preview.getByText(/Published/)).toBeVisible();
  await page.getByLabel('Agenda date').fill('2027-06-06');
  const first=page.getByRole('article',{name:'Private weekly lesson',exact:true});
  await expect(first.getByText(/originally 2027-06-06/)).toBeVisible();
  await first.getByRole('button',{name:'Reschedule'}).click();
  await first.getByLabel('New visit date').fill('2027-06-07');
  await first.getByRole('button',{name:'Save new time'}).click();
  await expect(page.getByLabel('Agenda date')).toHaveValue('2027-06-07');
  await expect(first.getByText(/originally 2027-06-06/)).toBeVisible();
  expect(records.filter(item=>item.kind==='service_booking').map(item=>[item.data.date,item.data.packageId]))
    .toEqual([['2027-06-07','package'],['2027-06-13','package']]);
});

test('pet manager reviews a missed group class then issues exactly one uncharged makeup seat',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('source','group_class','Leash foundations','completed',{classLabel:'Leash foundations',date:'2027-11-21',startTime:'14:00',duration:45,capacity:4}),
    row('target','group_class','Leash foundations','open',{classLabel:'Leash foundations',date:'2027-11-28',startTime:'14:00',duration:45,capacity:1}),
    row('unrelated','group_class','Rally obstacles','open',{classLabel:'Rally obstacles',date:'2027-11-28',startTime:'16:00',duration:45,capacity:1}),
    row('missed','class_enrollment','Class reservation','no_show',{classId:'source',petId:'pet'}),
    row('other-pet','pet_profile','Maple','active',{householdId:'house',species:'Dog'}),
    row('other-source','group_class','Rally obstacles','completed',{classLabel:'Rally obstacles',date:'2027-11-20',startTime:'16:00'}),
    row('other-missed','class_enrollment','Class reservation','no_show',{classId:'other-source',petId:'other-pet'})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Private class makeup review');
  await desk.getByText('Group class makeups',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Review a makeup seat'});
  const observed:string[]=[];
  page.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/industry-operations'))observed.push(request.method());});
  const search=form.getByRole('searchbox',{name:'Find a missed seat'});
  await search.fill('  LEASH  2027-11-21  moss ',{timeout:3500});
  const original=form.getByLabel('Original missed seat'),replacement=form.getByLabel('Later matching class');
  await expect(original.getByRole('option',{name:/Maple/})).toHaveCount(0);
  await original.selectOption('missed');
  await expect(replacement.getByRole('option',{name:/Rally obstacles/})).toHaveCount(0);
  await replacement.selectOption('target');
  await search.fill('no-such-makeup');
  await expect(form.getByText('No other eligible missed seats match.',{exact:true})).toBeVisible();
  await expect(original).toHaveValue('missed');
  await expect(replacement).toHaveValue('target');
  await search.fill('MAPLE');
  await expect(original.getByRole('option',{name:/Maple/})).toHaveCount(1);
  await expect(original).toHaveValue('missed');
  await expect(replacement).toHaveValue('target');
  expect(observed).toEqual([]);
  await form.getByRole('button',{name:'Save makeup review'}).click();
  const proof=desk.getByRole('article',{name:'Leash foundations makeup'});
  await expect(proof.getByText(/no seat held/)).toBeVisible();
  expect(records.filter(item=>item.kind==='class_enrollment'&&item.data.classId==='target')).toHaveLength(0);
  page.once('dialog',dialog=>void dialog.accept());
  await proof.getByRole('button',{name:'Approve makeup seat'}).click();
  await expect(proof.getByText(/Makeup was issued/)).toBeVisible();
  const target=page.getByRole('article',{name:'Leash foundations',exact:true}).filter({hasText:'2027-11-28'});
  await target.getByRole('button',{name:'Show class roster'}).click();
  await expect(target.getByText('Moss · Reserved',{exact:true})).toBeVisible();
  expect(records.filter(item=>item.kind==='class_enrollment'&&item.data.classId==='target').map(item=>item.data))
    .toEqual([{classId:'target',petId:'pet'}]);
  expect(records.find(item=>item.id==='missed')?.status).toBe('no_show');
});

test('Pet manager sees an elapsed makeup was not issued on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('pet','pet_profile','Moss','active',{}),
    row('source','group_class','Leash foundations','completed',{classLabel:'Leash foundations',date:'2027-11-21',startTime:'14:00'}),
    row('target','group_class','Leash foundations','open',{classLabel:'Leash foundations',date:'2027-11-22',startTime:'14:00'}),
    row('missed','class_enrollment','Class reservation','no_show',{classId:'source',petId:'pet'}),
    row('makeup-elapsed','class_makeup','Class makeup review','draft',{classLabel:'Leash foundations',
      petId:'pet',targetClassId:'target',sourceEnrollmentId:'missed',sourceDate:'2027-11-21',targetDate:'2027-11-22'}),
  ];
  await openFixture(page,'pet',records);
  const attempts:unknown[]=[];
  await page.route('**/industry-operations/makeup-elapsed',async r=>{
    expect(r.request().method()).toBe('PATCH');
    attempts.push(r.request().postDataJSON());
    return r.fulfill({status:409,json:{error:'Issue a makeup only for a verified upcoming class. No seat was reserved.'}});
  });
  const desk=page.getByLabel('Private class makeup review');
  await desk.getByText('Group class makeups',{exact:true}).click();
  await expect(desk.getByText(/Approval requires a verified upcoming start/)).toBeVisible();
  const proof=desk.getByRole('article',{name:'Leash foundations makeup'});
  page.once('dialog',dialog=>void dialog.accept());
  await proof.getByRole('button',{name:'Approve makeup seat'}).click();
  await expect(page.getByRole('alert').filter({hasText:'No seat was reserved.'})).toBeVisible();
  await expect(proof.getByText(/no seat held/)).toBeVisible();
  await expect(proof.getByText(/Makeup was issued/)).toHaveCount(0);
  expect(attempts).toEqual([{status:'approved',expectedVersion:1}]);
  expect(records.filter(item=>item.kind==='class_enrollment'&&item.data.classId==='target')).toHaveLength(0);
});

async function exerciseUnusedMakeupCancellation(page:Page,wrongReceipt:boolean){
  await page.setViewportSize({width:390,height:844});
  const date='2027-10-12';
  const records=[
    row('first','group_class','Course','completed',{classLabel:'Course',date:'2027-10-01',capacity:1}),
    row('second','group_class','Course','open',{classLabel:'Course',date,startTime:'09:00',capacity:1}),
    row('source','class_enrollment','Missed seat','no_show',{classId:'first',petId:'pet'}),
    row('reserved','class_enrollment','Makeup class reservation','reserved',{classId:'second',petId:'pet'}),
    row('standby','class_waitlist','Standby entry','queued',{classId:'second',petId:'pet2',queuePosition:1}),
    row('review','class_makeup','Makeup approval','approved',{petId:'pet',classLabel:'Course',sourceDate:'2027-10-01',
      targetDate:date,sourceClassId:'first',targetClassId:'second',sourceEnrollmentId:'source',enrollmentId:'reserved'}),
  ];
  const commands:unknown[]=[];
  page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/industry-operations'))commands.push(req.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,makeupCancelWrongReceipt:wrongReceipt});
  const desk=page.getByLabel('Private class makeup review');
  await desk.getByText('Group class makeups',{exact:true}).click();
  const review=desk.getByRole('article',{name:'Course makeup'});
  await review.getByRole('button',{name:'Review unused cancellation'}).click();
  const form=review.getByRole('form',{name:'Cancel exact unused makeup'});
  await form.getByLabel('Cancellation reason').selectOption('internal_scheduling_change');
  await form.getByRole('button',{name:'Cancel unused makeup seat'}).click();
  expect(commands).toHaveLength(0);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Cancel unused makeup seat'}).click();
  if(wrongReceipt){
    await expect(page.getByRole('alert').filter({hasText:'The exact saved record could not be verified'})).toBeVisible({timeout:3500});
    await expect(review.getByText('Unused makeup cancelled.',{exact:false})).toHaveCount(0);
    await expect(form.getByRole('button',{name:'Cancel unused makeup seat'})).toBeDisabled();
    expect(commands).toHaveLength(1);
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
  }
  await expect(review.getByRole('status')).toContainText('No replacement entitlement was created.');
  expect(commands).toEqual([{kind:'class_makeup_cancel',title:'Unused makeup cancellation receipt',status:'recorded',
    data:{makeupId:'review',makeupVersion:1,enrollmentId:'reserved',enrollmentVersion:1,classVersion:1,
      reason:'internal_scheduling_change',managerVerified:true}}]);
  expect(records.find(row=>row.id==='source')).toMatchObject({status:'no_show',version:1});
  expect(records.find(row=>row.id==='standby')).toMatchObject({status:'queued',version:1});
  expect(records.find(row=>row.id==='reserved')).toMatchObject({status:'cancelled',version:2});
  await expect(review.getByRole('button',{name:'Review unused cancellation'})).toHaveCount(0);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
}

test('Pet manager cancels an exact unused makeup seat on a phone without reissue',async({page})=>{
  await exerciseUnusedMakeupCancellation(page,false);
});

test('Pet makeup cancellation waits for the exact released seat after a mismatched receipt',async({page})=>{
  await exerciseUnusedMakeupCancellation(page,true);
});

test('pet partial-day worker exception shows straddling visits but preserves adjacent appointments',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const assigned=(id:string,title:string,startTime:string)=>row(id,'service_booking',title,'booked',
    {petId:'pet',workerQualificationId:'worker',staff:'Morgan',date:'2027-06-10',startTime,duration:30,location:'Studio'});
  const records=[row('house','household','Willow household','active',{}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'worker-account',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),
    assigned('cross','Straddling visit','09:45'),assigned('later','Adjacent visit','11:00')];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Worker time off');
  await desk.getByText('Worker time off',{exact:true}).click();
  await desk.getByLabel('Qualified worker').selectOption('worker');
  await desk.getByLabel('First day off').fill('2027-06-10');
  await desk.getByLabel('Block part of one day').check();
  await expect(desk.getByLabel('Last day off')).toHaveCount(0);
  await desk.getByLabel('Unavailable from local time').fill('10:00');
  await desk.getByLabel('Available again at local time').fill('11:00');
  await desk.getByLabel('Private scheduling note').fill('Private synthetic appointment');
  await desk.getByRole('button',{name:'Review assigned visits'}).click();
  const evidence=desk.getByRole('article',{name:'Morgan time off'});
  await expect(evidence.getByText(/10:00–11:00 local/)).toBeVisible();
  const conflicts=evidence.getByLabel('Current assigned visit conflicts');
  await expect(conflicts.getByText(/Straddling visit/)).toBeVisible();
  await expect(conflicts.getByText(/Adjacent visit/)).toHaveCount(0);
  await expect(evidence.getByRole('button',{name:'Activate time off'})).toBeDisabled();
  await page.getByLabel('Agenda date').fill('2027-06-10');
  await page.getByRole('article',{name:'Straddling visit',exact:true}).getByRole('button',{name:'Cancel visit'}).click();
  await page.getByRole('region',{name:'Review visit cancellation'}).getByRole('button',{name:'Confirm cancellation'}).click();
  await evidence.getByRole('button',{name:'Activate time off'}).click();
  await expect(evidence.getByText(/Blocked for assignments/)).toBeVisible();
  expect(records.find(item=>item.id==='later')?.status).toBe('booked');
});

test('pet manager approves internal graduation only after attendance and measured goal evidence',async({page})=>checkGraduation(page,false));
test('Pet phone withholds graduation success for a different measured visit until refresh',async({page})=>checkGraduation(page,true));
async function checkGraduation(page:Page,wrongWitness:boolean){
  await page.setViewportSize({width:390,height:844});
  const classes=['2027-11-14','2027-11-21'].map((date,index)=>row('class-'+index,'group_class','Graduation course','completed',
    {date,seriesId:'series',classLabel:'Graduation course',startTime:'17:15',duration:45,capacity:4}));
  const records=[row('house','household','Willow household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),
    row('series','class_series','Graduation course','published',{classLabel:'Graduation course',startsOn:'2027-11-14',sessions:2}),
    ...classes,...classes.map(item=>row('seen-'+item.id,'class_enrollment','Attendance','attended',{classId:item.id,petId:'moss'})),
    row('goal','training_goal','Steady lead work','achieved',{petId:'moss',goalLabel:'Steady lead work',targetPercent:80,minimumTrials:5}),
    row('measure','service_booking','Measurement visit','completed',{petId:'moss',date:'2027-10-26',startTime:'17:10',duration:45,
      staff:'Morgan',location:'Studio',trainingGoalId:'goal',observedAttempts:5,observedSuccesses:4,followUp:'Private staff note'}),
    row('partial','class_graduation','Earlier review','draft',{petId:'birch',petLabel:'Birch',seriesId:'series',seriesLabel:'Graduation course',
      attendance:'[{"date":"2027-11-14","state":"no_attendance"},{"date":"2027-11-21","state":"open"}]',attendedCount:0,requiredCount:2,
      goalLabel:'A different goal',targetPercent:80,minimumTrials:5,metRequirements:false})];
  await openFixture(page,'pet',records,wrongWitness?{userId:'synthetic-manager',manager:true,graduationWrongWitness:true}:undefined);
  const desk=page.getByLabel('Private class graduation review');
  await desk.getByText('Class graduation review',{exact:true}).click();
  const blocked=desk.getByRole('article',{name:'Birch graduation'});
  await expect(blocked.getByText(/Incomplete evidence/)).toBeVisible();
  await expect(blocked.getByRole('button',{name:'Approve graduation'})).toBeDisabled();
  const form=desk.getByRole('form',{name:'Review class graduation'});
  await form.getByLabel('Graduation pet').selectOption('moss');
  await form.getByLabel('Published series').selectOption('series');
  await form.getByLabel('Measurable goal').selectOption('goal');
  await form.getByRole('button',{name:'Review graduation evidence'}).click();
  const reviewed=desk.getByRole('article',{name:'Moss graduation'});
  await expect(reviewed.getByText('2 of 2 sessions closed with attendance.')).toBeVisible();
  await expect(reviewed.getByText(/4 of 5 successful in a qualifying completed visit/)).toBeVisible();
  await expect(reviewed.getByText(/Private staff note/)).toHaveCount(0);
  await reviewed.getByRole('button',{name:'Approve graduation'}).click();
  let confirm=reviewed.getByRole('region',{name:'Confirm this graduation'});
  await expect(confirm).toContainText('Moss · Graduation course',{timeout:3500});
  await expect(confirm).toContainText('Nothing is sent to the household.');
  expect(records.filter(item=>item.kind==='class_graduation'&&item.status==='approved')).toEqual([]);
  await confirm.getByRole('button',{name:'Cancel approval'}).click();
  await expect(confirm).toHaveCount(0);
  expect(records.filter(item=>item.kind==='class_graduation'&&item.status==='approved')).toEqual([]);
  await reviewed.getByRole('button',{name:'Approve graduation'}).click();
  confirm=reviewed.getByRole('region',{name:'Confirm this graduation'});
  await confirm.getByRole('button',{name:'Confirm graduation approval'}).click();
  if(wrongWitness){
    await expect(page.getByRole('alert').filter({hasText:'The exact saved record could not be verified.'})).toBeVisible();
    await expect(reviewed.getByText(/Graduation approved/)).toHaveCount(0);
    await expect(reviewed.getByRole('button',{name:'Approve graduation',exact:true})).toBeDisabled();
    const observed=page.waitForResponse(response=>response.request().method()==='GET'&&
      new URL(response.url()).pathname.endsWith('/pet-service-manager/industry-operations')&&response.ok());
    await desk.getByRole('button',{name:'Refresh graduation evidence',exact:true}).click();
    const refreshed=await (await observed).json();
    expect(refreshed.records.find((record:Row)=>record.kind==='class_graduation'&&record.data.petId==='moss')).toMatchObject({
      status:'approved',version:2,data:{goalVisitId:'measure'},
    });
    await expect(desk).toHaveJSProperty('open',true);
  }
  await expect(reviewed.getByText(/Graduation approved/)).toBeVisible();
  expect(records.filter(item=>item.kind==='class_graduation'&&item.status==='approved').map(item=>item.data.petId)).toEqual(['moss']);
  expect(records.find(item=>item.kind==='class_graduation'&&item.data.petId==='moss')?.version).toBe(2);
  await expect(reviewed.getByRole('button',{name:'Approve graduation'})).toHaveCount(0);
}

test('pet room planning report distinguishes reserved, turnaround and released seat-minutes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const appointment=(id:string,status:string,startTime:string,duration:number,roomId='room',petId='pet')=>row(id,'service_booking','Private fixture booking '+id,status,
    {petId,roomId,date:'2027-06-10',startTime,duration,staff:'Private staff identity',
      instruction:'Private room report note',location:'Private visit address'});
  const records=[row('house','household','Willow household','active',{}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('another-pet','pet_profile','Willow','active',{householdId:'house',species:'Dog'}),
    row('room','pet_room','Managed planning room','available',{roomLabel:'Managed planning room',capacity:2,turnaroundMinutes:10}),
    row('incomplete','pet_room','Room with incomplete evidence','available',{roomLabel:'Room with incomplete evidence',capacity:1,turnaroundMinutes:0}),
    appointment('booked','booked','09:00',30),appointment('arrived','arrived','09:25',20),
    appointment('completed','completed','09:40',30),appointment('cancelled','cancelled','09:15',30),
    appointment('noshow','no_show','08:50',20),
    {...appointment('unverified-link','completed','09:05',15,'incomplete','another-pet'),version:Number.NaN},appointment('unknown','booked','unverified',20,'incomplete','another-pet')];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Managed room usage report');
  await desk.getByText('Managed room usage',{exact:true}).click();
  await desk.getByLabel('Report room').selectOption('room');
  await desk.getByLabel('Usage from date').fill('2027-06-10');
  await desk.getByLabel('Usage through date').fill('2027-06-10');
  await desk.getByLabel('Daily window ends').fill('10:00');
  const evidence=desk.getByRole('region',{name:'Room usage evidence'});
  await expect(evidence.getByText('70 scheduled + 20 turnaround seat-minutes')).toBeVisible();
  await expect(evidence.getByText('Peak room load: 2 of 2 places.')).toBeVisible();
  await expect(evidence.getByText('30 seat-minutes not reserved in the selected window.')).toBeVisible();
  await expect(evidence.getByText('1 booked · 1 checked in · 1 completed · 1 cancelled · 1 no-show').first()).toBeVisible();
  await expect(evidence.getByText(/Private fixture booking|Private staff identity/)).toHaveCount(0);
  await evidence.getByText('2027-06-10 · 70 scheduled · 20 turnaround',{exact:true}).click();
  const block=evidence.getByRole('article',{name:'Private fixture booking booked room block'});
  await expect(block.getByText(/Booked · 09:00–09:30 · 30 service min/)).toBeVisible();
  await expect(block.getByText('Turnaround to 09:40 · 10 min in this window.')).toBeVisible();
  await expect(block.getByText(/at configured capacity for 10 min/)).toBeVisible();
  const dayView=evidence.getByLabel('Show room usage days');
  await dayView.selectOption('attention');
  await expect(evidence.getByText('No dated room records match this view.')).toBeVisible();
  await expect(block).toBeHidden();
  await expect(evidence.getByText('Peak room load: 2 of 2 places.')).toBeVisible();
  await dayView.selectOption('held');
  await expect(block).toBeVisible();
  await expect(evidence.getByRole('article',{name:/cancelled room block|noshow room block/})).toHaveCount(0);
  await expect(evidence.getByText(/Private staff identity|Private room report note|Private visit address/)).toHaveCount(0);
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  const petFilter=agenda.getByRole('combobox',{name:'Pet filter',exact:true});
  const search=agenda.getByRole('searchbox',{name:'Find a visit',exact:true});
  // A search-only filter can hide the verified appointment, even after all
  // structured filters are cleared.
  await search.fill('unrelated day-care visit');
  await expect(agenda.getByRole('article',{name:'Private fixture booking booked',exact:true})).toHaveCount(0);
  await block.getByRole('button',{name:'Inspect in visit agenda'}).click();
  await expect(search).toHaveValue('');
  await expect(agenda.getByRole('article',{name:'Private fixture booking booked',exact:true})).toBeFocused();

  await petFilter.selectOption('another-pet');
  await block.getByRole('button',{name:'Inspect in visit agenda'}).click();
  await expect(petFilter).toHaveValue('');
  const target=page.getByRole('region',{name:'Visit agenda'}).getByRole('article',{name:'Private fixture booking booked',exact:true});
  await expect(target).toBeFocused();
  await expect(page.getByRole('form',{name:'Reschedule visit'})).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await desk.getByLabel('Report room').selectOption('incomplete');
  await expect(evidence.getByRole('alert')).toHaveText(/Unverified room records: 1/);
  await expect(dayView).toHaveValue('all');
  await dayView.selectOption('attention');
  await expect(evidence.getByRole('status')).toContainText('Days shown: 1 of 1');
  await expect(evidence.getByText(/seat-minutes not reserved/)).toHaveCount(0);
  await search.fill('keep this filter');
  await evidence.getByText('2027-06-10 · 15 scheduled · 0 turnaround',{exact:true}).click();
  const incomplete=evidence.getByRole('article',{name:'Private fixture booking unverified-link room block'});
  await expect(incomplete).toBeVisible();
  await expect(incomplete.getByRole('button',{name:'Inspect in visit agenda'})).toHaveCount(0);
  await expect(search).toHaveValue('keep this filter');
  await expect(agenda.getByRole('article',{name:'Private fixture booking unverified-link',exact:true})).toHaveCount(0);
  expect(writes).toEqual([]);
  await openFixture(page,'pet',records,{userId:'synthetic-staff',manager:false});
  await expect(page.getByLabel('Managed room usage report')).toHaveCount(0);
});

test('Pet manager inbox separates matching and stale practice drafts without household acknowledgement',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-12-01';
  const snapshot={date,petId:'pet',ownerSummary:'Previously shared report',homeworkEditionId:'edition',homeworkRevisionSnapshot:1,
    homeworkLabelSnapshot:'Quiet doorway',homeworkInstructionsSnapshot:'One calm step.',followUp:'Private staff note never shown in the inbox'};
  const frozen={visitVersion:1,visitDate:date,petLabel:'Moss',homeworkEditionId:'edition',homeworkRevision:1,
    homeworkLabel:'Quiet doorway',practiceInstructions:'One calm step.'};
  const current=row('visit-current','service_booking','Completed visit','completed',snapshot);
  const stale={...row('visit-stale','service_booking','Completed visit','completed',snapshot),version:2};
  const records=[row('pet','pet_profile','Moss','active',{}),current,stale,
    row('a-stale-draft','homework_handoff','Internal practice handoff review','draft',{...frozen,reviewRevision:2,visitId:stale.id}),
    row('b-current-draft','homework_handoff','Internal practice handoff review','draft',{...frozen,reviewRevision:1,visitId:current.id}),
    row('previous','homework_handoff','Internal practice handoff review','withdrawn',{...frozen,reviewRevision:0,visitId:stale.id})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Internal practice handoff desk');
  await desk.getByText('Practice handoff acknowledgement',{exact:true}).click();
  const queue=desk.getByRole('region',{name:'Practice reviews needing action'});
  await expect(queue.getByText(/Household acknowledgement and completion are not tracked/)).toBeVisible();
  await expect(queue.getByText(/Private staff note|Previously shared report|review 0/)).toHaveCount(0);
  const blocked=queue.getByText(/Do not acknowledge this draft/).locator('..');
  const writes:string[]=[];
  page.on('request',req=>{if(req.method()==='PATCH')writes.push(new URL(req.url()).pathname);});
  await blocked.getByRole('button',{name:'Open exact review'}).click();
  const staleReview=desk.getByRole('article',{name:'Quiet doorway handoff revision 2'});
  await expect(staleReview).toBeFocused();
  await expect(staleReview.getByRole('button',{name:'Acknowledge exact practice internally'})).toBeDisabled();
  expect(writes).toEqual([]);
  page.once('dialog',dialog=>void dialog.accept());
  await staleReview.getByRole('button',{name:'Void practice review'}).click();
  await expect(staleReview.getByText('Review voided')).toBeVisible();
  await expect(queue.getByRole('button',{name:'Open exact review'})).toHaveCount(1);
  await queue.getByRole('button',{name:'Open exact review'}).click();
  const exact=desk.getByRole('article',{name:'Quiet doorway handoff revision 1'});
  await expect(exact).toBeFocused();
  page.once('dialog',dialog=>void dialog.accept());
  await exact.getByRole('button',{name:'Acknowledge exact practice internally'}).click();
  await expect(exact.getByText('Internally acknowledged · not sent')).toBeVisible();
  await expect(queue).toHaveCount(0);
  expect(writes.map(path=>path.split('/').at(-1))).toEqual(['a-stale-draft','b-current-draft']);
  expect(records.find(row=>row.id===current.id)).toEqual(current);
  expect(records.find(row=>row.id===stale.id)).toEqual(stale);
  await openFixture(page,'pet',records,{userId:'synthetic-staff',manager:false});
  await expect(desk).toHaveCount(0);
});

test('pet manager retains an exact practice acknowledgement without claiming owner receipt',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling details'}),
    row('completed','service_booking','Training visit','completed',{petId:'pet',date:'2027-12-01',startTime:'10:00',
      duration:45,staff:'Morgan',location:'Private location',followUp:'Private staff note',careOutcome:'as_planned',ownerSummary:'Owner report.',
      homeworkEditionId:'edition-one',homeworkRevisionSnapshot:1,homeworkLabelSnapshot:'Calm doorway',
      homeworkInstructionsSnapshot:'Take one calm step.',homeworkVideoSnapshot:'https://vimeo.com/123456'}),
    row('edition-two','homework_edition','Calm doorway','approved',{topic:'doorway',revision:2,label:'Calm doorway',
      instructions:'Take two calm steps.',video:'https://vimeo.com/654321'})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Internal practice handoff desk');
  await desk.getByText('Practice handoff acknowledgement',{exact:true}).click();
  const form=desk.getByRole('form',{name:'Review a practice handoff'});
  await form.getByLabel('Review completed practice visit').selectOption('completed');
  await form.getByRole('button',{name:'Record internal review draft'}).click();
  const review=desk.getByRole('article',{name:'Calm doorway handoff revision 1'});
  await expect(review.getByText('Calm doorway · exact practice edition 1')).toBeVisible();
  await expect(review.getByRole('button',{name:'Download internal acknowledgement'})).toHaveCount(0);
  page.once('dialog',dialog=>void dialog.accept());
  await review.getByRole('button',{name:'Acknowledge exact practice internally'}).click();
  await expect(review.getByText('Internally acknowledged · not sent')).toBeVisible();
  let unexpectedDownloads=0;
  const countDownload=()=>{unexpectedDownloads++;};
  page.on('download',countDownload);
  await page.route('**/practice-export-scope?*',async route=>{
    const query=new URL(route.request().url()).searchParams;
    expect(query.get('expectedVersion')).toBe('2');
    await route.fulfill({status:404,json:{error:'Superseded fixture'}});
  },{times:1});
  await review.getByRole('button',{name:'Download internal acknowledgement'}).click();
  await expect(desk.getByRole('alert')).toContainText('could not be reverified');
  expect(unexpectedDownloads).toBe(0);
  page.off('download',countDownload);
  const [file]=await Promise.all([page.waitForEvent('download'),review.getByRole('button',{name:'Download internal acknowledgement'}).click()]);
  const chunks:Buffer[]=[];
  for await(const chunk of await file.createReadStream())chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString('utf8')).toBe([
    'Internal acknowledgement of practice handoff','Not evidence of owner receipt, acceptance, or completion.',
    'Pet: Moss','Visit date: 2027-12-01','Internal review revision: 1',
    'Approved practice: Calm doorway (edition 1)','Manager acknowledged at: 2027-12-02T12:00:00.000Z (UTC)',
    '','Take one calm step.','Public video reference: https://vimeo.com/123456','',
  ].join('\n'));
  await review.getByLabel('Withdrawal reason').selectOption('record_error');
  await review.getByRole('button',{name:'Withdraw acknowledgement',exact:true}).click();
  await expect(review.getByText('Acknowledgement withdrawn')).toBeVisible();
  await expect(review.getByRole('button',{name:'Download internal acknowledgement'})).toHaveCount(0);
  await expect(review.getByText(/Manager acknowledged at/)).toBeVisible();
  expect(records.find(item=>item.id==='completed')?.version).toBe(1);
});


for(const changed of [false,true]) test('Pet manager downloads a separate owner-safe practice correction on a phone '+(changed?'after changed edition':'without changed edition'),async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-12-01';
  const records=[
    row('original','homework_edition','Practice','approved',{topic:'practice',label:'Practice',revision:1,
      instructions:'Original historical instructions',video:''}),
    row('corrected','homework_edition','Practice','approved',{topic:'practice',label:'Practice',revision:2,
      instructions:'Start with one slow step.',video:'https://vimeo.com/123456'}),
    row('visit','service_booking','Private visit','completed',{petId:'pet',date,startTime:'09:00',duration:30,ownerSummary:'PRIVATE summary',
      followUp:'PRIVATE internal notes',homeworkEditionId:'original',homeworkInstructionsSnapshot:'Original historical instructions'}),
    row('handoff','homework_handoff','Internal handoff','withdrawn',{visitId:'visit',visitVersion:1,petLabel:'Synthetic Moss',visitDate:date,
      reviewRevision:1,homeworkEditionId:'original',homeworkRevision:1,homeworkLabel:'Practice',practiceInstructions:'Original historical instructions',
      publicVideo:'',withdrawalReason:'record_error',acknowledgedAt:'2027-12-01T12:00:00Z',withdrawnAt:'2027-12-01T12:15:00Z'}),
  ];
  const writes:unknown[]=[];
  page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/industry-operations'))writes.push(req.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Internal practice handoff desk');
  await desk.getByText('Practice handoff acknowledgement',{exact:true}).click();
  const handoff=desk.getByRole('article',{name:'Practice handoff revision 1'});
  await expect(handoff).toContainText('Original historical instructions');
  await handoff.getByRole('button',{name:'Review practice correction'}).click();
  const form=handoff.getByRole('form',{name:'Correct completed practice handoff'});
  await expect(form).toContainText('Start with one slow step.');
  await form.getByRole('button',{name:'Record practice correction'}).click();
  expect(writes).toHaveLength(0);
  await form.getByRole('checkbox').check();
  if(changed){
    records.push(row('corrected-new','homework_edition','Practice','approved',{topic:'practice',label:'Practice',revision:3,instructions:'Start with two slow steps.',video:''}));
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    // A current refresh may close the review. Reopen it if necessary, but never inherit consent.
    if(!await form.isVisible())await handoff.getByRole('button',{name:'Review practice correction'}).click();
    await expect(form).toContainText('Start with two slow steps.');
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    await form.getByRole('button',{name:'Record practice correction'}).click();
    expect(writes).toHaveLength(0);
    await form.getByRole('checkbox').check();
  }
  await form.getByRole('button',{name:'Record practice correction'}).click();
  await expect(handoff.getByRole('status')).toContainText('The original remains historical and nothing was sent.');
  expect(writes).toEqual([{kind:'homework_correction',title:'Practice correction addendum',status:'recorded',data:{visitId:'visit',
    visitVersion:1,handoffId:'handoff',handoffVersion:1,editionId:changed?'corrected-new':'corrected',editionVersion:1,reason:'incorrect_practice',managerVerified:true}}]);
  const download=page.waitForEvent('download');
  await handoff.getByRole('button',{name:'Download practice correction addendum'}).click();
  const file=await download;
  const body=await readFile((await file.path())!,'utf-8');
  expect(body).toContain(changed?'Start with two slow steps.':'Start with one slow step.');
  expect(body).toContain('Original edition: 1 · corrected edition: '+(changed?3:2));
  expect(body).not.toMatch(/PRIVATE|Original historical instructions/);
  expect(records.find(row=>row.id==='visit')).toMatchObject({version:1,status:'completed',data:{homeworkEditionId:'original'}});
  expect(await handoff.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet same-day drop-in is a compact manager attendance form at phone size',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const start=new Date(Date.now()-60_000).toISOString(),date=start.slice(0,10);
  const data={classLabel:'Drop-in clinic',date,startTime:start.slice(11,16),startsAtUtc:start,timeZone:'UTC',duration:45,capacity:1};
  const rows=[
    row('house','household','Sample Household','active',{handoff:''}),
    row('pet','pet_profile','Sample Moss','active',{householdId:'house',species:'Dog',handling:''}),
    row('active','group_class','Drop-in clinic','open',data),
    row('future','group_class','Future clinic','open',{...data,classLabel:'Future clinic',startsAtUtc:new Date(Date.now()+86400000).toISOString()}),
    row('qualified','worker_qualification','Morgan','qualified',{effectiveFrom:date,validThrough:date,workerId:'morgan'}),
  ];
  await openFixture(page,'pet',rows,{userId:'manager',manager:true});
  const desk=page.getByRole('region',{name:'Group class desk'});
  const current=desk.getByRole('article',{name:'Drop-in clinic'});
  await current.getByRole('button',{name:'Show class roster'}).click();
  const form=current.getByRole('form',{name:'Record same-day class drop-in'});
  await form.getByLabel('Drop-in pet').selectOption('pet');
  await form.getByLabel('Qualified worker').selectOption('qualified');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record attendance'}).click();
  await expect(current.getByText('Sample Moss · Attended · Drop-in')).toBeVisible();
  await expect(current.getByText('0 seat(s) available',{exact:false})).toBeVisible();
  expect(rows.find(r=>r.kind==='class_drop_in')!.data).toEqual({classId:'active',petId:'pet',qualificationId:'qualified',date});
  const future=desk.getByRole('article',{name:'Future clinic'});
  await future.getByRole('button',{name:'Show class roster'}).click();
  await expect(future.getByRole('form',{name:'Record same-day class drop-in'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('Pet agenda opens exact eligibility exception and withholds stale or similar visits on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-04-09';
  const visit=row('exact-booking','service_booking','Selected appointment','booked',{date,startTime:'10:00',duration:45,staff:'Morgan'});
  const rows:Row[]=[visit];
  await openFixture(page,'pet',rows,{userId:'manager',manager:true});
  let version=2,checks=0;
  await page.route('**/eligibility-desk?*',async route=>{
    const req=route.request(),query=new URL(req.url()).searchParams;
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-tenant-id']).toBe('tenant-sample');
    expect(Object.fromEntries(query)).toEqual({start:date,days:'1'});
    checks++;
    const base={date,pet:'Moss',localTime:'10:00',validThrough:date,code:'expiring_after_visit',reviewed:null};
    await route.fulfill({json:{start:date,through:date,complete:true,items:[
      {...base,visitId:'decoy-booking',visitVersion:1,proof:'b'.repeat(64)},
      {...base,visitId:'exact-booking',visitVersion:version,proof:'a'.repeat(64)},
    ]}});
  });
  await page.getByLabel('Agenda date').fill(date);
  await page.getByRole('article',{name:'Selected appointment'}).getByRole('button',{name:'Review this visit’s eligibility'}).click();
  const desk=page.getByRole('region',{name:'Private service eligibility queue'});
  await expect(desk).toBeFocused();
  await expect(desk.getByLabel('Review from')).toHaveValue(date);
  const check=desk.getByRole('button',{name:'Check selected appointment'});
  await check.click();
  await expect(desk.getByRole('status')).toContainText('No current exception matched this exact appointment version');
  await expect(desk.getByRole('button',{name:'Record review'})).toHaveCount(0);
  version=1;
  await check.click();
  const exact=desk.getByRole('article',{name:'Moss eligibility'});
  await expect(exact).toHaveCount(1);
  await exact.getByLabel('Manager disposition').selectOption('monitor_expiry');
  await exact.getByRole('button',{name:'Record review'}).click();
  await expect.poll(()=>checks).toBe(3);
  expect(rows.filter(item=>item.kind==='eligibility_desk_receipt').map(item=>item.data)).toEqual([
    {visitId:'exact-booking',visitVersion:1,proof:'a'.repeat(64),disposition:'monitor_expiry'}]);
  expect(visit.status).toBe('booked');
  expect(visit.version).toBe(1);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet eligibility queue records review without changing sample booking on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const rows:Row[]=[];
  await openFixture(page,'pet',rows,{userId:'manager',manager:true});
  const desk=page.getByRole('region',{name:'Private service eligibility queue'});
  await desk.getByLabel('Review from').fill('2027-04-09');
  await desk.getByRole('button',{name:'Scan booked visits'}).click();
  const entry=desk.getByRole('article',{name:'Synthetic Moss eligibility'});
  await expect(entry.getByText(/Review expires on the visit date/)).toBeVisible();
  await entry.getByLabel('Manager disposition').selectOption('monitor_expiry');
  await entry.getByRole('button',{name:'Record review'}).click();
  await expect(entry.getByRole('status')).toContainText('Monitor expiry');
  await expect(entry.getByText(/Review expires on the visit date/)).toBeVisible();
  expect(rows.map(row=>[row.kind,row.data])).toEqual([['eligibility_desk_receipt',
    {visitId:'sample-booking',visitVersion:2,proof:'a'.repeat(64),disposition:'monitor_expiry'}]]);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});


test('Pet manager recovers only the exact saved eligibility disposition after a lost reply',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-04-09',proof='a'.repeat(64);
  const writes:unknown[]=[];
  let phase='unreviewed';
  await openFixture(page,'pet',[],{userId:'manager',manager:true});
  await page.route('**/industry-operations',async route=>{
    if(route.request().method()!=='POST')return route.fallback();
    writes.push(route.request().postDataJSON());
    phase='wrong-proof';
    await route.abort('connectionreset');
  });
  await page.route('**/eligibility-desk?*',async route=>{
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-tenant-id']).toBe('tenant-sample');
    await route.fulfill({json:{start:date,through:fixtureEligibilityThrough(new URL(route.request().url()),date),complete:true,items:[{
      visitId:'exact-appointment',visitVersion:2,pet:'Synthetic Moss',date,localTime:'09:00',
      code:'expiring_after_visit',proof:phase==='wrong-proof'?'b'.repeat(64):proof,validThrough:date,
      reviewed:phase==='unreviewed'?null:{disposition:'monitor_expiry',recordedAt:'2027-04-09T12:00:00Z'},
    }]}});
  });
  const desk=page.getByRole('region',{name:'Private service eligibility queue'});
  await desk.getByLabel('Review from').fill(date);
  await desk.getByRole('button',{name:'Scan booked visits'}).click();
  const entry=desk.getByRole('article',{name:'Synthetic Moss eligibility'});
  await entry.getByLabel('Manager disposition').selectOption('monitor_expiry');
  await entry.getByRole('button',{name:'Record review'}).click();
  const recovery=desk.getByRole('region',{name:'Eligibility review recovery'});
  await expect(recovery).toContainText('The review response was not confirmed.');
  const check=recovery.getByRole('button',{name:'Check exact saved review'});
  await check.click();
  await expect(recovery).toContainText('No matching current receipt could be verified.');
  phase='exact';
  await check.click();
  await expect(recovery).toContainText('Current evidence confirms Monitor expiry was recorded for this exact visit.');
  expect(writes).toEqual([expect.objectContaining({kind:'eligibility_desk_receipt',data:{
    visitId:'exact-appointment',visitVersion:2,proof,disposition:'monitor_expiry'}})]);
});

test('Pet readiness hands a manager the exact blocked reservation for explicit release on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-08-08';
  const reservation=row('blocked-seat','class_enrollment','Class reservation','reserved',{classId:'review-class',petId:'moss'});
  const decoy=row('other-seat','class_enrollment','Class reservation','reserved',{classId:'review-class',petId:'another'});
  const records=[row('review-class','group_class','Reserved training','open',{classLabel:'Reserved training',date,startTime:'09:00',duration:45,capacity:3}),
    row('moss','pet_profile','Moss','active',{}),row('another','pet_profile','Moss','active',{}),reservation,decoy,row('makeup','class_makeup','Issued make-up','approved',{enrollmentId:'other-seat'})];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  let version=2;
  let decoyBlocked=false;
  let responseClass='different-class';
  let malformed:'shifted'|'duplicate'|'contradictory'|null=null;
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()==='PATCH')writes.push(new URL(request.url()).pathname);});
  await page.route('**/class-readiness?*',async route=>{
    const request=route.request();
    expect(Object.fromEntries(new URL(request.url()).searchParams)).toEqual({classId:'review-class',expectedVersion:'1'});
    await route.fulfill({json:{state:'checked',classId:responseClass,version:1,time:{date,localTime:malformed==='shifted'?'10:00':'09:00',timeZone:null},entries:[
      {reservationId:'blocked-seat',reservationVersion:version,pet:'Moss',verdict:'blocked',reasons:['eligibility_not_clear']},
      {reservationId:malformed==='duplicate'?'blocked-seat':'other-seat',reservationVersion:1,pet:'Moss',
       verdict:decoyBlocked?'blocked':'checks_passed',reasons:decoyBlocked||malformed==='contradictory'?['eligibility_not_clear']:[]},
    ]}});
  });
  const group=page.getByRole('article',{name:'Reserved training'});
  await group.getByRole('button',{name:'Show class roster'}).click();
  const readiness=group.getByRole('region',{name:'Pre-class roster readiness'});
  await readiness.getByRole('button',{name:'Check reserved roster'}).click();
  await expect(readiness.getByRole('alert')).toHaveText('Could not verify the selected roster.');
  await expect(readiness.getByRole('article')).toHaveCount(0);
  await expect(readiness.getByRole('button',{name:'Review blocked reservation'})).toHaveCount(0);
  expect(writes).toEqual([]);
  responseClass='review-class';
  for(const bad of ['shifted','duplicate','contradictory'] as const){
    malformed=bad;
    await readiness.getByRole('button',{name:'Check reserved roster'}).click();
    await expect(readiness.getByRole('alert')).toHaveText('Could not verify the selected roster.',{timeout:3000});
    await expect(readiness.getByRole('article')).toHaveCount(0);
  }
  malformed=null;
  await readiness.getByRole('button',{name:'Check reserved roster'}).click();
  await expect(readiness.getByText('Moss · Blocked by these checks')).toBeVisible();
  await expect(readiness.getByRole('button',{name:'Review blocked reservation'})).toHaveCount(0);
  version=1;
  await readiness.getByRole('button',{name:'Check reserved roster'}).click();
  const search=group.getByRole('searchbox',{name:'Find class reservation'});
  await search.fill('Different pet name');
  await expect(group.getByRole('group',{name:'Moss reservation'})).toHaveCount(0);
  await readiness.getByRole('button',{name:'Review blocked reservation'}).click();
  const selected=group.getByRole('group',{name:'Moss reservation'}).filter({hasText:'Selected from the readiness check'});
  await expect(search).toHaveValue('');
  await expect(selected).toBeFocused();
  expect(writes).toEqual([]);
  page.once('dialog',dialog=>void dialog.dismiss());
  await selected.getByRole('button',{name:'Release seat'}).click();
  expect(writes).toEqual([]);
  page.once('dialog',dialog=>void dialog.accept());
  const [result]=await Promise.all([page.waitForResponse(response=>response.request().method()==='PATCH'
    &&new URL(response.url()).pathname.endsWith('/blocked-seat')),selected.getByRole('button',{name:'Release seat'}).click()]);
  expect(result.request().postDataJSON()).toEqual({status:'cancelled',expectedVersion:1});
  await expect(group.getByText('Moss · Cancelled',{exact:true})).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(records.find(row=>row.id==='other-seat')).toEqual(decoy);
  decoyBlocked=true;
  await readiness.getByRole('button',{name:'Check reserved roster'}).click();
  await readiness.getByRole('button',{name:'Review blocked reservation'}).click();
  const makeup=group.getByRole('group',{name:'Moss reservation'}).filter({hasText:'Selected from the readiness check'});
  await expect(makeup.getByText('Release this issued reservation from Group class makeups.')).toBeVisible();
  await expect(makeup.getByRole('button',{name:'Release seat'})).toHaveCount(0);
  expect(writes).toHaveLength(1);
});

test('Pet managers check exact pre-class readiness on a phone without attendance changes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('review-class','group_class','Reserved training','open',{classLabel:'Reserved training',date:'2027-08-08',startTime:'09:00',duration:45,capacity:3}),
    row('unknown-class','group_class','Unverified training','open',{classLabel:'Unverified training',date:'2027-08-08',startTime:'unverified',duration:45,capacity:3}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const group=page.getByRole('region',{name:'Group class desk'});
  const selected=group.getByRole('article',{name:'Reserved training'});
  await selected.getByRole('button',{name:'Show class roster'}).click();
  const ready=selected.getByRole('region',{name:'Pre-class roster readiness'});
  await ready.getByRole('button',{name:'Check reserved roster'}).click();
  const moss=ready.getByRole('article',{name:'Moss readiness'});
  await expect(moss.getByText(/Blocked by these checks/)).toBeVisible();
  await expect(moss.getByText(/Dated service eligibility or required intake is not clear/)).toBeVisible();
  await expect(moss.getByText(/No attended record/)).toBeVisible();
  await expect(moss.getByText(/Reservation version 2/)).toBeVisible();
  await expect(ready.getByRole('article',{name:'Pine readiness'}).getByText(/Recorded checks passed/)).toBeVisible();
  const filterRequests:string[]=[];
  page.on('request',request=>filterRequests.push(request.url()));
  const filter=ready.getByLabel('Filter readiness results');
  await expect(filter.getByRole('option',{name:'Blocked (1)',exact:true})).toHaveCount(1);
  await expect(filter.getByRole('option',{name:'Readiness unknown (0)',exact:true})).toHaveCount(1);
  await filter.selectOption('blocked');
  await expect(moss).toBeVisible();
  await expect(ready.getByRole('article',{name:'Pine readiness'})).toHaveCount(0);
  await filter.selectOption('unknown');
  await expect(ready.getByRole('status')).toHaveText('No reservations match this filter.');
  await filter.selectOption('all');
  await expect(ready.getByRole('article',{name:'Pine readiness'})).toBeVisible();
  expect(filterRequests).toEqual([]);
  expect(await ready.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  const unknown=group.getByRole('article',{name:'Unverified training'});
  await unknown.getByRole('button',{name:'Show class roster'}).click();
  await unknown.getByRole('button',{name:'Check reserved roster'}).click();
  await expect(unknown.getByRole('status')).toHaveText(/Readiness unknown/);
  expect(writes).toEqual([]);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await selected.getByRole('button',{name:'Show class roster'}).click();
  await expect(selected.getByRole('region',{name:'Pre-class roster readiness'})).toHaveCount(0);
});


test('Pet package credit reconciliation reads one verified history on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic House','active',{handoff:'Private info'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('audit-pack','visit_package','Five visits','issued',{petId:'pet',credits:5,noShowPolicy:'release'}),
    row('other-pack','visit_package','Older visits','issued',{petId:'pet',credits:5,noShowPolicy:'release'}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,reconciliationWrongPackageOnce:true});
  const manager=page.getByRole('region',{name:'Package credit reconciliation'});
  await manager.getByLabel('Package to audit').selectOption('audit-pack');
  await manager.getByLabel('Recorded from (UTC)').fill('2027-09-08');
  await manager.getByLabel('Recorded through (UTC)').fill('2027-09-09');
  await manager.getByRole('button',{name:'Review credit history'}).click();
  await expect(manager.getByRole('alert')).toContainText('The report no longer matches the selected package and period.',{timeout:2000});
  await expect(manager.getByRole('region',{name:'Verified package credit facts'})).toHaveCount(0);
  await manager.getByRole('button',{name:'Review credit history'}).click();
  await expect(manager.getByText(/Originally issued: 5 · Opening unallocated: 5 · Closing unallocated: 3/)).toBeVisible();
  await expect(manager.getByText(/3 new reservations · 1 consumed · 1 released · 1 restored · 1 reversed/)).toBeVisible();
  await manager.getByLabel('Package to audit').selectOption('other-pack');
  await manager.getByRole('button',{name:'Review credit history'}).click();
  await expect(manager.getByRole('alert')).toContainText('Complete totals withheld');
  await expect(manager.getByText(/Opening unallocated: Unverified/)).toBeVisible();
  await manager.getByLabel('Recorded through (UTC)').fill('2027-09-11');
  await manager.getByRole('button',{name:'Review credit history'}).click();
  await expect(manager.getByRole('status')).toContainText('Future records are unknown');
  expect(await manager.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  expect(writes).toEqual([]);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await expect(manager).toHaveCount(0);
});

test('Pet staff records and reviews a pending household visit request at phone size',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic Household','active',{handoff:'Private household notes'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('booking','service_booking','Existing booked visit','booked',{petId:'pet',date:'2027-06-10',startTime:'09:00',duration:30,
      staff:'Private worker',location:'Private address',instruction:'Private notes',followUp:''}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Staff-recorded Pet requests');
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  await desk.getByRole('button',{name:'Record staff intake'}).click();
  const form=desk.getByRole('form',{name:'Record a verified visit request'});
  await form.getByRole('combobox',{name:/Exact booked visit/}).selectOption('booking');
  await form.getByLabel('How staff verified the request').selectOption('in_person_verified');
  await form.getByLabel('Preferred date').fill('2027-06-12');
  await form.getByLabel('Preferred time window').selectOption('afternoon');
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record as pending'}).click();
  const request=desk.getByRole('article',{name:'Alternate timing request'});
  await expect(request.getByText(/Pending staff review/)).toBeVisible();
  await request.getByLabel('Review outcome').selectOption('follow_up_reviewed');
  await request.getByRole('button',{name:'Record review outcome'}).click();
  await expect(request.getByText(/Reviewed: staff follow-up needed/)).toBeVisible();
  await expect(request.getByText(/No appointment or billing change/)).toBeVisible();
  await expect(desk.getByText(/Private worker|Private notes|Private address/)).toHaveCount(0);
  expect(records.find(row=>row.id==='booking')).toMatchObject({status:'booked',version:1});
  expect(writes).toEqual(['POST','PATCH']);
  expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await expect(desk).toHaveCount(0);
});


test('Pet manager checks two candidate times against a verified pending request on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic Household','active',{handoff:'Private house note'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('booking','service_booking','Existing appointment','booked',{petId:'pet',date:'2027-06-10',startTime:'09:00',duration:30,packageId:'slot-coverage-package',
      staff:'Private worker',location:'Private address',instruction:'Private notes',followUp:''}),
    row('intake','staff_request_intake','Staff-recorded request','pending',{
      householdId:'house',petId:'pet',visitId:'booking',visitVersion:1,requestType:'alternate_time',source:'in_person_verified',
      staffVerified:true,preferredDate:'2027-06-12',preferredWindow:'afternoon',originalDate:'2027-06-10',originalTime:'09:00'}),
    row('000-stale-review','request_slot_review','Older candidate review','recorded',{requestId:'intake',visitVersion:1,
      checkedAt:'2027-06-01T12:00:00Z',results:JSON.stringify([{time:'12:15',verdict:'recorded_checks_passed',blocked:[],unknown:[]}])}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Staff-recorded Pet requests');
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  const review=desk.getByRole('region',{name:'Check requested timing alternatives'});
  await expect(review.getByRole('article',{name:'12:15 candidate'})).toContainText('Recorded checks passed');
  await review.getByLabel('First candidate time').fill('13:00');
  const secondTime=review.getByLabel('Second candidate time (optional)');
  await secondTime.fill('13:00');
  await review.getByRole('button',{name:'Record slot check'}).click();
  await expect(review.getByRole('alert')).toContainText('Choose a different second time',{timeout:2200});
  await expect(secondTime).toBeFocused();
  expect(writes).toEqual([]);
  await secondTime.fill('14:00');
  await review.getByRole('button',{name:'Record slot check'}).click();
  const first=review.getByRole('article',{name:'13:00 candidate'});
  await expect(first.getByText(/Managed room or turnaround blocks this slot/)).toBeVisible();
  const second=review.getByRole('article',{name:'14:00 candidate'});
  await expect(second.getByText(/Recorded checks passed/)).toBeVisible();
  const coverage=second.getByLabel('Recorded package coverage');
  await expect(coverage.getByText('This move would reuse the existing reserved credit, not take a new one.',{exact:true})).toBeVisible();
  await expect(coverage.getByText('Package valid through 2027-06-12.',{exact:true})).toBeVisible();
  await expect(coverage.getByText('Unreserved credits at review: 0.',{exact:true})).toBeVisible();
  await expect(review.getByRole('article',{name:'12:15 candidate'})).toHaveCount(0);
  await expect(review.getByText(/does not reserve or confirm a time/)).toBeVisible();
  expect(records.find(row=>row.id==='booking')).toMatchObject({status:'booked',version:1});
  expect(records.find(row=>row.id==='intake')).toMatchObject({status:'pending',version:1});
  expect(writes).toEqual(['POST']);
  expect(await review.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await expect(review).toHaveCount(0);
});


test('Pet manager closes reviewed timing without touching the original appointment on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic household','active',{handoff:'Private handoff'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:''}),
    row('booking','service_booking','Original appointment','booked',{petId:'pet',date:'2027-06-10',startTime:'09:00',duration:30,
      staff:'Synthetic worker',location:'Private address',instruction:'Private notes',followUp:''}),
    row('intake','staff_request_intake','Synthetic request','pending',{householdId:'house',petId:'pet',visitId:'booking',visitVersion:1,
      requestType:'alternate_time',source:'existing_verified_request',staffVerified:true,preferredDate:'2027-06-12',preferredWindow:'afternoon',
      originalDate:'2027-06-10',originalTime:'09:00'}),
    row('review','request_slot_review','Exact reviewed slots','recorded',{requestId:'intake',requestVersion:1,visitId:'booking',visitVersion:1,
      checkedAt:'2027-06-11T12:00:00Z',checkedDate:'2027-06-12',results:JSON.stringify([
        {time:'13:00',verdict:'blocked',blocked:['room_blocked'],unknown:[]},
        {time:'14:00',verdict:'recorded_checks_passed',blocked:[],unknown:[]}])}),
  ];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const writes:unknown[]=[];
  await page.route('**/industry-operations/intake',async route=>{
    const req=route.request();expect(req.method()).toBe('PATCH');
    const body=req.postDataJSON();writes.push(body);
    const prior=records.find(item=>item.id==='intake')!;
    Object.assign(prior,{status:'declined',version:2,data:{...prior.data,...body.data,timingCheckedDate:'2027-06-12',
      timingAlternatives:JSON.stringify([{time:'13:00',verdict:'blocked'},{time:'14:00',verdict:'recorded_checks_passed'}])}});
    return route.fulfill({json:prior});
  });
  const desk=page.getByLabel('Staff-recorded Pet requests');
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  const review=desk.getByRole('region',{name:'Check requested timing alternatives'});
  await review.getByRole('button',{name:'Close checked timing request'}).click();
  const form=review.getByRole('form',{name:'Close checked timing request without rebooking'});
  await form.getByLabel('Staff-recorded timing outcome').selectOption('alternatives_declined');
  await form.getByRole('button',{name:'Record without rebooking'}).click();
  expect(writes).toHaveLength(0);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record without rebooking'}).click();
  await expect(review.getByRole('status')).toHaveText('Staff recorded: alternatives declined. Original appointment unchanged.');
  await expect(review).toContainText('13:00 (blocked); 14:00 (recorded checks passed)');
  expect(writes).toEqual([{expectedVersion:1,status:'declined',data:{reviewReason:'not_proceeding',timingOutcome:'alternatives_declined',
    timingReviewId:'review',timingReviewVersion:1,timingStaffVerified:true}}]);
  expect(records.find(item=>item.id==='booking')).toMatchObject({status:'booked',version:1,data:{date:'2027-06-10',startTime:'09:00'}});
  await expect(review.getByRole('button',{name:'Apply internal appointment move'})).toHaveCount(0);
  expect(await review.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

for(const mode of ['normal','lost','stale','refused'] as const)test('Pet worker acknowledges the exact booked handoff on a phone without advancing the appointment'
  +(mode==='normal'?'':' ('+mode+')'),async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10';
  const records=[row('target','service_booking','Worker handoff visit','booked',{date,startTime:'10:00',
    duration:30,workerQualificationId:'q1',instruction:'Private synthetic handoff'})];
  await openFixture(page,'pet',records,{userId:'worker-a',manager:false});
  const posts:unknown[]=[];
  const read={visitId:'target',version:1,state:'not_acknowledged',acknowledgedAt:null,canAcknowledge:true};
  const saved={...read,state:'acknowledged',acknowledgedAt:'2027-06-10T08:30:00.000Z',canAcknowledge:false};
  let reads=0;
  await page.route('**/booked-handoff?*',async r=>{
    expect(new URL(r.request().url()).searchParams.get('visitId')).toBe('target');
    expect(new URL(r.request().url()).searchParams.get('expectedVersion')).toBe('1');
    reads++;
    await r.fulfill({json:posts.length?(mode==='stale'?{...saved,version:2}:saved):read});
  });
  await page.route('**/booked-handoff',async r=>{
    posts.push(r.request().postDataJSON());
    if(mode==='refused')await r.fulfill({status:403,json:{error:'Assignment no longer current'}});
    else if(mode!=='normal')await r.abort('connectionreset');
    else await r.fulfill({status:201,json:saved});
  });
  await page.getByLabel('Agenda date').fill(date);
  const panel=page.getByRole('region',{name:'Appointment handoff acknowledgement'});
  await panel.getByRole('button',{name:'Check appointment handoff'}).click();
  await expect(panel.getByRole('status')).toHaveText('No acknowledgement for this exact appointment version.');
  expect(posts).toEqual([]);
  const form=panel.getByRole('form',{name:'Acknowledge this exact appointment handoff'});
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record handoff acknowledgement'}).click();
  if(mode==='stale'||mode==='refused'){
    await expect(panel.getByRole('alert')).toContainText('Check this appointment again before recording.');
    await expect(form).toHaveCount(0);
    await expect(panel.getByRole('status')).toHaveCount(0);
  }else await expect(panel.getByRole('status')).toContainText('Assigned worker read this appointment handoff.');
  expect(posts).toEqual([{visitId:'target',expectedVersion:1,reviewed:true}]);
  expect(reads).toBe(mode==='lost'||mode==='stale'?2:1);
  expect(records[0]).toMatchObject({status:'booked',version:1});
  expect(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet manager checks exact room capacity while moving a visit without reserving on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10';
  const records=[row('q1','worker_qualification','Synthetic backup','qualified',{workerId:'worker-q1',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
    row('room','pet_room','Indoor room','available',{roomLabel:'Indoor room',capacity:1,turnaroundMinutes:15}),
    row('target','service_booking','Room precheck visit','booked',{date,startTime:'10:00',duration:30,roomId:'room',location:'Indoor room'})];
  await openFixture(page,'pet',records,{userId:'manager',manager:true});
  const writes:unknown[]=[],checked:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.postDataJSON());});
  await page.route('**/reschedule-room-check?*',async r=>{
    const q=new URL(r.request().url()).searchParams;
    const startTime=q.get('startTime')!;
    checked.push(startTime);
    await r.fulfill({json:{visitId:q.get('visitId'),expectedVersion:Number(q.get('expectedVersion')),roomId:q.get('roomId'),
      date:q.get('date'),startTime,duration:Number(q.get('duration')),state:startTime==='10:00'?'at_capacity':'fits_recorded_capacity'}});
  });
  await page.getByLabel('Agenda date').fill(date);
  const target=page.getByRole('article',{name:'Room precheck visit'});
  await target.getByRole('button',{name:'Reschedule'}).click();
  const form=target.getByRole('form',{name:'Reschedule visit'});
  await form.getByRole('button',{name:'Check selected room capacity'}).click();
  await expect(form.getByRole('status')).toContainText('room is at recorded capacity');
  await form.getByLabel('Replace with qualified worker').selectOption('q1');
  await expect(form.getByRole('status')).toContainText('room is at recorded capacity',{timeout:1800});
  expect(checked).toEqual(['10:00']);
  const quick=form.getByRole('group',{name:'Quick same-day reschedule'});
  await quick.getByRole('button',{name:'30 min later'}).click();
  await quick.getByRole('button',{name:'15 min later'}).click();
  await expect(form.getByLabel('New local time')).toHaveValue('10:45');
  await expect(quick.getByLabel('Proposed appointment time')).toContainText('10:45');
  await expect(form.getByRole('status')).toHaveCount(0);
  await form.getByRole('button',{name:'Check selected room capacity'}).click();
  await expect(form.getByRole('status')).toContainText('This is not a reservation');
  expect(checked).toEqual(['10:00','10:45']);
  expect(writes).toEqual([]);
  expect(records[2]).toMatchObject({version:1,status:'booked',data:{startTime:'10:00'}});
  expect(await form.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet front desk shifts exact same-day appointment and saves only reviewed native time on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10',records=[row('house','household','Willow household','active',{}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('target','service_booking','Morning walking appointment','booked',{petId:'pet',date,startTime:'10:00',duration:30,serviceType:'walking',location:'Original location',instruction:'Private instructions',followUp:'Private memo'}),
    row('unrelated','service_booking','Other appointment','booked',{petId:'pet',date,startTime:'13:00',duration:30,serviceType:'walking'})];
  const original=structuredClone(records[2]),other=structuredClone(records[3]);
  await openFixture(page,'pet',records,{userId:'manager',manager:true});
  const writes:unknown[]=[];page.on('request',request=>{if(request.method()!=='GET')writes.push(request.postDataJSON());});
  await page.getByLabel('Agenda date').fill(date);
  const target=page.getByRole('article',{name:'Morning walking appointment'});await target.getByRole('button',{name:'Reschedule'}).click();
  const form=target.getByRole('form',{name:'Reschedule visit'}),quick=form.getByRole('group',{name:'Quick same-day reschedule'});
  await form.getByLabel('New local time').fill('00:10');await expect(quick.getByRole('button',{name:'15 min earlier'})).toBeDisabled();
  await form.getByLabel('New local time').fill('10:00');await quick.getByRole('button',{name:'30 min later'}).click();
  await expect(form.getByLabel('New local time')).toHaveValue('10:30');await expect(quick.getByLabel('Proposed appointment time')).toContainText('10:30');
  expect(writes).toEqual([]);expect(records[2]).toEqual(original);
  await form.getByRole('button',{name:'Save new time'}).click();
  await expect(target).toContainText('10:30');expect(records[2]).toMatchObject({version:2,status:'booked',data:{...original.data,startTime:'10:30'}});
  expect(records[3]).toEqual(other);expect(writes).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Pet manager opens an exact agenda dispatch incident without changing the visit on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10';
  const records=[row('q1','worker_qualification','Synthetic named technician','qualified',{workerId:'worker-q1',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
    row('target','service_booking','Exact dispatch visit','booked',{date,startTime:'10:00',duration:30,staff:'Synthetic named technician',workerQualificationId:'q1'}),
    row('decoy','service_booking','Unassigned decoy','booked',{date,startTime:'10:00',duration:30})];
  const writes:unknown[]=[];
  page.on('request',request=>{if(request.method()==='POST')writes.push(request.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  await page.getByLabel('Agenda date').fill(date);
  const target=page.getByRole('article',{name:'Exact dispatch visit'});
  const button=target.getByRole('button',{name:'Report late or missed visit'});
  await button.click();
  const report=target.getByRole('form',{name:'Report dispatch for this exact visit'});
  await report.getByLabel('Coverage issue').selectOption('missed');
  await report.getByLabel('Private incident note').fill('Synthetic worker did not arrive.');
  expect(writes).toEqual([]);
  await report.getByRole('button',{name:'Open dispatch incident'}).click();
  await expect(target.getByRole('status')).toHaveText('Dispatch incident recorded for this visit. Appointment unchanged.');
  expect(writes).toEqual([expect.objectContaining({kind:'visit_dispatch',data:{visitId:'target',expectedVisitVersion:1,
    incident:'missed',incidentNote:'Synthetic worker did not arrive.'}})]);
  expect(records.find(row=>row.id==='target')).toMatchObject({status:'booked',version:1});
  expect(await target.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await expect(page.getByRole('article',{name:'Unassigned decoy'}).getByRole('button',{name:'Report late or missed visit'})).toHaveCount(0);
});

for(const path of ['agenda','dispatch'] as const)test('Pet '+path+' rejects a wrong dispatch-opening receipt on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-10';
  const records=[row('q1','worker_qualification','Synthetic technician','qualified',{workerId:'worker-q1',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
    row('target','service_booking','Exact dispatch visit','booked',{date,startTime:'10:00',duration:30,staff:'Synthetic technician',workerQualificationId:'q1'})];
  const writes:unknown[]=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.postDataJSON()?.kind==='visit_dispatch')writes.push(r.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,dispatchOpeningWrongNote:true});
  await page.getByLabel('Agenda date').fill(date);
  if(path==='agenda')await page.getByRole('button',{name:'Report late or missed visit'}).click();
  else {
    await page.getByText('Visit dispatch',{exact:true}).click();
    await page.getByRole('button',{name:'Report coverage issue'}).click();
  }
  const report=page.getByRole('form',{name:path==='agenda'?'Report dispatch for this exact visit':'Report visit dispatch incident'});
  if(path==='dispatch')await report.getByLabel('Affected visit').selectOption({label:'2027-06-10 10:00 · Exact dispatch visit · Synthetic technician'});
  await report.getByLabel('Private incident note').fill('Confirm this exact missed handoff.');
  await report.getByRole('button',{name:'Open dispatch incident'}).click();
  if(path==='agenda')await expect(page.getByRole('alert').filter({hasText:'Could not confirm this dispatch report'})).toBeVisible();
  else {
    await expect(report.getByLabel('Private incident note')).toHaveValue('Confirm this exact missed handoff.');
    await expect(report.getByRole('button',{name:'Open dispatch incident'})).toBeDisabled();
  }
  await expect(page.getByText('Dispatch incident recorded for this visit.',{exact:false})).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(records.find(row=>row.id==='target')).toMatchObject({status:'booked',version:1});
});

test('Pet manager saves and downloads minimal verified-time evidence on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic Household','active',{handoff:'Private household'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('qual','worker_qualification','Worker in manager roster','qualified',{workerId:'worker-a',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const report=page.getByLabel('Private assigned visit time');
  await report.getByText('Assigned visit time review',{exact:true}).click();
  await report.getByLabel('Review from').fill('2027-06-10');
  await report.getByLabel('Review through').fill('2027-06-10');
  await report.getByLabel('Review worker').selectOption('worker-a');
  const exportDesk=report.getByRole('region',{name:'Operational visit-time export'});
  await exportDesk.getByRole('button',{name:'Save time evidence snapshot'}).click();
  const saved=exportDesk.getByRole('article',{name:'Saved operational time snapshot'});
  await expect(saved.getByText(/30 whole observed minute.*1250 ms.*1 excluded/)).toBeVisible();
  await expect(saved.getByText(/Later source changes will not update/)).toBeVisible();
  const downloadPromise=page.waitForEvent('download');
  await saved.getByRole('button',{name:'Download verified-time CSV'}).click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toBe('pet-visit-time-2027-06-10-to-2027-06-10.csv');
  await expect(saved.getByRole('button',{name:'Download clean duration handoff CSV'})).toHaveCount(0);
  await expect(saved.getByText(/clean duration handoff needs/)).toBeVisible();
  const filename=await download.path();
  expect(await readFile(filename!, 'utf8')).toBe('service_date,verified_visits,whole_observed_minutes,remaining_observed_milliseconds,excluded_visits\r\n2027-06-10,1,30,1250,1\r\n');
  expect(await exportDesk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  expect(writes).toEqual(['POST']);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await expect(exportDesk).toHaveCount(0);
});


test('Pet manager recovers the exact saved time snapshot after a lost response on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('qual','worker_qualification','Worker in manager roster','qualified',
    {workerId:'worker-a',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
  const writes:unknown[]=[];
  page.on('request',request=>{if(request.method()==='POST')writes.push(request.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,timeSnapshotFault:'after_commit'});
  const report=page.getByLabel('Private assigned visit time');
  await report.getByText('Assigned visit time review',{exact:true}).click();
  await report.getByLabel('Review from').fill('2027-06-10');
  await report.getByLabel('Review through').fill('2027-06-10');
  await report.getByLabel('Review worker').selectOption('worker-a');
  const desk=report.getByRole('region',{name:'Operational visit-time export'});
  await desk.getByRole('button',{name:'Save time evidence snapshot'}).click();
  const check=desk.getByRole('button',{name:'Check for saved snapshot'});
  await expect(check).toBeVisible();
  await report.getByLabel('Review through').fill('2027-06-11');
  await expect(check).toHaveCount(0);
  await report.getByLabel('Review through').fill('2027-06-10');
  await check.click();
  await expect(desk.getByRole('status')).toHaveText('Original time evidence snapshot found. Nothing was resubmitted.');
  await expect(desk.getByRole('article',{name:'Saved operational time snapshot'})).toHaveCount(1);
  expect(writes).toHaveLength(1);
  expect(records.filter(row=>row.kind==='visit_time_export_review')).toHaveLength(1);
});

test('Pet phone withholds a time snapshot returned for a different review intent',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('qual','worker_qualification','Worker in manager roster','qualified',
    {workerId:'worker-a',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
  const writes:unknown[]=[];
  let exportReads=0;
  page.on('request',request=>{
    if(request.method()==='POST')writes.push(request.postDataJSON());
    if(request.url().includes('visit-time-export-scope'))exportReads++;
  });
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,timeSnapshotFault:'wrong_intent'});
  const report=page.getByLabel('Private assigned visit time');
  await report.getByText('Assigned visit time review',{exact:true}).click();
  await report.getByLabel('Review from').fill('2027-06-10');
  await report.getByLabel('Review through').fill('2027-06-10');
  await report.getByLabel('Review worker').selectOption('worker-a');
  const desk=report.getByRole('region',{name:'Operational visit-time export'});
  await desk.getByRole('button',{name:'Save time evidence snapshot'}).click();
  const saved=desk.getByRole('article',{name:'Saved operational time snapshot'});
  const check=desk.getByRole('button',{name:'Check for saved snapshot'});
  await expect(check).toBeVisible();
  await expect(saved).toHaveCount(0);
  await expect(desk.getByRole('button',{name:'Download clean duration handoff CSV'})).toHaveCount(0);
  await check.click();
  await expect(desk.getByRole('status')).toHaveText('Original time evidence snapshot found. Nothing was resubmitted.');
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText('30 whole observed minute');
  await expect(saved).not.toContainText('99 whole observed minute');
  expect(writes).toHaveLength(1);
  expect(exportReads).toBe(0);
});

test('Pet manager can retry only the original intent after no saved time snapshot is found',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('qual','worker_qualification','Worker in manager roster','qualified',
    {workerId:'worker-a',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
  const writes:unknown[]=[];
  page.on('request',request=>{if(request.method()==='POST')writes.push(request.postDataJSON());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true,timeSnapshotFault:'before_first_commit'});
  const report=page.getByLabel('Private assigned visit time');
  await report.getByText('Assigned visit time review',{exact:true}).click();
  await report.getByLabel('Review from').fill('2027-06-10');
  await report.getByLabel('Review through').fill('2027-06-10');
  await report.getByLabel('Review worker').selectOption('worker-a');
  const desk=report.getByRole('region',{name:'Operational visit-time export'});
  await desk.getByRole('button',{name:'Save time evidence snapshot'}).click();
  await desk.getByRole('button',{name:'Check for saved snapshot'}).click();
  await expect(desk.getByRole('status')).toContainText('No matching snapshot found');
  expect(writes).toHaveLength(1);
  expect(records.filter(row=>row.kind==='visit_time_export_review')).toHaveLength(0);
  const retry=desk.getByRole('button',{name:'Retry original snapshot save'});
  await report.getByLabel('Review through').fill('2027-06-11');
  await expect(retry).toHaveCount(0);
  await expect(desk.getByRole('button',{name:'Save time evidence snapshot'})).toHaveCount(0);
  await report.getByLabel('Review through').fill('2027-06-10');
  await retry.click();
  await expect(desk.getByRole('article',{name:'Saved operational time snapshot'})).toHaveCount(1);
  expect(writes).toEqual([writes[0],writes[0]]);
  expect(records.filter(row=>row.kind==='visit_time_export_review')).toHaveLength(1);
});

test('Pet manager explicitly applies one exact reviewed timing option on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('house','household','Synthetic Household','active',{handoff:'Private household'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('booking','service_booking','Existing appointment','booked',{petId:'pet',date:'2027-06-10',startTime:'09:00',duration:30,
      staff:'Private worker',location:'Private address',instruction:'Private notes',followUp:'',workerQualificationId:'assigned',roomId:'room'}),
    row('intake','staff_request_intake','Staff request','pending',{householdId:'house',petId:'pet',visitId:'booking',visitVersion:1,
      requestType:'alternate_time',source:'in_person_verified',staffVerified:true,preferredDate:'2027-06-12',preferredWindow:'afternoon',
      originalDate:'2027-06-10',originalTime:'09:00'}),
    row('review','request_slot_review','Verified check','recorded',{requestId:'intake',requestVersion:1,visitId:'booking',visitVersion:1,
      checkedDate:'2027-06-12',checkedAt:'2027-06-10T12:00:00.000Z',results:JSON.stringify([
        {time:'13:00',verdict:'blocked',blocked:['room_blocked'],unknown:[]},{time:'14:00',verdict:'recorded_checks_passed',blocked:[],unknown:[]}])}),
    row('wrong-visit-apply','request_slot_apply_receipt','Unrelated timing receipt','recorded',
      {requestId:'intake',requestVersion:1,visitId:'different-booking',slotReviewId:'review',slotReviewVersion:1,
        previousVisitVersion:1,appliedVisitVersion:2,originalDate:'2027-06-10',originalTime:'09:00',newDate:'2027-06-12',newTime:'16:30'}),
  ];
  const actions:{method:string;data:unknown}[]=[];
  page.on('request',request=>{if(request.method()!=='GET')actions.push({method:request.method(),data:request.postDataJSON()});});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const desk=page.getByLabel('Staff-recorded Pet requests');
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  const check=desk.getByRole('region',{name:'Check requested timing alternatives'});
  await expect(check.getByRole('article',{name:'13:00 candidate'}).getByRole('button')).toHaveCount(0);
  const choice=check.getByRole('article',{name:'14:00 candidate'});
  await choice.getByRole('button',{name:'Select this timing option'}).click();
  await expect(choice.getByText(/does not confirm client acceptance or send a message/)).toBeVisible();
  expect(actions).toEqual([]);
  await choice.getByRole('button',{name:'Apply internal appointment move'}).click();
  await expect(check.getByText(/Internal move recorded: 2027-06-10 at 09:00 → 2027-06-12 at 14:00/)).toBeVisible();
  await expect(check.getByText(/Internal move recorded:.*16:30/)).toHaveCount(0);
  await expect(desk).toHaveCount(1);
  await expect(page.getByLabel('Private visit contact authorizations')).toHaveCount(1);
  await expect(check.getByRole('button',{name:'Apply internal appointment move'})).toHaveCount(0);
  expect(actions).toEqual([{method:'PATCH',data:{expectedVersion:1,data:{
    date:'2027-06-12',startTime:'14:00',applyRequestReviewId:'review',applyRequestReviewVersion:1}}}]);
  expect(records.find(row=>row.id==='booking')).toMatchObject({status:'booked',version:2,data:{date:'2027-06-12',startTime:'14:00'}});
  expect(records.find(row=>row.id==='intake')).toMatchObject({status:'pending',version:1});
  await expect(desk.getByLabel('Review staff-recorded request')).toHaveCount(0);
  await check.getByRole('button',{name:'Close applied request'}).click();
  const closure=check.getByRole('form',{name:'Confirm internal appointment move outcome'});
  await expect(closure).toContainText('Does not contact the household');
  await closure.getByRole('checkbox').check();
  await closure.getByRole('button',{name:'Record applied outcome'}).click();
  await expect(check.getByText(/Applied request closed: 2027-06-12 at 14:00/)).toBeVisible();
  await expect(check.getByRole('button',{name:'Close applied request'})).toHaveCount(0);
  expect(actions).toEqual([{method:'PATCH',data:{expectedVersion:1,data:{
    date:'2027-06-12',startTime:'14:00',applyRequestReviewId:'review',applyRequestReviewVersion:1}}},
    {method:'PATCH',data:{expectedVersion:1,status:'closed_stale',data:{reviewReason:'booking_changed',
      timingAppliedReceiptId:'new-apply-receipt',timingAppliedReceiptVersion:1,timingAppliedVerified:true}}}]);
  expect(records.find(row=>row.id==='booking')).toMatchObject({status:'booked',version:2,data:{date:'2027-06-12',startTime:'14:00'}});
  expect(records.find(row=>row.id==='intake')).toMatchObject({status:'closed_stale',version:2});
  expect(await check.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.reload();
  await page.addScriptTag({content:bundle});
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  await expect(desk.getByText(/Closed: reviewed appointment move recorded/)).toBeVisible();
  await expect(check.getByText(/Applied request closed: 2027-06-12 at 14:00/)).toBeVisible();
  expect(actions).toHaveLength(2);
});


test('Pet sealed restart restores only fixed choices, rechecks the new signed scope before completion',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const session={userId:'active-worker',secure:true,restartSeal:'a'.repeat(64)};
  const visit=row('visit','service_booking','Assigned care visit','arrived',{petId:'pet',workerQualificationId:'worker',date:'2027-06-09',
    startTime:'09:00',duration:45,staff:'Morgan',location:'Private location',instruction:'Internal instructions',followUp:'',
    actualArrivalWorkerId:session.userId,actualArrivedAt:'2027-06-09T13:00:00.000Z'});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),visit];
  let writes=0,scopeReads=0;
  page.on('request',request=>{
    if(request.method()==='PATCH'&&request.url().includes('/industry-operations'))writes++;
    if(request.url().includes('/care-recovery-scope'))scopeReads++;
  });
  await openFixture(page,'pet',records,session);
  expect(await page.evaluate(()=>window.isSecureContext)).toBe(true);
  async function openForm(){
    await page.getByLabel('Agenda date').fill('2027-06-09');
    await page.getByRole('button',{name:'Record completion'}).click();
  }
  const form=page.getByRole('form',{name:'Complete visit'});
  const controls=form.getByRole('region',{name:'Interrupted checklist recovery'});
  async function seal(){
    await form.getByLabel('Record the care I provided on this visit').check();
    await form.getByLabel('Water',{exact:true}).selectOption('offered');
    await form.getByLabel('Planned activity').selectOption('adapted');
    await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
    await form.getByLabel('Follow-up for staff').fill('Private transient note');
    await controls.getByRole('button',{name:'Secure choices for restart'}).click();
    await expect(controls.getByRole('status').filter({hasText:/^Three choices secured on this browser for up to 20 minutes\. Nothing was submitted\.$/})).toBeVisible();
  }
  await openForm();
  await seal();
  const storage=await page.evaluate(()=>new Promise<{keys:string[];extractable:boolean;bytes:number;plain:string;ttl:number}>((resolve,reject)=>{
    const open=indexedDB.open('opos-pet-care-restart-v1',1);open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result,get=db.transaction('sealed').objectStore('sealed').get('one');
      get.onsuccess=()=>{const row=get.result;db.close();resolve({keys:Object.keys(row).sort(),extractable:row.key.extractable,
        bytes:row.cipher.byteLength,plain:JSON.stringify(row),ttl:row.expires-row.created});};
      get.onerror=()=>reject(get.error);
    };
  }));
  expect(storage.keys).toEqual(['cipher','created','expires','id','iv','key']);
  expect(storage.extractable).toBe(false);
  expect(storage.bytes).toBeGreaterThan(16);
  expect(storage.ttl).toBe(20*60*1000);
  expect(storage.plain).not.toMatch(/offered|adapted|followup|Private transient|active-worker|tenant-sample|aaaaaaaa/);
  expect(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)])).toEqual(['tenant-sample']);
  await page.reload();
  await page.addScriptTag({content:bundle});
  await page.getByLabel('Agenda date').fill('2027-06-09');
  await expect(form).toHaveCount(0);
  expect(scopeReads).toBe(1);
  await page.getByRole('button',{name:'Check for a saved checklist'}).click();
  await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
  await expect(form.getByLabel('Planned activity')).toHaveValue('adapted');
  await expect(form.getByLabel('End-of-visit observation')).toHaveValue('needs_followup');
  await expect(form.getByLabel('Follow-up for staff')).toHaveValue('');
  await expect(form.getByLabel('Add an owner-facing visit report')).not.toBeChecked();
  expect(writes).toBe(0);
  session.restartSeal='b'.repeat(64); // Same visible account, different signed credential instance.
  await form.getByLabel('Follow-up for staff').fill('New note after review');
  await form.getByRole('button',{name:'Complete visit'}).click();
  await expect(controls.getByText(/expired or changed/)).toBeVisible();
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  expect(scopeReads).toBe(3);
  expect(writes).toBe(0);
  await seal();
  await page.reload();
  await page.addScriptTag({content:bundle});
  session.restartSeal='c'.repeat(64);
  await openForm();
  await controls.getByRole('button',{name:'Recover saved checklist'}).click();
  await expect(controls.getByText(/No matching saved choices/)).toBeVisible();
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  expect(writes).toBe(0);
  await seal();
  await page.reload();
  await page.addScriptTag({content:bundle});
  await openForm();
  await page.clock.setFixedTime(new Date(Date.now()+21*60*1000));
  await controls.getByRole('button',{name:'Recover saved checklist'}).click();
  await expect(controls.getByText(/No matching saved choices/)).toBeVisible();
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  await seal();
  await page.reload();
  await page.addScriptTag({content:bundle});
  await openForm();
  await controls.getByRole('button',{name:'Recover saved checklist'}).click();
  await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
  await form.getByLabel('Follow-up for staff').fill('Fresh manual note');
  await form.getByRole('button',{name:'Complete visit'}).click();
  await expect(page.getByText('Completed',{exact:true}).last()).toBeVisible();
  expect(writes).toBe(1);
  expect(records.find(row=>row.id==='visit')?.data).toMatchObject({
    careWater:'offered',careActivity:'adapted',careCondition:'needs_followup',followUp:'Fresh manual note'});
});

test('Pet walking handback fixed choices survive sealed restart but private follow-up must be entered again',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const session={userId:'active-worker',secure:true,restartSeal:'d'.repeat(64)};
  const visit=row('walk','service_booking','Assigned walking visit','arrived',{petId:'pet',workerQualificationId:'worker',date:'2027-06-09',startTime:'09:00',duration:45,staff:'Morgan',location:'Private location',instruction:'Internal instructions',followUp:'',serviceType:'walking',actualArrivalWorkerId:session.userId,actualArrivedAt:'2027-06-09T13:00:00.000Z'});
  const records=[row('house','household','Willow household','active',{}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),visit];let writes=0;
  page.on('request',request=>{if(request.method()==='PATCH'&&request.url().includes('/industry-operations'))writes++;});
  await openFixture(page,'pet',records,session);
  await page.getByLabel('Agenda date').fill('2027-06-09');await page.getByRole('button',{name:'Record completion'}).click();
  const form=page.getByRole('form',{name:'Complete visit'}),controls=form.getByRole('region',{name:'Interrupted checklist recovery'});
  await form.getByLabel('Record my actual handback and departure observations').check();
  await form.getByLabel('Pet handback',{exact:true}).selectOption('handed_to_authorized_person');
  await form.getByLabel('Entry / exit',{exact:true}).selectOption('not_verified');
  await form.getByLabel('Service equipment',{exact:true}).selectOption('returned_as_instructed');
  await form.getByLabel('Private operational follow-up required').fill('Synthetic private follow-up must not persist');
  await controls.getByRole('button',{name:'Secure choices for restart'}).click();
  await expect(controls.getByText(/^Three choices secured on this browser/)).toBeVisible();expect(writes).toBe(0);
  await page.reload();await page.addScriptTag({content:bundle});await page.getByLabel('Agenda date').fill('2027-06-09');await page.getByRole('button',{name:'Check for a saved checklist'}).click();
  await expect(form.getByLabel('Pet handback',{exact:true})).toHaveValue('handed_to_authorized_person');
  await expect(form.getByLabel('Entry / exit',{exact:true})).toHaveValue('not_verified');
  await expect(form.getByLabel('Service equipment',{exact:true})).toHaveValue('returned_as_instructed');
  await expect(form.getByLabel('Private operational follow-up required')).toHaveValue('');
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();await expect(form.getByLabel('Add an owner-facing visit report')).not.toBeChecked();expect(writes).toBe(0);
  await form.getByLabel('Record the care I provided on this visit').check();await form.getByLabel('Water',{exact:true}).selectOption('offered');await form.getByLabel('Planned activity').selectOption('adapted');await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
  await controls.getByRole('button',{name:'Secure choices for restart'}).click();await expect(controls.getByText(/^Six choices secured on this browser/)).toBeVisible();
  await page.reload();await page.addScriptTag({content:bundle});await page.getByLabel('Agenda date').fill('2027-06-09');await page.getByRole('button',{name:'Check for a saved checklist'}).click();
  await expect(form.getByLabel('Entry / exit',{exact:true})).toHaveValue('not_verified');await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');await expect(form.getByLabel('Private operational follow-up required')).toHaveValue('');expect(writes).toBe(0);
});

test('Pet independent manager opens a completed care handoff and assigned worker acknowledges it on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('care-visit','service_booking','Completed care visit','completed',{
    petId:'pet',date:'2027-06-12',startTime:'09:00',duration:30,staff:'Assigned worker',location:'Managed room',
    workerQualificationId:'qualified-record',careRecordedAt:'2027-06-12T14:30:00.000Z',
    careWater:'needs_followup',careCondition:'needs_followup',followUp:'Private notes outside this handoff',
  })];
  let lane:'manager'|'worker'='manager',status='not_opened';
  const commands:unknown[]=[];
  let wrongVisit=true,wrongDate=false,wrongObservation=false,loseAcknowledgment=true;
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  await page.route('**/industry-operations/completed-care-handoff*',async route=>{
    const req=route.request(),url=new URL(req.url());
    expect(req.headers()['x-tenant-id']).toBe('tenant-sample');
    if(req.method()==='GET'){
      expect(Object.fromEntries(url.searchParams)).toEqual({visitId:'care-visit',expectedVersion:'1'});
    }else{
      expect(req.method()).toBe('POST');
      const body=req.postDataJSON();
      commands.push(body);
      if(lane==='manager'){
        expect(body).toEqual({visitId:'care-visit',expectedVersion:1,action:'open'});
        status='awaiting_worker';
      }else{
        expect(body).toEqual({visitId:'care-visit',expectedVersion:1,action:'acknowledge',handoffId:'immutable-handoff'});
        status='acknowledged';
        if(loseAcknowledgment){loseAcknowledgment=false;return route.abort();}
      }
    }
    return route.fulfill({json:{visitId:wrongVisit?'other-care-visit':'care-visit',visitVersion:1,date:wrongDate?'2027-06-13':'2027-06-12',observation:wrongObservation?'water':'water_and_condition',state:status,
      handoffId:status==='not_opened'?null:'immutable-handoff',acknowledgedAt:status==='acknowledged'?'2027-06-12T14:31:00.000Z':null,
      canOpen:lane==='manager'&&status==='not_opened',canAcknowledge:lane==='worker'&&status==='awaiting_worker'}});
  });
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByRole('button',{name:'Show all dates',exact:true}).click();
  await agenda.getByRole('button',{name:'Include completed and cancelled'}).click();
  const visit=agenda.getByRole('article',{name:'Completed care visit'});
  const handoff=visit.getByRole('region',{name:'Internal completed-care handoff'});
  await handoff.getByRole('button',{name:'Check handoff status'}).click();
  await expect(handoff.getByRole('alert')).toContainText('Could not verify');
  await expect(handoff.getByRole('button',{name:'Open staff handoff'})).toHaveCount(0);
  expect(commands).toHaveLength(0);
  wrongVisit=false;wrongDate=true;
  await handoff.getByRole('button',{name:'Check handoff status'}).click();
  await expect(handoff.getByRole('alert')).toContainText('Could not verify');
  await expect(handoff.getByRole('button',{name:'Open staff handoff'})).toHaveCount(0);
  wrongDate=false;
  await handoff.getByRole('button',{name:'Check handoff status'}).click();
  await expect(handoff.getByRole('status')).toHaveText('No handoff open');
  expect(commands).toHaveLength(0);
  wrongObservation=true;
  await handoff.getByRole('button',{name:'Open staff handoff'}).click();
  await expect(handoff.getByRole('alert')).toContainText('Could not verify');
  await expect(handoff.getByRole('status')).toHaveCount(0);
  await expect(handoff.getByRole('button',{name:'Open staff handoff'})).toHaveCount(0);
  expect(commands).toHaveLength(1);
  wrongObservation=false;
  await handoff.getByRole('button',{name:'Check handoff status'}).click();
  await expect(handoff.getByRole('status')).toHaveText('Awaiting assigned worker acknowledgment');
  await expect(handoff.getByRole('button',{name:'Acknowledge staff review'})).toHaveCount(0);
  lane='worker';
  await handoff.getByRole('button',{name:'Check handoff status'}).click();
  await handoff.getByRole('button',{name:'Acknowledge staff review'}).click();
  await expect(handoff.getByRole('status')).toHaveText('Assigned worker acknowledged');
  await expect(handoff).not.toContainText('Private notes outside this handoff');
  expect(commands).toHaveLength(2);
  expect(await handoff.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet worker submits one internal correction and manager approves it on a phone without altering original care',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('done','service_booking','Synthetic completed visit','completed',{
    petId:'pet',date:'2027-06-12',startTime:'09:00',duration:30,staff:'Synthetic worker',location:'Private room',
    workerQualificationId:'synthetic-qualification',careRecordedAt:'2027-06-12T14:00:00.000Z',
    careWater:'offered',careActivity:'completed',careCondition:'settled',shareCareChecklist:true,ownerSummary:'Historical owner bytes',
  })];
  await openFixture(page,'pet',records,{userId:'synthetic-worker',manager:false});
  let lane:'worker'|'manager'='worker',stage='none';
  const writes:unknown[]=[];
  await page.route('**/completed-care-handoff/correction*',async route=>{
    const req=route.request(),url=new URL(req.url());
    expect(req.headers()['x-tenant-id']).toBe('tenant-sample');
    if(req.method()==='GET')expect(Object.fromEntries(url.searchParams)).toEqual({visitId:'done',expectedVersion:'1'});
    else{
      expect(req.method()).toBe('POST');
      const body=req.postDataJSON();writes.push(body);
      if(lane==='worker'){
        expect(body).toEqual({action:'propose',visitId:'done',expectedVersion:1,field:'activity',value:'adapted',verified:true});
        stage='pending';
      }else{
        expect(body).toEqual({action:'decide',visitId:'done',expectedVersion:1,proposalId:'saved-proposal',outcome:'approved'});
        stage='approved';
      }
    }
    return route.fulfill({json:{visitVersion:1,original:{water:'offered',activity:'completed',condition:'settled'},state:stage,
      canPropose:lane==='worker'&&stage==='none',canApprove:lane==='manager'&&stage==='pending',canDecline:lane==='manager'&&stage==='pending',
      proposal:stage==='none'?null:{id:'saved-proposal',field:'activity',original:'completed',corrected:'adapted'}}});
  });
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByRole('button',{name:'Show all dates',exact:true}).click();
  await agenda.getByRole('button',{name:'Include completed and cancelled'}).click();
  const card=agenda.getByRole('region',{name:'Internal completed checklist correction'});
  await card.getByRole('button',{name:'Check checklist correction'}).click();
  const form=card.getByRole('form',{name:'Propose exact checklist correction'});
  await form.getByLabel('Checklist field').selectOption('activity');
  await form.getByRole('combobox',{name:/^Corrected choice/}).selectOption('adapted');
  await form.getByRole('button',{name:'Submit internal correction'}).click();
  expect(writes).toHaveLength(0);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Submit internal correction'}).click();
  await expect(card.getByRole('status')).toHaveText('Worker correction awaiting independent manager review');
  await expect(card.getByRole('button',{name:'Approve internal correction'})).toHaveCount(0);
  lane='manager';
  await card.getByRole('button',{name:'Check checklist correction'}).click();
  await card.getByRole('button',{name:'Approve internal correction'}).click();
  await expect(card.getByRole('status')).toHaveText('Internal correction approved');
  await expect(card).toContainText('Planned activity: Completed → Adapted');
  expect(records[0]).toMatchObject({status:'completed',version:1,data:{careActivity:'completed',ownerSummary:'Historical owner bytes'}});
  expect(writes).toHaveLength(2);
  expect(await card.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

for(const receipt of ['exact','wrong revision'] as const)test('Pet manager scans verified shift coverage exceptions on a phone, dispatch receipt '+receipt,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-12',proof='a'.repeat(64);
  const records=[
    row('worker','worker_qualification','Synthetic qualification','revoked',{workerId:'synthetic-worker',effectiveFrom:date,validThrough:date}),
    row('covered-check','service_booking','Private scheduled visit','booked',{date,startTime:'10:00',duration:30,
      petId:'pet',staff:'Private worker',location:'Private address',workerQualificationId:'worker'}),
    row('open-check','service_booking','Synthetic visit with open incident','booked',{date,startTime:'12:00',duration:30,
      petId:'pet',staff:'On-duty worker',workerQualificationId:'worker'}),
    row('stale-check','service_booking','Synthetic revised visit','booked',{date,startTime:'13:00',duration:30,
      petId:'pet',staff:'On-duty worker',workerQualificationId:'worker'}),
    row('open-dispatch','visit_dispatch','Existing exact dispatch','open',{
      visitId:'open-check',visitDate:date,visitTime:'12:00',originalBookingVersion:1,originalQualificationId:'worker',
      incident:'coverage_gap',incidentNote:'Exact existing incident note'}),
    row('stale-dispatch','visit_dispatch','Existing historical dispatch','open',{
      visitId:'stale-check',visitDate:date,visitTime:'13:00',originalBookingVersion:2,originalQualificationId:'worker',
      incident:'coverage_gap',incidentNote:'Different historical incident note'}),
    row('named-check','service_booking','Legacy scheduled visit','booked',{date,startTime:'11:00',duration:30,
      petId:'pet',staff:'Private named worker',location:'Private address'}),
  ];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  let reads=0;
  await page.route('**/industry-operations/worker-coverage*',async route=>{
    const req=route.request(),url=new URL(req.url());reads++;
    expect(req.method()).toBe('GET');
    expect(Object.fromEntries(url.searchParams)).toEqual({date});
    if(reads===1)return route.fulfill({json:{state:'checked',date,checked:0,evidence:[{
      visitId:'covered-check',visitVersion:1,date,time:'10:00',status:'booked',code:'qualification_revoked',proof,dispatch:'ready'}]}});
    return route.fulfill({json:{state:'checked',date,checked:4,evidence:[
      {visitId:'covered-check',visitVersion:1,date,time:'10:00',status:'booked',code:'qualification_revoked',proof,dispatch:'ready'},
      {visitId:'open-check',visitVersion:1,date,time:'12:00',status:'booked',code:'qualification_revoked',proof:null,dispatch:'already_open'},
      {visitId:'stale-check',visitVersion:1,date,time:'13:00',status:'booked',code:'qualification_revoked',proof:null,dispatch:'already_open'},
      {visitId:'named-check',visitVersion:1,date,time:'11:00',status:'booked',code:'named_only',proof:null,dispatch:'unavailable'},
    ]}});
  });
  if(receipt==='wrong revision')await page.route('**/industry-operations',async route=>{
    if(route.request().method()!=='POST')return route.fallback();
    return route.fulfill({status:201,json:row('wrong-receipt','visit_dispatch','Visit dispatch incident','open',{
      visitId:'covered-check',visitDate:date,visitTime:'10:00',originalBookingVersion:2,originalQualificationId:'worker',
      incident:'coverage_gap',incidentNote:'Unconfirmed fixture receipt',
    })});
  });
  const writes:unknown[]=[];
  page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/industry-operations'))writes.push(req.postDataJSON());});
  const queue=page.getByLabel('Worker coverage exceptions',{exact:true});
  await queue.getByText('Worker coverage exceptions',{exact:true}).click();
  await queue.getByLabel('Coverage date').fill(date);
  await queue.getByRole('button',{name:'Check worker coverage'}).click();
  await expect(queue.getByRole('alert')).toContainText('Could not verify worker coverage',{timeout:3000});
  await expect(queue.getByRole('article')).toHaveCount(0);
  await queue.getByRole('button',{name:'Check worker coverage'}).click();
  const known=queue.getByRole('article',{name:'Coverage exception at 10:00'});
  const unknown=queue.getByRole('article',{name:'Coverage exception at 11:00'});
  await expect(known).toContainText('qualification was revoked');
  await expect(unknown).toContainText('not a verified account assignment');
  await expect(unknown.getByRole('button')).toHaveCount(0);
  await expect(queue).not.toContainText(/Private worker|Private address/);
  expect(writes).toHaveLength(0);
  const filter=queue.getByLabel('Filter coverage exceptions');
  await filter.selectOption('open');
  await expect(queue.getByText('1 of 4 exceptions shown.')).toBeVisible();
  await expect(known).toHaveCount(0);
  await expect(unknown).toHaveCount(0);
  await expect(queue.getByRole('article',{name:'Coverage exception at 13:00'})).toHaveCount(0);
  await filter.selectOption('review');
  await expect(unknown).toBeVisible();
  await expect(queue.getByRole('article',{name:'Coverage exception at 13:00'})).toBeVisible();
  await filter.selectOption('all');
  const existing=queue.getByRole('article',{name:'Coverage exception at 12:00'});
  const stale=queue.getByRole('article',{name:'Coverage exception at 13:00'});
  await expect(stale.getByRole('button',{name:'Review open dispatch incident'})).toHaveCount(0);
  const dispatchSection=page.getByText('Visit dispatch',{exact:true});
  await dispatchSection.click();
  const dispatchFilter=page.getByRole('combobox',{name:'Dispatch incident view'});
  const draftCard=page.getByRole('article',{name:date+' dispatch'}).filter({hasText:'Exact existing incident note'});
  await draftCard.getByLabel('Decision reason').fill('Retain this unsent dispatch decision note.');
  await dispatchFilter.selectOption('closed',{timeout:3500});
  await expect(draftCard).toHaveCount(0);
  await expect(page.getByText('No closed incidents in the loaded records.')).toBeVisible();
  await existing.getByRole('button',{name:'Review open dispatch incident'}).click({timeout:4000});
  const exactIncident=page.getByRole('article',{name:date+' dispatch'}).filter({hasText:'Exact existing incident note'});
  await expect(exactIncident).toBeFocused();
  await expect(dispatchFilter).toHaveValue('open');
  await expect(exactIncident.getByLabel('Decision reason')).toHaveValue('Retain this unsent dispatch decision note.');
  expect(writes).toHaveLength(0);
  expect(reads).toBe(2);
  await known.getByRole('button',{name:'Open coverage incident'}).click();
  if(receipt==='exact'){
    await expect(queue.getByRole('status')).toHaveText('Dispatch incident opened. The appointment and its assigned worker were not changed.');
  }else{
    await expect(queue.getByRole('alert')).toContainText('No new dispatch incident was confirmed',{timeout:2500});
    await expect(queue.getByText('Dispatch incident opened.',{exact:false})).toHaveCount(0);
    await expect(page.getByText('Unconfirmed fixture receipt')).toHaveCount(0);
    await expect(queue.getByRole('button',{name:'Open coverage incident'})).toHaveCount(0);
    await expect(queue.getByRole('button',{name:'Check worker coverage'})).toBeDisabled();
  }
  expect(reads).toBe(2);
  expect(writes).toEqual([{kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',data:{
    visitId:'covered-check',incident:'coverage_gap',incidentNote:'Verified coverage review',coverageProof:proof}}]);
  expect(records.find(row=>row.id==='covered-check')).toMatchObject({status:'booked',version:1});
  expect(await queue.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet manager confirms exact dated class trainer and replaces staffing atomically on a phone without seat activity',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('ready-class','group_class','Synthetic class','open',{classLabel:'Synthetic class',seriesId:'series',date:'2027-06-12',
      startTime:'10:00',duration:45,capacity:2,timeZone:'America/New_York',startsAtUtc:'2027-06-12T14:00:00.000Z'}),
    row('trainer','worker_qualification','Synthetic trainer','qualified',{workerId:'synthetic-worker',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
    row('backup','worker_qualification','Synthetic backup','qualified',{workerId:'synthetic-backup',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
  ];
  const posted:unknown[]=[];
  let wrongReplacementReceipt=false;
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  let staffingId:string|null=null,qualificationId:string|null=null;
  await page.route('**/industry-operations/class-staffing*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='GET')expect(Object.fromEntries(url.searchParams)).toEqual({classId:'ready-class',classVersion:'1'});
    else{
      expect(req.method()).toBe('POST');
      const body=req.postDataJSON();posted.push(body);
      if(body.action==='confirm'){
        expect(body).toEqual({action:'confirm',classId:'ready-class',classVersion:1,qualificationId:'trainer',qualificationVersion:1});
        staffingId='staffing-receipt';qualificationId='trainer';
      }else if(body.action==='replace'){
        expect(body).toEqual({action:'replace',classId:'ready-class',classVersion:1,staffingId:'staffing-receipt',
          qualificationId:'backup',qualificationVersion:1,reason:'schedule_change'});
        staffingId='replacement-receipt';qualificationId='backup';wrongReplacementReceipt=true;
      }else{
        expect(body).toEqual({action:'release',classId:'ready-class',classVersion:1,staffingId:'replacement-receipt'});
        staffingId=null;qualificationId=null;
      }
    }
    const classId=wrongReplacementReceipt?'different-class':'ready-class';wrongReplacementReceipt=false;
    return route.fulfill({json:{state:staffingId?'confirmed':'unconfirmed',classId,classVersion:1,canReplace:!!staffingId,
      staffingId,qualificationId,localDate:'2027-06-12',localTime:'10:00',timeZone:'America/New_York'}});
  });
  const cls=page.getByRole('article',{name:'Synthetic class',exact:true});
  await cls.getByRole('button',{name:'Show class roster'}).click();
  const lane=cls.getByRole('region',{name:'Class trainer staffing'});
  await lane.getByRole('button',{name:'Check trainer staffing'}).click();
  await expect(lane.getByRole('status')).toHaveText('No trainer confirmed.');
  expect(posted).toHaveLength(0);
  await lane.getByLabel('Trainer qualification').selectOption('trainer');
  await lane.getByRole('button',{name:'Confirm trainer'}).click();
  await expect(lane.getByRole('status')).toHaveText('Trainer confirmed for the recorded schedule. Synthetic trainer.');
  await lane.getByRole('button',{name:'Choose replacement trainer'}).click();
  const form=lane.getByRole('form',{name:'Replace trainer staffing'});
  await expect(form).toContainText('The original trainer remains scheduled');
  expect(posted).toHaveLength(1);
  await form.getByLabel('Replacement qualification').selectOption('backup');
  await form.getByLabel('Replacement reason').selectOption('schedule_change');
  await form.getByRole('button',{name:'Confirm trainer replacement'}).click();
  await expect(lane.getByRole('alert')).toContainText('No staffing change could be confirmed');
  await expect(lane.getByRole('status')).toHaveCount(0);
  await expect(lane.getByRole('button',{name:'Release trainer staffing'})).toHaveCount(0);
  await lane.getByRole('button',{name:'Check trainer staffing'}).click();
  await expect(lane.getByRole('status')).toHaveText('Trainer confirmed for the recorded schedule. Synthetic backup.');
  expect(posted).toHaveLength(2);
  await lane.getByRole('button',{name:'Release trainer staffing'}).click();
  await expect(lane.getByRole('status')).toHaveText('No trainer confirmed.');
  expect(posted).toHaveLength(3);
  expect(records[0]).toMatchObject({status:'open',version:1});
  expect(records.some(row=>row.kind==='class_enrollment')).toBe(false);
  expect(await lane.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet manager verifies source and records an exact dated eligibility renewal on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-04-09',through='2027-05-01',proof='b'.repeat(64);
  const records=[row('renew-visit','service_booking','Private synthetic booking','booked',{
    date,startTime:'10:00',duration:30,petId:'pet',staff:'Synthetic staff',location:'Private address',
  })];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  let renewed=false;
  const commands:unknown[]=[];
  await page.route('**/industry-operations/eligibility-desk*',async route=>{
    const req=route.request(),url=new URL(req.url());
    expect(req.method()).toBe('GET');
    expect(url.searchParams.get('start')).toBe(date);
    return route.fulfill({json:{start:date,through:fixtureEligibilityThrough(url,date),complete:true,items:renewed?[]:[
      {visitId:'renew-visit',visitVersion:1,pet:'Synthetic Moss',date,localTime:'10:00',
       code:'expired_on_visit',validThrough:'2027-04-07',proof,renewalEligible:true,reviewed:null},
      {visitId:'blocked-visit',visitVersion:1,pet:'Synthetic Pine',date,localTime:'11:00',
       code:'on_hold',validThrough:null,proof:'c'.repeat(64),renewalEligible:false,reviewed:null},
    ]}});
  });
  await page.route('**/industry-operations/eligibility-renewal',async route=>{
    const req=route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers()['x-tenant-id']).toBe('tenant-sample');
    commands.push(req.postDataJSON());
    renewed=true;
    return route.fulfill({json:{state:'recorded',receiptId:'immutable-renewal',effectiveFrom:date,validThrough:through}});
  });
  const queue=page.getByRole('region',{name:'Private service eligibility queue'});
  await queue.getByLabel('Review from').fill(date);
  await queue.getByRole('button',{name:'Scan booked visits'}).click();
  const valid=queue.getByRole('article',{name:'Synthetic Moss eligibility'});
  const ineligible=queue.getByRole('article',{name:'Synthetic Pine eligibility'});
  await expect(ineligible.getByRole('button',{name:'Review dated renewal'})).toHaveCount(0);
  await valid.getByRole('button',{name:'Review dated renewal'}).click();
  const form=valid.getByRole('form',{name:'Dated eligibility renewal'});
  await form.getByLabel('New valid-through date').fill(through);
  await form.getByLabel('Evidence reviewed').selectOption('written_record_reviewed');
  await form.getByRole('button',{name:'Record dated renewal'}).click();
  expect(commands).toHaveLength(0);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Record dated renewal'}).click();
  await expect(queue.getByText('Eligibility renewal recorded from 2027-04-09 through 2027-05-01. No booking moved and no message was sent.',
    {exact:true})).toBeVisible();
  expect(commands).toEqual([{visitId:'renew-visit',visitVersion:1,proof,validThrough:through,source:'written_record_reviewed',managerVerified:true}]);
  expect(records[0]).toMatchObject({status:'booked',version:1});
  expect(await queue.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet assigned worker explicitly reveals one contact purpose and does not retain it on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('visit-contacts-sample','service_booking','Synthetic contact visit','arrived',{petId:'pet',date:'2027-05-02',
    startTime:'10:00',duration:30,staff:'Synthetic worker',location:'Synthetic room',workerQualificationId:'qualification',
    actualArrivedAt:'2027-05-02T14:00:00.000Z',actualArrivalWorkerId:'worker-sample'})];
  await openFixture(page,'pet',records,{userId:'worker-sample',manager:false});
  const commands:unknown[]=[];
  await page.route('**/industry-operations/visit-contacts',async route=>{
    const req=route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers()['x-tenant-id']).toBe('tenant-sample');
    const body=req.postDataJSON();commands.push(body);
    return route.fulfill({json:{purpose:body.purpose,phone:body.purpose==='pickup'?'+12025550101':'+12025550100',visibleMs:30000}});
  });
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByRole('button',{name:'Show all dates',exact:true}).click();
  const contacts=agenda.getByRole('region',{name:'As-needed visit contacts'});
  await expect(contacts).toBeVisible();
  await expect(page.getByLabel('Private visit contact authorizations')).toHaveCount(0);
  await contacts.getByRole('button',{name:'Authorized pickup contact',exact:true}).click();
  expect(commands).toHaveLength(0);
  await contacts.getByRole('button',{name:'Reveal for this purpose now'}).click();
  await expect(contacts.getByText('+12025550101',{exact:true})).toBeVisible();
  await expect(contacts.getByText('+12025550100',{exact:true})).toHaveCount(0);
  await expect(contacts.locator('a[href^="tel:"]')).toHaveCount(0);
  await contacts.getByRole('button',{name:'Hide number'}).click();
  await expect(contacts.getByText('+12025550101',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}))).not.toMatch(/1202555010/);
  expect(commands).toEqual([{action:'reveal',visitId:'visit-contacts-sample',expectedVersion:1,purpose:'pickup',neededNow:true}]);
  expect(await contacts.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Pet staff pre-visit request opens only its current eligibility evidence on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-04-09';
  const visit=row('request-visit','service_booking','Selected booking','booked',
    {petId:'request-pet',date,startTime:'10:00',duration:45,staff:'Morgan'});
  const normal=row('request-ready','staff_request_intake','Verified intake','pending',
    {householdId:'request-house',petId:'request-pet',visitId:visit.id,visitVersion:1,
      originalDate:date,originalTime:'10:00',requestType:'previsit_safety_review'});
  const wrong=row('request-wrong','staff_request_intake','Old intake','pending',{...normal.data,householdId:'another-house'});
  const stale=row('request-stale','staff_request_intake','Reviewed intake','follow_up_reviewed',{...normal.data,reviewReason:'staff_follow_up_needed'});
  const rows=[row('request-house','household','Moss household','active',{}),
    row('another-house','household','Another household','active',{}),
    row('request-pet','pet_profile','Moss','active',{householdId:'request-house'}),visit,normal,wrong,stale];
  const mutations:string[]=[];
  page.on('request',req=>{if(['PUT','PATCH','POST','DELETE'].includes(req.method()))mutations.push(req.url());});
  await openFixture(page,'pet',rows,{userId:'manager',manager:true});
  const requests=page.getByLabel('Staff-recorded Pet requests');
  await requests.getByText('Staff-recorded visit requests',{exact:true}).click();
  const open=requests.getByRole('button',{name:'Open eligibility for this request',exact:true});
  await expect(open).toHaveCount(1);
  let reads=0;
  await page.route('**/eligibility-desk?*',route=>{
    expect(route.request().method()).toBe('GET');
    const query=new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(query)).toEqual({start:date,days:'1'});
    reads++;
    const item={visitVersion:1,date,localTime:'10:00',code:'on_hold',reviewed:null,proof:'a'.repeat(64)};
    return route.fulfill({json:{start:date,through:date,complete:true,items:[
      {...item,visitId:'similar-booking',pet:'Another pet'},
      {...item,visitId:visit.id,pet:'Moss'},
    ]}});
  });
  await open.click();
  const desk=page.getByRole('region',{name:'Private service eligibility queue'});
  await expect(desk).toBeFocused();
  await expect(desk.getByText('Reviewing one selected appointment on '+date+'. Other visits are not shown.')).toBeVisible();
  await desk.getByRole('button',{name:'Check selected appointment'}).click();
  await expect(desk.getByRole('article',{name:'Moss eligibility'})).toContainText('On hold for this visit');
  await expect(desk.getByRole('article',{name:'Another pet eligibility'})).toHaveCount(0);
  expect(reads).toBe(1);
  expect(mutations).toHaveLength(0);
  visit.version=2;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(desk.getByRole('status')).toContainText('The selected appointment or request changed.');
  await expect(desk.getByRole('button',{name:'Check selected appointment'})).toBeDisabled();
  await expect(desk.getByRole('article',{name:'Moss eligibility'})).toHaveCount(0);
  await page.reload();
  await page.addScriptTag({content:bundle});
  await requests.getByText('Staff-recorded visit requests',{exact:true}).click();
  await expect(open).toHaveCount(0);
  await expect(requests.getByText('This request no longer matches one current booked visit.')).toHaveCount(2);
  expect(mutations).toHaveLength(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Pet agenda filters same-name workers and next dates by exact assigned account on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const mutations:string[]=[];
  page.on('request',request=>{if(request.url().includes('/industry-operations')&&request.method()!=='GET')mutations.push(request.method());});
  await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
  const visit=(id:string,title:string,date:string,qualification?:string,petId?:string)=>row(id,'service_booking',title,'booked',{
    staff:'Morgan Lee',date,startTime:'09:00',duration:30,location:'Studio',...(petId?{petId}:{}),
    ...(qualification?{workerQualificationId:qualification}:{}),
  });
  const qualified=(id:string,workerId:string)=>row(id,'worker_qualification','Morgan Lee','qualified',{
    workerId,effectiveFrom:'2027-01-01',validThrough:'2027-12-31',
  });
  await openFixture(page,'pet',[
    qualified('first','worker-a'),qualified('renewal','worker-a'),qualified('second','worker-b'),
    row('pines','household','Pines household','active',{}),
    row('cedars','household','Cedars household','active',{}),
    row('pines-pet','pet_profile','Moss','active',{householdId:'pines',species:'Dog'}),
    row('cedars-pet','pet_profile','Moss','active',{householdId:'cedars',species:'Dog'}),
    visit('first-visit','First worker visit','2027-12-10','first','pines-pet'),
    visit('similar-pet','Same-name pet visit','2027-12-10','first','cedars-pet'),
    visit('second-visit','Different worker visit','2027-12-10','second'),
    visit('different-next','Different worker early day','2027-12-11','second'),
    visit('renewed-visit','Renewed worker visit','2027-12-12','renewal','pines-pet'),
    {...visit('arrived-renewal','Checked-in visit to finish','2027-12-13','renewal','pines-pet'),status:'arrived'},
    {...visit('alternate-arrived','Second checked-in visit','2027-12-13','renewal','cedars-pet'),status:'arrived'},
    {...visit('archived','Archived worker visit','2027-12-11','first'),status:'completed'},
    visit('legacy-visit','Legacy visit','2027-12-10'),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  const filter=agenda.getByLabel('Assigned staff filter');
  await agenda.getByLabel('Agenda date').fill('2027-12-10');
  await filter.selectOption({label:'Morgan Lee (linked staff 1)'});
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Different worker visit'})).toHaveCount(0);
  await expect(agenda.getByRole('article',{name:'Legacy visit'})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Next booked day: 2027-12-12'}).click();
  await expect(agenda.getByRole('article',{name:'Renewed worker visit'})).toBeVisible();
  await agenda.getByRole('button',{name:'Previous booked day: 2027-12-10'}).click();
  await expect(agenda.getByLabel('Agenda date')).toBeFocused();
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Different worker visit'})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Show all dates'}).click();
  await expect(agenda.getByRole('article',{name:'Renewed worker visit'})).toBeVisible();
  await agenda.getByRole('button',{name:'Today',exact:true}).click();
  await expect(agenda.getByLabel('Agenda date')).toHaveValue('2027-12-10');
  await expect(agenda.getByRole('article',{name:'Renewed worker visit'})).toHaveCount(0);
  await expect(filter).toHaveValue('account:worker-a');
  const unfinished=agenda.getByRole('button',{name:'Show check-ins to finish'});
  await unfinished.click({timeout:2000});
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toHaveCount(0);
  await expect(agenda.getByRole('button',{name:'Next booked day: 2027-12-12'})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Next check-in day: 2027-12-13'}).click();
  const arrived=agenda.getByRole('article',{name:'Checked-in visit to finish'});
  await expect(arrived).toBeVisible();
  await arrived.getByRole('button',{name:'Record completion'}).click();
  const draft=arrived.getByRole('form',{name:'Complete visit'});
  await draft.getByLabel('Follow-up for staff').fill('Unsaved visit follow-up');
  await expect(unfinished).toBeDisabled();
  await expect(agenda.getByLabel('Agenda date')).toBeDisabled();
  await expect(filter).toBeDisabled();
  await expect(agenda.getByRole('combobox',{name:'Pet filter',exact:true})).toBeDisabled();
  await expect(agenda.getByRole('button',{name:'Today',exact:true})).toBeDisabled();
  await expect(agenda.getByRole('button',{name:'Show 7 days'})).toBeDisabled();
  await expect(agenda.getByRole('article',{name:'Second checked-in visit'}).getByRole('button',{name:'Record completion'})).toBeDisabled();
  await expect(draft.getByLabel('Follow-up for staff')).toHaveValue('Unsaved visit follow-up');
  await arrived.getByRole('button',{name:'Cancel'}).click();
  await expect(agenda.getByLabel('Agenda date')).toBeEnabled();
  await unfinished.click();
  await agenda.getByRole('button',{name:'Today',exact:true}).click();
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toBeVisible();
  await filter.selectOption({label:'Morgan Lee (name only)'});
  await expect(agenda.getByRole('article',{name:'Legacy visit'})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toHaveCount(0);
  await expect(agenda.getByRole('button',{name:/Next booked day/})).toHaveCount(0);
  await filter.selectOption('account:worker-a');
  const petFilter=agenda.getByRole('combobox',{name:'Pet filter',exact:true});
  await petFilter.selectOption({label:'Moss · Pines household'},{timeout:3500});
  await expect(agenda.getByRole('article',{name:'Same-name pet visit'})).toHaveCount(0);
  await expect(agenda.getByRole('article',{name:'First worker visit'})).toBeVisible();
  await agenda.getByRole('button',{name:'Next booked day: 2027-12-12'}).click();
  await expect(agenda.getByRole('article',{name:'Renewed worker visit'})).toBeVisible();
  await petFilter.selectOption({label:'Moss · Cedars household'});
  await expect(agenda.getByRole('article')).toHaveCount(0);
  await expect(agenda.getByRole('button',{name:'Previous booked day: 2027-12-10'})).toBeVisible();
  expect(mutations).toEqual([]);
});

test('Pet sealed checklist remains recoverable after the worker checks a different visit',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const session={userId:'active-worker',secure:true,restartSeals:{target:'a'.repeat(64),other:'b'.repeat(64),denied:null}};
  const arrived={petId:'pet',workerQualificationId:'worker',date:'2027-06-09',
    startTime:'09:00',duration:45,staff:'Morgan',location:'Training yard',instruction:'',followUp:'',
    actualArrivalWorkerId:session.userId,actualArrivedAt:'2027-06-09T13:00:00.000Z'};
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),
    row('target','service_booking','Target care visit','arrived',arrived),
    row('other','service_booking','Other care visit','arrived',{...arrived,startTime:'10:00'}),
    row('denied','service_booking','Changed care visit','arrived',{...arrived,startTime:'11:00'})];
  const checked:string[]=[];let writes=0;
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.endsWith('/care-recovery-scope'))checked.push(url.searchParams.get('visitId')!);
    if(request.method()!=='GET'&&url.pathname.includes('/industry-operations'))writes++;
  });
  await openFixture(page,'pet',records,session);
  const form=page.getByRole('form',{name:'Complete visit'});
  const controls=form.getByRole('region',{name:'Interrupted checklist recovery'});
  async function open(title:string,action:string,reload=false){
    if(reload){await page.reload();await page.addScriptTag({content:bundle});}
    await page.getByLabel('Agenda date').fill('2027-06-09');
    await page.getByRole('article',{name:title,exact:true}).getByRole('button',{name:action,exact:true}).click();
  }
  await open('Target care visit','Record completion');
  await form.getByLabel('Record the care I provided on this visit').check();
  await form.getByLabel('Water',{exact:true}).selectOption('offered');
  await form.getByLabel('Planned activity').selectOption('adapted');
  await form.getByLabel('End-of-visit observation').selectOption('needs_followup');
  await controls.getByRole('button',{name:'Secure choices for restart'}).click();
  await expect(controls.getByText(/Three choices secured/)).toBeVisible();
  await open('Other care visit','Check for a saved checklist',true);
  await expect(controls.getByText(/No matching saved choices/)).toBeVisible();
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  await open('Changed care visit','Check for a saved checklist',true);
  await expect(controls.getByText(/Nothing was recovered/)).toBeVisible();
  await expect(form.getByLabel('Record the care I provided on this visit')).not.toBeChecked();
  await open('Target care visit','Check for a saved checklist',true);
  await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
  await expect(form.getByLabel('Planned activity')).toHaveValue('adapted');
  await expect(form.getByLabel('End-of-visit observation')).toHaveValue('needs_followup');
  expect(checked).toEqual(['target','other','denied','target']);
  expect(writes).toBe(0);
});

test('Pet manager downloads clean exact duration handoff without names or writes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[
    row('qual','worker_qualification','Private worker name','qualified',{workerId:'worker-a',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'}),
    row('snapshot','visit_time_export_review','Private review name','recorded',{workerId:'worker-a',from:'2027-06-10',through:'2027-06-11',
      state:'recorded',unplaced:0,reviewedAt:'2027-06-11T12:00:00.000Z',snapshotJson:'[["2027-06-10",1,1801250,0],["2027-06-11",2,2450001,0]]'}),
    row('unplaced','visit_time_export_review','Unplaced review','recorded',{workerId:'worker-a',from:'2027-06-10',through:'2027-06-11',
      state:'recorded',unplaced:1,reviewedAt:'2027-06-11T12:00:00.000Z',snapshotJson:'[["2027-06-10",1,1801250,0]]'}),
  ];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const report=page.getByLabel('Private assigned visit time');
  await report.getByText('Assigned visit time review',{exact:true}).click();
  await report.getByLabel('Review from').fill('2027-06-10');
  await report.getByLabel('Review through').fill('2027-06-11');
  await report.getByLabel('Review worker').selectOption('worker-a');
  const handoff=report.getByRole('button',{name:'Download clean duration handoff CSV'});
  await expect(handoff).toHaveCount(1);
  await expect(report.getByText(/Cannot group 1 record/)).toBeVisible();
  const downloaded=page.waitForEvent('download');
  await handoff.click();
  const result=await downloaded;
  expect(result.suggestedFilename()).toBe('pet-verified-visit-duration-2027-06-10-to-2027-06-11.csv');
  expect(await readFile((await result.path())!, 'utf8')).toBe('service_date,verified_visit_count,observed_duration_ms\r\n2027-06-10,1,1801250\r\n2027-06-11,2,2450001\r\n');
  let extraDownloads=0;
  page.on('download',()=>{extraDownloads++;});
  await page.route('**/visit-time-export-scope?*',route=>route.fulfill({status:404,json:{error:'Not verified'}}));
  await handoff.click();
  await expect(report.getByRole('alert')).toContainText('No file was downloaded.');
  expect(extraDownloads).toBe(0);
  expect(writes).toEqual([]);
  await openFixture(page,'pet',records,{userId:'synthetic-member',manager:false});
  await expect(handoff).toHaveCount(0);
});

test('Pet manager can close a changed dispatch as history but cannot offer a stale backup',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-07-09',writeBodies:unknown[]=[];
  const terms={effectiveFrom:'2027-07-01',validThrough:'2027-07-31'};
  const original=row('incident','visit_dispatch','Synthetic missed visit','open',{
    visitId:'affected',visitDate:date,visitTime:'10:00',originalWorkerId:'morgan',
    originalQualificationId:'primary',originalBookingVersion:1,originalStaff:'Morgan',incident:'missed',incidentNote:'Synthetic proof'});
  const moved={...row('affected','service_booking','Changed appointment','booked',{
    date,startTime:'11:00',staff:'Morgan',workerQualificationId:'primary'}),version:2};
  await openFixture(page,'pet',[original,moved,row('backup','worker_qualification','Casey','qualified',{...terms,workerId:'casey'})]);
  page.on('request',request=>{if(request.method()==='PATCH')writeBodies.push(request.postDataJSON());});
  await page.getByText('Visit dispatch',{exact:true}).click();
  const incident=page.getByRole('article',{name:date+' dispatch'});
  await expect(incident.getByText('Visit changed since this incident was opened. Review the current appointment before assigning coverage.',{exact:true})).toBeVisible();
  const decision=incident.getByLabel('Dispatch decision');
  await expect(decision.getByRole('option',{name:'Assign qualified backup'})).toHaveAttribute('disabled','');
  await expect(incident.getByLabel('Backup worker')).toHaveCount(0);
  expect(writeBodies).toEqual([]);
  await decision.selectOption('closed_no_change');
  await incident.getByLabel('Decision reason').fill('Appointment already changed separately.');
  await Promise.all([
    page.waitForResponse(response=>response.request().method()==='GET'&&
      new URL(response.url()).pathname.endsWith('/industry-operations')),
    incident.getByRole('button',{name:'Record dispatch decision'}).click(),
  ]);
  await expect(incident.getByText('Closed without changing visit.',{exact:true})).toBeVisible();
  expect(writeBodies).toEqual([expect.objectContaining({status:'closed_no_change',data:{
    resolutionNote:'Appointment already changed separately.',replacementQualificationId:null}})]);
  expect(moved.version).toBe(2);
});

test('Pet manager closes a mixed attendance roster one unresolved reservation at a time on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('house','household','Synthetic household','active',{}),
    row('class','group_class','Mixed attendance','open',{classLabel:'Mixed attendance',date:'2027-08-02',startTime:'10:00',duration:30,capacity:8}),
    ...['Moss','Pine','Oak','Birch','Elm'].flatMap((name,index)=>[
      row('pet-'+index,'pet_profile',name,'active',{householdId:'house',species:'Dog'}),
      row('seat-'+index,'class_enrollment','Class reservation',
        ['reserved','attended','reserved','no_show','cancelled'][index],{classId:'class',petId:'pet-'+index}),
    ])];
  await openFixture(page,'pet',records);
  const writes:string[]=[];
  page.on('request',req=>{if(req.method()==='PATCH')writes.push(new URL(req.url()).pathname.split('/').at(-1)!);});
  const roster=page.getByRole('article',{name:'Mixed attendance',exact:true});
  await roster.getByRole('button',{name:'Show class roster'}).click();
  const closeout=roster.getByRole('region',{name:'Attendance closeout'});
  await expect(closeout.getByText('2 unresolved · 1 attended · 1 no-show · 1 released')).toBeVisible();
  await closeout.getByLabel('Show only unresolved reservations').check();
  expect(writes).toEqual([]);
  await expect(roster.getByRole('group',{name:'Pine reservation'})).toHaveCount(0);
  await expect(roster.getByRole('button',{name:'Complete class'})).toBeDisabled();
  await roster.getByRole('group',{name:'Moss reservation'}).getByRole('button',{name:'Mark attended'}).click();
  await expect(roster.getByRole('group',{name:'Moss reservation'})).toHaveCount(0);
  page.once('dialog',dialog=>void dialog.accept());
  await roster.getByRole('group',{name:'Oak reservation'}).getByRole('button',{name:'Mark no-show'}).click();
  await expect(closeout.getByText('0 unresolved · 2 attended · 2 no-show · 1 released')).toBeVisible();
  await expect(closeout.getByText('No unresolved reservations in the loaded roster.')).toBeVisible();
  expect(writes).toEqual(['seat-0','seat-2']);
  await roster.getByRole('button',{name:'Complete class'}).click();
  await expect(roster.getByText('Completed',{exact:true})).toBeVisible();
  await expect(roster.getByRole('group',{name:'Pine reservation'})).toContainText('Attended');
  expect(writes).toEqual(['seat-0','seat-2','class']);
});

test('Pet agenda shows seven selected calendar days without mixing workers on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const writes:string[]=[];
  page.on('request',request=>{if(request.url().includes('/industry-operations')&&request.method()!=='GET')writes.push(request.method());});
  const visit=(id:string,title:string,date:string,status='booked',staff='Avery')=>
    row(id,'service_booking',title,status,{staff,date,startTime:'09:00',duration:30,location:'Studio'});
  await openFixture(page,'pet',[
    visit('before','Before range','2027-12-28'),
    visit('start','Start of range','2027-12-29'),
    visit('middle','Turn of year','2028-01-01','arrived'),
    visit('end','Final day','2028-01-04'),
    visit('after','After range','2028-01-05'),
    visit('finished','Finished visit','2028-01-02','completed'),
    visit('other','Another worker','2028-01-03','booked','Jordan'),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByLabel('Agenda date').fill('2027-12-29');
  await agenda.getByLabel('Assigned staff filter').selectOption({label:'Avery (name only)'});
  await agenda.getByRole('button',{name:'Show 7 days',exact:true}).click({timeout:3500});
  await expect(agenda.getByText('Showing 2027-12-29 through 2028-01-04')).toBeVisible();
  await expect(agenda.getByRole('article')).toHaveCount(3);
  for(const name of ['Start of range','Turn of year','Final day'])await expect(agenda.getByRole('article',{name})).toBeVisible();
  for(const name of ['Before range','After range','Finished visit','Another worker'])await expect(agenda.getByRole('article',{name})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Include completed and cancelled'}).click();
  await expect(agenda.getByRole('article',{name:'Finished visit'})).toBeVisible();
  await agenda.getByRole('button',{name:'Show all dates'}).click();
  await expect(agenda.getByRole('article',{name:'After range'})).toBeVisible();
  await agenda.getByRole('button',{name:'Show 7 days',exact:true}).click();
  await agenda.getByLabel('Agenda date').fill('2028-01-05');
  await expect(agenda.getByRole('article')).toHaveCount(1);
  await expect(agenda.getByRole('article',{name:'After range'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(writes).toEqual([]);
});

test('Pet agenda finds appointments without a linked staff account before a shift on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const mutations:string[]=[];
  page.on('request',req=>{if(req.url().includes('/industry-operations')&&req.method()!=='GET')mutations.push(req.method());});
  await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
  const visit=(id:string,title:string,date:string,status:string,fields:Record<string,string>)=>row(id,'service_booking',title,status,
    {date,startTime:'09:00',duration:30,location:'Studio',...fields});
  await openFixture(page,'pet',[
    row('qualification','worker_qualification','Morgan','qualified',{workerId:'linked-worker',effectiveFrom:'2027-01-01',validThrough:'2027-12-31'}),
    visit('linked','Linked visit','2027-12-10','booked',{workerQualificationId:'qualification',staff:'Morgan'}),
    visit('named','Name-only walk','2027-12-10','booked',{staff:'Morgan'}),
    visit('unknown','Unverified assignment','2027-12-10','booked',{workerQualificationId:'missing-qualification'}),
    visit('linked-soon','Linked pickup','2027-12-11','booked',{workerQualificationId:'qualification'}),
    visit('archived-no-staff','Cancelled stay','2027-12-11','cancelled',{}),
    visit('not-assigned','Unassigned visit','2027-12-12','arrived',{}),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  const filter=agenda.getByLabel('Assigned staff filter');
  await agenda.getByLabel('Agenda date').fill('2027-12-10');
  await filter.selectOption({label:'No linked staff account'},{timeout:3000});
  for(const title of ['Name-only walk','Unverified assignment'])await expect(agenda.getByRole('article',{name:title,exact:true})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Linked visit',exact:true})).toHaveCount(0);
  await expect(agenda.getByRole('status')).toHaveText('Name-only, unverified and unassigned visits are shown. This does not confirm staffing.');
  await expect(agenda.getByRole('button',{name:'Next booked day: 2027-12-11'})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Next booked day: 2027-12-12'}).click();
  await expect(agenda.getByRole('article',{name:'Unassigned visit',exact:true})).toContainText('Unassigned staff');
  await expect(filter).toHaveValue('no-linked-account');
  await agenda.getByRole('button',{name:'Show 7 days'}).click();
  await expect(agenda.getByRole('status')).toContainText('Showing 2027-12-12 through 2027-12-18');
  await filter.selectOption({label:'All staff'});
  await expect(agenda.getByText('This does not confirm staffing.',{exact:false})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Today',exact:true}).click();
  await expect(agenda.getByRole('article',{name:'Linked visit',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(mutations).toEqual([]);
});

test('Pet front desk finds the right service or household without losing an open completion',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const visit=(id:string,title:string,date:string,status:string,petId:string)=>
    row(id,'service_booking',title,status,{date,startTime:'09:00',duration:30,petId,location:'Main room',instruction:'Hidden-handling-keyword'});
  let writes=0;
  page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/industry-operations'))writes++;});
  await openFixture(page,'pet',[
    row('house-a','household','Pines Family','active',{}),row('house-b','household','Cedars Family','active',{}),
    row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),
    row('pet-b','pet_profile','Moss','active',{householdId:'house-b',species:'Dog'}),
    visit('visit-a','Nail trim','2027-12-10','arrived','pet-a'),
    visit('visit-b','Nail trim','2027-12-10','booked','pet-b'),
    visit('visit-c','Yard training','2027-12-12','booked','pet-a'),
    visit('visit-d','Bath and brush','2027-12-13','completed','pet-a'),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  const search=agenda.getByLabel('Find a visit');
  await agenda.getByLabel('Agenda date').fill('2027-12-10');
  await search.fill('  NAIL   pines  ');
  await expect(agenda.getByRole('article',{name:'Nail trim'})).toHaveCount(1);
  await expect(agenda.getByRole('article')).toContainText('Pines Family');
  await agenda.getByRole('button',{name:'Record completion'}).click();
  await expect(search).toBeDisabled();
  await agenda.getByRole('form',{name:'Complete visit'}).getByRole('button',{name:'Cancel',exact:true}).click();
  await search.fill('yard');
  await expect(agenda.getByRole('article')).toHaveCount(0);
  await agenda.getByRole('button',{name:'Next booked day: 2027-12-12'}).click();
  await expect(agenda.getByRole('article',{name:'Yard training'})).toBeVisible();
  await agenda.getByRole('button',{name:'Show all dates'}).click();
  await search.fill('bath');
  await expect(agenda.getByRole('article')).toHaveCount(0);
  await agenda.getByRole('button',{name:'Include completed and cancelled'}).click();
  await expect(agenda.getByRole('article',{name:'Bath and brush'})).toBeVisible();
  await search.fill('Hidden-handling-keyword');
  await expect(agenda.getByRole('article')).toHaveCount(0);
  expect(writes).toBe(0);
});

test('390px Pet dispatch checks a mismatched save response without replaying the decision',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-07-09',reason='The appointment was moved separately.';
  const original=row('same-incident','visit_dispatch','Synthetic missed visit','open',{
    visitId:'affected',visitDate:date,visitTime:'10:00',originalWorkerId:'morgan',
    originalQualificationId:'primary',originalBookingVersion:1,originalStaff:'Morgan',incident:'missed',incidentNote:'Synthetic proof'});
  const records=[original,{...row('affected','service_booking','Moved appointment','booked',{
    date,startTime:'11:00',staff:'Morgan',workerQualificationId:'primary'}),version:2}];
  await openFixture(page,'pet',records);
  let writes=0,reads=0;
  page.on('request',request=>{if(request.method()==='GET'&&request.url().endsWith('/industry-operations'))reads++;});
  await page.route('**/industry-operations/same-incident',async route=>{
    expect(route.request().method()).toBe('PATCH');
    expect(route.request().postDataJSON()).toEqual({expectedVersion:1,status:'closed_no_change',
      data:{resolutionNote:reason,replacementQualificationId:null}});
    writes++;
    records[0]={...original,status:'closed_no_change',version:2,data:{...original.data,resolutionNote:reason,replacementQualificationId:null}};
    return route.fulfill({json:{...records[0],id:'different-incident'}});
  });
  await page.getByText('Visit dispatch',{exact:true}).click();
  const incident=page.getByRole('article',{name:date+' dispatch'});
  await incident.getByLabel('Dispatch decision').selectOption('closed_no_change');
  await incident.getByLabel('Decision reason').fill(reason);
  const before=reads;
  await incident.getByRole('button',{name:'Record dispatch decision'}).click();
  const recovery=page.getByRole('region',{name:'Dispatch decision recovery'});
  await expect(recovery.getByText('The decision response was not confirmed.',{exact:false})).toBeVisible();
  expect(reads).toBe(before);
  await expect(incident.getByText('Closed without changing visit.',{exact:true})).toHaveCount(0);
  await recovery.getByRole('button',{name:'Check exact incident'}).click();
  await expect(recovery.getByText('The saved incident was closed without changing the visit.',{exact:true})).toBeVisible();
  expect(reads).toBe(before+1);
  expect(writes).toBe(1);
  expect(records[1].version).toBe(2);
});

test('Pet manager does not report an appointment move from a mismatched saved visit on a phone',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const date='2027-06-12',time='14:00';
  const records=[
    row('house','household','Synthetic Household','active',{handoff:'Private household'}),
    row('pet','pet_profile','Synthetic Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
    row('booking','service_booking','Existing appointment','booked',{petId:'pet',date:'2027-06-10',startTime:'09:00',duration:30,
      staff:'Private worker',location:'Private address',instruction:'Private notes',followUp:'',workerQualificationId:'assigned',roomId:'room'}),
    row('intake','staff_request_intake','Staff request','pending',{householdId:'house',petId:'pet',visitId:'booking',visitVersion:1,
      requestType:'alternate_time',source:'in_person_verified',staffVerified:true,preferredDate:date,preferredWindow:'afternoon',
      originalDate:'2027-06-10',originalTime:'09:00'}),
    row('review','request_slot_review','Verified check','recorded',{requestId:'intake',requestVersion:1,visitId:'booking',visitVersion:1,
      checkedDate:date,checkedAt:'2027-06-10T12:00:00.000Z',results:JSON.stringify([
        {time,verdict:'recorded_checks_passed',blocked:[],unknown:[]}])}),
  ];
  await openFixture(page,'pet',records,{userId:'synthetic-manager',manager:true});
  const writes:unknown[]=[];
  await page.route('**/industry-operations/booking',async route=>{
    const req=route.request();
    expect(req.method()).toBe('PATCH');writes.push(req.postDataJSON());
    const prior=records.find(item=>item.id==='booking')!;
    return route.fulfill({json:{...prior,version:2,data:{...prior.data,date,startTime:'14:30',workerQualificationId:'another-worker'}}});
  });
  const desk=page.getByLabel('Staff-recorded Pet requests');
  await desk.getByText('Staff-recorded visit requests',{exact:true}).click();
  const check=desk.getByRole('region',{name:'Check requested timing alternatives'});
  const choice=check.getByRole('article',{name:time+' candidate'});
  await choice.getByRole('button',{name:'Select this timing option'}).click();
  await choice.getByRole('button',{name:'Apply internal appointment move'}).click();
  await expect(check.getByRole('alert')).toContainText('Could not verify this exact appointment move',{timeout:3500});
  await expect(check.getByText(/The existing appointment was moved internally/)).toHaveCount(0);
  await expect(check.getByText(/Internal move recorded:/)).toHaveCount(0);
  expect(writes).toEqual([{expectedVersion:1,data:{date,startTime:time,applyRequestReviewId:'review',applyRequestReviewVersion:1}}]);
});

test('pet manager time off shows incomplete private evidence without breaking the rest of the desk',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const worker=row('original-pass','worker_qualification','Synthetic trainer','qualified',{workerId:'first-worker-acct-0001'});
  const another=row('other-pass','worker_qualification','Synthetic trainer','qualified',{workerId:'other-worker-acct-0002'});
  const rows=[worker,another,row('bad-absence','worker_time_off','Synthetic time off','draft',{
    qualificationId:worker.id,workerId:worker.data.workerId,workerLabel:worker.title,from:'2027-06-10',through:'2027-06-10',
    privateReason:'Purpose stays in authorized manager history.',reviewCount:2,reviewVisits:'{unavailable',
  }),row('good-absence','worker_time_off','Valid other time off','draft',{
    qualificationId:another.id,workerId:another.data.workerId,workerLabel:'Other healthy record',from:'2027-06-13',
    through:'2027-06-13',privateReason:'Unrelated schedule note.',reviewCount:1,
    reviewVisits:JSON.stringify([{date:'2027-06-13',time:'10:30',title:'Synthetic lesson',kind:'class'}]),
  })];
  await openFixture(page,'pet',rows,{userId:'synthetic-manager',manager:true});
  let writes=0;
  page.on('request',r=>{if(r.method()!=='GET'&&r.url().includes('/industry-operations'))writes++;});
  const desk=page.getByLabel('Worker time off',{exact:true});
  await expect(desk).toBeVisible({timeout:3500});
  await desk.getByText('Worker time off',{exact:true}).click();
  const bad=desk.getByRole('article',{name:'Synthetic trainer time off',exact:true});
  await expect(bad.getByRole('alert')).toContainText('Could not verify the original scheduling evidence');
  await expect(bad.getByRole('button',{name:'Activate time off'})).toBeDisabled();
  await expect(bad.getByRole('button',{name:'Withdraw time off'})).toBeEnabled();
  await expect(bad.getByLabel('Current assigned visit conflicts')).toHaveCount(0);
  const healthy=desk.getByRole('article',{name:'Other healthy record time off',exact:true});
  const liveVisits=healthy.getByLabel('Current assigned visit conflicts');
  await expect(liveVisits).toContainText('No assigned visit conflicts in the loaded agenda. This does not check current class staffing.');
  await expect(liveVisits).toContainText('The original review found confirmed class staffing.');
  await expect(liveVisits).toContainText('The server rechecks assigned visits and confirmed class staffing');
  await expect(healthy.getByText(/Confirmed class: Synthetic lesson/)).toBeHidden();
  await healthy.getByText('Private note and original review (1)',{exact:true}).click();
  await expect(healthy.getByText(/Confirmed class: Synthetic lesson/)).toBeVisible();
  const qualified=desk.getByLabel('Qualified worker');
  await expect(qualified.getByRole('option',{name:/Synthetic trainer.*0001/})).toHaveCount(1);
  await expect(qualified.getByRole('option',{name:/Synthetic trainer.*0002/})).toHaveCount(1);
  expect(writes).toBe(0);
});

test('Pet phone reviews and cancels only the exact booked visit without changing the weekly series',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const booking=(id:string,time:string)=>row(id,'service_booking','Weekly training','booked',
    {petId:'moss',date:'2027-12-29',startTime:time,duration:30,location:'Studio',visitSeriesId:'series',seriesOriginalDate:'2027-12-29'});
  const records=[
    row('owner','household','Synthetic Household','active',{}),
    row('moss','pet_profile','Moss','active',{householdId:'owner',species:'dog'}),
    booking('first','09:00'),booking('second','10:00'),
  ];
  const decoy=structuredClone(records[2]);
  const writes:Array<[string,unknown]>=[];
  page.on('request',request=>{
    if(request.method()==='PATCH'&&request.url().includes('/industry-operations/'))
      writes.push([new URL(request.url()).pathname.split('/').at(-1)!,request.postDataJSON()]);
  });
  await openFixture(page,'pet',records);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByLabel('Agenda date').fill('2027-12-29');
  const target=agenda.getByRole('article',{name:'Weekly training'}).filter({hasText:'10:00'});
  const review=target.getByRole('region',{name:'Review visit cancellation'});
  await target.getByRole('button',{name:'Cancel visit',exact:true}).click();
  await expect(review).toContainText('Moss');
  await expect(review).toContainText('2027-12-29');
  await expect(review).toContainText('10:00');
  await expect(review).toContainText('Other occurrences in the series are unchanged.');
  expect(writes).toEqual([]);
  await review.getByRole('button',{name:'Keep visit booked'}).click();
  await expect(review).toHaveCount(0);
  expect(writes).toEqual([]);
  await target.getByRole('button',{name:'Cancel visit',exact:true}).click();
  await review.getByRole('button',{name:'Confirm cancellation'}).click();
  await expect(target.getByText('Cancelled',{exact:true})).toBeVisible();
  expect(writes).toEqual([['second',{status:'cancelled',expectedVersion:1}]]);
  expect(records.find(record=>record.id==='first')).toEqual(decoy);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px Pet training measurements explain which visits can support an achievement',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const measures=(id:string,date:string,success:number,attempts:number,target=80)=>row(id,'service_booking','Training session','completed',
    {petId:'pet',date,startTime:'10:00',trainingGoalId:'ground',observedSuccesses:success,observedAttempts:attempts,
      targetPercentSnapshot:target,minimumTrialsSnapshot:5,shareProgress:false});
  const records=[row('home','household','Synthetic household','active',{}),
    row('pet','pet_profile','Fern','active',{householdId:'home',species:'Dog'}),
    row('ground','training_goal','Stay at doorway','working',{petId:'pet',goalLabel:'Stay at doorway',targetPercent:80,minimumTrials:5}),
    measures('short','2027-11-01',3,3),measures('below','2027-11-02',3,5),
    measures('previous','2027-11-03',5,5,90),measures('eligible','2027-11-04',4,5)];
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/industry-operations'))writes.push(request.method());});
  await openFixture(page,'pet',records);
  await page.getByText('Training goals & progress',{exact:true}).click();
  const goal=page.getByRole('article',{name:'Stay at doorway'});
  for(const [day,reason] of [
    ['2027-11-01','Needs at least 5 attempts'],
    ['2027-11-02','Below the 80% target'],
    ['2027-11-03','Recorded against different goal settings'],
    ['2027-11-04','Meets the goal target'],
  ]){
    const item=goal.getByRole('listitem').filter({hasText:day});
    await expect(item).toContainText(reason,{timeout:3500});
    await expect(item).toContainText('Staff only');
  }
  const evidence=goal.getByLabel('Reviewed completed measurement');
  await expect(evidence.getByRole('option')).toHaveCount(2);
  await evidence.selectOption({label:'2027-11-04 10:00 · 4/5'});
  await expect(goal.getByRole('button',{name:'Mark goal achieved'})).toBeEnabled();
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('pet worker time off picks a single day without dropping the note or starting a write',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const records=[row('worker','worker_qualification','Morgan','qualified',
    {workerId:'account',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
  await openFixture(page,'pet',records);
  const desk=page.getByLabel('Worker time off',{exact:true});
  await desk.locator('summary').first().click();
  const review=desk.getByRole('button',{name:'Review assigned visits'});
  const from=desk.getByLabel('First day off'),last=desk.getByLabel('Last day off');
  const one=desk.getByRole('button',{name:'Use first day as last day'});
  const note=desk.getByLabel('Private scheduling note');
  await expect(one).toBeDisabled();
  await desk.getByLabel('Qualified worker').selectOption('worker');
  await from.fill('2027-06-12');
  await last.fill('2027-06-11');
  await note.fill('Synthetic private coverage note');
  await review.click();
  await expect(desk.getByRole('alert')).toContainText('Last day off must be on or after the first day');
  expect(records.filter(x=>x.kind==='worker_time_off')).toHaveLength(0);
  await one.click();
  await expect(last).toHaveValue('2027-06-12');
  await expect(note).toHaveValue('Synthetic private coverage note');
  await expect(desk.getByRole('alert')).toHaveCount(0);
  expect(records.filter(x=>x.kind==='worker_time_off')).toHaveLength(0);
  await desk.getByLabel('Block part of one day').check();
  await expect(one).toHaveCount(0);
  await desk.getByLabel('Unavailable from local time').fill('14:00');
  await desk.getByLabel('Available again at local time').fill('13:30');
  await review.click();
  await expect(desk.getByRole('alert')).toContainText('Available-again time must be after the unavailable start');
  expect(records.filter(x=>x.kind==='worker_time_off')).toHaveLength(0);
  await desk.getByLabel('Block part of one day').uncheck();
  await expect(last).toHaveValue('2027-06-12');
  await review.click();
  await expect(desk.getByRole('article',{name:'Morgan time off'})).toContainText('Review required');
  expect(records.filter(x=>x.kind==='worker_time_off').map(x=>[x.status,x.data.from,x.data.through,x.data.privateReason]))
    .toEqual([['draft','2027-06-12','2027-06-12','Synthetic private coverage note']]);
  await expect(from).toHaveValue('');
  await expect(last).toHaveValue('');
  await expect(one).toBeDisabled();
});

test('Pet phone withholds a time-off draft returned for a different worker',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const records=[row('worker','worker_qualification','Morgan','qualified',
   {workerId:'account',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
 const writes:string[]=[];
 page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/industry-operations'))writes.push(request.method());});
 await openFixture(page,'pet',records,{userId:'manager',timeOffWrongWorker:true});
 const desk=page.getByLabel('Worker time off',{exact:true});
 await desk.locator('summary').first().click();
 const review=desk.getByRole('button',{name:'Review assigned visits'});
 const note=desk.getByLabel('Private scheduling note');
 await desk.getByLabel('Qualified worker').selectOption('worker');
 await desk.getByLabel('First day off').fill('2027-06-12');
 await desk.getByRole('button',{name:'Use first day as last day'}).click();
 await note.fill('Synthetic private coverage note');
 await review.click();
 await expect(page.getByRole('alert').filter({hasText:'The exact saved record could not be verified'})).toBeVisible();
 await expect(note).toHaveValue('Synthetic private coverage note');
 await expect(desk.getByLabel('First day off')).toHaveValue('2027-06-12');
 await expect(review).toBeDisabled();
 await expect(desk.getByText(/Unverified worker/)).toHaveCount(0);
 await expect(desk.getByRole('button',{name:'Activate time off'})).toHaveCount(0);
 expect(writes).toEqual(['POST']);
 expect(records.filter(item=>item.kind==='worker_time_off').map(item=>[item.status,item.data.workerId])).toEqual([['draft','account']]);
});

test('Pet signed worker cannot download cached owner report or handout after exact visit access or revision changes',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const visit=row('completed','service_booking','Completed care','completed',{petId:'pet',date:'2027-06-09',
    startTime:'09:00',duration:45,staff:'Morgan',location:'North studio',workerQualificationId:'worker',
    instruction:'Private instruction',followUp:'Private care detail',ownerHomework:'Practice a calm sit.',
    careOutcome:'adapted',ownerSummary:'We practiced a shorter care plan.'});
  const records=[row('house','household','Willow household','active',{}),
    row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling detail'}),
    row('worker','worker_qualification','Morgan','qualified',{workerId:'synthetic-worker',effectiveFrom:'2027-06-01',validThrough:'2027-06-15'}),visit];
  const writes:string[]=[];
  page.on('request',req=>{if(req.url().includes('/industry-operations')&&req.method()!=='GET')writes.push(req.method());});
  await openFixture(page,'pet',records,{userId:'synthetic-worker',manager:false});
  await page.getByText('Owner visit reports',{exact:true}).click();
  await page.getByText('At-home practice handouts',{exact:true}).click();
  const report=page.getByRole('button',{name:'Download owner report'});
  const practice=page.getByRole('button',{name:'Download practice note'});
  await expect(report).toBeEnabled();
  const downloads:string[]=[];page.on('download',file=>downloads.push(file.suggestedFilename()));
  records[3]={...visit,version:2,data:{...visit.data,ownerSummary:'Unreviewed replacement'}};
  await report.click();
  const denied=page.getByText('Could not verify this exact completed visit and current access. No file was downloaded. Refresh and review the visit before retrying.',{exact:true});
  await expect(denied).toBeVisible();
  expect(downloads).toEqual([]);
  // Fresh authorized list no longer returns the previously assigned visit.
  records.pop();
  await practice.click();
  await expect(denied).toBeVisible();
  expect(downloads).toEqual([]);
  records.push(visit);
  const [file]=await Promise.all([page.waitForEvent('download'),report.click()]);
  const pieces:Buffer[]=[];
  for await(const part of await file.createReadStream())pieces.push(Buffer.from(part));
  expect(Buffer.concat(pieces).toString('utf8')).toBe('Visit report for Moss\nVisit date: 2027-06-09\nOutcome: Completed with adjustments\n\nWe practiced a shorter care plan.\n');
  expect(writes).toEqual([]);
});

test('mobile workday opens exact native completion and training panels without discarding another draft or showing other worker assignments',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
  const date='2027-12-10',worker='worker-a';
  const qualified=row('qual-a','worker_qualification','Own worker','qualified',{workerId:worker,effectiveFrom:'2027-01-01',validThrough:'2027-12-31'});
  const other=row('qual-b','worker_qualification','Other worker','qualified',{workerId:'worker-b',effectiveFrom:'2027-01-01',validThrough:'2027-12-31'});
  const visit=(id:string,title:string,status:string,qual:string,service:string,startTime:string)=>row(id,'service_booking',title,status,{petId:'pet-a',date,startTime,duration:30,staff:'Morgan',workerQualificationId:qual,serviceType:service,location:'Studio',instruction:'Review exact visit handoff'});
  const ownBooked=visit('booked-a','Own training appointment','booked','qual-a','training','14:00');
  const ownArrived=visit('arrived-a','Own active visit','arrived','qual-a','walking','11:00');
  const unrelated=visit('booked-b','Other worker appointment','booked','qual-b','walking','15:00');
  await openFixture(page,'pet',[qualified,other,row('house-a','household','Household','active',{}),row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),ownBooked,ownArrived,unrelated],{userId:worker,manager:false});
  const workday=page.getByRole('region',{name:'Service workday plan'}),agenda=page.getByRole('region',{name:'Visit agenda'});
  const navigation=page.getByRole('navigation',{name:'Service desk sections'});await expect(navigation.getByRole('button',{name:'Intake & waivers'})).toHaveCount(0);
  await navigation.getByRole('button',{name:'Visit agenda'}).click();await expect(agenda).toBeFocused();
  await expect(workday.getByLabel('Recorded workday counts')).toContainText('Scheduled');
  await expect(workday).toContainText('Own active visit');await expect(workday).toContainText('Own training appointment');await expect(workday).not.toContainText('Other worker appointment');
  await page.route('**/booked-handoff?*',r=>r.fulfill({json:{visitId:ownBooked.id,version:1,state:'not_acknowledged',canAcknowledge:true,acknowledgedAt:null},headers:{'Cache-Control':'private, no-store'}}));
  await page.route('**/training-followup?*',r=>r.fulfill({json:{tenantId:'tenant-sample',state:'none'},headers:{'Cache-Control':'private, no-store'}}));
  await workday.getByRole('button',{name:'Check current access blockers, handoffs and training plans'}).click();
  await expect(workday).toContainText('Handoff: not acknowledged');await expect(workday).toContainText('Training plan: none recorded');
  const mutations:string[]=[];page.on('request',r=>{if(r.url().includes('/industry-operations')&&r.method()!=='GET')mutations.push(r.method());});
  await workday.getByRole('button',{name:'Open completion workflow: Own active visit'}).click();
  const active=agenda.getByRole('article',{name:'Own active visit'}),form=active.getByRole('form',{name:'Complete visit'});
  await expect(form.getByLabel('Follow-up for staff')).toBeFocused();await form.getByLabel('Follow-up for staff').fill('Keep unsaved draft');
  await navigation.getByRole('button',{name:'Households & pets'}).click();await expect(page.getByRole('region',{name:'Households and pets'})).toBeFocused();
  await navigation.getByRole('button',{name:'Visit agenda'}).click();await expect(agenda).toBeFocused();
  const followup=workday.getByRole('button',{name:'Open training follow-up: Own training appointment'});await expect(followup).toBeDisabled();
  await expect(form.getByLabel('Follow-up for staff')).toHaveValue('Keep unsaved draft');await active.getByRole('button',{name:'Cancel',exact:true}).click();
  await followup.click();
  const training=agenda.getByRole('article',{name:'Own training appointment'}).locator('details[aria-label="Training follow-up plan"]');
  await expect(training).toHaveAttribute('open','');await expect(training.locator('summary')).toBeFocused();
  await expect(page.getByText('My assigned classes',{exact:true})).toBeVisible();expect(mutations).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile manager handles actual access blocker from workday, then opens exact native scheduling form without changing appointment',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
  const date='2027-12-10',id='00000000-0000-4000-8000-000000000001',issueId='00000000-0000-4000-8000-000000000002',reviewId='00000000-0000-4000-8000-000000000003';
  const appointment=row(id,'service_booking','Blocked morning visit','booked',{petId:'pet-a',date,startTime:'14:00',duration:30,staff:'Morgan',workerQualificationId:'qual-a',serviceType:'walking',location:'Studio'});
  const records=[row('qual-a','worker_qualification','Morgan','qualified',{workerId:'worker-a',effectiveFrom:'2027-01-01',validThrough:'2027-12-31'}),row('house-a','household','Household','active',{}),row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),appointment];
  await openFixture(page,'pet',records,{userId:'manager',manager:true});
  let review:null|{id:string;decision:string;recordedAt:string}=null,writes=0;
  await page.route('**/arrival-exception**',async r=>{
    if(r.request().method()==='POST'){const x=r.request().postDataJSON();expect(x).toEqual({visitId:id,visitVersion:1,action:'review',issueId,decision:'review_scheduling',confirmed:true});writes++;review={id:reviewId,decision:'review_scheduling',recordedAt:'2027-12-10T12:00:00Z'};}
    else {const q=new URL(r.request().url()).searchParams;expect(q.get('visitId')).toBe(id);expect(q.get('visitVersion')).toBe('1');}
    return r.fulfill({json:{tenantId:'tenant-sample',visitId:id,visitVersion:1,issue:{id:issueId,reason:'unable_to_access',recordedAt:'2027-12-10T11:59:00Z'},review,resolution:null,canReport:false,canReview:!review,canResolve:false},headers:{'Cache-Control':'private, no-store'}});
  });
  const workday=page.getByRole('region',{name:'Service workday plan'}),agenda=page.getByRole('region',{name:'Visit agenda'}),scan=workday.getByRole('button',{name:'Check current access blockers, handoffs and training plans'});
  await scan.click();const blockers=workday.getByRole('region',{name:'Current pre-service exceptions'});
  await expect(blockers).toContainText('Independent manager direction needed');
  await blockers.getByRole('button',{name:'Open exact pre-service exception: Blocked morning visit'}).click();
  const article=agenda.getByRole('article',{name:appointment.title}),panel=article.locator('details[aria-label="Pre-service access or assignment exception"]');
  await expect(panel).toHaveAttribute('open','');await expect(panel.locator('summary')).toBeFocused();
  await panel.getByRole('button',{name:'Check pre-service exception'}).click();
  await panel.getByLabel('Manager exception direction').selectOption('review_scheduling');
  await panel.getByLabel(/I independently reviewed/).check();await panel.getByRole('button',{name:'Record manager exception direction'}).click();
  await expect(panel.getByRole('status')).toContainText('Exact pre-service exception action recorded');
  await expect(blockers).toHaveCount(0);await scan.click();await expect(blockers).toContainText('Manager scheduling review needed');
  await blockers.getByRole('button',{name:'Review appointment reschedule: Blocked morning visit'}).click();
  const form=article.getByRole('form',{name:'Reschedule visit'});await expect(form.getByLabel('New visit date')).toBeFocused();await expect(form.getByLabel('New visit date')).toHaveValue(date);
  expect(records.find(x=>x.id===id)).toEqual(appointment);expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile assigned worker records actual arrival directly in workday through the native visit transition',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
 const date='2027-12-10',worker='worker-a',id='arrival-now';
 const qualify=(id:string,workerId:string)=>row(id,'worker_qualification','Synthetic worker','qualified',{workerId,effectiveFrom:'2027-01-01',validThrough:'2027-12-31'});
 const visit=(id:string,title:string,qualification:string)=>row(id,'service_booking',title,'booked',{petId:'pet-a',date,startTime:'12:00',duration:30,staff:'Morgan',workerQualificationId:qualification,serviceType:'walking',location:'Studio'});
 const appointment=visit(id,'My morning visit','qual-a'),other=visit('other-arrival','Other worker visit','qual-b');
 const records=[qualify('qual-a',worker),qualify('qual-b','worker-b'),row('house-a','household','Household','active',{}),row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),appointment,other];
 await openFixture(page,'pet',records,{userId:worker,manager:false});
 let writes=0;
 await page.route('**/industry-operations/'+id,async r=>{
  expect(r.request().method()).toBe('PATCH');expect(r.request().postDataJSON()).toEqual({status:'arrived',expectedVersion:1});writes++;
  const saved={...appointment,status:'arrived',version:2,data:{...appointment.data,actualArrivalWorkerId:worker,actualArrivedAt:'2027-12-10T12:00:00.000Z'}};
  records[records.indexOf(appointment)]=saved;return r.fulfill({json:saved});
 });
 const workday=page.getByRole('region',{name:'Service workday plan'}),action=workday.getByRole('button',{name:'Record my arrival: My morning visit'});
 await expect(action).toBeVisible();await expect(workday).not.toContainText('Other worker visit');
 await action.click();await workday.getByRole('button',{name:'Not yet'}).click();expect(writes).toBe(0);
 await action.click();const confirm=workday.getByRole('region',{name:'Confirm actual service arrival'});
 await expect(confirm).toContainText('My morning visit');await confirm.getByRole('button',{name:'Confirm actual arrival'}).click();
 await expect(workday).toContainText('Your actual arrival:');await expect(action).toHaveCount(0);
 await expect(workday.getByRole('button',{name:'Open completion workflow: My morning visit'})).toBeVisible();
 expect(writes).toBe(1);expect(records.find(r=>r.id===other.id)).toEqual(other);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile worker finishes observed activity then opens actual completion without submitting or discarding report',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
 const date='2027-12-10',worker='worker-a',id='care-current',startId='00000000-0000-4000-8000-000000000001',startCommand='00000000-0000-4000-8000-000000000002',finishId='00000000-0000-4000-8000-000000000003';
 const q=row('qual','worker_qualification','Assigned worker','qualified',{workerId:worker,effectiveFrom:'2027-01-01',validThrough:'2027-12-31'});
 const visit=row(id,'service_booking','Current care visit','arrived',{petId:'pet-a',date,startTime:'11:00',duration:90,staff:'Morgan',workerQualificationId:q.id,serviceType:'walking',location:'Studio',actualArrivalWorkerId:worker,actualArrivedAt:'2027-12-10T11:00:00.000Z'});
 const records=[q,row('house-a','household','Household','active',{}),row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),visit];
 await openFixture(page,'pet',records,{userId:worker,manager:false,secure:true});
 let events=[{id:startId,commandId:startCommand,milestone:'activity_started',recordedAt:'2027-12-10T11:01:00.000Z'}],posts=0,patches=0;
 page.on('request',r=>{if(r.method()==='PATCH'&&r.url().includes('/industry-operations'))patches++;});
 await page.route('**/active-care-timeline**',r=>{
  if(r.request().method()==='POST'){posts++;const p=r.request().postDataJSON();expect(p).toEqual({visitId:id,visitVersion:1,commandId:p.commandId,previousId:startId,milestone:'activity_finished',confirmed:true});events.push({id:finishId,commandId:p.commandId,milestone:'activity_finished',recordedAt:'2027-12-10T12:00:00.000Z'});return r.abort('failed');}
  const params=new URL(r.request().url()).searchParams;expect(params.get('visitId')).toBe(id);expect(params.get('visitVersion')).toBe('1');
  return r.fulfill({json:{tenantId:'tenant-sample',visitId:id,visitVersion:1,visitStatus:'arrived',activityState:posts?'finished':'in_progress',events,available:posts?['water_offered','rest_break_provided']:['activity_finished','activity_paused','water_offered']},headers:{'Cache-Control':'private, no-store'}});
 });
 const article=page.getByRole('region',{name:'Visit agenda'}).getByRole('article',{name:visit.title});
 const timeline=article.locator('details[aria-label="In-service care timeline"]');
 await timeline.locator('summary').click();await timeline.getByRole('button',{name:'Review current care timeline'}).click();
 await timeline.getByLabel('Actual care milestone').selectOption('activity_finished');
 const combined=timeline.getByRole('button',{name:'Record activity finish and open completion'});
 await expect(combined).toBeDisabled();await timeline.getByRole('checkbox').check();await combined.click();
 const form=article.getByRole('form',{name:'Complete visit'});await expect(form.getByLabel('Follow-up for staff')).toBeFocused();
 expect(posts).toBe(1);expect(patches).toBe(0);
 await form.getByLabel('Follow-up for staff').fill('Pending actual review');
 await form.getByRole('button',{name:'Review recorded care activity without discarding this draft'}).click();
 await expect(timeline.locator('summary')).toBeFocused();await expect(form.getByLabel('Follow-up for staff')).toHaveValue('Pending actual review');
 expect(posts).toBe(1);expect(patches).toBe(0);expect(records.find(r=>r.id===id)).toEqual(visit);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile manager handles current dispatch directly from workday then opens exact reassigned appointment',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
 const date='2027-12-10',id='target-dispatch-visit',primary='primary-q',backup='backup-q';
 const qual=(id:string,title:string,workerId:string)=>row(id,'worker_qualification',title,'qualified',{workerId,effectiveFrom:'2027-01-01',validThrough:'2027-12-31'});
 const visit=row(id,'service_booking','Current customer visit','booked',{petId:'pet-a',date,startTime:'14:00',duration:30,staff:'Original worker',workerQualificationId:primary,serviceType:'walking',location:'Studio'});
 const stale=row('stale-visit','service_booking','Different revised visit','booked',{...visit.data,startTime:'16:00'});
 const incident=row('exact-dispatch','visit_dispatch','Actual worker delay','open',{visitId:id,originalBookingVersion:1,originalQualificationId:primary,originalWorkerId:'worker-a',originalStaff:'Original worker',visitDate:date,visitTime:'14:00',incident:'late',incidentNote:'Exact delay evidence'});
 const old=row('old-dispatch','visit_dispatch','Historical report','open',{...incident.data,visitId:stale.id,originalBookingVersion:2,visitTime:'16:00',incidentNote:'Historical evidence'});
 const records=[qual(primary,'Original worker','worker-a'),qual(backup,'Backup worker','worker-b'),row('house-a','household','Household','active',{}),row('pet-a','pet_profile','Moss','active',{householdId:'house-a',species:'Dog'}),visit,stale,incident,old];
 await openFixture(page,'pet',records,{userId:'manager',manager:true});
 const workday=page.getByRole('region',{name:'Service workday plan'}),agenda=page.getByRole('region',{name:'Visit agenda'});
 const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='PATCH'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 await expect(workday.getByRole('button',{name:'Resolve current dispatch incident: Current customer visit'})).toBeVisible();
 await expect(workday.getByRole('button',{name:'Resolve current dispatch incident: Different revised visit'})).toHaveCount(0);
 await workday.getByRole('button',{name:'Resolve current dispatch incident: Current customer visit'}).click();
 const card=page.getByRole('article',{name:date+' dispatch'}).filter({hasText:'Exact delay evidence'});
 await expect(card).toBeFocused();
 await card.getByLabel('Backup worker').selectOption(backup);await card.getByLabel('Decision reason').fill('Backup confirmed available');
 await card.getByRole('button',{name:'Record dispatch decision'}).click();
 await expect(card).toContainText('Reassigned to Backup worker');await expect(card.getByRole('button',{name:'Open exact reassigned appointment'})).toBeEnabled();
 await card.getByRole('button',{name:'Open exact reassigned appointment'}).click();
 const current=agenda.getByRole('article',{name:visit.title});await expect(current).toBeFocused();await expect(current).toContainText('Backup worker');
 expect(writes).toEqual([{expectedVersion:1,status:'reassigned',data:{resolutionNote:'Backup confirmed available',replacementQualificationId:backup}}]);
 expect(records.find(r=>r.id===id)?.version).toBe(2);expect(records.find(r=>r.id===stale.id)?.version).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile manager repeats exact completed service without copying private notes, resources or old package',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
 const date='2027-12-10',id='completed-repeat',house='house-a',pet='pet-a';
 const prior=row(id,'service_booking','Routine walking visit','completed',{petId:pet,date,startTime:'09:00',duration:30,staff:'Old worker',serviceType:'walking',location:'PRIVATE previous address',instruction:'PRIVATE old handoff',followUp:'PRIVATE old follow-up',ownerSummary:'PRIVATE old report',packageId:'old-credit'});
 const records=[row(house,'household','Household','active',{}),row(pet,'pet_profile','Moss','active',{householdId:house,species:'Dog'}),prior];
 await openFixture(page,'pet',records,{userId:'manager',manager:true});const writes:unknown[]=[];
 page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const agenda=page.getByRole('region',{name:'Visit agenda'});await agenda.getByRole('button',{name:'Include completed and cancelled'}).click();
 await agenda.getByRole('article',{name:prior.title}).getByRole('button',{name:'Book this completed service again'}).click();
 const form=page.getByRole('form',{name:'Book service',exact:true});
 await expect(form.getByRole('region',{name:'Repeat completed service draft'})).toBeVisible();
 await expect(form.getByLabel('Pet and household')).toHaveValue(pet);await expect(form.getByLabel('Visit service category')).toHaveValue('walking');
 await expect(form.getByLabel('Service',{exact:true})).toHaveValue(prior.title);await expect(form.getByLabel('Duration in minutes')).toHaveValue('30');
 await expect(form.getByLabel('Visit date')).toHaveValue('');await expect(form.getByLabel('Local start time')).toHaveValue('');
 await expect(form.getByLabel('Assigned staff member')).toHaveValue('');await expect(form.getByLabel('Service location')).toHaveValue('');
 await expect(form.getByLabel('Service handoff (optional)')).toHaveValue('');await expect(form.locator('input[name=packageId]')).toHaveValue('');
 expect(writes).toEqual([]);
 await form.getByLabel('Visit date').fill('2027-12-11');await form.getByLabel('Local start time').fill('14:00');
 await form.getByLabel('Assigned staff member').fill('New worker');await form.getByLabel('Service location').fill('Studio');
 await form.getByRole('button',{name:'Save appointment'}).click();
 await expect(form).toHaveCount(0);expect(writes).toEqual([{kind:'service_booking',title:prior.title,status:'booked',data:{petId:pet,serviceType:'walking',packageId:null,date:'2027-12-11',startTime:'14:00',duration:30,staff:'New worker',location:'Studio',instruction:'',followUp:''}}]);
 expect(records.find(r=>r.id===id)).toEqual(prior);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile manager starts intake from exact selected pet and adds household sibling without copying contact',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const records=[row('house','household','Current household','active',{}),row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),row('waiver','waiver_edition','Waiver edition 1','published',{revision:1,terms:'Synthetic current terms'})];
 await openFixture(page,'pet',records,{userId:'manager',manager:true});
 const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const profile=page.getByRole('region',{name:'Households and pets'});await profile.getByRole('button',{name:'Moss',exact:true}).click();await profile.getByRole('button',{name:'Start current intake for Moss'}).click();
 const desk=page.getByLabel('Private household intake'),form=desk.getByRole('form',{name:'Record multi-pet intake'});
 await expect(desk.getByRole('region',{name:'Intake from selected pet'})).toContainText('Moss');await expect(form.getByLabel('Emergency contact name')).toBeFocused();
 await expect(form.locator('input[type=hidden][name=pet]')).toHaveValue('moss');await expect(form.getByLabel('Emergency contact phone')).toHaveValue('');
 await form.getByRole('checkbox',{name:'Birch',exact:true}).check();await form.getByLabel('Emergency contact name').fill('Current contact');
 await profile.getByRole('button',{name:'Birch',exact:true}).click();await profile.getByRole('button',{name:'Start current intake for Birch'}).click();await expect(desk).toContainText('Finish or cancel the open intake draft');
 await expect(form.getByLabel('Emergency contact name')).toHaveValue('Current contact');
 await form.getByLabel('Emergency contact phone').fill('+1 202 555 0102');await form.getByLabel('Private intake note').fill('New intake note');
 await form.getByRole('button',{name:'Record intake for edition 1'}).click();
 await expect(desk.getByRole('article',{name:'Birch, Moss intake'})).toContainText('Pending acknowledgement');
 expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({kind:'household_intake',status:'pending',data:{householdId:'house',waiverId:'waiver',petIds:JSON.stringify(['birch','moss']),contactName:'Current contact'}});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('mobile front desk books from exact current pet profile without re-entering identity or copying private care',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-12-10T12:00:00Z'));
 const house='house',pet='moss',records=[row(house,'household','Current household','active',{handoff:'Private old contact notes'}),row(pet,'pet_profile','Moss','active',{householdId:house,species:'Dog',handling:'Private handling instructions'}),row('birch','pet_profile','Birch','active',{householdId:house,species:'Dog'})];
 await openFixture(page,'pet',records,{userId:'manager',manager:true});const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const profile=page.getByRole('region',{name:'Households and pets'});await profile.getByRole('button',{name:'Moss',exact:true}).click();
 await profile.getByRole('button',{name:'Book new service for Moss'}).click();
 const form=page.getByRole('form',{name:'Book service',exact:true}),draft=form.getByRole('region',{name:'Exact current pet booking draft'});
 await expect(draft).toContainText('Moss');await expect(form.locator('input[name=pet]')).toHaveValue(pet);await expect(form.getByLabel('Pet and household')).toHaveCount(0);
 await expect(form.getByLabel('Service',{exact:true})).toBeFocused();await expect(form.getByLabel('Service location')).toHaveValue('');await expect(form.getByLabel('Service handoff (optional)')).toHaveValue('');await expect(form.locator('input[name=packageId]')).toHaveValue('');
 expect(writes).toEqual([]);await form.getByLabel('Visit service category').selectOption('walking');await form.getByLabel('Service',{exact:true}).fill('New walking visit');
 await form.getByLabel('Visit date').fill('2027-12-11');await form.getByLabel('Local start time').fill('14:00');await form.getByLabel('Duration in minutes').fill('30');
 await form.getByLabel('Assigned staff member').fill('New worker');await form.getByLabel('Service location').fill('Studio');
 await form.getByRole('button',{name:'Save appointment'}).click();await expect(form).toHaveCount(0);
 expect(writes).toEqual([{kind:'service_booking',title:'New walking visit',status:'booked',data:{petId:pet,serviceType:'walking',packageId:null,date:'2027-12-11',startTime:'14:00',duration:30,staff:'New worker',location:'Studio',instruction:'',followUp:''}}]);
 expect(records.find(r=>r.id===pet)?.data.handling).toBe('Private handling instructions');expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('mobile manager starts exact verified staff request directly from current appointment',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-06-10T12:00:00Z'));
 const date='2027-06-10',records=[row('house','household','Current household','active',{handoff:'Private household note'}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),row('one','service_booking','Current morning appointment','booked',{petId:'pet',date,startTime:'09:00',duration:30,staff:'Private worker',location:'Private address',instruction:'Private handoff'}),row('two','service_booking','Other afternoon appointment','booked',{petId:'pet',date,startTime:'15:00',duration:30})];
 const prior=structuredClone(records[2]),other=structuredClone(records[3]);await openFixture(page,'pet',records,{userId:'manager',manager:true});
 const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const agenda=page.getByRole('region',{name:'Visit agenda'});await page.getByLabel('Agenda date').fill(date);
 await agenda.getByRole('article',{name:prior.title}).getByRole('button',{name:'Record verified request for this visit'}).click();
 const desk=page.getByLabel('Staff-recorded Pet requests'),form=desk.getByRole('form',{name:'Record a verified visit request'});
 await expect(form.getByRole('region',{name:'Request from exact booked visit'})).toContainText(prior.title);
 await expect(form.getByLabel('How staff verified the request')).toBeFocused();await expect(form.getByRole('combobox',{name:'Exact booked visit'})).toHaveCount(0);
 await form.getByLabel('How staff verified the request').selectOption('in_person_verified');await form.getByLabel('Preferred date').fill('2027-06-12');await form.getByLabel('Preferred time window').selectOption('afternoon');
 await agenda.getByRole('article',{name:other.title}).getByRole('button',{name:'Record verified request for this visit'}).click();
 await expect(desk).toContainText('Finish or cancel the open staff request');await expect(form.getByLabel('Preferred date')).toHaveValue('2027-06-12');expect(writes).toEqual([]);
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Record as pending'}).click();
 await expect(desk.getByRole('article',{name:'Alternate timing request'})).toContainText('Pending staff review');
 expect(writes).toEqual([{kind:'staff_request_intake',title:'Staff-recorded request',status:'pending',data:{householdId:'house',petId:'pet',visitId:'one',visitVersion:1,requestType:'alternate_time',source:'in_person_verified',staffVerified:true,preferredDate:'2027-06-12',preferredWindow:'afternoon'}}]);
 expect(records.find(r=>r.id==='one')).toEqual(prior);expect(records.find(r=>r.id==='two')).toEqual(other);
 await expect(desk.getByText(/Private worker|Private handoff|Private address|Private household note/)).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('mobile manager opens exact appointment no-send reminder review from agenda',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-06-10T12:00:00Z'));
 const date='2027-06-10',records=[row('house','household','Current household','active',{handoff:'Private household note'}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Private handling'}),
 row('one','service_booking','Current morning appointment','booked',{petId:'pet',date,startTime:'09:00',duration:30,staff:'Private worker',location:'Private address',instruction:'Private handoff'}),row('two','service_booking','Other afternoon appointment','booked',{petId:'pet',date,startTime:'15:00',duration:30}),
 row('wording','reminder_template','Reminder wording','approved',{channel:'email',revision:1,body:'Reminder for {{pet}} on {{date}} at {{time}}.'}),row('preference','reminder_preference','Contact preference','recorded',{householdId:'house',channel:'email',preference:'allowed',source:'written_record',preferenceRevision:1})];
 const prior=structuredClone(records[2]),other=structuredClone(records[3]);await openFixture(page,'pet',records,{userId:'manager',manager:true});
 const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const agenda=page.getByRole('region',{name:'Visit agenda'});await page.getByLabel('Agenda date').fill(date);
 await agenda.getByRole('article',{name:prior.title}).getByRole('button',{name:'Review no-send reminder for this visit'}).click();
 const desk=page.getByLabel('Private reminder review'),form=desk.getByRole('form',{name:'Review an appointment reminder'});
 await expect(form.getByRole('region',{name:'Reminder review from exact appointment'})).toContainText(prior.title);
 await expect(form.getByLabel('Approved wording')).toBeFocused();await form.getByLabel('Approved wording').selectOption('wording');
 await expect(form).toContainText('No message will be sent');expect(writes).toEqual([]);
 await agenda.getByRole('article',{name:other.title}).getByRole('button',{name:'Review no-send reminder for this visit'}).click();
 await expect(desk).toContainText('Finish or clear the open reminder review');await expect(form.getByLabel('Approved wording')).toHaveValue('wording');
 await form.getByRole('button',{name:'Record no-send review'}).click();
 const receipt=desk.getByRole('article',{name:'Reminder '+date+' 09:00'});await expect(receipt).toContainText('Reminder for Moss on '+date+' at 09:00.');
 expect(writes).toEqual([{kind:'reminder_review',title:'No-send reminder review',data:{visitId:'one',templateId:'wording'}}]);
 expect(records.find(r=>r.id==='one')).toEqual(prior);expect(records.find(r=>r.id==='two')).toEqual(other);
 await expect(desk.getByText(/Private worker|Private handoff|Private address|Private household note/)).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('mobile manager reserves and waitlists exact selected pet from current household profile',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-06-10T12:00:00Z'));
 const date='2027-06-11',records=[row('house','household','Current household','active',{handoff:'Private notes'}),row('moss','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),row('birch','pet_profile','Birch','active',{householdId:'house',species:'Dog'}),
 row('open','group_class','Open group class','open',{classLabel:'Open group class',date,startTime:'09:00',duration:45,capacity:2}),row('full','group_class','Full group class','open',{classLabel:'Full group class',date,startTime:'11:00',duration:30,capacity:1}),
 row('existing','class_enrollment','Existing reservation','reserved',{classId:'full',petId:'birch'})];
 const other=structuredClone(records[5]);await openFixture(page,'pet',records,{userId:'manager',manager:true});
 const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const profiles=page.getByRole('region',{name:'Households and pets'}),desk=page.getByRole('region',{name:'Group class desk'});
 await profiles.getByRole('button',{name:'Moss',exact:true}).click();await profiles.getByRole('button',{name:'Register class for Moss'}).click();
 const pinned=desk.getByRole('region',{name:'Class registration from exact pet profile'});await expect(pinned).toContainText('Moss');
 await profiles.getByRole('button',{name:'Birch',exact:true}).click();await profiles.getByRole('button',{name:'Register class for Birch'}).click();
 await expect(desk).toContainText('Finish or clear the current class draft');await expect(pinned).toContainText('Moss');
 const open=desk.getByRole('article',{name:'Open group class'});await open.getByRole('button',{name:'Show class roster'}).click();
 const reserve=open.getByRole('form',{name:'Reserve class seat'});await expect(reserve.locator('input[name=pet]')).toHaveValue('moss');expect(writes).toEqual([]);
 await reserve.getByRole('button',{name:'Reserve seat'}).click();await expect(desk).toContainText('Exact class reservation recorded');await expect(pinned).toHaveCount(0);
 await profiles.getByRole('button',{name:'Moss',exact:true}).click();await profiles.getByRole('button',{name:'Register class for Moss'}).click();
 const full=desk.getByRole('article',{name:'Full group class'});await full.getByRole('button',{name:'Show class roster'}).click();
 await expect(full.getByRole('form',{name:'Reserve class seat'})).toHaveCount(0);const queue=full.getByRole('form',{name:'Join class waitlist'});await expect(queue.locator('input[name=pet]')).toHaveValue('moss');
 await queue.getByRole('button',{name:'Add to waitlist'}).click();await expect(desk).toContainText('Exact class waitlist entry recorded');
 expect(writes).toEqual([{kind:'class_enrollment',title:'Class reservation',status:'reserved',data:{classId:'open',petId:'moss'}},{kind:'class_waitlist',title:'Waitlist entry',status:'queued',data:{classId:'full',petId:'moss'}}]);expect(records.find(r=>r.id==='existing')).toEqual(other);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('mobile manager schedules standalone zoned group class and records actual drop-in through native workflow',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.clock.setFixedTime(new Date('2027-06-10T12:00:00Z'));
 const records=[row('house','household','Current household','active',{}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog'}),row('worker','worker_qualification','Morgan','qualified',{workerId:'manager',effectiveFrom:'2027-06-01',validThrough:'2027-06-30'})];
 await openFixture(page,'pet',records,{userId:'manager',manager:true});const writes:unknown[]=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/industry-operations'))writes.push(r.postDataJSON());});
 const desk=page.getByRole('region',{name:'Group class desk'});await desk.getByRole('button',{name:'Schedule class'}).click();
 const form=desk.getByRole('form',{name:'Schedule group class'});await form.getByLabel('Class name').fill('Standalone zoned lesson');await form.getByLabel('Class date').fill('2027-06-10');await form.getByLabel('Local class time').fill('11:45');await form.getByLabel('Class time zone (IANA)').fill('UTC');
 await form.getByRole('button',{name:'Open class roster'}).click();
 const roster=desk.getByRole('article',{name:'Standalone zoned lesson'});await expect(roster).toContainText('11:45 UTC');
 const drop=roster.getByRole('form',{name:'Record same-day class drop-in'});await expect(drop).toBeVisible();
 await drop.getByLabel('Drop-in pet').selectOption('pet');await drop.getByLabel('Qualified worker').selectOption('worker');await drop.getByRole('checkbox').check();await drop.getByRole('button',{name:'Record attendance'}).click();
 await expect(roster).toContainText('Moss');await expect(roster).toContainText('Attended');
 expect(writes).toHaveLength(2);expect(writes[0]).toMatchObject({kind:'group_class',data:{date:'2027-06-10',startTime:'11:45',timeZone:'UTC'}});expect(writes[1]).toMatchObject({kind:'class_drop_in',data:{petId:'pet',qualificationId:'worker',date:'2027-06-10'}});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
