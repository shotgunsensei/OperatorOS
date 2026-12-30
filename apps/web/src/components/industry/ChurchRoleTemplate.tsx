'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const root='/api/modules/church-ops/industry-operations/role-template';
type Review={sourceId:string;sourceVersion:number;sourceTitle:string;sourceDate:string;targetId:string;targetVersion:number;targetTitle:string;
 targetDate:string;targetTime:string;campus:string;roles:{id:string;version:number;title:string;qualificationCode:string}[];digest:string};
type Command={sourceId:string;sourceVersion:number;targetId:string;targetVersion:number;digest:string;requestId:string;selected:string[];confirmed:true};
type Receipt={receiptId:string;requestId:string;sourceId:string;targetId:string;roles:{sourceRoleId:string;roleId:string;title:string;qualificationCode:string}[]};
async function request<T>(tenant:string,path:string,body?:object):Promise<T>{
 if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
 const response=await fetch(root+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reopen service planning.');
 const data=await response.json();
 if(!response.ok)throw Error(typeof data.error==='string'?data.error:'Unable to verify the service role plan.');
 return data as T;
}
export default function ChurchRoleTemplate({tenantId,target,records,disabled,reload}:{tenantId:string;target:IndustryRecord;records:IndustryRecord[];disabled:boolean;reload:()=>void}){
 const [selection,setSelection]=useState(''),[review,setReview]=useState<Review|null>(null),[selected,setSelected]=useState<string[]>([]);
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command|null>(null);
 const [receipt,setReceipt]=useState<Receipt|null>(null),[message,setMessage]=useState('');
 const lock=useRef(false),epoch=useRef(0);
 useEffect(()=>{const clear=()=>{epoch.current++;setReview(null);setSelected([]);setConfirmed(false);setMessage('');setReceipt(null);};
   window.addEventListener('storage',clear);window.addEventListener('offline',clear);
   return()=>{epoch.current++;window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);};},[tenantId,target.id,target.version]);
 const occupied=records.some(r=>r.tenantId===tenantId&&r.kind==='coverage'&&r.data.serviceId===target.id);
 const sources=target.data.recurringSeriesId?records.filter(r=>r.tenantId===tenantId&&r.kind==='service'&&r.id!==target.id&&
   ['planned','completed'].includes(r.status)&&r.data.recurringCampusId===target.data.recurringCampusId&&r.data.recurringSeriesId===target.data.recurringSeriesId&&
   String(r.data.date)<String(target.data.date)).sort((a,b)=>String(b.data.date).localeCompare(String(a.data.date))):[];
 const source=sources.find(r=>r.id===selection),current=!!source&&review?.sourceId===source.id&&review.sourceVersion===source.version&&
   review.targetId===target.id&&review.targetVersion===target.version&&!occupied&&target.status==='planned';
 async function run(work:(still:()=>boolean)=>Promise<void>){
  if(disabled||lock.current||getActiveTenantId()!==tenantId)return;
  lock.current=true;setBusy(true);setMessage('');const captured=epoch.current,still=()=>captured===epoch.current&&getActiveTenantId()===tenantId;
  try{await work(still);}catch(e){if(still())setMessage(e instanceof Error?e.message:'The staffing plan could not be confirmed.');}
  finally{lock.current=false;setBusy(false);}
 }
 async function load(){
  if(!source||occupied)return;setReview(null);setSelected([]);setConfirmed(false);setReceipt(null);
  await run(async still=>{
   const data=await request<Review>(tenantId,'/review',{sourceId:source.id,sourceVersion:source.version,targetId:target.id,targetVersion:target.version});
   if(data.sourceId!==source.id||data.sourceVersion!==source.version||data.targetId!==target.id||data.targetVersion!==target.version||
     !/^[a-f0-9]{64}$/.test(data.digest)||!Array.isArray(data.roles)||data.roles.length>100||
     new Set(data.roles.map(r=>r.id)).size!==data.roles.length)throw Error('The role plan did not match this service.');
   if(still())setReview(data);
  });
 }
 async function finish(command:Command,mode:'confirm'|'receipt'){
  setPending(command);
  await run(async still=>{
   const result=await request<Receipt>(tenantId,mode==='confirm'?'/confirm':'/receipt/'+encodeURIComponent(command.requestId),mode==='confirm'?command:undefined);
   if(result.requestId!==command.requestId||result.sourceId!==command.sourceId||result.targetId!==command.targetId||
     !result.receiptId||!Array.isArray(result.roles)||result.roles.length!==command.selected.length||
     new Set(result.roles.map(r=>r.roleId)).size!==result.roles.length||!command.selected.every(id=>result.roles.some(r=>r.sourceRoleId===id)))
     throw Error('The copy could not be verified. Check the original receipt before trying again.');
   if(still()){setReceipt(result);setPending(null);setReview(null);setConfirmed(false);setSelected([]);reload();}
  });
 }
 if((!sources.length||occupied)&&!pending&&!receipt)return null;
 return <details><summary>Reuse staffing roles from an earlier service</summary>
   <div style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
   <p>Copy selected role titles and required qualification codes from this same campus series. Every copied role is unfilled. No volunteer, confirmation, private handoff, attendance, notice or qualification proof is copied.</p>
   <label>Earlier service<select value={selection} disabled={disabled||busy||!!pending} onChange={e=>{setSelection(e.target.value);setReview(null);setSelected([]);setConfirmed(false);}}>
     <option value="">Choose an earlier service</option>{sources.map(r=><option key={r.id} value={r.id}>{String(r.data.date)} - {r.title}</option>)}</select></label>
   <button type="button" disabled={!source||disabled||busy||occupied||!!pending} onClick={()=>void load()}>Review prior staffing roles</button>
   {review&&<section aria-label="Reviewed role template"><p>{review.sourceTitle}, {review.sourceDate} to {review.targetTitle}, {review.targetDate} at {review.targetTime}, {review.campus}</p>
     {!current&&<p role="status">The current service or staffing plan changed. Load a fresh review.</p>}
     {review.roles.map(role=><label key={role.id} style={{display:'block',padding:5}}><input type="checkbox" checked={selected.includes(role.id)}
       disabled={!current||disabled||busy||!!pending||selected.length>=24&&!selected.includes(role.id)} onChange={e=>{setSelected(items=>e.target.checked?[...items,role.id]:items.filter(id=>id!==role.id));setConfirmed(false);}}/>
       {role.title}{role.qualificationCode?' - requires '+role.qualificationCode:''}</label>)}
     <label><input type="checkbox" checked={confirmed} disabled={!current||disabled||busy||!!pending||!selected.length} onChange={e=>setConfirmed(e.target.checked)}/> Create only these {selected.length} open roles; I will assign and verify staffing separately.</label>
     <button type="button" disabled={!current||disabled||busy||!confirmed||!selected.length||!!pending} onClick={()=>void finish({sourceId:review.sourceId,sourceVersion:review.sourceVersion,targetId:review.targetId,targetVersion:review.targetVersion,
       digest:review.digest,requestId:crypto.randomUUID(),selected,confirmed:true},'confirm')}>Copy selected open roles</button>
   </section>}
   {pending&&<><p>Do not copy again until this original request is verified.</p><button type="button" disabled={disabled||busy} onClick={()=>void finish(pending,'receipt')}>Check original role copy receipt</button>
    <button type="button" disabled={disabled||busy} onClick={()=>void finish(pending,'confirm')}>Retry exact role copy</button></>}
   {receipt&&<p role="status">{receipt.roles.length} open roles created. Existing people and history are unchanged.</p>}
   {message&&<p role="alert">{message}</p>}
   </div>
 </details>;
}
