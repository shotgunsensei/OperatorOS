import assert from 'node:assert/strict';
import {test} from 'node:test';
import {petContract} from '../src/lib/industry/pet.js';
import {canFitPetRoomVisit, petRoomInterval} from '../src/lib/industry/pet-room-capacity.js';

test('room capacity measures peak occupancy, not the number of partially overlapping appointments',()=>{
  assert.equal(canFitPetRoomVisit({start:10,end:60},[{start:5,end:25},{start:25,end:75}],2),true);
  assert.equal(canFitPetRoomVisit({start:10,end:60},[{start:5,end:26},{start:25,end:75}],2),false);
  assert.equal(canFitPetRoomVisit({start:10,end:60},[{start:5,end:10},{start:60,end:75}],1),true);
  assert.deepEqual(petRoomInterval('09:00',30,10),{start:540,end:580});
  assert.equal(petRoomInterval('23:00',55,15),null);
});

test('room definitions are bounded and immutable except for explicit retirement',()=>{
  const room=petContract.pet_room;
  const data={roomLabel:' Quiet Room ',capacity:2,turnaroundMinutes:10};
  assert.deepEqual(room.parse(data),{roomLabel:'Quiet Room',capacity:2,turnaroundMinutes:10});
  assert.throws(()=>room.parse({...data,capacity:0}),/PET_ROOM_CAPACITY_INVALID/);
  assert.throws(()=>room.parse({...data,turnaroundMinutes:61}),/PET_ROOM_TURNAROUND_INVALID/);
  const parsed=room.parse(data);
  assert.throws(()=>room.validateState({status:'available',data:parsed},{status:'available',data:parsed}),/cannot be changed/);
  assert.doesNotThrow(()=>room.validateState({status:'retired',data:parsed},{status:'available',data:parsed}));
});
