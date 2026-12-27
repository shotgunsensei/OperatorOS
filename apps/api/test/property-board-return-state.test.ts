import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {boardAcknowledgmentDigest,boardCompletionKey,boardCompletionState,boardEvidenceDigest} from '../src/lib/industry/property-board-action-evidence.js';

test('board return is an exact non-completion and a correction retains the immutable returned evidence',()=>{
 const tenant=randomUUID(),followId=randomUUID(),recorderId=randomUUID(),reviewerId=randomUUID();
 const link={follow_id:followId,source_digest:'a'.repeat(64),officer_id:recorderId,ack:'Synthetic acknowledgment.',ack_at:new Date('2026-12-05T00:00:00Z')};
 const initial={followId,sourceDigest:link.source_digest,acknowledgmentDigest:boardAcknowledgmentDigest(link)!,recorderId,reviewerId,
  evidenceReference:'TEST-BOARD-001',completionSummary:'Initial fictional inspection.'};
 const evidenceDigest=boardEvidenceDigest(tenant,initial),returnReason='One additional fictional witness required.';
 const returnDigest=createHash('sha256').update(JSON.stringify(['hoa-board-completion-return-v1',tenant,followId,evidenceDigest,returnReason])).digest('hex');
 const returned={...initial,evidenceDigest,returnedAt:'2026-12-06T00:00:00Z',returnReason,returnDigest};
 const id=boardCompletionKey(tenant,followId),created_at=new Date('2026-12-05T00:00:00Z');
 const state=(data:unknown,status:string)=>boardCompletionState(tenant,link,new Map([[id,{id,data,status,created_at}]]));
 assert.equal(state(returned,'returned').proof?.status,'returned');
 assert.equal(state(returned,'internally-reviewed').proof,null);
 assert.equal(state({...returned,returnReason:'Changed fictional reason'},'returned').proof,null);
 const correction={...initial,evidenceReference:'TEST-BOARD-002',completionSummary:'Corrected fictional inspection.'};
 const revised={...correction,evidenceDigest:boardEvidenceDigest(tenant,correction),supersedesReturnDigest:returnDigest,previousReturns:[returned]};
 assert.equal(state(revised,'submitted').proof?.status,'submitted');
 assert.equal(state({...revised,previousReturns:[{...returned,reviewerId:randomUUID()}]},'submitted').proof,null);
 assert.equal(state({...revised,supersedesReturnDigest:'0'.repeat(64)},'submitted').proof,null);
 assert.equal(state({...revised,evidenceDigest},'submitted').proof,null);
 assert.equal(state({...revised,previousReturns:[]},'submitted').proof,null);
});
