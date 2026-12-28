/** Strict, minimal projection from a retrieved Twilio Call resource. A provider
 *  success status by itself is not proof of a completed parent call. */
export interface ExpectedCallCommandParent {
  accountSid: string;
  parentSid: string;
  to: string;
  startedAt: Date;
  now: Date;
}
export interface CallCommandTerminalParentEvidence {
  providerOutcome: 'completed' | 'failed' | 'busy' | 'no_answer' | 'canceled';
  endedAt: Date;
  billableSeconds: number;
  providerCostMinor: number | null;
  currency: string;
}
export function parseCallCommandTerminalParentEvidence(value: unknown, expected: ExpectedCallCommandParent): CallCommandTerminalParentEvidence | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.sid !== expected.parentSid || row.account_sid !== expected.accountSid || row.parent_call_sid !== null
    || row.direction !== 'inbound' || row.to !== expected.to) return null;
  const rawStatus = String(row.status ?? '');
  if (!['completed', 'failed', 'busy', 'no-answer', 'canceled'].includes(rawStatus)) return null;
  if (typeof row.start_time !== 'string' || typeof row.end_time !== 'string') return null;
  const started = new Date(row.start_time), endedAt = new Date(row.end_time);
  if (!Number.isFinite(started.getTime()) || !Number.isFinite(endedAt.getTime())
    || Math.abs(started.getTime()-expected.startedAt.getTime()) > 300_000
    || endedAt < started || endedAt < expected.startedAt || endedAt.getTime() > expected.now.getTime()+60_000) return null;
  const duration = row.duration == null || row.duration === '' ? NaN : Number(row.duration);
  if (!Number.isSafeInteger(duration) || duration < 0 || duration > 31_536_000) return null;
  const currency = row.price_unit == null || row.price_unit === '' ? 'USD' : String(row.price_unit).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || (row.price != null && row.price !== '' && (row.price_unit == null || row.price_unit === ''))) return null;
  const rawPrice = row.price == null || row.price === '' ? null : Number(row.price);
  if (rawPrice !== null && (!Number.isFinite(rawPrice) || Math.abs(rawPrice) > Number.MAX_SAFE_INTEGER/100)) return null;
  return {providerOutcome:(rawStatus==='no-answer'?'no_answer':rawStatus) as CallCommandTerminalParentEvidence['providerOutcome'],endedAt,billableSeconds:duration,
    providerCostMinor:rawPrice===null?null:Math.round(Math.abs(rawPrice)*100),currency};
}
