/** A fixed browser recovery document, not a second management shell. The
 * gateway status and credentials remain authoritative; no remote data is shown. */
export const FIELDNODE_RECOVERY_CSP="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export function fieldNodeAcceptsRecoveryHtml(value:unknown){
  if(typeof value!=='string'||value.length>1024)return false;
  return value.split(',').some(part=>{
    const [media,...params]=part.trim().toLowerCase().split(';').map(v=>v.trim());
    if(media!=='text/html')return false;
    const qualities=params.filter(p=>p.startsWith('q='));
    return !qualities.length||(qualities.length===1&&/^(?:0\.\d{1,3}|1(?:\.0{1,3})?)$/.test(qualities[0].slice(2))&&Number(qualities[0].slice(2))>0);
  });
}
export function fieldNodeRecoveryHtml(status:number,code:string){
  // Codes are fixed internal identifiers. Do not interpolate an upstream error
  // body, host, user, tenant, request URL, or provider configuration.
  const safeCode=/^FIELDNODE_[A-Z_]{1,65}$/.test(code)?code:'FIELDNODE_UPSTREAM_UNAVAILABLE';
  const unavailable=safeCode==='FIELDNODE_GATEWAY_UNCONFIGURED';
  const stale=status===401&&!unavailable;
  const denied=(status===403||status===404)&&!unavailable;
  const title=unavailable?'Remote management is not connected yet':stale?'Your FieldNode session needs attention':denied?'Management access is unavailable':'FieldNode management is temporarily unavailable';
  const detail=unavailable?'The remote management service is not configured here. Signing in again or buying a plan will not connect an appliance.':stale?'Your current FieldNode session could not be verified. Reopen it through the existing OperatorOS sign-in flow.':denied?'The current organization or account could not be verified for this management entry. Return to My Apps or ask your organization administrator to check your access.':'The management service could not confirm its current availability. Try again when the service is available; this page does not confirm device access.';
  const primary=stale?'<a class="primary" href="https://fieldnode.operatoros.net/logout?reauth=1&amp;return_to=%2Fmanage">Reconnect FieldNode session</a>':'<a class="primary" href="https://fieldnode.operatoros.net/manage">Check management again</a>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>FieldNode management unavailable | OperatorOS</title><style>html{color-scheme:dark;background:#081322;color:#edf5ff;font:16px system-ui,sans-serif;line-height:1.55}body{margin:0;padding:clamp(16px,5vw,48px)}main{max-width:640px;margin:4vh auto;border:1px solid #37506a;border-radius:18px;padding:clamp(18px,5vw,40px);background:#102239;overflow-wrap:anywhere}h1{font-size:clamp(26px,6vw,38px);line-height:1.15;margin:16px 0}p{max-width:60ch}small{display:block;color:#b4cbdf}.brand{font-weight:800;letter-spacing:.1em;color:#8cdbff}nav{display:flex;flex-wrap:wrap;gap:12px;margin:24px 0}a{box-sizing:border-box;display:inline-flex;align-items:center;min-height:44px;border:1px solid #7090ae;padding:10px 15px;color:#ecf8ff;border-radius:8px;text-decoration:none;font-weight:700}a.primary{background:#a5ddff;color:#102239;border-color:#a5ddff}a:focus-visible{outline:3px solid #ffc960;outline-offset:3px}</style></head><body><main data-testid="fieldnode-management-recovery" data-error-code="${safeCode}"><div class="brand">OPERATOROS / FIELDNODE</div><h1>${title}</h1><p>${detail}</p><p>Until remote access can be verified, continue using your appliance's local console. Device ownership, pairing and access grants are separate from your OperatorOS account.</p><nav aria-label="FieldNode recovery options">${primary}<a href="https://app.operatoros.net/">My Apps</a><a href="https://fieldnode.operatoros.net/">About FieldNode</a></nav><small>Management reference: ${safeCode}. No device operation was performed by this recovery page.</small></main></body></html>`;
}
