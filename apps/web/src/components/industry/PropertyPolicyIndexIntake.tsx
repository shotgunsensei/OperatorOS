'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Row={documentId:string;versionId:string;title:string;sourceRef:string;note:string};
type Review={rows:Row[];previewDigest:string};
type Command=Review&{sourceConfirmed:true};
type Pending={batchId:string;body:Command};
type Indexed={id:string;versionId:string;title:string;sourceRef:string;note:string;revision:number;digest:string;createdAt:string};
const box={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12} as const;
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function same(a:Row,b:Row){return a.documentId===b.documentId&&a.versionId===b.versionId&&a.title===b.title&&a.sourceRef===b.sourceRef&&a.note===b.note;}
function parse(value:string){
 const lines=value.split(/\r?\n/).filter(line=>line.trim());
 if(lines.length<2||lines.length>8)throw Error('Enter two to eight nonblank rows.');
 const rows=lines.map(line=>{
  const cells=line.split('\t').map(x=>x.trim());if(cells.length!==3)throw Error('Each row needs exactly three tab-separated fields.');
  const [title,sourceRef,note]=cells;
  if(title.length<4||title.length>120||sourceRef.length<4||sourceRef.length>100||!/^[A-Za-z0-9_. -]+$/.test(sourceRef)||note.length<8||note.length>300)throw Error('Check each title, internal reference and note length. No URLs or files.');
  return {documentId:crypto.randomUUID(),versionId:crypto.randomUUID(),title,sourceRef,note};
 });
 if(new Set(rows.map(r=>r.title.toLowerCase())).size!==rows.length)throw Error('Use distinct policy titles.');
 return rows;
}
export default function PropertyPolicyIndexIntake({tenantId,disabled,onChanged}:{tenantId:string;disabled:boolean;onChanged:()=>void}){
 const [text,setText]=useState(''),[review,setReview]=useState<Review|null>(null),[pending,setPending]=useState<Pending|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null),scope=useRef(tenantId);scope.current=tenantId;
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=null;setText('');setReview(null);setPending(null);setNotice('');setBusy(false);};clear();
  const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenantId]);
 async function run(mode:'preview'|'commit'|'recover',input:Row[]|Pending){
  if(active.current||disabled||getActiveTenantId()!==tenantId||!navigator.onLine)return;
  const c=new AbortController(),live=()=>!c.signal.aborted&&scope.current===tenantId&&getActiveTenantId()===tenantId&&document.visibilityState==='visible';
  active.current=c;setBusy(true);setNotice('');if(!Array.isArray(input))setPending(input);
  async function call(path:string,method:'POST'|'PUT',body:object){
   if(!live())throw Error();const r=await fetch('/api/modules/hoa-property-management/policy-records/index-import'+path,{method,cache:'no-store',redirect:'error',credentials:'same-origin',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();return r.json();
  }
  try{
   if(mode==='preview'&&Array.isArray(input)){
    const v=await call('/preview','POST',{rows:input}) as Review;
    if(!hex(v.previewDigest)||!Array.isArray(v.rows)||v.rows.length!==input.length||!input.every(row=>v.rows.filter(r=>same(r,row)).length===1))throw Error();
    if(live())setReview(v);return;
   }
   if(Array.isArray(input))throw Error();
   const path='/'+encodeURIComponent(input.batchId);let raw;
   try{raw=await call(path+(mode==='recover'?'/recover':''),mode==='recover'?'POST':'PUT',input.body);}catch{if(mode==='recover'||!live())throw Error();raw=await call(path+'/recover','POST',input.body);}
   const docs=raw.documents as Indexed[];
   if(raw.batchId!==input.batchId||raw.previewDigest!==input.body.previewDigest||!Array.isArray(docs)||docs.length!==input.body.rows.length||
    !input.body.rows.every(row=>docs.filter(d=>d.id===row.documentId&&d.versionId===row.versionId&&d.title===row.title&&d.sourceRef===row.sourceRef&&d.note===row.note&&d.revision===1&&hex(d.digest)&&Number.isFinite(Date.parse(d.createdAt))).length===1))throw Error();
   if(live()){setPending(null);setReview(null);setText('');setNotice(docs.length+' verified private index references recorded together. No document was uploaded or released.');onChanged();}
  }catch{if(live())setNotice(mode==='preview'?'The proposed index could not be verified. Check distinct titles against the current index.':'The original intake is unconfirmed. Check its exact saved batch without another write.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 function preview(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(pending)return;setReview(null);try{void run('preview',parse(text));}catch(e){setNotice(e instanceof Error?e.message:'Check the index input.');}
 }
 function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!review||pending||new FormData(e.currentTarget).get('confirmed')!=='on')return;
  void run('commit',{batchId:crypto.randomUUID(),body:{...review,sourceConfirmed:true}});
 }
 return <details style={box}><summary>Index several verified policy references</summary><p>Paste two to eight rows from your existing source list, one per line. Separate title, internal reference and short note with tabs. No header row, file upload, URLs or document content. Review each proposed new reference before saving.</p>
  {!pending&&<form style={box} onSubmit={preview}>
   <label>Policy reference rows (tab-separated)<textarea rows={5} maxLength={4400} required value={text} disabled={busy||disabled} onChange={e=>{setText(e.currentTarget.value);setReview(null);}} style={{width:'100%',boxSizing:'border-box'}}/></label>
   <button disabled={busy||disabled} style={buttonStyles.secondary}>Preview distinct policy index references</button>
  </form>}
  {review&&!pending&&<form style={box} onSubmit={save}>
   {review.rows.map(row=><div key={row.documentId} style={box}><strong>{row.title}</strong><span>Internal reference: {row.sourceRef}</span><span>{row.note}</span></div>)}
   <label><input type="checkbox" name="confirmed" required disabled={busy||disabled}/> I verified every reference and note against the association's source records. These are new internal index entries only.</label>
   <button disabled={busy||disabled} style={buttonStyles.primary}>Index {review.rows.length} verified references together</button>
  </form>}
  {pending&&<><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void run('recover',pending)}>Check exact original index intake</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>{setPending(null);setReview(null);setText('');onChanged();}}>Discard local recovery and reload current index</button></>}
  {notice&&<p role="status">{notice}</p>}
 </details>;
}
