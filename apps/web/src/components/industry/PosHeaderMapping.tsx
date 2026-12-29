'use client';
import {useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {MAX_BYTES} from './pos-reconciliation';
import {applyPosMappingTemplate,createPosMappingTemplate,readPosMappingTemplate,buildMappedPosCommitment,eligiblePosHeader,inspectMappedPos,normalizeMappedPos,suggestPosHeaderMap,type PosHeaderMap} from './pos-header-mapping';
const pane={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0};
export type MappedPosShape=Awaited<ReturnType<typeof buildMappedPosCommitment>>&{profile:PosHeaderMap['profile'];sourceSha256:string};
type Source=ReturnType<typeof inspectMappedPos>;
type Field='transaction'|'line'|'sku'|'date'|'amount'|'tax'|'quantity'|'event';
const fields:ReadonlyArray<[Field,string]>=[['transaction','Opaque transaction reference'],['line','Exact original line reference'],
  ['sku','Exact inventory SKU'],['date','Original sale date or timestamp'],['amount','One-item line amount after discounts'],
  ['tax','Exact line tax'],['quantity','Source quantity'],['event','Exact source event field']];
async function sourceHash(bytes:ArrayBuffer){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
export default function PosHeaderMapping({disabled,onReset,onPreview,initialProfile='item_detail'}:{disabled:boolean;onReset:()=>void;initialProfile?:PosHeaderMap['profile'];
  onPreview:(normalized:Uint8Array,proof:MappedPosShape,rowRefusals:Array<string|null>)=>void}){
  const [profile,setProfile]=useState<PosHeaderMap['profile']>(initialProfile),[source,setSource]=useState<Source|null>(null),
    [mapping,setMapping]=useState<PosHeaderMap|null>(null),[hash,setHash]=useState(''),[verified,setVerified]=useState(false),
    [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const revision=useRef(0);
  function change(patch:Partial<PosHeaderMap>){
    setMapping(m=>m?{...m,...patch}:m);setVerified(false);setError('');setNotice('');onReset();
  }
  async function open(file?:File){
    const active=++revision.current;setSource(null);setMapping(null);setHash('');setVerified(false);setError('');setNotice('');onReset();
    if(!file){setBusy(false);return;}
    setBusy(true);
    try{
      if(file.size<1||file.size>MAX_BYTES)throw Error('Choose a nonempty UTF-8 register export no larger than 1 MB.');
      const bytes=await file.arrayBuffer(),parsed=inspectMappedPos(new Uint8Array(bytes)),proof=await sourceHash(bytes);
      if(active===revision.current){setSource(parsed);setHash(proof);setMapping(suggestPosHeaderMap(parsed,profile));}
    }catch(err){if(active===revision.current)setError(err instanceof Error?err.message:'This source file could not be read.');}
    finally{if(active===revision.current)setBusy(false);}
  }
  function exportMapping(){
    if(disabled||busy||!source||!mapping||!verified)return;
    setError('');setNotice('');
    try{
      const template=createPosMappingTemplate(source,mapping),blob=new Blob([JSON.stringify(template,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download='consignment-register-mapping.json';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
      setNotice('Reusable selected-column mapping downloaded. No register rows or source IDs were included.');
    }catch(err){setError(err instanceof Error?err.message:'Could not prepare mapping template.');}
  }
  async function importMapping(file?:File){
    if(!file||disabled||busy||!source)return;
    const active=++revision.current;setVerified(false);setError('');setNotice('');onReset();setBusy(true);
    try{
      if(file.size<1||file.size>16384)throw Error('Choose a mapping JSON up to 16 KB.');
      const template=readPosMappingTemplate(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())),next=applyPosMappingTemplate(source,template);
      if(revision.current!==active)return;
      setProfile(next.profile);setMapping(next);setNotice('Exact selected headers matched this register export. Confirm the new export’s actual units, event values, dates and amounts before preview.');
    }catch(err){if(revision.current===active)setError(err instanceof Error?err.message:'Mapping template does not match this export.');}
    finally{if(revision.current===active)setBusy(false);}
  }
  async function preview(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!source||!mapping||!hash||!verified||busy||disabled)return;
    const confirmed=revision.current;setBusy(true);setError('');onReset();
    try{
      const normalized=normalizeMappedPos(source,mapping);
      const commitment=await buildMappedPosCommitment(source,mapping,normalized);
      if(confirmed===revision.current)onPreview(normalized.bytes,{...commitment,profile:mapping.profile,sourceSha256:hash},normalized.rowRefusals);
    }catch(err){if(confirmed===revision.current)setError(err instanceof Error?err.message:'Review the exact source columns and format.');}
    finally{if(confirmed===revision.current)setBusy(false);}
  }
  return <details style={{...pane,overflowWrap:'anywhere'}}>
    <summary>Map headers from another register</summary>
    <p>Read a comma, tab or semicolon separated UTF-8 one-item-per-row register export on this device. Nothing posts. Multi-unit rows, signed amounts, unsupported time zones and conflicting source lines stay out of review totals. Refunds require a distinct event and exact original transaction and line references.</p>
    <label>Sales export profile <select disabled={busy||disabled} value={profile} onChange={e=>{
      const next=e.target.value as PosHeaderMap['profile'];setProfile(next);setNotice('');setError('');if(source){setMapping(suggestPosHeaderMap(source,next));setVerified(false);onReset();}
    }}>
      <option value="item_detail">Item detail, transaction + SKU only (Square-style)</option>
      <option value="item_lines">Item detail with a unique source line reference</option>
    </select></label>
    <label>Mapped register CSV <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" disabled={busy||disabled} onChange={e=>void open(e.target.files?.[0])}/></label>
    {source&&mapping&&<div style={pane}><span role="status">Detected original separator: {source.delimiter===','?'Comma (CSV)':source.delimiter==='\t'?'Tab (TSV)':'Semicolon (CSV)'}. Review the exact selected columns below.</span><strong>Repeat register exports</strong><small>Reuse a selected-column mapping from a prior export, including reordered columns. This does not trust the new file or copy any previous rows. A missing or renamed selected column requires manual review.</small><label>Apply saved mapping JSON<input type="file" accept="application/json,.json" disabled={busy||disabled} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void importMapping(file);}}/></label><button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!verified} onClick={exportMapping}>Download reviewed column mapping</button></div>}
    {source&&mapping&&<form style={pane} aria-label="Confirm register column mapping" onSubmit={preview}>
      {fields.filter(([field])=>field!=='line'||profile==='item_lines').map(([field,label])=><label key={field}>{label}
        <select style={{maxWidth:'100%'}} value={mapping[field]??''} disabled={busy||disabled} required
          onChange={e=>change({[field]:e.target.value===''?null:Number(e.target.value)})}>
          <option value="">Choose a column</option>
          {source.headers.map((header,index)=>eligiblePosHeader(header)?<option key={index} value={index}>{header}</option>:null)}
        </select>
      </label>)}
      <label>Exact value for a sale <input value={mapping.saleEvent} maxLength={32} disabled={busy||disabled} required
        onChange={e=>change({saleEvent:e.target.value})}/></label>
      {profile==='item_lines'&&<details style={pane}><summary>Optional explicit refund mapping</summary><label>Exact refund event value<input value={mapping.refundEvent??''} maxLength={32} disabled={busy||disabled} onChange={e=>change({refundEvent:e.target.value,originalTransaction:null,originalLine:null})}/></label>{mapping.refundEvent&&<>{(['originalTransaction','originalLine'] as const).map(field=><label key={field}>{field==='originalTransaction'?'Original sale transaction reference':'Original sale line reference'}<select required disabled={busy||disabled} value={mapping[field]??''} onChange={e=>change({[field]:e.target.value===''?null:Number(e.target.value)})}><option value="">Choose exact original reference column</option>{source.headers.map((header,index)=>eligiblePosHeader(header)?<option key={index} value={index}>{header}</option>:null)}</select></label>)}<small>Use unsigned one-item amounts only. The original sale must appear in the same reviewed export. No refund is posted.</small></>}</details>}
      <label>Source date format <select value={mapping.dateFormat} disabled={busy||disabled}
        onChange={e=>change({dateFormat:e.target.value as PosHeaderMap['dateFormat']})}>
        <option value="utc_date">UTC calendar date: YYYY-MM-DD</option><option value="offset">Timestamp with explicit UTC offset</option>
      </select></label>
      <label>Source amount format <select value={mapping.moneyFormat} disabled={busy||disabled}
        onChange={e=>change({moneyFormat:e.target.value as PosHeaderMap['moneyFormat']})}>
        <option value="decimal">Unsigned decimal USD (20.01)</option><option value="usd_symbol">Dollar-prefixed USD ($20.01)</option><option value="integer_cents">Explicit unsigned integer cents (2001 = $20.01)</option><option value="usd_grouped">USD with thousands separators ($1,234.56)</option><option value="signed_refund_decimal">Signed refund decimal (sales positive, refunds negative)</option>
      </select></label>
      <label>Selected line amount includes tax? <select value={mapping.amountBasis} disabled={busy||disabled}
        onChange={e=>change({amountBasis:e.target.value as PosHeaderMap['amountBasis']})}>
        <option value="gross">Tax already included</option><option value="net">Net after discounts, plus separate tax</option>
      </select></label>
      <small>Use exact USD item totals after discounts, not unit prices or order totals. Calendar-date files must already use UTC. No grouping, locale parsing or tax inference.</small>
      <label><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)} disabled={busy||disabled}/>
        I checked the actual source columns, USD basis, one-piece quantity and UTC date convention.</label>
      <button type="submit" disabled={busy||disabled||!verified} style={buttonStyles.primary}>Preview mapped register rows</button>
    </form>}
    {busy&&<p role="status">Reading source evidence locally.</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  </details>;
}
