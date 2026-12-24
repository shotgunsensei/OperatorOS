import { selectConfiguredEmailSender } from './email-service.js';

type DiagnosticStatus = 'sender_missing' | 'sender_invalid' | 'key_missing' | 'key_invalid'
  | 'testing_domain' | 'read_restricted' | 'auth_or_scope_unconfirmed' | 'provider_unavailable'
  | 'response_unconfirmed' | 'domain_not_listed' | 'domain_list_incomplete'
  | 'domain_not_verified' | 'domain_verified_sending_unknown' | 'domain_sending_disabled' | 'domain_verified_sending_enabled';
type Report = {
  provider: 'resend';
  senderSource: 'EMAIL_FROM' | 'INVITE_FROM_EMAIL' | null;
  senderDomain: string | null;
  keyConfigured: boolean;
  status: DiagnosticStatus;
  clickTracking: 'enabled' | 'disabled' | 'unknown';
  inboxDeliveryVerified: false;
};

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function parseSenderDomain(value: string): string | null {
  if (value.length>320 || /[\x00-\x1f\x7f]/.test(value) || !value.trim()) return null;
  const trimmed=value.trim();
  const match=trimmed.match(/^[^<>,;]+\s*<([^<>]+)>$/);
  const address=(match?.[1] ?? trimmed).trim();
  const parts=address.split('@');
  if(parts.length!==2)return null;
  const [local,rawDomain]=parts;
  if(!local || local.length>64 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)
    || local.startsWith('.') || local.endsWith('.') || local.includes('..'))return null;
  const domain=rawDomain.toLowerCase();
  const labels=domain.split('.');
  return domain.length<=253 && labels.length>=2 && labels.every(label=>DOMAIN_LABEL.test(label)) ? domain : null;
}
function object(value:unknown):Record<string,unknown>|null {
  return value!==null && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:null;
}
async function boundedJson(response:Response):Promise<Record<string,unknown>|null>{
  const maxBytes=256_000;
  if(Number(response.headers.get('content-length')??'0')>maxBytes||!response.body)return null;
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let size=0,result='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxBytes){await reader.cancel();return null;}
      result+=decoder.decode(value,{stream:true});
    }
    result+=decoder.decode();
    return object(JSON.parse(result));
  }catch{return null;}
  finally{reader.releaseLock();}
}

/** Manual platform operator check. Exactly one documented GET to the
 * configured provider; no recipients, emails, contacts or API keys listed.
 * No default or scheduled provider action and no raw response/error output. */
export async function checkTransactionalSender(
  env:Record<string,string|undefined>, fetcher:typeof fetch,
):Promise<Report>{
  const selected=selectConfiguredEmailSender(env);
  const key=env.RESEND_API_KEY;
  const domain=selected?parseSenderDomain(selected.value):null;
  const report:Report={provider:'resend',senderSource:selected?.source??null,senderDomain:domain,keyConfigured:Boolean(key?.trim()),status:'sender_missing',clickTracking:'unknown',inboxDeliveryVerified:false};
  const finish=(status:DiagnosticStatus):Report=>({...report,status});
  if(!selected)return report;
  if(!domain)return finish('sender_invalid');
  if(!key?.trim())return finish('key_missing');
  if(!/^re_[A-Za-z0-9_-]{5,252}$/.test(key))return finish('key_invalid');
  if(domain==='resend.dev')return finish('testing_domain');
  let response:Response;
  try{
    response=await fetcher('https://api.resend.com/domains?limit=100',{
      method:'GET',headers:{Authorization:`Bearer ${key}`,Accept:'application/json','Cache-Control':'no-cache'},
      redirect:'error',signal:AbortSignal.timeout(5_000),
    });
  }catch{return finish('provider_unavailable');}
  if(response.status===401||response.status===403){
    // Resend documents 401 restricted_api_key for sending-only API keys.
    // 403 can also mean permission/activation denial. None proves whether
    // the configured sender is verified or whether sending is permitted.
    const error=await boundedJson(response);
    return finish(response.status===401 && error?.name==='restricted_api_key' ? 'read_restricted':'auth_or_scope_unconfirmed');
  }
  if(response.status===400)return finish('auth_or_scope_unconfirmed');
  if(response.status!==200)return finish('provider_unavailable');
  const body=await boundedJson(response);
  if(!body || body.object!=='list' || !Array.isArray(body.data) || body.data.length>100 || typeof body.has_more!=='boolean')
    return finish('response_unconfirmed');
  const rows=body.data.map(object);
  if(rows.some(row=>!row||typeof row.name!=='string'||typeof row.status!=='string'))return finish('response_unconfirmed');
  const matches=rows.filter(row=>row && String(row.name).toLowerCase()===domain);
  if(matches.length>1)return finish('response_unconfirmed');
  if(matches.length===0)return finish(body.has_more?'domain_list_incomplete':'domain_not_listed');
  const matched=matches[0]!;
  report.clickTracking=matched.click_tracking===true?'enabled':matched.click_tracking===false?'disabled':'unknown';
  if(matched.status!=='verified')return finish('domain_not_verified');
  const sending=object(matched.capabilities)?.sending;
  if(sending==='disabled')return finish('domain_sending_disabled');
  return finish(sending==='enabled'?'domain_verified_sending_enabled':'domain_verified_sending_unknown');
}

const messages:Record<DiagnosticStatus,string>={
  sender_missing:'Configure EMAIL_FROM (primary) or INVITE_FROM_EMAIL (fallback).',
  sender_invalid:'Selected sender is malformed; fix its single email address. No fallback was guessed.',
  key_missing:'RESEND_API_KEY is missing.',
  key_invalid:'RESEND_API_KEY format is invalid. No provider request made.',
  testing_domain:'The Resend testing domain is not suitable for unrestricted customer email.',
  read_restricted:'The existing key permits sending only. Domain inspection is intentionally denied; keep the least-privilege key and review the domain in the authorized Resend dashboard.',
  auth_or_scope_unconfirmed:'Provider authentication or read scope is unconfirmed. This is not evidence that the sender domain is unverified. Review existing account/key permissions in Resend; do not broaden the application key.',
  provider_unavailable:'Domain read unavailable; no verification evidence.',
  response_unconfirmed:'Unexpected domain response; no verification evidence.',
  domain_not_listed:'No exact configured sender domain found in the complete bounded account list. Check the selected Resend account and exact sender domain.',
  domain_list_incomplete:'No exact domain found in the first bounded page; ownership is unconfirmed. Review the authorized dashboard rather than paging unrelated domains.',
  domain_not_verified:'Exact listed domain is not verified. Review DNS verification in the authorized dashboard.',
  domain_verified_sending_unknown:'Exact domain verified; sending capability not confirmed.',
  domain_sending_disabled:'Exact domain verified, but sending capability is disabled.',
  domain_verified_sending_enabled:'Exact configured domain verified and sending enabled. This is not evidence a message reached an inbox.',
};

export function formatTransactionalSender(report:Report):string{
  return ['OperatorOS transactional email — explicit read-only Resend check',
    'Selected sender setting: '+(report.senderSource??'none'),
    'Selected domain: '+(report.senderDomain??'not confirmed')+' (sender local-part omitted)',
    'API key configured: '+(report.keyConfigured?'yes (not printed)':'no'),
    'Result: '+messages[report.status],
    'Click tracking: '+(report.clickTracking==='disabled'?'disabled':report.clickTracking==='enabled'?'enabled; review disabling tracking for sign-in/reset links in the authorized dashboard':'unconfirmed; verify disabled for auth links in the authorized dashboard'),
    'No email sent or inbox delivery checked. No DNS, provider, key, or account change performed.',
  ].join('\n');
}
