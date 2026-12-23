import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {transferVerificationResult,transferVerificationError,validTransferCode} from '../src/components/module-shells/callcommand-transfer-verification.ts';
const future='2026-12-23T03:00:00Z',now=Date.parse('2026-12-23T02:00:00Z');
test('pending is not delivery; only confirmed approval or already verified qualifies',()=>{
  const pending=transferVerificationResult({verification:{status:'pending',verificationId:'challenge',expiresAt:future},providerActionConfirmed:true},'start',now);
  assert.match(pending,/delivery is not confirmed/i);
  assert.match(pending,/existing challenge/i);
  assert.throws(()=>transferVerificationResult({verification:{status:'approved'},providerActionConfirmed:false},'check',now));
  assert.match(transferVerificationResult({verification:{status:'approved',alreadyVerified:true},providerActionConfirmed:false},'check',now),/already verified/i);
  assert.match(transferVerificationResult({verification:{status:'approved',verificationId:'challenge',verifiedAt:future},providerActionConfirmed:true},'check',now),/provider confirmed/i);
  assert.throws(()=>transferVerificationResult({verification:{status:'pending',verificationId:'challenge',expiresAt:future},providerActionConfirmed:true},'check',now));
  assert.throws(()=>transferVerificationResult({verification:{status:'pending',verificationId:'challenge',expiresAt:'2026-12-23T01:59:00Z'},providerActionConfirmed:true},'start',now));
});
test('provider errors explain the next action and only valid OTP qualifies',()=>{
  assert.match(transferVerificationError({code:'TWILIO_VERIFY_NOT_CONFIGURED'}).message,/Twilio Verify/);
  const auth=transferVerificationError({code:'TWILIO_VERIFY_AUTH_REQUIRED',status:503});
  assert.match(auth.message,/credentials or permissions/);
  assert.match(auth.message,/No SMS delivery or code approval is confirmed/);
  assert.equal(auth.clearCode,false);
  assert.equal(transferVerificationError({code:'CALLCOMMAND_TRANSFER_VERIFICATION_EXPIRED'}).clearCode,true);
  assert.equal(transferVerificationError({verification:{status:'failed',attemptsRemaining:0}}).clearCode,true);
  assert.match(transferVerificationError({verification:{status:'pending',attemptsRemaining:2}}).message,/2 attempts remaining/);
  assert.equal(validTransferCode('123'),false);
  assert.equal(validTransferCode('1234'),true);
  assert.equal(validTransferCode('12345678901'),false);
});
