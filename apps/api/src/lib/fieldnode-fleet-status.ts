import {FIELDNODE_UUID_PATTERN,type FieldNodeFleetView} from '../../../../packages/modules/fieldnode-management-paths.js';
import {FieldNodeGatewayError} from './fieldnode-management-gateway.js';

// The exact FieldNode PR19 fleet observation schema is retained in the authorized consumer.
// Do not infer pairing from a record ID or online from last_seen, and never grant console access here.
const stateLabels={
 connected:['Connected','The portal reports a paired appliance with a fresh connection.'],
 stale:['Heartbeat overdue','Check power, network and relay health locally.'],
 offline:['Offline','Check power, network access and the relay service at the site.'],
 awaiting_pairing:['Awaiting pairing','Finish the existing pairing ceremony in the native portal.'],
 pairing_expired:['Pairing expired','Ask your portal administrator to review a new pairing ceremony.'],
 revoked:['Revoked','A portal administrator must explicitly review access and pairing.'],
} as const;
type State=keyof typeof stateLabels;
type Device={id:string;name:string;site:string;paired:boolean;online:boolean;revoked:boolean;connection_state:State;effective_role:string|null;last_seen:number|null;pairing_expires:number|null};
const role=(v:unknown):v is string=>typeof v==='string'&&['readonly','operator','admin'].includes(v);
const label=(v:unknown):v is string=>typeof v==='string'&&v.length<=240&&!/[\u0000-\u001f\u007f]/u.test(v);
const epoch=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0&&v<8640000000000;
const uuid=new RegExp('^'+FIELDNODE_UUID_PATTERN+'$','u');
const invalid=()=>new FieldNodeGatewayError(502,'FIELDNODE_UPSTREAM_INVALID');
function parse(input:unknown):Device[]{
 if(!Array.isArray(input)||input.length>100)throw invalid();
 const seen=new Set<string>();
 return input.map(value=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw invalid();
  const n=value as Record<string,unknown>,id=n.id;
  if(typeof id!=='string'||!uuid.test(id)||seen.has(id.toLowerCase())||!label(n.name)||!n.name.trim()||!label(n.site)||
    typeof n.paired!=='boolean'||typeof n.online!=='boolean'||typeof n.revoked!=='boolean'||typeof n.connection_state!=='string'||!Object.hasOwn(stateLabels,n.connection_state)||
    (n.effective_role!==null&&!role(n.effective_role))||(n.last_seen!==null&&!epoch(n.last_seen))||
    (n.pairing_expires!==null&&!epoch(n.pairing_expires)))throw invalid();
  const state=n.connection_state as State;
  if(n.online!==(state==='connected')||n.revoked!==(state==='revoked')||
    (['connected','stale','offline'].includes(state)&&!n.paired)||
    (['awaiting_pairing','pairing_expired'].includes(state)&&n.paired)||
    (state!=='connected'&&n.effective_role!==null))throw invalid();
  seen.add(id.toLowerCase());
  return {id,name:n.name,site:n.site,paired:n.paired,online:n.online,revoked:n.revoked,connection_state:state,effective_role:n.effective_role as string|null,last_seen:n.last_seen as number|null,pairing_expires:n.pairing_expires as number|null};
 });
}
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const when=(e:number|null)=>e===null?'Not reported':new Date(e*1000).toISOString();
export function fieldNodeFleetStatusHtml(input:unknown,now:number,view:FieldNodeFleetView='all'):string{
 const nodes=parse(input),attention=(n:Device)=>!n.online||!n.effective_role||n.revoked;
 const pairing=(n:Device)=>['awaiting_pairing','pairing_expired','revoked'].includes(n.connection_state);
 const views={all:['All registered records',''],attention:['Needs attention','/attention'],pairing:['Pairing and revocation review','/pairing'],connected:['Reported connected','/connected']} as const;
 const filtered=nodes.filter(n=>view==='all'||view==='attention'&&attention(n)||view==='pairing'&&pairing(n)||view==='connected'&&n.online);
 const ordered=[...filtered].sort((a,b)=>a.site.localeCompare(b.site)||Number(attention(b))-Number(attention(a))||a.name.localeCompare(b.name));
 const sites=[...new Set(ordered.map(n=>n.site))];
 const navigation=(Object.keys(views) as FieldNodeFleetView[]).map(k=>'<a'+(view===k?' aria-current="page"':'')+' href="/manage/device-status'+views[k][1]+'">'+views[k][0]+'</a>').join('');
 const cards=sites.map(site=>{const group=ordered.filter(n=>n.site===site);return '<section class="site"><h2>'+esc(site||'Site not recorded')+'</h2><p>'+group.length+' visible record(s) in this view; '+group.filter(attention).length+' need attention.</p>'+group.map(n=>{
  const [state,hint]=stateLabels[n.connection_state];
  const localRole=n.online&&!n.effective_role?'The portal has not reported an effective console role. Ask your administrator to review access.':hint;
  return '<article><h3>'+esc(n.name)+'</h3><strong class="badge">'+state+'</strong><p>'+localRole+'</p><dl><dt>Pairing record</dt><dd>'+(n.paired?'Paired in portal':'Not paired')+'</dd><dt>Last reported connection (UTC)</dt><dd>'+when(n.last_seen)+'</dd><dt>Effective console role reported</dt><dd>'+esc(n.effective_role??'None')+'</dd>'+(!n.paired&&n.pairing_expires!==null?'<dt>Recorded pairing deadline (UTC)</dt><dd>'+when(n.pairing_expires)+'</dd>':'')+'</dl></article>';
 }).join('')+'</section>';}).join('');
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>FieldNode registered device status</title><style>html{color-scheme:dark;background:#081322;color:#edf5ff;font:16px system-ui,sans-serif;line-height:1.5}body{margin:0;padding:clamp(14px,4vw,44px)}main{max-width:960px;margin:auto;overflow-wrap:anywhere}h1{font-size:clamp(25px,5vw,38px);line-height:1.2}nav,.counts{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}a{display:inline-flex;align-items:center;min-height:44px;padding:0 15px;border:1px solid #81a9c6;border-radius:8px;color:#edf5ff;font-weight:700;text-decoration:none}a:focus-visible{outline:3px solid #ffc960}article,.counts>div{border:1px solid #37506a;border-radius:12px;background:#102239;padding:16px;margin:12px 0;min-width:0}article h3{margin:0}.site{margin:24px 0}.site>h2{margin-bottom:0}a[aria-current=page]{background:#214c69;border:2px solid #ffd47a}.badge{display:inline-block;background:#31516c;padding:5px 9px;border-radius:5px}dt{font-size:14px;color:#bbd4e4}dd{margin:0 0 10px}.counts>div strong{display:block;font-size:24px}@media print{html,body{background:#fff;color:#111}body{padding:0}nav{display:none}article,.counts>div{background:#fff;border:1px solid #777;break-inside:avoid}dt{color:#333}.badge{background:#eee;color:#111}a{color:#111}}</style></head><body><main data-testid="fieldnode-fleet-status"><h1>Registered device status</h1><p>Read-only snapshot from the authorized FieldNode portal, checked '+new Date(now).toISOString()+'. A registered record is not necessarily paired or online. No device or network diagnostic was executed.</p><nav aria-label="Device status options"><a href="/manage/device-status'+views[view][1]+'">Refresh registered status</a><a href="/manage">Open native pairing and management</a><a href="https://app.operatoros.net/">My Apps</a></nav><nav aria-label="Filter visible device status">'+navigation+'</nav><h2>'+views[view][0]+'</h2><p>'+filtered.length+' of '+nodes.length+' currently visible records in this view, grouped by the recorded site label. Totals below describe the full authorized inventory. To print an internal handoff, use your browser print function and protect this private device information. This is an inventory snapshot, not a device assessment.</p><section class="counts" aria-label="Registered status totals"><div><strong>'+nodes.length+'</strong>Visible registered records</div><div><strong>'+nodes.filter(n=>n.paired&&!n.revoked).length+'</strong>Paired, not revoked</div><div><strong>'+nodes.filter(n=>n.online).length+'</strong>Reported connected</div><div><strong>'+nodes.filter(attention).length+'</strong>Needs attention</div></section>'+(cards||(nodes.length?'<p>No registered records match this view. Other views may contain records.</p>':'<p>No device records are visible to your current paired portal account. This does not prove the organization owns no devices.</p>'))+'<p>Only the existing native management portal can establish pairing, change access or open an authorized console. This snapshot grants no device access.</p></main></body></html>';
}
