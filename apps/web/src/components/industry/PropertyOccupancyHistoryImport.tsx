'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Entry={id:string;kind:'start'|'end';effectiveOn:string};
type Input={accountId:string;expectedPriorId:string|null;events:Entry[]};
type NativeEntry=Entry&{accountId:string;priorId:string|null;recordedAt?:string};
type Preview={unitId:string;entries:NativeEntry[];previewDigest:string;prior:{id:string;kind:string;effectiveOn:string}|null};
type Latest={id:string;accountId:string;kind:string;effectiveOn:string};
const dateValid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const pin=(input:Input,index:number)=>input.events.map((e,i)=>({...e,accountId:input.accountId,priorId:i?input.events[i-1].id:input.expectedPriorId}))[index];
const matches=(a:NativeEntry,b:NativeEntry)=>a.id===b.id&&a.accountId===b.accountId&&a.kind===b.kind&&a.effectiveOn===b.effectiveOn&&a.priorId===b.priorId;
export default function PropertyOccupancyHistoryImport({tenantId,unitId,principals,latest,disabled,onChanged}:{tenantId:string;unitId:string;principals:{id:string;name:string}[];latest:Latest[];disabled:boolean;onChanged:()=>void}){
 const [account,setAccount]=useState(''),[raw,setRaw]=useState(''),[preview,setPreview]=useState<{input:Input;result:Preview}|null>(null),[pending,setPending]=useState<string|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const prior=latest.find(e=>e.accountId===account),stale=preview&&((latest.find(e=>e.accountId===preview.input.accountId)?.id??null)!==preview.input.expectedPriorId||!principals.some(p=>p.id===preview.input.accountId));
 async function run(mode:'preview'|'save'|'recover',input:Input,requestId?:string){
   if(active.current||disabled||getActiveTenantId()!==tenantId)return;
   const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');if(requestId)setPending(requestId);
   try{
     const root='/api/modules/hoa-property-management/primary-owner-ledger/'+encodeURIComponent(unitId)+'/occupancy/history-import';
     const res=await fetch(root+(mode==='preview'?'/preview':'/'+requestId+(mode==='recover'?'/recover':'')),{method:mode==='save'?'PUT':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(mode==='preview'?input:{...input,previewDigest:preview!.result.previewDigest,sourceConfirmed:true})});
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(!res.ok){if([401,403,404].includes(res.status)||mode==='save'&&!pending&&[400,409].includes(res.status)){setPending(null);setPreview(null);setConfirmed(false);}throw Error();}
     const d=await res.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(mode==='preview'){
       if(d.unitId!==unitId||!/^[a-f0-9]{64}$/.test(d.previewDigest)||!Array.isArray(d.entries)||d.entries.length!==input.events.length||!d.entries.every((r:NativeEntry,i:number)=>matches(r,pin(input,i)))||(d.prior?.id??null)!==input.expectedPriorId)throw Error();
       setPreview({input,result:d});setConfirmed(false);return;
     }
     if(d.unitId!==unitId||d.requestId!==requestId||d.previewDigest!==preview!.result.previewDigest||!Array.isArray(d.events)||d.events.length!==input.events.length||!d.events.every((r:NativeEntry,i:number)=>matches(r,pin(input,i))&&!!r.recordedAt&&Number.isFinite(Date.parse(r.recordedAt))))throw Error();
     setPreview(null);setPending(null);setConfirmed(false);setAccount('');setRaw('');setMessage('Exact verified chronological designation history recorded together. No portal access, title, billing or notice changed.');onChanged();
   }catch{if(!ctl.signal.aborted)setMessage('Could not confirm the exact chronological history. Refresh a stale predecessor or check the original batch before trying again.');}
   finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 function build(e:FormEvent<HTMLFormElement>){
   e.preventDefault();if(!account||!principals.some(p=>p.id===account))return;const lines=raw.trim().split(/\r?\n/).filter(Boolean);
   const events=lines.map(line=>{const match=/^(\d{4}-\d{2}-\d{2})[\t ,]+(start|end)$/i.exec(line.trim());return match&&dateValid(match[1])?{id:crypto.randomUUID(),effectiveOn:match[1],kind:match[2].toLowerCase() as Entry['kind']}:null;});
   if(events.length<2||events.length>20||events.some(e=>!e)){setMessage('Enter 2–20 verified chronological rows: YYYY-MM-DD, start or end.');return;}
   void run('preview',{accountId:account,expectedPriorId:prior?.id??null,events:events.map(e=>e!)});
 }
 return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Import verified chronological occupancy history</summary>
 <p>For one exact existing account at this unit, enter 2–20 dated start/end events from verified association sources, in chronological order. End dates are exclusive. Only new events after the verified retained predecessor are accepted, no future dates or altered historic records. Nothing grants residence, title, access or billing authority.</p>
 {message&&<p role="status">{message}</p>}
 {!preview&&<form onSubmit={build} style={{display:'grid',gap:space.sm}}><label>Verified account <select required value={account} disabled={busy||disabled} onChange={e=>setAccount(e.currentTarget.value)}><option value="">Select existing account</option>{principals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <p>Latest retained predecessor: {prior?prior.kind+' '+prior.effectiveOn:'None for this account'}</p>
 <label>Chronological source rows<textarea value={raw} onChange={e=>setRaw(e.currentTarget.value)} required rows={6} maxLength={1000} placeholder={'2020-01-01, start\n2021-01-01, end'} disabled={busy||disabled}/></label>
 <button style={buttonStyles.secondary} disabled={busy||disabled||!account}>Preview verified event chain</button></form>}
 {preview&&<div style={{display:'grid',gap:space.sm,overflowWrap:'anywhere'}}><strong>{principals.find(p=>p.id===preview.input.accountId)?.name??'Previously reviewed account'}</strong>
 {preview.result.entries.map(r=><p key={r.id}>{r.effectiveOn}: {r.kind==='end'?'End (exclusive)':'Start'}</p>)}
 {stale&&<p role="alert">The current retained predecessor or account changed. Reopen the source before saving.</p>}
 <label><input type="checkbox" checked={confirmed} disabled={busy||disabled||!!pending} onChange={e=>setConfirmed(e.currentTarget.checked)}/> I verified each start/end and date for this exact account and unit from association sources.</label>
 {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void run('recover',preview.input,pending)}>Check original chronological import</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void run('save',preview.input,pending)}>Retry exact chronological import</button></>:<><button type="button" style={buttonStyles.primary} disabled={busy||disabled||!confirmed||!!stale} onClick={()=>void run('save',preview.input,crypto.randomUUID())}>Record verified historical chain</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>{setPreview(null);setConfirmed(false);}}>Change source rows</button></>}
 </div>}
 </details>;
}
