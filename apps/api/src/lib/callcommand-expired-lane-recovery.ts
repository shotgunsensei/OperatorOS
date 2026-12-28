import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { reconcileCallCommandTerminalUsage, recoverFailedPreconnectHistory } from './callcommand-capacity.js';
import { resolveCallCommandParentRestCredentials } from './callcommand-tenant-telephony.js';
import { parseCallCommandTerminalParentEvidence } from './callcommand-terminal-parent-evidence.js';
import { closeCallCommandRealtimeSideband } from './callcommand-realtime-session-registry.js';
import { restAuthHeader } from './telephony.js';

/** The old SIP leg can have failed before connecting and its terminal webhook
 * can be lost (e.g. status callback sent to an older version). Never expire a
 * potentially live session solely on time. Inspect at most one eligible hold,
 * and only release on the exact authenticated provider parent's terminal proof. */
export async function recoverCallCommandExpiredFailedLane(tenantId:string, fetcher:typeof fetch=fetch):Promise<boolean> {
  try {
    const result=await db.execute(sql`SELECT c.*,l.id AS lease_id,EXTRACT(EPOCH FROM l.acquired_at)::text AS lease_generation,ch.phone_e164 AS dialed_number
      FROM callcommand_lane_leases l JOIN callcommand_calls c ON c.tenant_id=l.tenant_id AND c.id=l.call_id AND c.capacity_lease_id=l.id
      JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id AND ch.deleted_at IS NULL
      WHERE l.tenant_id=${tenantId} AND l.status='active' AND l.expires_at<=clock_timestamp() AND l.provider_call_sid=c.provider_call_sid
        AND c.provider='twilio' AND c.direction='inbound' AND c.status IN ('ringing','in_progress','answered','connected')
        AND c.realtime_status='failed' AND c.realtime_connected_at IS NULL AND c.openai_realtime_call_id IS NOT NULL
        AND c.terminal_reconciled_at IS NULL AND c.ended_at IS NULL AND ch.product_mode<>'msp' AND ch.routing_mode<>'msp'
      ORDER BY l.expires_at,l.id LIMIT 1`);
    const row=result.rows[0];
    if(!row)return false;
    const callId=String(row.id),channelId=String(row.channel_id),parentSid=String(row.provider_call_sid);
    if(!/^CA[0-9a-f]{32}$/i.test(parentSid))return false;
    const startedAt=new Date(String(row.started_at??row.created_at));
    if(!Number.isFinite(startedAt.getTime()))return false;
    const credential=await resolveCallCommandParentRestCredentials({tenantId,callId,channelId,parentSid});
    if(!credential||!/^AC[0-9a-f]{32}$/i.test(credential.accountSid))return false;
    // Never follow a redirect carrying this credential; do not expose raw response or key.
    const response=await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${credential.accountSid}/Calls/${parentSid}.json`,{
      method:'GET',headers:{Authorization:restAuthHeader(credential),Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(2500),
    });
    if(!response.ok)return false;
    const proof=parseCallCommandTerminalParentEvidence(await response.json(),{accountSid:credential.accountSid,parentSid,to:String(row.dialed_number),startedAt,now:new Date()});
    if(!proof)return false;
    const guard={leaseId:String(row.lease_id),generation:String(row.lease_generation),providerCallSid:parentSid};
    // Cost can be legitimately absent right after provider completion. Record
    // only history and release in that case (leave signed billing reconciliation open).
    if(proof.providerCostMinor===null){
      const recovered=await recoverFailedPreconnectHistory({tenantId,callId,...guard,providerOutcome:proof.providerOutcome,endedAt:proof.endedAt,durationSeconds:proof.billableSeconds});
      if(recovered)closeCallCommandRealtimeSideband(callId);
      return recovered;
    }
    const realtimeUsage=row.realtime_usage_json&&typeof row.realtime_usage_json==='object'?row.realtime_usage_json as Record<string,unknown>:{};
    const large=realtimeUsage.model==='gpt-realtime-2.1';
    const answeredAt=row.answered_at?new Date(String(row.answered_at)):new Date(Math.max(startedAt.getTime(),proof.endedAt.getTime()-proof.billableSeconds*1000));
    await reconcileCallCommandTerminalUsage({tenantId,callId,terminalEventId:`parent-rest-terminal:${createHash('sha256').update(`${parentSid}:${proof.endedAt.toISOString()}`).digest('hex')}`,
      providerSequence:Number(row.provider_sequence??0),providerOutcome:proof.providerOutcome,currency:proof.currency,failedPreconnectRecovery:guard,
      usage:{startedAt,answeredAt,endedAt:proof.endedAt,providerBillableSeconds:proof.billableSeconds,providerCostMinor:proof.providerCostMinor,
        aiInputTokens:Number(row.ai_input_tokens??0),aiOutputTokens:Number(row.ai_output_tokens??0),aiAudioInputSeconds:Number(row.ai_audio_input_seconds??0),
        aiAudioOutputSeconds:Number(row.ai_audio_output_seconds??0),aiInputMinorPerMillion:large?3200:1000,aiOutputMinorPerMillion:large?6400:2000}});
    closeCallCommandRealtimeSideband(callId);
    return true;
  }catch{return false;}
}
