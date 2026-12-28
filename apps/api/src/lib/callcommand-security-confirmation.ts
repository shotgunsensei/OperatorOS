import {callCommandSecurityConfirmationIndex} from './shared-secret-vault.js';

export const SECURITY_CONFIRMATION_PROMPT = 'Security confirmation. Enter your six digit support code, or press pound or star to continue as a guest.';
export type SecurityConfirmationState = {
  attempt: 1 | 2;
  outcome: 'pending' | 'guest' | 'code_matched';
  associationId: string | null;
  associationVersion: number | null;
};
export const initialSecurityConfirmation = (): SecurityConfirmationState => ({attempt:1,outcome:'pending',associationId:null,associationVersion:null});

export function classifySecurityDigits(raw: unknown): {kind:'guest'|'invalid'} | {kind:'code';code:string} {
  if (raw === undefined || raw === '' || raw === '#' || raw === '*') return {kind:'guest'};
  return typeof raw === 'string' && /^\d{6}$/.test(raw) ? {kind:'code',code:raw} : {kind:'invalid'};
}

export function securityCodeDigest(tenantId:string,code:string): string {
  if (!/^\d{6}$/.test(code) || !tenantId) throw new Error('Enter exactly six digits.');
  // The vault derives a separate index key; no new credential/configuration is needed.
  return callCommandSecurityConfirmationIndex(tenantId,code);
}

export function buildSecurityConfirmationTwiml(callId:string,attempt:1|2): string {
  if(!/^[a-f0-9-]{36}$/i.test(callId)) throw new Error('Invalid call reference.');
  const action=`/v1/modules/callcommand-ai/twilio/voice/security-confirmation?call_id=${encodeURIComponent(callId)}&amp;attempt=${attempt}`;
  const prompt=attempt===1?SECURITY_CONFIRMATION_PROMPT:'That code could not be matched. Try once more, or press pound or star to continue as a guest.';
  // Pound terminates collection with no digits; star alone arrives on the short inter-digit timeout.
  // No speech input, recording, or code-bearing URL is used.
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="6" finishOnKey="#" timeout="5" actionOnEmptyResult="true" method="POST" action="${action}"><Say>${prompt}</Say></Gather><Hangup/></Response>`;
}

export async function advanceSecurityConfirmation(prior:SecurityConfirmationState,attempt:number,raw:unknown,lookup:(code:string)=>Promise<{id:string;version:number}|null>):Promise<SecurityConfirmationState> {
  if(prior.outcome!=='pending'||prior.attempt!==attempt)return prior;
  const choice=classifySecurityDigits(raw);
  if(choice.kind==='guest')return {...prior,outcome:'guest'};
  if(choice.kind==='code'){
    const match=await lookup(choice.code);
    if(match)return {...prior,outcome:'code_matched',associationId:match.id,associationVersion:match.version};
  }
  return attempt===1?{...prior,attempt:2}:{...prior,outcome:'guest'};
}
