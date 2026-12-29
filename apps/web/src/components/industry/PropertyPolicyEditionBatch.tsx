'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Doc={id:string;title:string;revision:number;sourceRef:string;note:string;digest:string;canSupersede?:boolean;versionId?:string};
type Row={documentId:string;versionId:string;expectedRevision:number;expectedDigest:string;sourceRef:string;note:string};
type Preview={rows:Row[];current:Doc[];previewDigest:string};
type Command={batchId:string;rows:Row[];previewDigest:string;eachEditionReviewed:true};
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const same=(a:Row,b:Row)=>a.documentId===b.documentId&&a.versionId===b.versionId&&a.expectedRevision===b.expectedRevision&&a.expectedDigest===b.expectedDigest&&a.sourceRef===b.sourceRef&&a.note===b.note;
export default function PropertyPolicyEditionBatch({tenantId,documents,disabled,onChanged}:{tenantId:string;documents:Doc[];disabled:boolean;onChanged:()=>void}){
  const [selected,setSelected]=useState<Doc[]>([]),[preview,setPreview]=useState<Preview|null>(null),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[confirmed,setConfirmed]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const owned=documents.filter(d=>d.canSupersede);
  const stale=selected.some(doc=>!owned.some(d=>d.id===doc.id&&d.revision===doc.revision&&d.digest===doc.digest));
  async function execute(mode:'preview'|'save'|'recover',rows:Row[],command?:Command){
    if(disabled||active.current||getActiveTenantId()!==tenantId)return;
    const ctrl=new AbortController();active.current=ctrl;setBusy(true);setMessage('');if(command)setPending(command);
    try{
      const root='/api/modules/hoa-property-management/policy-records/edition-batches';
      const res=await fetch(root+(mode==='preview'?'/preview':'/'+command!.batchId+(mode==='recover'?'/recover':'')),{method:mode==='save'?'PUT':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctrl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(mode==='preview'?{rows}:{rows,previewDigest:command!.previewDigest,eachEditionReviewed:true})});
      if(ctrl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!res.ok){if([401,403,404].includes(res.status)||mode==='save'&&!pending&&[400,409].includes(res.status)){setPending(null);setPreview(null);setConfirmed(false);}throw Error();}
      const data=await res.json();if(ctrl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(mode==='preview'){
        if(!hash(data.previewDigest)||!Array.isArray(data.rows)||data.rows.length!==rows.length||!rows.every(row=>data.rows.filter((r:Row)=>same(row,r)).length===1)||!Array.isArray(data.current)||data.current.length!==rows.length||!rows.every(row=>data.current.filter((d:Doc)=>d.id===row.documentId&&d.revision===row.expectedRevision&&d.digest===row.expectedDigest).length===1))throw Error();
        setPreview(data);setConfirmed(false);return;
      }
      if(data.batchId!==command!.batchId||data.previewDigest!==command!.previewDigest||!Array.isArray(data.documents)||data.documents.length!==rows.length||!rows.every(row=>data.documents.filter((d:Doc)=>d.id===row.documentId&&d.revision===row.expectedRevision+1&&d.versionId===row.versionId&&d.sourceRef===row.sourceRef&&d.note===row.note&&hash(d.digest)).length===1))throw Error();
      setPending(null);setPreview(null);setSelected([]);setConfirmed(false);setMessage('Confirmed all exact indexed successor editions. Older editions and existing preparation requests remain intact. No document was uploaded or released.');onChanged();
    }catch{if(!ctrl.signal.aborted)setMessage('The exact edition collection could not be confirmed. Refresh stale source references; check the original batch before any retry.');}
    finally{if(active.current===ctrl){active.current=null;if(!ctrl.signal.aborted)setBusy(false);}}
  }
  function build(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(stale||selected.length<2||selected.length>8||pending)return;const form=new FormData(e.currentTarget);
    const rows=selected.map(d=>({documentId:d.id,versionId:crypto.randomUUID(),expectedRevision:d.revision,expectedDigest:d.digest,sourceRef:String(form.get(d.id+'ref')).trim(),note:String(form.get(d.id+'note')).trim()}));void execute('preview',rows);
  }
  return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Update several indexed policy editions</summary>
    <p>Choose 2–8 records you originally indexed, and enter verified new reference codes and descriptions. Only exact current entries can advance; older editions and existing preparation requests are preserved. No files, releases or notices.</p>
    {stale&&<p role="alert">One or more selected editions changed. Clear the draft and choose the current editions.</p>}
    {!preview&&!pending&&<form onSubmit={build} style={{display:'grid',gap:space.sm}}>
      <fieldset disabled={busy||disabled} style={{display:'grid',gap:space.sm,minWidth:0,maxHeight:260,overflowY:'auto'}}><legend>Choose your indexed records ({selected.length}/8)</legend>
        {owned.map(d=><label key={d.id}><input type="checkbox" checked={selected.some(row=>row.id===d.id)} disabled={!selected.some(row=>row.id===d.id)&&selected.length>=8} onChange={e=>{const checked=e.currentTarget.checked;setSelected(old=>checked?[...old,d]:old.filter(row=>row.id!==d.id));}}/> {d.title} · v{d.revision}</label>)}
      </fieldset>
      {selected.map(d=><fieldset key={d.id+':'+d.revision} disabled={busy||disabled||stale} style={{display:'grid',gap:space.sm,minWidth:0}}><legend>{d.title} · existing v{d.revision}: {d.sourceRef}</legend>
        <label>New verified reference code<input name={d.id+'ref'} required minLength={4} maxLength={100}/></label>
        <label>New indexed description<textarea name={d.id+'note'} required rows={3} minLength={8} maxLength={300}/></label></fieldset>)}
      <button style={buttonStyles.secondary} disabled={busy||disabled||stale||selected.length<2}>Preview exact successor editions</button>
      <button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>setSelected([])}>Clear selection</button>
    </form>}
    {preview&&<div style={{display:'grid',gap:space.sm,overflowWrap:'anywhere'}}>
      {preview.current.map(d=>{const row=preview.rows.find(r=>r.documentId===d.id)!;return <p key={d.id}>{d.title}: v{d.revision} {d.sourceRef} → v{d.revision+1} {row.sourceRef}<br/>{row.note}</p>;})}
      <label><input type="checkbox" checked={confirmed} disabled={busy||disabled||!!pending} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I verified each exact current and proposed new edition reference.</label>
      {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void execute('recover',pending.rows,pending)}>Check original edition batch</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void execute('save',pending.rows,pending)}>Retry exact edition batch</button></>:<><button type="button" disabled={busy||disabled||!confirmed||stale} style={buttonStyles.primary} onClick={()=>void execute('save',preview.rows,{batchId:crypto.randomUUID(),rows:preview.rows,previewDigest:preview.previewDigest,eachEditionReviewed:true})}>Save every reviewed successor</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>{setPreview(null);setConfirmed(false);}}>Change proposed editions</button></>}
    </div>}
    {message&&<p role="status">{message}</p>}
  </details>;
}
