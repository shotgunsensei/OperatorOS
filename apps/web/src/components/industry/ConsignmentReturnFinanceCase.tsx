'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const path='/api/modules/consignment/industry-operations/return-finance-cases',panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,sha=/^[a-f0-9]{64}$/;
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const int=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
type Pin={stockId:string;stockVersion:number;receiptId:string;receiptVersion:number};
type Source=Pin&{sku:string;consignorId:string;saleOn:string;proceedsCents:number;reasons:string[];statementId:string|null;statementVersion:number|null;digest:string};
type Open={commandId:string;source:Source;finding:string;observedOn:string;reference:string;reviewed:true};
type View={id:string;version:number;state:'open'|'reviewed';createdBy:string;command:Open;decision:null|{outcome:string;reference:string;reviewerId:string};sourceCurrent:boolean};
function validSource(v:Source,p?:Pin){
 return !!v&&uuid.test(v.stockId)&&uuid.test(v.receiptId)&&int(v.stockVersion,1,2147483646)&&int(v.receiptVersion,1,2147483646)&&typeof v.sku==='string'&&v.sku.length>0&&v.sku.length<=48&&uuid.test(v.consignorId)&&day(v.saleOn)&&int(v.proceedsCents,1,99999999)&&sha.test(v.digest)&&Array.isArray(v.reasons)&&v.reasons.length>0&&v.reasons.length<=4&&v.reasons.every(r=>['taxed_checkout','drawer_linked','settled_stock','closed_sale_period'].includes(r))&&(v.statementId===null&&v.statementVersion===null||typeof v.statementId==='string'&&uuid.test(v.statementId)&&v.statementVersion===1)&&(!p||Object.entries(p).every(([k,value])=>v[k as keyof Source]===value));
}
const findings=['customer_requested_review','physical_tag_presented','external_refund_evidence_reported'];
function valid(v:View){
 return !!v&&uuid.test(v.id)&&uuid.test(v.createdBy)&&typeof v.sourceCurrent==='boolean'&&!!v.command&&uuid.test(v.command.commandId)&&uuid.test(v.command.reference)&&v.command.reviewed===true&&validSource(v.command.source)&&day(v.command.observedOn)&&findings.includes(v.command.finding)&&(v.state==='open'&&v.version===1&&v.decision===null||v.state==='reviewed'&&v.version===2&&!!v.decision&&uuid.test(v.decision.reference)&&uuid.test(v.decision.reviewerId)&&v.decision.reviewerId!==v.createdBy&&['finance_followup_required','not_a_return_request'].includes(v.decision.outcome));
}
const dollars=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const label=(s:string)=>s.replaceAll('_',' ');
async function request(tenant:string,route:string,signal:AbortSignal,body?:object){
 const r=await fetch(path+route,{credentials:'same-origin',cache:'no-store',signal,headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
 const v=await r.json();if(!r.ok)throw Object.assign(Error(typeof v.error==='string'?v.error:'Exact return case unavailable.'),{status:r.status});return v;
}
export function ConsignmentReturnFinanceIntake({tenantId,pin,canEdit}:{tenantId:string;pin:Pin;canEdit:boolean}){
 const [source,setSource]=useState<Source|null>(null),[enabled,setEnabled]=useState(false),[finding,setFinding]=useState(''),[date,setDate]=useState(new Date().toISOString().slice(0,10)),[reference,setReference]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState<Open|null>(null),[saved,setSaved]=useState<View|null>(null),[error,setError]=useState('');
 const ctl=useRef<AbortController|null>(null),scope=JSON.stringify(pin),latest=useRef(scope);latest.current=scope;const active=()=>getActiveTenantId()===tenantId;
 useEffect(()=>()=>ctl.current?.abort(),[]);
 const verified=source&&validSource(source,pin)?source:null,today=new Date().toISOString().slice(0,10),editable=canEdit&&active()&&!busy&&!attempt&&!saved;
 async function run(mode:'prepare'|'write'|'recover'){
  if(ctl.current||!active()||!canEdit)return;
  const c=new AbortController(),original=scope;ctl.current=c;setBusy(true);setError('');
  const live=()=>!c.signal.aborted&&active()&&latest.current===original;
  try{
   if(mode==='prepare'){setSource(null);setConfirmed(false);const v=await request(tenantId,'/prepare',c.signal,pin);if(!live())return;if(!validSource(v.source,pin)||typeof v.writeEnabled!=='boolean')throw Error('Exact original return source unavailable.');setSource(v.source);setEnabled(v.writeEnabled);return;}
   let command=attempt;if(mode==='write'){if(!editable||!verified||!enabled||!confirmed||!findings.includes(finding)||!uuid.test(reference)||!day(date)||date<verified.saleOn||date>today)return;command={commandId:crypto.randomUUID(),source:verified,finding,reference,observedOn:date,reviewed:true};setAttempt(command);}
   if(!command)return;
   const v=await request(tenantId,mode==='recover'?'/own-receipt?commandId='+encodeURIComponent(command.commandId):'',c.signal,mode==='write'?command:undefined);
   if(!live())return;if(!valid(v)||JSON.stringify(v.command)!==JSON.stringify(command))throw Error('Original case not confirmed. Check its exact reference.');setSaved(v);setAttempt(null);setConfirmed(false);
  }catch(e){if(live()){setError(e instanceof Error?e.message:'Could not verify the exact case.');if(mode==='write'&&(e as {status?:number}).status===409){setAttempt(null);setSource(null);}}}
  finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 return <details style={panel}><summary>Finance-only return request · no refund or stock change</summary><p>For a taxed, drawer-linked, settled or closed-sale-period original receipt, log an exact observed return request for an independent manager instead of forcing it through the normal untaxed return.</p><button type="button" style={buttonStyles.secondary} disabled={!editable} onClick={()=>void run('prepare')}>Review exact original finance-only return source</button>
 {verified&&<section style={panel}><strong>{verified.sku} · {dollars(verified.proceedsCents)} original line</strong><small>{verified.saleOn} UTC · {verified.reasons.map(label).join(' · ')}</small><label>Actual observation<select value={finding} disabled={!editable} onChange={e=>{setFinding(e.target.value);setConfirmed(false);}}><option value="">Choose observation</option>{findings.map(v=><option key={v} value={v}>{label(v)}</option>)}</select></label><label>Observation UTC date<input type="date" min={verified.saleOn} max={today} value={date} disabled={!editable} onChange={e=>{setDate(e.target.value);setConfirmed(false);}}/></label><label>Opaque evidence reference UUID<input value={reference} disabled={!editable} maxLength={36} onChange={e=>{setReference(e.target.value);setConfirmed(false);}}/></label><button type="button" disabled={!editable} style={buttonStyles.secondary} onClick={()=>{setReference(crypto.randomUUID());setConfirmed(false);}}>Generate private case reference</button><label><input type="checkbox" checked={confirmed} disabled={!editable} onChange={e=>setConfirmed(e.target.checked)}/> I verified the exact tag, original receipt and observed request. I did not accept custody, verify an external refund or post an adjustment.</label><button type="button" style={buttonStyles.primary} disabled={!editable||!enabled||!confirmed||!findings.includes(finding)||!uuid.test(reference)} onClick={()=>void run('write')}>Send exact request to internal finance review queue</button>{!enabled&&<small>Case intake is disabled until compatible readers are rolled out.</small>}</section>}
 {attempt&&<><small>Original case command {attempt.commandId}</small><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run('recover')}>Check original case receipt</button></>}
 {saved&&<p role="status">Exact case {saved.id} · {saved.state}. No refund, payment, payable, stock or tax change was made.</p>}{error&&<p role="alert">{error}</p>}</details>;
}
type Queue={cases:View[];writeEnabled:boolean;state:'open'|'reviewed';offset:number;nextOffset:number|null};
export function ConsignmentReturnFinanceQueue({tenantId,canEdit,onCorrection}:{tenantId:string;canEdit:boolean;onCorrection:(source:Source)=>void}){
 const {user,captureIdentity}=useAuth(),[state,setState]=useState<'open'|'reviewed'>('open'),[offset,setOffset]=useState(0),[queue,setQueue]=useState<Queue|null>(null),[selected,setSelected]=useState(''),[reference,setReference]=useState(''),[decision,setDecision]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');const ctl=useRef<AbortController|null>(null),scope=JSON.stringify([tenantId,user?.id,state,offset]),latest=useRef(scope);latest.current=scope;
 useEffect(()=>{ctl.current?.abort();ctl.current=null;setBusy(false);setQueue(null);setSelected('');setReference('');setDecision('');setChecked(false);setError('');setMessage('');return()=>ctl.current?.abort();},[scope]);
 const active=()=>getActiveTenantId()===tenantId,current=queue?.cases.find(v=>v.id===selected),editable=canEdit&&!!user&&active()&&!busy;
 async function run(review=false){
  if(!user||!active()||ctl.current)return;const c=new AbortController(),identity=captureIdentity(user),original=scope;ctl.current=c;setBusy(true);setError('');setMessage('');
  const live=()=>!c.signal.aborted&&identity()&&active()&&latest.current===original;const prior=current;
  try{
   if(review){if(!editable||!prior||prior.state!=='open'||!prior.sourceCurrent||prior.createdBy===user.id||!queue?.writeEnabled||!checked||!uuid.test(reference)||!['finance_followup_required','not_a_return_request'].includes(decision))return;
    try{await request(tenantId,'/review',c.signal,{caseId:prior.id,version:prior.version,sourceDigest:prior.command.source.digest,reference,outcome:decision,reviewed:true});}catch{/* Reopen from exact manager queue; never automatically retry a decision. */}
    if(!live())return;setQueue(null);setSelected('');setChecked(false);setMessage('Decision submitted for exact original case; open the Reviewed queue to confirm its retained result. No money or stock changed.');return;
   }
   setQueue(null);setSelected('');setChecked(false);const v=await request(tenantId,'?'+new URLSearchParams({state,offset:String(offset)}),c.signal);
   if(!live())return;if(!v||v.state!==state||v.offset!==offset||typeof v.writeEnabled!=='boolean'||!Array.isArray(v.cases)||v.cases.length>25||!v.cases.every(valid)||(v.nextOffset!==null&&v.nextOffset!==offset+25))throw Error('Exact manager case queue unavailable.');setQueue(v);
  }catch(e){if(live())setError(e instanceof Error?e.message:'Original manager queue unavailable.');}
  finally{if(ctl.current===c){ctl.current=null;setBusy(false);}}
 }
 return <section style={panel} aria-label="Finance-only return requests"><h3>Finance-only return requests</h3><p>Open actual counter requests and independently review the exact original sale. This queue never records a refund, changes drawer cash, accepts custody or alters a period.</p>
 <label>Case state<select value={state} disabled={busy} onChange={e=>{setState(e.target.value as 'open'|'reviewed');setOffset(0);}}><option value="open">Awaiting independent review</option><option value="reviewed">Reviewed (historical evidence)</option></select></label><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run()}>Open exact case queue page</button>
 {queue&&<><label>Original case<select value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setChecked(false);setDecision('');setReference('');}}><option value="">Choose case</option>{queue.cases.map(v=><option key={v.id} value={v.id}>{v.command.source.sku} · {v.command.observedOn} · {v.state}</option>)}</select></label>{!queue.cases.length&&<p>No exact cases on this page.</p>}{offset>0&&<button type="button" disabled={busy} onClick={()=>setOffset(offset-25)}>Previous case page</button>}{queue.nextOffset!==null&&<button type="button" disabled={busy} onClick={()=>setOffset(queue.nextOffset!)}>Next case page</button>}</>}
 {current&&<article style={panel}><strong>{current.command.source.sku} · {dollars(current.command.source.proceedsCents)} original line</strong><p>{label(current.command.finding)} · {current.command.observedOn} UTC · {current.command.source.reasons.map(label).join(' · ')}</p><small>Original case {current.id} · {current.sourceCurrent?'Current original source unchanged':'Original source changed; do not review or post from this case.'}</small>
 {current.state==='open'&&<><label>Independent decision<select disabled={!editable||!current.sourceCurrent||current.createdBy===user?.id} value={decision} onChange={e=>{setDecision(e.target.value);setChecked(false);}}><option value="">Choose</option><option value="finance_followup_required">Finance follow-up required</option><option value="not_a_return_request">Not a return request</option></select></label><label>Private review reference UUID<input value={reference} maxLength={36} disabled={!editable} onChange={e=>{setReference(e.target.value);setChecked(false);}}/></label><button type="button" style={buttonStyles.secondary} disabled={!editable} onClick={()=>{setReference(crypto.randomUUID());setChecked(false);}}>Generate review reference</button><label><input type="checkbox" checked={checked} disabled={!editable} onChange={e=>setChecked(e.target.checked)}/> I independently reviewed the exact original request; no refund or accounting correction was approved or posted.</label><button type="button" style={buttonStyles.primary} disabled={!editable||!queue?.writeEnabled||!current.sourceCurrent||current.createdBy===user?.id||!checked||!uuid.test(reference)||!decision} onClick={()=>void run(true)}>Record independent case decision</button></>}
 {current.decision&&<><p>Retained decision: {label(current.decision.outcome)} · {current.decision.reference}</p>{current.decision.outcome==='finance_followup_required'&&current.sourceCurrent&&current.command.source.statementId&&<button type="button" style={buttonStyles.secondary} disabled={!editable} onClick={()=>{if(active())onCorrection(current.command.source);}}>Open original closed-sale correction workspace</button>}</>}</article>}
 {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}</section>;
}
