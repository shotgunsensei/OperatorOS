'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {intakeCsvHeader,parseIntakeCsv,type ConsignedDraft,type OwnedDraft} from './consignment-intake-csv';
type Props={tenantId:string;enabled:boolean;existingTags:string[];hasDraft:boolean}&({mode:'consigned';onStage:(rows:ConsignedDraft[])=>void}|{mode:'owned';onStage:(rows:OwnedDraft[])=>void});
export default function ConsignmentIntakeCsv(props:Props){
 const [raw,setRaw]=useState(''),[error,setError]=useState(''),[replace,setReplace]=useState(false),[notice,setNotice]=useState(''),[reading,setReading]=useState(false);
 const sequence=useRef(0);
 const enabled=props.enabled&&!reading&&getActiveTenantId()===props.tenantId;
 let preview:(ConsignedDraft|OwnedDraft)[]|null=null;try{if(raw)preview=parseIntakeCsv(raw,props.mode,props.existingTags);}catch{/* show exact parser error on explicit preview */}
 function change(v:string){sequence.current++;setRaw(v);setReplace(false);setError('');setNotice('');}
 async function load(file:File|undefined){if(!file||!enabled)return;const id=++sequence.current;setReading(true);setError('');
  try{if(file.size>32768)throw Error('Use a CSV file no larger than 32 KB.');const value=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());if(sequence.current===id&&getActiveTenantId()===props.tenantId)change(value);}
  catch(e){if(sequence.current===id){setRaw('');setReplace(false);setNotice('');setError(e instanceof Error?e.message:'Could not read UTF-8 CSV.');}}finally{setReading(false);}}
 function stage(){if(!enabled||(props.hasDraft&&!replace))return;
  try{if(props.mode==='consigned')props.onStage(parseIntakeCsv(raw,'consigned',props.existingTags));else props.onStage(parseIntakeCsv(raw,'owned',props.existingTags));setNotice('CSV item rows staged locally. Review physical items and complete the original intake form before recording.');setRaw('');setReplace(false);setError('');}
  catch(e){setError(e instanceof Error?e.message:'CSV could not be staged.');}}
 return <details style={{...cardStyle,padding:space.sm,minWidth:0,overflowWrap:'anywhere'}}><summary>Load {props.mode==='owned'?'shop-owned':'consigned'} item rows from CSV</summary><div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:space.sm,minWidth:0}}>
  <p>Paste or choose a UTF-8 CSV with one to eight already-tagged physical items. This only fills the existing reviewed intake; it does not record sales, acquisitions or payment.</p><code style={{overflowWrap:'anywhere'}}>{intakeCsvHeader(props.mode)}</code><label>Choose intake CSV<input type="file" accept=".csv,text/csv" disabled={!enabled} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void load(file);}} style={{display:'block',width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box'}}/></label>
  <label>Paste intake CSV<textarea rows={5} maxLength={32768} value={raw} disabled={!enabled} onChange={e=>change(e.target.value)} style={{display:'block',width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box'}}/></label>
  {preview&&<section aria-label="CSV item preview"><strong>{preview.length} item rows ready for staging</strong><ul>{preview.map(r=><li key={r.sku}>{r.sku} · {r.title} · {r.condition} · {'price'in r?r.price:r.asking}</li>)}</ul></section>}
  {raw&&!preview&&<button type="button" style={buttonStyles.secondary} disabled={!enabled} onClick={()=>{try{parseIntakeCsv(raw,props.mode,props.existingTags);setError('');}catch(e){setError(e instanceof Error?e.message:'CSV is invalid.');}}}>Check CSV errors</button>}
  {props.hasDraft&&<label><input type="checkbox" checked={replace} onChange={e=>setReplace(e.target.checked)} disabled={!enabled}/> Replace the current unsaved item rows with these staged rows.</label>}
  <button type="button" style={buttonStyles.primary} disabled={!enabled||!preview||(props.hasDraft&&!replace)} onClick={stage}>Stage CSV into intake form</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div></details>;
}
