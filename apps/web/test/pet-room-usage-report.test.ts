import assert from 'node:assert/strict';
import test from 'node:test';
import {buildPetRoomUsage,filterPetRoomUsageDays} from '../src/components/industry/pet-room-usage-report.js';

const room={id:'room-a',kind:'pet_room',status:'available',data:{capacity:2,turnaroundMinutes:10}};
const window={from:'2027-06-10',through:'2027-06-10',start:'09:00',end:'10:00'};
const entry=(id:string,status:string,startTime:string,duration:number,roomId=room.id,date=window.from)=>({
  id,kind:'service_booking',status,data:{roomId,date,startTime,duration},
});
test('Pet room report separates scheduled and turnaround while preserving exact shared and boundary capacity',()=>{
  const report=buildPetRoomUsage(room,[
    entry('a','booked','09:00',30),entry('b','arrived','09:25',20),entry('c','completed','09:40',30),
    entry('d','cancelled','09:15',30),entry('e','no_show','08:50',20),
    entry('other-room','completed','09:00',45,'room-b'),entry('other-day','booked','09:00',45,room.id,'2027-06-11'),
    entry('touches-end','booked','10:00',20),
  ],window);
  assert.equal(report.planningSeatMinutes,120);
  assert.deepEqual(report.totals,{booked:1,arrived:1,completed:1,cancelled:1,no_show:1,scheduledSeatMinutes:70,
    turnaroundSeatMinutes:20,openSeatMinutes:30,overCapacitySeatMinutes:0,peak:2,unverified:0});
  assert.equal(report.estimatedOpenSeatMinutes,30);
});
test('Pet room report reports over-capacity evidence without clipping it or allowing negative available time',()=>{
  const report=buildPetRoomUsage({...room,data:{...room.data,capacity:1}},
    [entry('a','completed','09:00',30),entry('b','booked','09:35',30)],window);
  assert.deepEqual([report.totals.peak,report.totals.overCapacitySeatMinutes,report.estimatedOpenSeatMinutes],[2,5,0]);
});
test('Pet room report withholds availability when scoped rows cannot be verified',()=>{
  const report=buildPetRoomUsage(room,[entry('bad','booked','bogus',30),entry('past-midnight','booked','23:55',10),
    entry('bad-date','booked','09:00',30,room.id,'2027-06-32'),entry('bad-state','invented','09:10',30),
    entry('valid','booked','09:30',15),entry('elsewhere','booked','broken',30,'another-room')],window);
  assert.equal(report.totals.unverified,4);
  assert.equal(report.unmappedDates,1);
  assert.equal(report.totals.scheduledSeatMinutes,15);
  assert.equal(report.estimatedOpenSeatMinutes,null);
});
test('Pet room report bounds the report window and counts local clock minutes without inferred shifts',()=>{
  assert.throws(()=>buildPetRoomUsage(room,[],{...window,through:'2027-07-11'}),/1–31/);
  assert.throws(()=>buildPetRoomUsage(room,[],{...window,from:'2027-02-30'}),/1–31/);
  assert.throws(()=>buildPetRoomUsage(room,[],{...window,start:'24:00'}),/daily interval/);
  assert.throws(()=>buildPetRoomUsage({...room,data:{capacity:0,turnaroundMinutes:10}},[],window),/capacity/);
  const report=buildPetRoomUsage(room,[],{...window,through:'2027-06-11',start:'23:30',end:'24:00'});
  assert.equal(report.days.length,2);
  assert.equal(report.planningSeatMinutes,120);
  assert.equal(report.estimatedOpenSeatMinutes,120);
});

test('Pet room triage keeps capacity totals and distinguishes dated exceptions from unmapped evidence',()=>{
  const report=buildPetRoomUsage({...room,data:{...room.data,capacity:1}},[
    entry('normal','booked','09:00',10),
    entry('crowded-a','booked','09:00',30,room.id,'2027-06-11'),
    entry('crowded-b','booked','09:20',15,room.id,'2027-06-11'),
    entry('unverified','booked','broken',20,room.id,'2027-06-12'),
    entry('unmapped','booked','09:00',20,room.id,'2027-06-32'),
    entry('other-room','booked','broken',20,'room-b','2027-06-13'),
    entry('cancelled','cancelled','09:00',20,room.id,'2027-06-13'),
  ],{...window,through:'2027-06-13'});
  assert.deepEqual(filterPetRoomUsageDays(report.days,'attention').map(day=>day.date),['2027-06-11','2027-06-12']);
  assert.deepEqual(filterPetRoomUsageDays(report.days,'held').map(day=>day.date),['2027-06-10','2027-06-11']);
  assert.equal(filterPetRoomUsageDays(report.days,'all').length,4);
  assert.equal(report.unmappedDates,1);
  assert.equal(report.estimatedOpenSeatMinutes,null);
  assert.equal(report.totals.overCapacitySeatMinutes,20);
  assert.equal(report.totals.cancelled,1);
});

test('Pet room report isolates exact over-capacity intervals and never hides an incomplete basis',()=>{
 const records=[entry('a','booked','09:00',30),entry('b','arrived','09:25',20),entry('c','booked','09:37',15),
  entry('d','booked','09:40',20),entry('released','cancelled','09:00',60)];
 const result=buildPetRoomUsage(room,records,window);
 assert.deepEqual(result.days[0].overCapacityWindows,[
  {from:'09:37',through:'09:55',peak:3},
 ]);
 assert.equal(result.days[0].overCapacitySeatMinutes,18);
 const incomplete=buildPetRoomUsage(room,[...records,entry('bad-clock','booked','09',20)],window);
 assert.equal(incomplete.days[0].overCapacityWindows,null);
 assert.equal(incomplete.days[0].overCapacitySeatMinutes,18);
 const unknown=buildPetRoomUsage(room,[...records,entry('bad-date','booked','09:10',20,room.id,'2027-06-32')],window);
 assert.equal(unknown.days[0].overCapacityWindows,null);
 assert.equal(buildPetRoomUsage(room,[],window).days[0].overCapacityWindows?.length,0);
});

test('Pet room timeline preserves exact clipped load and turnaround, including zero-load gaps',()=>{
 const scoped={...room,data:{...room.data,capacity:1}};
 const visits=[entry('last-before-window','completed','08:40',20),entry('first','booked','09:05',20),
  entry('touches-release','arrived','09:35',5),entry('cancelled','cancelled','09:00',60),
  entry('different-room','booked','09:00',60,'room-b')];
 const report=buildPetRoomUsage(scoped,visits,window);
 assert.deepEqual(report.days[0].timeline,[
  {from:'09:00',through:'09:05',places:1,minutes:5},
  {from:'09:05',through:'09:10',places:2,minutes:5},
  {from:'09:10',through:'09:50',places:1,minutes:40},
  {from:'09:50',through:'10:00',places:0,minutes:10},
 ]);
 assert.equal(buildPetRoomUsage(scoped,[...visits,entry('bad-date','booked','09:00',20,room.id,'2027-06-32')],window).days[0].timeline,null);
 assert.equal(buildPetRoomUsage(scoped,[...visits,entry('bad-time','booked','09',20)],window).days[0].timeline,null);
});
