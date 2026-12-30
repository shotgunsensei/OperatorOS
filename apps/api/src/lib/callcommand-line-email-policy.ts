import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';

type Executor = Pick<typeof db,'execute'>;
type Row = Record<string,any>;
export const lineEmailMode='redacted-terminal-v1';
export const lineEmailManagedPrefix='commercial_channel_alerts:';
export const lineEmailContextKey='callCommandLineEmailV1';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const outcomes=new Set(['completed','failed','busy','no_answer','canceled','refused','voicemail','transferred']);
const directions=new Set(['inbound','outbound']);
export function isManagedLineEmailAction(rule:Row,action:Row):boolean {
  return typeof rule.managed_key==='string' && rule.managed_key.startsWith(lineEmailManagedPrefix)
    && String(action.actionType??action.type)==='email';
}
export function configuredLineEmail(rule:Row,channelId:string):string|null {
  if(rule.enabled!==true||rule.managed_key!==lineEmailManagedPrefix+channelId
    ||!rule.conditions_json||Object.keys(rule.conditions_json).length!==1||rule.conditions_json.channelId!==channelId
    ||!Array.isArray(rule.actions_json))return null;
  const actions=rule.actions_json.filter((a:Row)=>String(a?.actionType??a?.type)==='email');
  if(actions.length!==1)return null;
  const a=actions[0],destination=a.destination;
  return a.enabled===true&&a.deliveryMode===lineEmailMode&&typeof destination==='string'&&destination.trim()===destination
    &&destination.length<=320&&email.test(destination)?destination:null;
}
export function reviewedLineEmailForCall(rules:Row[],channelId:string,createdAt:unknown):string|null{
  const candidates=rules.filter(r=>r.managed_key===lineEmailManagedPrefix+channelId);
  if(candidates.length!==1)return null;
  const rule=candidates[0],created=Date.parse(String(createdAt)),updated=Date.parse(String(rule.updated_at));
  return Number.isFinite(created)&&Number.isFinite(updated)&&updated<=created?configuredLineEmail(rule,channelId):null;
}
export function sameLineEmailRecipient(action:Row,destination:string|null):boolean{
  return !!destination&&String(action.actionType??action.type)==='email'&&typeof action.destination==='string'
    &&action.destination.trim().toLowerCase()===destination.toLowerCase();
}
export function buildRedactedCallEmail(call:Row) {
  const callId=String(call.id);
  if(!uuid.test(callId)||!directions.has(String(call.direction))||!outcomes.has(String(call.provider_outcome)))return null;
  const ended=new Date(call.ended_at);
  if(!Number.isFinite(ended.getTime()))return null;
  const duration=Number(call.duration_seconds),priority=['low','medium','high','urgent'].includes(String(call.priority))?String(call.priority):'not recorded';
  const disposition=['follow_up_required','transferred','voicemail','resolved','no_action','callback_requested'].includes(String(call.disposition))?String(call.disposition).replaceAll('_',' '):'review in CallCommand';
  return {subject:'CallCommand post-call summary',body:[
    'A carrier call has ended and has a saved record in your organization’s CallCommand workspace.',
    'Call reference: '+callId,
    'Direction: '+call.direction,
    'Carrier outcome: '+String(call.provider_outcome).replaceAll('_',' '),
    'Ended (UTC): '+ended.toISOString(),
    'Duration: '+(call.duration_seconds!==null&&call.duration_seconds!==undefined&&Number.isSafeInteger(duration)&&duration>=0?duration+' seconds':'not recorded'),
    'Priority: '+priority,
    'Disposition: '+disposition,
    'For caller details, the original conversation, and follow-up work, sign in to the correct organization and open the original call:',
    'https://app.operatoros.net/modules/callcommand-ai/calls/'+encodeURIComponent(callId),
    'This privacy-minimized summary contains no caller identity, contact details, transcript, recordings, security codes, or free-text AI output.',
  ].join('\n')};
}
/** Current exact configuration only; a rule must have been reviewed before
 * the original call was created. A later setting cannot retroactively send it. */
export async function readLineEmailAuthority(input:{tenantId:string;callId:string},executor:Executor=db,locked=false){
  const result=await executor.execute(sql`
    SELECT c.id,c.tenant_id,c.channel_id,c.direction,c.provider_outcome,c.ended_at,c.duration_seconds,c.priority,c.disposition,
      r.id AS rule_id,r.version AS rule_version,r.enabled,r.conditions_json,r.actions_json,r.managed_key,m.id AS module_id
    FROM callcommand_calls c
    JOIN callcommand_channels ch ON ch.tenant_id=c.tenant_id AND ch.id=c.channel_id
    JOIN callcommand_automation_rules r ON r.tenant_id=c.tenant_id AND r.managed_key='commercial_channel_alerts:'||ch.id::text
    JOIN modules m ON m.slug='callcommand-ai'
    WHERE c.tenant_id=${input.tenantId} AND c.id=${input.callId} AND c.provider='twilio'
      AND NULLIF(btrim(c.provider_call_sid),'') IS NOT NULL AND c.direction IN ('inbound','outbound')
      AND c.terminal_reconciled_at IS NOT NULL AND c.ended_at IS NOT NULL
      AND c.provider_outcome IN ('completed','failed','busy','no_answer','canceled','refused','voicemail','transferred')
      AND ch.product_mode='general' AND ch.routing_mode<>'msp' AND ch.deleted_at IS NULL AND ch.status<>'archived'
      AND r.enabled=TRUE AND r.deleted_at IS NULL AND r.created_at<=c.created_at AND r.updated_at<=c.created_at
      AND NOT EXISTS (SELECT 1 FROM callcommand_msp_call_contexts ctx WHERE ctx.tenant_id=c.tenant_id AND ctx.call_id=c.id)
    LIMIT 2 ${locked?sql`FOR UPDATE OF c FOR SHARE OF ch,r`:sql``}
  `);
  if(result.rows.length!==1)return null;
  const row=result.rows[0] as Row,destination=configuredLineEmail(row,String(row.channel_id)),message=buildRedactedCallEmail(row);
  return destination&&message&&Number.isSafeInteger(Number(row.rule_version))&&Number(row.rule_version)>0?{row,destination,message}:null;
}
export const lineEmailKey=(callId:string)=>callId+':post-call-line-email:v1';
export const lineEmailBodyDigest=(body:string)=>createHash('sha256').update(body).digest('hex');
/** No send after a long uncertain outage: Resend keys are retained 24h.
 * A reclaimed processing row may have already reached the provider. */
export async function lineEmailDeliveryRefusal(row:Row,executor:Executor=db,now=Date.now()):Promise<string|null>{
  const ctx=row.context_json as Row|undefined;
  if(ctx?.[lineEmailContextKey]!==true)return null;
  if(row.channel!=='email'||!uuid.test(String(ctx.callId))||!uuid.test(String(ctx.lineId))||!uuid.test(String(ctx.ruleId))
    ||row.idempotency_key!==lineEmailKey(String(ctx.callId)))return 'CALLCOMMAND_EMAIL_CUSTODY_INVALID';
  const age=now-Date.parse(String(row.created_at));
  if(!Number.isFinite(age)||age<0||age>=23*60*60*1000)return 'CALLCOMMAND_EMAIL_DELIVERY_WINDOW_EXPIRED';
  const current=await readLineEmailAuthority({tenantId:String(row.tenant_id),callId:String(ctx.callId)},executor);
  if(!current||String(current.row.module_id)!==String(row.module_id)||String(current.row.channel_id)!==ctx.lineId
    ||String(current.row.rule_id)!==ctx.ruleId||Number(current.row.rule_version)!==ctx.ruleVersion
    ||current.destination!==row.destination||current.message.subject!==row.subject
    // The original operational snapshot is immutable; later analysis may
    // change status fields. Do not recompute/send modified content on retry.
    ||typeof row.body!=='string'||row.body.length>4000||ctx.bodyDigest!==lineEmailBodyDigest(row.body)
  )return 'CALLCOMMAND_EMAIL_CONFIGURATION_CHANGED';
  return null;
}
