import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
import { constructionContract } from '../src/lib/industry/construction.js';

const id = '344c3742-f73c-4d33-82a5-1f317460da78';

test('church service plans validate real date, local time and known fields only', () => {
  const base = { date: '2028-02-29', time: '09:30', location: ' Main campus ', handoff: '' };
  assert.equal(churchContract.service.parse(base).location, 'Main campus');
  assert.throws(() => churchContract.service.parse({ ...base, date: '2027-02-29' }));
  assert.throws(() => churchContract.service.parse({ ...base, time: '25:00' }));
  assert.throws(() => churchContract.service.parse({ ...base, tenantId: id }));
});

test('service coverage needs an assignee and confirmation cannot substitute a volunteer', () => {
  const coverage = churchContract.coverage;
  const open = coverage.parse({ serviceId: id, assignment: '', handoff: '' });
  coverage.validateState({ status: coverage.initial, data: open });
  assert.equal(coverage.parent.kind, 'service');
  assert.throws(() => coverage.validateState({ status: 'confirmed', data: open }), /Assign a volunteer/);
  const assigned = { ...open, assignment: 'Pat Example' };
  coverage.validateState({ status: 'confirmed', data: assigned }, { status: 'assigned', data: assigned });
  assert.throws(() => coverage.validateState({ status: 'confirmed', data: { ...assigned, assignment: 'New Volunteer' } }, { status: 'confirmed', data: assigned }), /replacement assignment/);
  assert.throws(() => coverage.validateState({ status: 'assigned', data: assigned }, { status:'confirmed',data:assigned }),/different volunteer/);
  assert.throws(() => coverage.parse({...open,volunteerId:'not-a-roster-id'}));
});

test('construction permit, inspection and sign-off require their evidence fields', () => {
  const permit = constructionContract.permit;
  const empty = permit.parse({ projectId: id, authority: 'Town office', number: '', nextDate: '2027-02-13', note: '' });
  assert.throws(() => permit.validateState({ status: 'issued', data: empty }), /permit number/);
  assert.throws(() => permit.validateState({ status: 'denied', data: empty }), /denial reason/);
  permit.validateState({ status: 'issued', data: { ...empty, number: 'B-121' } });

  const inspection = constructionContract.inspection;
  const upcoming = inspection.parse({ permitId: id, date: '2027-03-01', inspector: '', result: '' });
  assert.equal(inspection.parent.kind, 'permit');
  assert.throws(() => inspection.validateState({ status: 'failed', data: upcoming }), /inspection result/);
  inspection.validateState({ status: 'failed', data: { ...upcoming, result: 'Install missing drain pan.' } });

  const closeout = constructionContract.closeout;
  const draft = closeout.parse({ projectId: id, due: '2027-03-02', signedBy: '', note: '' });
  assert.throws(() => closeout.validateState({ status: 'signed', data: draft }), /signed off/);
  const signed = { ...draft, signedBy: 'Inspector Example' };
  closeout.validateState({ status: 'signed', data: signed });
  assert.throws(() => closeout.validateState({ status: 'signed', data: { ...signed, signedBy: 'Replacement' } }, { status: 'signed', data: signed }), /cannot be overwritten/);
});

test('warranty callbacks preserve issue separately from resolution and reject backwards dates', () => {
  const warranty = constructionContract.warranty;
  const draft = warranty.parse({ projectId: id, reported: '2027-06-02', due: '2027-06-08', contact: 'Assigned plumber', note: 'Leak under sink', resolution: '' });
  assert.throws(() => warranty.validateState({ status: 'scheduled', data: { ...draft, due: '2027-06-01' } }), /precede/);
  assert.throws(() => warranty.validateState({ status: 'resolved', data: draft }), /Record the fix/);
  const closed = { ...draft, resolution: 'Replaced fitting and ran water test.' };
  warranty.validateState({ status: 'resolved', data: closed });
  assert.equal(closed.note, 'Leak under sink');
});
