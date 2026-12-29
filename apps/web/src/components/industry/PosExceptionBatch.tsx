'use client';

import {useEffect,useRef,useState} from 'react';
import {decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';

const labels={confirmed_duplicate:'Confirmed duplicate; remain excluded',confirmed_nonposting:'Confirmed invalid or conflicting; remain excluded',source_reexport_required:'Corrected source required internally'} as const;
type Disposition=keyof typeof labels;
type Choice={disposition:Disposition|'';reference:string};
type Receipt={id:string;reference:string;disposition:Disposition};
type Entry={row:number;sourceReason:string;options:Disposition[];receipt:Receipt|null};
type View={sourceId:string;sourceVersion:number;sourceSha256:string;writeEnabled:boolean;rows:Entry[]};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,sha=/^[a-f0-9]{64}$/;
const panel={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const control={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box' as const};
const expectedOptions=(flag:string,basis:number):Disposition[]=>basis!==0?[]:flag==='duplicate'?['confirmed_duplicate','source_reexport_required']:['invalid','conflict'].includes(flag)?['confirmed_nonposting','source_reexport_required']:[];
function verifyView(source:IndustryRecord,v:View){
 if(!v||v.sourceId!==source.id||v.sourceVersion!==source.version||v.sourceSha256!==source.data.sourceSha256||!sha.test(v.sourceSha256)||typeof v.writeEnabled!=='boolean'||!Array.isArray(v.rows))return false;
 const expected=decodeConsignmentPosEvidence(source.data).lines.filter(l=>expectedOptions(l.flag,l.basis).length);
 return v.rows.length===expected.length&&new Set(v.rows.map(l=>l.row)).size===v.rows.length&&v.rows.every((r,i)=>{
  const e=expected[i],options=expectedOptions(e.flag,e.basis);
  return r.row===e.line&&r.sourceReason===e.reason&&JSON.stringify(r.options)===JSON.stringify(options)&&(r.receipt===null||uuid.test(r.receipt.id)&&uuid.test(r.receipt.reference)&&options.includes(r.receipt.disposition));
 });
}
export default function PosExceptionBatch({source,canEdit}:{source:IndustryRecord;canEdit:boolean}){
 const [view,setView]=useState<View|null>(null),[proof,setProof]=useState(''),[choices,setChoices]=useState<Record<number,Choice>>({}),[page,setPage]=useState(0),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const mounted=useRef(true),running=useRef(false);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const current=()=>mounted.current&&getActiveTenantId()===source.tenantId;
 const path='/api/modules/consignment/industry-operations/pos-exceptions/'+encodeURIComponent(source.id)+'/batch';
 const eligible=canEdit&&current()&&!busy&&!!view?.writeEnabled,unresolved=view?.rows.filter(r=>!r.receipt)??[];
 const selection=Object.entries(choices).map(([row,choice])=>({row:Number(row),sourceReason:view?.rows.find(r=>r.row===Number(row))?.sourceReason??'',...choice})).sort((a,b)=>a.row-b.row);
 const ready=eligible&&proof===source.data.sourceSha256&&reviewed&&selection.length>=2&&selection.length<=20&&new Set(selection.map(e=>e.reference)).size===selection.length&&selection.every(e=>uuid.test(e.reference)&&unresolved.some(r=>r.row===e.row&&r.options.includes(e.disposition as Disposition)));
 const reset=()=>{setReviewed(false);setNotice('');setError('');};
 async function read(){
  if(!current()||running.current||uncertain)return;running.current=true;setBusy(true);reset();setView(null);setChoices({});setPage(0);
  try{const r=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':source.tenantId}}),v=await r.json();if(!current())return;if(!r.ok||!verifyView(source,v))throw Error('Exact saved excluded rows could not be verified.');setView(v);}catch(e){if(current())setError(e instanceof Error?e.message:'Source unavailable.');}finally{running.current=false;if(current())setBusy(false);}
 }
 async function verifyFile(file?:File){
  if(running.current||!current()||uncertain)return;setProof('');reset();if(!file)return;running.current=true;setBusy(true);
  try{if(file.size<1||file.size>1000000)throw Error('Choose the exact original nonempty source file, up to 1 MB.');const bytes=await file.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');if(!current())return;if(hash!==source.data.sourceSha256)throw Error('The file fingerprint does not match the original saved review. No decision can be recorded.');setProof(hash);}catch(e){if(current())setError(e instanceof Error?e.message:'Source file verification failed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 function edit(row:number,value:Partial<Choice>){
  if(!eligible||uncertain)return;reset();setChoices(old=>({...old,[row]:{...(old[row]??{disposition:'',reference:''}),...value}}));
 }
 async function submit(){
  if(!ready||running.current)return;running.current=true;setBusy(true);setUncertain(true);setError('');
  const body={expectedVersion:source.version,sourceSha256:source.data.sourceSha256,selection,reviewed:true};
  try{const r=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':source.tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)}),d=await r.json();if(!current())return;
   if(!r.ok||d.sourceId!==source.id||d.sourceVersion!==source.version||d.sourceSha256!==source.data.sourceSha256||!sha.test(d.batchDigest)||typeof d.replay!=='boolean'||!Array.isArray(d.receipts)||d.receipts.length!==selection.length||!selection.every(e=>d.receipts.filter((x:Entry&Receipt)=>uuid.test(x.id)&&x.row===e.row&&x.sourceReason===e.sourceReason&&x.reference===e.reference&&x.disposition===e.disposition).length===1))throw Error('The exact original batch could not be confirmed. Retry the same references only; do not create a new batch.');
   const confirmed=d.receipts as (Receipt&{row:number})[];
   setView(old=>old?{...old,rows:old.rows.map(row=>{const record=confirmed.find(r=>r.row===row.row);return record?{...row,receipt:{id:record.id,reference:record.reference,disposition:record.disposition}}:row;})}:old);
   setChoices({});setReviewed(false);setUncertain(false);setPage(0);setNotice('Confirmed '+selection.length+' exact excluded row decisions. No source amounts, stock, sales or accounting entries changed.');
  }catch(e){if(current())setError(e instanceof Error?e.message:'Original batch was not confirmed.');}finally{running.current=false;if(current())setBusy(false);}
 }
 return <details style={panel} data-testid="consignment-pos-exception-batch"><summary>Review a batch of excluded register rows</summary><p>Handle 2–20 exact duplicate, invalid or conflicting rows together. They stay excluded. Compare the original export locally; raw file contents never leave this browser.</p>
 <button style={{...buttonStyles.secondary,minHeight:44}} type="button" disabled={busy||uncertain} onClick={()=>void read()}>Load exact excluded rows and retained decisions</button>
 {view&&<><strong>{unresolved.length} unreviewed · {view.rows.length-unresolved.length} retained decisions</strong>{!view.writeEnabled&&<p role="status">This source was replaced. Review retained decisions only.</p>}
 <label>Original file for local SHA-256 confirmation<input style={control} type="file" accept=".csv,text/csv" disabled={!eligible||uncertain} onChange={e=>void verifyFile(e.target.files?.[0])}/></label><small>{proof===source.data.sourceSha256?'Exact original fingerprint confirmed locally.':'Select the original file to unlock batch review.'}</small>
 {unresolved.slice(page*20,page*20+20).map(r=>{const selected=choices[r.row];return <section key={r.row} style={panel}><label><input type="checkbox" checked={!!selected} disabled={!eligible||uncertain||proof!==source.data.sourceSha256||!selected&&selection.length>=20} onChange={e=>{reset();setChoices(old=>{const next={...old};if(e.target.checked)next[r.row]={disposition:'',reference:''};else delete next[r.row];return next;});}}/> Row {r.row} · {r.sourceReason.replaceAll('_',' ')}</label>{selected&&<><label>Reviewed outcome<select style={control} disabled={!eligible||uncertain} value={selected.disposition} onChange={e=>edit(r.row,{disposition:e.target.value as Disposition})}><option value="">Choose actual outcome</option>{r.options.map(o=><option key={o} value={o}>{labels[o]}</option>)}</select></label><label>Opaque internal review reference<input style={control} maxLength={36} disabled={!eligible||uncertain} value={selected.reference} onChange={e=>edit(r.row,{reference:e.target.value.trim().toLowerCase()})}/></label><button type="button" style={buttonStyles.secondary} disabled={!eligible||uncertain} onClick={()=>edit(r.row,{reference:crypto.randomUUID()})}>Generate internal reference</button><small>This reference identifies the review, not external payment evidence.</small></>}</section>;})}
 {unresolved.length>20&&<nav aria-label="Excluded row pages"><button type="button" disabled={!page||busy||uncertain} onClick={()=>setPage(p=>p-1)}>Previous</button> Page {page+1} of {Math.ceil(unresolved.length/20)} <button type="button" disabled={(page+1)*20>=unresolved.length||busy||uncertain} onClick={()=>setPage(p=>p+1)}>Next</button></nav>}
 {view.rows.some(r=>r.receipt)&&<details style={panel}><summary>Retained reviewed row decisions</summary>{view.rows.filter(r=>r.receipt).map(r=><small key={r.row}>Row {r.row} · {labels[r.receipt!.disposition]} · {r.receipt!.reference}</small>)}</details>}
 <strong>{selection.length} selected</strong><label><input type="checkbox" checked={reviewed} disabled={!eligible||uncertain||selection.length<2||proof!==source.data.sourceSha256} onChange={e=>setReviewed(e.target.checked)}/> I compared each selected exact row with the locally verified source and reviewed its own outcome. No excluded row becomes posted.</label>
 <button style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} type="button" onClick={()=>void submit()}>{uncertain?'Recover the same batch references':'Record reviewed excluded row batch'}</button>
 </>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</details>;
}
