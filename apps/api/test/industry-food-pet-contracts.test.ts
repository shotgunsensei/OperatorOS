import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foodContract } from '../src/lib/industry/food.js';
import { petContract } from '../src/lib/industry/pet.js';

const id = '00000000-0000-4000-8000-000000000001';
const event = { date: '2028-02-29', startTime: '16:30', location: '  Fairgrounds ', lead: 'Ash', brief: '', ordersServed: null, closeout: '' };
const line = { eventId: id, quantity: 42, unit: 'portions', assignedTo: 'Lee', handoff: '' };
const visit = { petId: id, date: '2028-02-29', startTime: '09:30', duration: 45, staff: 'Nina', location: 'Studio', instruction: '', followUp: '' };

test('food stop accepts real leap dates and local times, not unknown or invented fields', () => {
  assert.equal(foodContract.service_event.parse(event).location, 'Fairgrounds');
  assert.throws(() => foodContract.service_event.parse({ ...event, date: '2026-02-29' }), /FOOD_DATE_INVALID/);
  assert.throws(() => foodContract.service_event.parse({ ...event, startTime: '24:00' }), /FOOD_TIME_INVALID/);
  assert.throws(() => foodContract.service_event.parse({ ...event, profit: 0 }), /FOOD_RECORD_INVALID/);
});

test('food prep is scoped to a parent event; line requires accountable quantity and a blocked handoff', () => {
  const spec = foodContract.prep_item;
  assert.deepEqual(spec.parent, { kind: 'service_event', field: 'eventId' });
  assert.equal(spec.parse(line).quantity, 42);
  assert.throws(() => spec.parse({ ...line, quantity: 0 }), /FOOD_COUNT_INVALID/);
  assert.throws(() => spec.parse({ ...line, eventId: 'wrong-link' }), /FOOD_LINK_INVALID/);
  assert.throws(() => spec.validateState({ status: 'blocked', data: spec.parse(line) }), /explaining what blocks/);
  assert.doesNotThrow(() => spec.validateState({ status: 'blocked', data: spec.parse({ ...line, handoff: 'Need three trays' }) }));
});

test('food closeout requires actual orders and note, accepts observed zero and freezes terminal status', () => {
  const spec = foodContract.service_event;
  const pending = spec.parse(event);
  const closed = spec.parse({ ...event, ordersServed: 0, closeout: 'Event abandoned after open' });
  assert.throws(() => spec.validateState({ status: 'closed', data: pending }), /order count/);
  assert.throws(() => spec.validateState({ status: 'serving', data: closed }), /close-service action/);
  assert.doesNotThrow(() => spec.validateState({ status: 'closed', data: closed }, { status: 'serving', data: pending }));
  assert.throws(() => spec.validateState({ status: 'closed', data: closed }, { status: 'closed', data: closed }), /cannot be edited/);
});

test('pet profiles require an existing household link shape and reject unrecognized sensitive fields', () => {
  assert.deepEqual(petContract.pet_profile.parent, { kind: 'household', field: 'householdId' });
  const profile = { householdId: id, species: 'Dog', handling: 'Use the side door.' };
  assert.equal(petContract.pet_profile.parse(profile).species, 'Dog');
  assert.throws(() => petContract.pet_profile.parse({ ...profile, householdId: 'bogus' }), /PET_LINK_INVALID/);
  assert.throws(() => petContract.pet_profile.parse({ ...profile, privateTrainingNotes: 'not allowed' }), /PET_RECORD_INVALID/);
});

test('pet visits enforce duration, attendance, completion follow-up and no post-check-in reschedule', () => {
  const spec = petContract.service_booking;
  assert.deepEqual(spec.parent, { kind: 'pet_profile', field: 'petId' });
  assert.deepEqual(spec.transitions.arrived, ['completed']);
  assert.throws(() => spec.parse({ ...visit, duration: 0 }), /PET_DURATION_INVALID/);
  const data = spec.parse(visit);
  const done = spec.parse({ ...visit, followUp: 'Review the lead exercise.' });
  assert.throws(() => spec.validateState({ status: 'completed', data }), /Record a follow-up/);
  assert.throws(() => spec.validateState({ status: 'booked', data: done }), /completed visit/);
  assert.throws(() => spec.validateState({ status: 'arrived', data: { ...data, date: '2028-03-01' } }, { status: 'arrived', data }), /no longer be rescheduled/);
  assert.doesNotThrow(() => spec.validateState({ status: 'completed', data: done }, { status: 'arrived', data }));
  assert.throws(() => spec.validateState({ status: 'completed', data: done }, { status: 'completed', data: done }), /cannot be changed/);
});

test('pet attendance preserves the saved schedule while allowing notes and pre-arrival edits', () => {
  const { parse, validateState } = petContract.service_booking;
  const data = parse(visit);
  const booked = { status: 'booked', data };
  const arrived = { status: 'arrived', data };
  const revised = parse({ ...visit, date: '2028-03-01', startTime: '10:30', duration: 60, staff: 'Rae', location: 'Annex' });
  assert.doesNotThrow(() => validateState({ status: 'booked', data: revised }, booked));
  assert.doesNotThrow(() => validateState(arrived, booked));
  for (const field of ['date', 'startTime', 'duration', 'staff', 'location']) {
    const changed = { ...data, [field]: revised[field] };
    assert.throws(() => validateState({ status: 'arrived', data: changed }, booked), /Save schedule changes before checking in/);
    assert.throws(() => validateState({ status: 'arrived', data: changed }, arrived), /Save schedule changes before checking in/);
    assert.throws(() => validateState({ status: 'completed', data: { ...changed, followUp: 'None needed.' } }, arrived), /Save schedule changes before checking in/);
  }
  assert.doesNotThrow(() => validateState({ status: 'completed', data: { ...data, followUp: 'None needed.' } }, arrived));
});

test('pet homework is optional for old records, a separate field, and saved on completion', () => {
  const spec = petContract.service_booking;
  const base = spec.parse(visit);
  assert.equal(Object.hasOwn(base, 'ownerHomework'), false);
  const completed = spec.parse({ ...visit, followUp: 'Internal only.', ownerHomework: '  Practice at the side door.  ' });
  assert.equal(completed.ownerHomework, 'Practice at the side door.');
  assert.equal(completed.followUp, 'Internal only.');
  assert.throws(() => spec.parse({ ...visit, ownerHomework: 'x'.repeat(1201) }), /PET_TEXT_INVALID/);
  assert.throws(() => spec.validateState({ status: 'arrived', data: { ...base, ownerHomework: 'Practice.' } }), /completed visit/);
  assert.doesNotThrow(() => spec.validateState({ status: 'completed', data: completed }, { status: 'arrived', data: base }));
});
