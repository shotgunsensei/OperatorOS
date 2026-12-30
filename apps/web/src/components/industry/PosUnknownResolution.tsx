'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {matchConsignmentTag} from './consignment-label';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function PosUnknownResolution({ops,source,row,canEdit}:{
  ops:ReturnType<typeof useIndustryRecords>;source:IndustryRecord;row:number;canEdit:boolean;
}){
  const [barcode,setBarcode]=useState('');
  const [selected,setSelected]=useState<IndustryRecord>();
  const [error,setError]=useState('');
  const resolved=ops.records.find(record=>record.kind==='pos_unknown_resolution'&&record.data.sourceId===source.id&&record.data.rowNumber===row);
  if(resolved)return <details style={panel}>
    <summary>Follow-up: exact active barcode reviewed</summary>
    <p>{String(resolved.data.observedSku)} · {String(resolved.data.stockTitle)} · Stock version {String(resolved.data.expectedVersion)}</p>
    <p>Evidence {String(resolved.data.reference)} · {String(resolved.data.reason)}</p>
    <p>Resolution {resolved.id} · Manager {String(resolved.data.reviewerId)}</p>
    <p>The original row remains unknown as originally reviewed. No stock, sale or balance changed.</p>
  </details>;
  function scan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setSelected(undefined);
    const matches=matchConsignmentTag(ops.records.filter(item=>item.kind==='stock_item'||item.kind==='owned_stock_item'),barcode);
    if(!matches.length){setError('No inventory item matches that exact barcode.');return;}
    if(matches.length!==1){setError('That barcode is ambiguous. The original row remains unresolved.');return;}
    if(matches[0].kind!=='stock_item'||!['received','on_floor'].includes(matches[0].status)){
      setError('Only received or on-floor items qualify. No resolution was recorded.');return;
    }
    setSelected(matches[0]);
  }
  async function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!selected)return;
    const form=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'pos_unknown_resolution',title:'Reviewed originally unknown POS SKU',data:{
        sourceId:source.id,sourceSha256:String(source.data.sourceSha256),rowNumber:row,stockId:selected.id,expectedVersion:selected.version,
        observedSku:String(selected.data.sku),reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),
        reviewed:form.get('reviewed')==='on',
      }});
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm this evidence. Refresh and scan again.');}
  }
  return <details style={panel}>
    <summary>Resolve originally unknown SKU</summary>
    <p>Match the original file fingerprint, find this original row, and scan its exact current stock barcode. An alias or ambiguous tag cannot be resolved here.</p>
    <form aria-label={'Scan original POS barcode for row '+row} style={panel} onSubmit={scan}>
      <label>Exact barcode from original row <input value={barcode} required maxLength={48} onChange={event=>{setBarcode(event.target.value);setSelected(undefined);setError('');}}/></label>
      <button type="submit" disabled={!canEdit} style={buttonStyles.secondary}>Find exact active item</button>
    </form>
    {selected&&<form aria-label={'Review unknown SKU row '+row} style={panel} onSubmit={confirm}>
      <p>{String(selected.data.sku)} · {selected.title} · Stock version {selected.version}</p>
      <label>Resolution evidence reference <input name="reference" required minLength={3} maxLength={80}/></label>
      <label>What establishes the match? <textarea name="reason" required minLength={8} maxLength={240}/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified the original file fingerprint, row barcode, and active stock item. This updates evidence only.</label>
      <button type="submit" disabled={!canEdit} style={buttonStyles.primary}>Record reviewed SKU resolution</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}

type UnknownLine={rowNumber:number;stockId:string;expectedVersion:number;observedSku:string;reference:string;reason:string};
type UnknownBatch={requestId:string;sourceId:string;sourceVersion:number;sourceSha256:string;selection:UnknownLine[];reviewed:true};
const batchPath='/api/modules/consignment/industry-operations/pos-unknown-batch';
export function PosUnknownResolutionBatch({ops,source,rows,canEdit}:{ops:ReturnType<typeof useIndustryRecords>;source:IndustryRecord;rows:number[];canEdit:boolean}){
 const [enabled,setEnabled]=useState(false),[row,setRow]=useState(''),[scan,setScan]=useState(''),[reference,setReference]=useState(''),[reason,setReason]=useState(''),[lines,setLines]=useState<UnknownLine[]>([]),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<UnknownBatch|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef(false),input=useRef<HTMLInputElement>(null),active=()=>getActiveTenantId()===source.tenantId;
 useEffect(()=>{const ctl=new AbortController();fetch(batchPath,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':source.tenantId},signal:ctl.signal}).then(async r=>{if(r.ok&&!ctl.signal.aborted&&getActiveTenantId()===source.tenantId)setEnabled((await r.json()).writeEnabled===true);}).catch(()=>{});return()=>ctl.abort();},[source.tenantId]);
 const eligible=canEdit&&enabled&&active()&&!busy&&!pending&&source.version===1;
 const matches=(tag:string)=>matchConsignmentTag(ops.records.filter(r=>r.tenantId===source.tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),tag);
 const unresolved=(n:number)=>rows.includes(n)&&!ops.records.some(r=>r.kind==='pos_unknown_resolution'&&r.data.sourceId===source.id&&r.data.rowNumber===n);
 const current=(l:UnknownLine)=>{const hits=matches(l.observedSku),s=hits[0];return unresolved(l.rowNumber)&&hits.length===1&&s.kind==='stock_item'&&s.id===l.stockId&&s.version===l.expectedVersion&&['received','on_floor'].includes(s.status)&&s.data.sku===l.observedSku;};
 const validRef=(r:string)=>/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(r.trim().toUpperCase());
 function stage(){if(!eligible||lines.length>=8)return;const rowNumber=Number(row),hit=matches(scan),s=hit[0],ref=reference.trim().toUpperCase();if(!unresolved(rowNumber)||hit.length!==1||!s||s.kind!=='stock_item'||!['received','on_floor'].includes(s.status)||!validRef(ref)||reason.trim().length<8||reason.trim().length>240||lines.some(l=>l.rowNumber===rowNumber||l.stockId===s.id||l.reference===ref)){setError('Choose a still-unknown original row, one distinct active consigned tag, unique evidence reference and actual match reason.');return;}setLines(v=>[...v,{rowNumber,stockId:s.id,expectedVersion:s.version,observedSku:String(s.data.sku),reference:ref,reason:reason.trim()}]);setRow('');setScan('');setReference('');setReason('');setChecked(false);setError('');setNotice('');input.current?.focus();}
 const ready=eligible&&checked&&lines.length>=2&&lines.every(current);
 async function save(recover=false){if(running.current||!active()||!canEdit||(recover?!pending:!ready))return;const command:UnknownBatch=pending??{requestId:crypto.randomUUID(),sourceId:source.id,sourceVersion:source.version,sourceSha256:String(source.data.sourceSha256),selection:lines,reviewed:true};
 running.current=true;setBusy(true);setError('');if(!recover)setPending(command);
 try{const res=await fetch(batchPath+(recover?'?requestId='+encodeURIComponent(command.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':source.tenantId,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(command)}:{})}),data=await res.json();if(!active())return;
 if(!res.ok||!data.receiptId||data.requestId!==command.requestId||data.sourceId!==command.sourceId||data.sourceVersion!==command.sourceVersion||data.sourceSha256!==command.sourceSha256||!Array.isArray(data.lines)||data.lines.length!==command.selection.length||new Set(data.lines.map((r:{id:string})=>r.id)).size!==command.selection.length||!command.selection.every((l,i)=>{const r=data.lines[i];return r?.id&&r.rowNumber===l.rowNumber&&r.stockId===l.stockId&&r.expectedVersion===l.expectedVersion&&r.observedSku===l.observedSku&&r.reference===l.reference&&r.reason===l.reason;}))throw Error('Original identity review batch not confirmed. Recover the same original request; do not resubmit.');
 setPending(null);setLines([]);setChecked(false);setNotice('Recorded '+data.lines.length+' original row identity follow-ups. Original unknown classifications, transaction totals, stock and balances remain unchanged.');ops.reload();
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original batch not confirmed.');}finally{running.current=false;setBusy(false);}}
 if(rows.length<2&&!pending&&!notice)return null;
 return <details style={panel}><summary>Review multiple unknown POS barcode rows</summary><p>Match the saved original export fingerprint, select each row and scan the actual active consigned tag. Record each distinct match and evidence as one atomic group. No import posting or reclassification.</p><code style={{overflowWrap:'anywhere'}}>Source SHA-256: {String(source.data.sourceSha256)}</code>{!enabled&&<small>New identity review batches are disabled.</small>}
 <label>Original unknown row<select value={row} disabled={!eligible||lines.length>=8} onChange={e=>setRow(e.target.value)}><option value="">Choose original row number</option>{rows.filter(n=>unresolved(n)&&!lines.some(l=>l.rowNumber===n)).map(n=><option key={n} value={n}>Row {n}</option>)}</select></label><label>Actual stock barcode<input ref={input} value={scan} maxLength={48} autoComplete="off" disabled={!eligible||lines.length>=8} onChange={e=>setScan(e.target.value)}/></label><label>Original match evidence reference<input value={reference} maxLength={80} disabled={!eligible} onChange={e=>setReference(e.target.value)}/></label><label>Why this original row matches that physical tag<textarea value={reason} maxLength={240} disabled={!eligible} onChange={e=>setReason(e.target.value)}/></label><button type="button" style={buttonStyles.secondary} disabled={!eligible||!row||!scan.trim()||!reference.trim()||reason.trim().length<8||lines.length>=8} onClick={stage}>Stage exact row and tag</button>
 {lines.map(l=><article key={l.rowNumber} style={panel}><strong>Original row {l.rowNumber} · {l.observedSku} · revision {l.expectedVersion}</strong><span>{l.reference} · {l.reason}</span>{!current(l)&&<p role="alert">Original row or active stock changed. Remove and review again.</p>}<button type="button" style={buttonStyles.secondary} disabled={!eligible} onClick={()=>{setLines(v=>v.filter(x=>x.rowNumber!==l.rowNumber));setChecked(false);}}>Remove row {l.rowNumber}</button></article>)}{lines.length>0&&<><label><input type="checkbox" checked={checked} disabled={!eligible} onChange={e=>setChecked(e.target.checked)}/> I matched every original export row, fingerprint and distinct physical stock tag.</label><button type="button" style={buttonStyles.primary} disabled={!ready} onClick={()=>void save()}>Record reviewed original row identities together</button></>}{pending&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void save(true)}>Recover original identity review batch</button><small>Original request: {pending.requestId}</small></>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
