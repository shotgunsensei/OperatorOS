'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';

type Line={label:string;unit:string;category:string;unitPriceCents:number;quantityMilli:number;extendedCents:number};
type Edition={id:string;version:number;serial:number;relationship:string;title:string;status:string;scope:string;validThrough:string;presentedOn:string;decidedOn:string;decisionBy:string;approvalRef:string;
  totals:{labor:number;material:number;allowance:number};totalCents:number;itemization:{title:string;version:number;lines:Line[]}|null};
type Packet={format:string;projectId:string;projectTitle:string;site:string;primary:Edition;alternates:Edition[];currency:string;statement:string};
type Preview={packet:Packet;sha256:string;options:{id:string;version:number;serial:number;title:string;status:string}[]};
type Document={id:string;requestId:string;sha256:string;recordedAt:string;packet:Packet};
type Command={requestId:string;expectedSha256:string;alternateIds:string[]};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const price=(n:number)=>money.format(n/100);
const escape=(text:unknown)=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const validMoney=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=999_999_999;
function validEdition(e:Edition){
  return e&&['presented','accepted'].includes(e.status)&&Number.isSafeInteger(e.version)&&e.version>0&&Number.isSafeInteger(e.serial)&&e.serial>0&&
    e.totals&&[e.totals.labor,e.totals.material,e.totals.allowance,e.totalCents].every(validMoney)&&e.totalCents>0&&
    e.totalCents===e.totals.labor+e.totals.material+e.totals.allowance&&(!e.itemization||(Array.isArray(e.itemization.lines)&&e.itemization.lines.length>0&&
      e.itemization.lines.length<=18&&e.itemization.lines.every(l=>validMoney(l.unitPriceCents)&&validMoney(l.extendedCents)&&Number.isSafeInteger(l.quantityMilli)&&l.quantityMilli>=0)&&
      e.itemization.lines.reduce((sum,l)=>sum+l.extendedCents,0)===e.totalCents));
}
function validPacket(p:Packet,projectId:string,estimateId:string){return p?.format==='operatoros-permit-proposal-v1'&&p.projectId===projectId&&p.currency==='USD'&&p.primary?.id===estimateId&&validEdition(p.primary)&&
  Array.isArray(p.alternates)&&p.alternates.length<=10&&p.alternates.every(e=>e.relationship==='alternate'&&e.id!==estimateId&&validEdition(e))&&new Set(p.alternates.map(e=>e.id)).size===p.alternates.length;}
const validHash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function permitProposalHtml(packet:Packet,receipt?:Document){
  const edition=(e:Edition,primary:boolean)=>`<section><div class="eyebrow">${primary?'PRIMARY PROPOSAL':'SEPARATE ALTERNATE — NOT ADDED TO PRIMARY TOTAL'} · VERSION ${escape(e.serial)}</div>
    <h2>${escape(e.title)}</h2><div class="status">${e.status==='accepted'?'Recorded customer acceptance':'Presented proposal · no acceptance recorded'}</div>
    <h3>Scope of work</h3><p class="scope">${escape(e.scope)}</p>
    ${e.itemization?`<h3>Itemized pricing</h3><p>Recorded pricing template: ${escape(e.itemization.title)} · Edition ${escape(e.itemization.version)}</p><table><thead><tr><th>Item</th><th>Qty / unit</th><th>Rate</th><th>Amount</th></tr></thead><tbody>${e.itemization.lines.map(l=>`<tr><td>${escape(l.label)}<small>${escape(l.category)}</small></td><td>${escape(l.quantityMilli/1000)} ${escape(l.unit)}</td><td>${price(l.unitPriceCents)}</td><td>${price(l.extendedCents)}</td></tr>`).join('')}</tbody></table>`:'<p>Line-level quantities were not retained for this exact priced version; the recorded category amounts are shown below.</p>'}
    <table class="summary"><tbody>${['labor','material','allowance'].map(k=>`<tr><td>${({labor:'Labor',material:'Materials',allowance:'Allowances'}[k])}</td><td>${price(e.totals[k as keyof Edition['totals']])}</td></tr>`).join('')}<tr class="total"><td>${primary?'Primary total':'Separate alternate total'} (USD)</td><td>${price(e.totalCents)}</td></tr></tbody></table>
    <h3>Recorded terms and dates</h3><dl><dt>Presented</dt><dd>${escape(e.presentedOn)}</dd><dt>Valid through</dt><dd>${escape(e.validThrough)}</dd>${e.status==='accepted'?`<dt>Decision recorded</dt><dd>${escape(e.decidedOn)} · ${escape(e.decisionBy)}</dd><dt>Written decision reference</dt><dd>${escape(e.approvalRef)}</dd>`:'<dt>Acceptance</dt><dd>Not recorded</dd>'}</dl></section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Construction proposal · ${escape(packet.projectTitle)}</title><style>
  *{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#1c2934;background:#fff;margin:0;padding:22px;line-height:1.45;font-size:14px;overflow-wrap:anywhere}header{border-top:8px solid #b46b12;border-bottom:1px solid #b5bec4;padding:16px 0 12px;margin-bottom:26px}.eyebrow{font-size:11px;font-weight:bold;letter-spacing:1px;color:#75500a}h1{font-size:26px;margin:4px 0}h2{font-size:20px;margin:8px 0}h3{font-size:15px;margin:18px 0 6px}.status{font-weight:bold;color:#24543e}.scope{white-space:pre-wrap}section{margin-bottom:30px;break-inside:auto}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:12px}th,td{padding:7px 4px;border-bottom:1px solid #d1d7dc;text-align:left;vertical-align:top}th{background:#eaf0f4}th:first-child{width:40%}td:last-child,th:last-child{text-align:right}small{display:block;color:#53606b}.summary{margin-top:14px;font-size:14px}.summary td:first-child{width:70%}.total{font-weight:bold;background:#e4eced}dl{display:grid;grid-template-columns:1fr 2fr;gap:6px;margin:8px 0}dt{font-weight:bold}dd{margin:0}footer{border-top:1px solid #b5bec4;font-size:12px;padding-top:12px}@media print{@page{size:letter;margin:.55in}body{padding:0}tr{break-inside:avoid}h2,h3{break-after:avoid}thead{display:table-header-group}}@media(max-width:420px){body{padding:10px}h1{font-size:21px}table{font-size:11px}th,td{padding:5px 2px}}</style></head><body><header><div class="eyebrow">CONSTRUCTION · ${receipt?'MANAGER-REVIEWED COPY':'REVIEW PREVIEW — NOT YET SAVED'}</div><h1>${escape(packet.projectTitle)}</h1><p>${escape(packet.site)}</p>${receipt?`<small>Document reference ${escape(receipt.id)} · Reviewed ${escape(receipt.recordedAt.slice(0,10))}</small>`:''}</header>${edition(packet.primary,true)}${packet.alternates.map(e=>edition(e,false)).join('')}<footer>${escape(packet.statement)}<p>Alternate amounts are individually recorded and not included in the primary total. No unrecorded taxes or additional charges have been added.</p></footer></body></html>`;
}
function download(html:string,id:string){const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='construction-proposal-'+id+'.html';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
export function ConstructionEstimateProposal({tenantId,projectId,estimateId,canWrite,canReview=true}:{tenantId:string;projectId:string;estimateId:string;canWrite:boolean;canReview?:boolean}){
  const [opened,setOpened]=useState(false),[preview,setPreview]=useState<Preview>(),[selected,setSelected]=useState<string[]>([]),[options,setOptions]=useState<Preview['options']>([]),[history,setHistory]=useState<Document[]>([]),[saved,setSaved]=useState<Document>();
  const [reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[ready,setReady]=useState(false),[pending,setPending]=useState<Command>();
  const frame=useRef<HTMLIFrameElement>(null),active=useRef<AbortController>(),inFlight=useRef(false);
  const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/proposal-documents';
  const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
  async function api(target=path,init:RequestInit={}){
    if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen proposal.');
    const response=await fetch(target,{...init,cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const data=await response.json();if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen proposal.');
    if(!response.ok)throw Error(typeof data.error==='string'?data.error:'Could not verify proposal document.');return data;
  }
  async function receipts(signal?:AbortSignal){const result=await api(path,{signal});if(!Array.isArray(result.documents)||result.documents.length>30||result.documents.some((d:Document)=>!validPacket(d.packet,projectId,estimateId)||!validHash(d.sha256)||typeof d.id!=='string'||typeof d.requestId!=='string'||typeof d.recordedAt!=='string'))throw Error('Saved proposal history could not be verified.');return result.documents as Document[];}
  async function loadPreview(ids:string[],signal?:AbortSignal){const response=await api(path+'/preview'+(ids.length?'?alternates='+encodeURIComponent(ids.join(',')):''),{signal}) as Preview;
    if(!validPacket(response.packet,projectId,estimateId)||!validHash(response.sha256)||!Array.isArray(response.options)||response.packet.alternates.length!==ids.length||!ids.every(id=>response.packet.alternates.some(e=>e.id===id)))throw Error('The exact proposal could not be verified.');return response;}
  async function work(action:(signal:AbortSignal)=>Promise<void>){if(inFlight.current)return;const c=new AbortController();active.current=c;inFlight.current=true;setBusy(true);setError('');try{await action(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not verify proposal.');}finally{if(active.current===c){active.current=undefined;inFlight.current=false;setBusy(false);}}}
  useEffect(()=>{if(!opened)return;void work(async signal=>{const docs=await receipts(signal);if(signal.aborted)return;setHistory(docs);if(canReview){const current=await loadPreview([],signal);if(!signal.aborted){setPreview(current);setOptions(current.options);}}});return()=>{active.current?.abort();active.current=undefined;inFlight.current=false;};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[opened,path,tenantId,canReview]);
  function close(){setOpened(false);setPreview(undefined);setSaved(undefined);setPending(undefined);setSelected([]);setOptions([]);setHistory([]);setReady(false);setReviewed(false);setBusy(false);setError('');}
  const sameDocument=(d:Document,p:Preview,c:Command)=>d&&typeof d.id==='string'&&typeof d.recordedAt==='string'&&d.requestId===c.requestId&&d.sha256===p.sha256&&JSON.stringify(d.packet)===JSON.stringify(p.packet);
  function save(){if(!canWrite||!preview||!reviewed||busy)return;const basis=preview;const c=pending??{requestId:crypto.randomUUID(),expectedSha256:basis.sha256,alternateIds:selected};setPending(c);
    void work(async signal=>{let confirmed:Document|undefined;try{const result=await api(path,{signal,method:'POST',body:JSON.stringify(c)});if(sameDocument(result.document,basis,c))confirmed=result.document;}catch{/* One authorized receipt read, no automatic write retry. */}
      if(!confirmed){const docs=await receipts(signal);confirmed=docs.find(d=>sameDocument(d,basis,c));}if(signal.aborted)return;if(!confirmed)throw Error('The reviewed document was not confirmed. Retry this same request or close and review the latest source.');
      setSaved(confirmed);setHistory(old=>[confirmed!,...old.filter(d=>d.id!==confirmed!.id)]);setPending(undefined);setReviewed(false);setReady(false);
    });}
  function output(action:'download'|'print',document:Document){void work(async signal=>{const docs=await receipts(signal);if(signal.aborted)return;const exact=docs.find(d=>d.id===document.id&&d.requestId===document.requestId&&d.sha256===document.sha256&&JSON.stringify(d.packet)===JSON.stringify(document.packet));if(!exact)throw Error('The exact saved document is no longer available. Reopen its history.');
    setHistory(docs);const html=permitProposalHtml(exact.packet,exact);if(action==='download')download(html,exact.id);else{if(!ready||saved?.id!==exact.id||!frame.current?.contentWindow)throw Error('Open the exact saved copy before printing.');frame.current.contentWindow.print();}});}
  const html=saved?permitProposalHtml(saved.packet,saved):preview?permitProposalHtml(preview.packet):'';
  return <section aria-label="Customer proposal document" style={{display:'grid',gap:space.sm,minWidth:0,marginBlock:space.md}}>
    <button style={button} type="button" aria-expanded={opened} onClick={()=>opened?close():setOpened(true)}>{opened?'Close proposal documents':'Review customer proposal'}</button>
    {opened&&<><h4>Customer proposal document</h4><p>Review exact locked scope, prices and written decision. No document is sent, signed, invoiced or paid here.</p>
      {error&&<p role="alert">{error}</p>}{busy&&<p role="status">Checking proposal records.</p>}
      {options.length>0&&<fieldset disabled={busy||!!pending} style={{minWidth:0}}><legend>Include separate presented or accepted alternates</legend>{options.map(o=><label key={o.id} style={{display:'block',paddingBlock:4}}><input type="checkbox" checked={selected.includes(o.id)} onChange={e=>{setSelected(previous=>e.target.checked?[...previous,o.id]:previous.filter(v=>v!==o.id));setPreview(undefined);setSaved(undefined);setReviewed(false);setReady(false);}}/> V{o.serial} {o.title} ({o.status})</label>)}</fieldset>}
      {canReview&&<button type="button" style={button} disabled={busy||!!pending||selected.length>10} onClick={()=>{setPreview(undefined);setSaved(undefined);setReviewed(false);setReady(false);void work(async signal=>{const current=await loadPreview(selected,signal);if(!signal.aborted){setPreview(current);setOptions(current.options);}});}}>Refresh exact proposal preview</button>}
      {history.length>0&&<details><summary>Previously reviewed documents ({history.length})</summary><ul>{history.map(d=><li key={d.id}><button type="button" style={button} disabled={busy||!!pending} onClick={()=>{setSaved(d);setReady(false);setReviewed(false);}}>Open saved copy {d.recordedAt.slice(0,10)} · V{d.packet.primary.serial}</button></li>)}</ul></details>}
      {html&&<iframe ref={frame} title="Construction proposal preview" srcDoc={html} sandbox="allow-same-origin allow-modals" onLoad={()=>setReady(true)} style={{display:'block',boxSizing:'border-box',width:'100%',minWidth:0,height:'clamp(420px,65vh,760px)',border:'1px solid #cedbe3',borderRadius:6,background:'#fff'}}/>}
      {!saved&&preview&&canWrite&&<><label><input type="checkbox" checked={reviewed} disabled={busy||!!pending} onChange={e=>setReviewed(e.target.checked)}/> I reviewed this exact scope, pricing, dates and selected separate alternates.</label><button type="button" style={buttonStyles.primary} disabled={!reviewed||busy||!ready} onClick={save}>{pending?'Retry exact document save':'Record manager-reviewed proposal'}</button></>}
      {saved&&<><p role="status">Reviewed document saved. Download or print this exact retained copy.</p><div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}><button type="button" style={button} disabled={busy} onClick={()=>output('download',saved)}>Download proposal HTML</button><button type="button" style={button} disabled={busy||!ready} onClick={()=>output('print',saved)}>Print / Save as PDF</button></div></>}
    </>}
  </section>;
}
