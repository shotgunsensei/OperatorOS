import assert from 'node:assert/strict';
import test from 'node:test';
import {punchRoomKey,punchRoomOptions,punchRoomMatches,nextPunchRoom} from '../src/components/industry/permit-punch-room-worklist.ts';
const row=(location:unknown,status:string,projectId='job')=>({status,data:{location,projectId}});
const rows=[row('Kitchen','open'),row('Kitchen','ready'),row('Kitchen','accepted'),row('kitchen','rework'),
 row('Hall','ready'),row('Hall','accepted'),row('Garage','accepted'),row(null,'open'),row('Kitchen','open','other')];
test('room worklist counts exact recorded rooms and separates assigned, rework, review and accepted',()=>{
 const rooms=punchRoomOptions(rows,'job');
 assert.deepEqual(rooms.find(x=>x.key===punchRoomKey('Kitchen')),{key:'room:Kitchen',name:'Kitchen',active:1,ready:1,accepted:1,total:3});
 assert.equal(rooms.find(x=>x.key===punchRoomKey('kitchen'))?.active,1);
 assert.equal(rooms.find(x=>x.key==='unrecorded')?.active,1);
 assert.equal(punchRoomMatches('kitchen','room:Kitchen'),false);
 assert.equal(punchRoomMatches(null,'unrecorded'),true);
 assert.equal(punchRoomMatches('unrecorded','unrecorded'),false);
});
test('next work room follows matching visible stage and excludes rooms that only contain closed work',()=>{
 const rooms=punchRoomOptions(rows,'job');
 assert.equal(nextPunchRoom(rooms,'all','active'),rooms.find(x=>x.active>0)?.key);
 assert.equal(nextPunchRoom(rooms,'room:Hall','ready'),'room:Kitchen');
 assert.equal(nextPunchRoom(rooms,'room:Kitchen','ready'),undefined);
 assert.equal(nextPunchRoom(rooms,'room:Garage','active'),'room:Kitchen');
 assert.equal(nextPunchRoom(rooms,'all','missing'),undefined);
});
