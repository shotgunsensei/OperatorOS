import assert from 'node:assert/strict';
import test from 'node:test';
import { exactBookedVisit, confirmsPetVisitTransition } from '../src/components/industry/pet-visit-transition-exact.ts';
const visit={id:'visit',tenantId:'tenant',kind:'service_booking',title:'Walk',version:2,status:'booked',
 data:{petId:'pet',date:'2027-06-06',startTime:'10:00',duration:30,staff:'Staff',location:'Site',packageId:'pack',roomId:'room',workerQualificationId:'worker',visitSeriesId:'series'}};
test('current booking must be exact scoped revision, not merely same ID',()=>{
 assert.equal(exactBookedVisit(visit,visit,'tenant'),true);
 for(const wrong of [{...visit,tenantId:'other'},{...visit,version:3},{...visit,status:'arrived'},{...visit,data:{...visit.data,petId:'other'}},undefined])
  assert.equal(exactBookedVisit(visit,wrong,'tenant'),false);
});
test('status receipt cannot change package, booked slot, worker or another visit',()=>{
 const saved={...visit,version:3,status:'arrived',data:{...visit.data,actualArrivedAt:'2027-06-06T10:00:00Z'}};
 assert.equal(confirmsPetVisitTransition(visit,'arrived',{},saved),true);
 assert.equal(confirmsPetVisitTransition(visit,'no_show',{},saved),false);
 for(const wrong of [{...saved,id:'other'},{...saved,version:2},{...saved,tenantId:'other'},{...saved,data:{...saved.data,packageId:null}},{...saved,data:{...saved.data,workerQualificationId:'other'}}])
  assert.equal(confirmsPetVisitTransition(visit,'arrived',{},wrong),false);
});
test('reschedule receipt must retain the visit and match exact selected room, worker and time',()=>{
 const changes={date:'2027-06-07',startTime:'11:00',duration:45,roomId:'new-room',location:'Room B',workerQualificationId:'new-worker',staff:'Other staff'};
 const saved={...visit,version:3,data:{...visit.data,...changes}};
 assert.equal(confirmsPetVisitTransition(visit,'booked',changes,saved),true);
 for(const wrong of [{...saved,status:'cancelled'},{...saved,data:{...saved.data,roomId:'room'}},{...saved,data:{...saved.data,startTime:'10:00'}},{...saved,data:{...saved.data,visitSeriesId:'wrong'}}])
  assert.equal(confirmsPetVisitTransition(visit,'booked',changes,wrong),false);
});
