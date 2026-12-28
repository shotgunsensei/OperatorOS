import assert from 'node:assert/strict';
import test from 'node:test';
import { securityCodeDigest, classifySecurityDigits, buildSecurityConfirmationTwiml, advanceSecurityConfirmation, type SecurityConfirmationState } from '../src/lib/callcommand-security-confirmation.js';
import {intakeSupportLinkHmac} from '../src/lib/callcommand-intake-identity.js';

const initial: SecurityConfirmationState = { attempt: 1, outcome: 'pending', associationId: null, associationVersion: null };

test('six numeric digits include leading zero; only blank, pound or star opt into guest', () => {
  assert.deepEqual(classifySecurityDigits('012345'), { kind: 'code', code: '012345' });
  for (const digits of [undefined, '', '#', '*']) assert.deepEqual(classifySecurityDigits(digits), {kind:'guest'});
  for (const digits of ['12345', '1234567', '12*345', ' 123456', 123456]) assert.deepEqual(classifySecurityDigits(digits), {kind:'invalid'});
});

test('code index is tenant and feature separated and does not expose PIN', () => {
  const a=securityCodeDigest('tenant-a','012345');
  assert.match(a,/^[a-f0-9]{64}$/);
  assert.equal(a,securityCodeDigest('tenant-a','012345'));
  assert.notEqual(a,securityCodeDigest('tenant-b','012345'));
  assert.notEqual(a,securityCodeDigest('tenant-a','012346'));
  assert.notEqual(a,intakeSupportLinkHmac('tenant-a','012345'));
  assert.throws(()=>securityCodeDigest('tenant-a','12345'));
});

test('keypad-only TwiML uses signed POST callback without putting digits into its URL', () => {
  const xml=buildSecurityConfirmationTwiml('e9502f77-a775-4130-914e-d26979873731',1);
  assert.match(xml,/<Gather input="dtmf" numDigits="6" finishOnKey="#"/);
  assert.match(xml,/actionOnEmptyResult="true"/);
  assert.match(xml,/method="POST"/);
  assert.match(xml,/press pound or star/i);
  assert.doesNotMatch(xml,/input="speech"|Record|Stream/);
});

test('one bad code may retry; second mismatch becomes guest; stale callbacks cannot advance', async () => {
  let lookups=0;const lookup=async()=>{lookups++;return null;};
  const first=await advanceSecurityConfirmation(initial,1,'012345',lookup);
  assert.deepEqual(first,{...initial,attempt:2});
  assert.deepEqual(await advanceSecurityConfirmation(first,1,'012345',lookup),first);
  const second=await advanceSecurityConfirmation(first,2,'012345',lookup);
  assert.deepEqual(second,{attempt:2,outcome:'guest',associationId:null,associationVersion:null});
  assert.deepEqual(await advanceSecurityConfirmation(second,2,'012345',lookup),second);
  assert.equal(lookups,2);
});

test('match binds exact directory association version but no personal data or PIN; guest never looks up', async () => {
  const match={id:'association-one',version:3};
  const resolved=await advanceSecurityConfirmation(initial,1,'012345',async()=>match);
  assert.deepEqual(resolved,{attempt:1,outcome:'code_matched',associationId:match.id,associationVersion:3});
  assert.deepEqual(await advanceSecurityConfirmation(resolved,1,'*',async()=>{throw Error('no lookup');}),resolved);
  assert.deepEqual(await advanceSecurityConfirmation(initial,1,'#',async()=>{throw Error('no lookup');}),{...initial,outcome:'guest'});
});
