'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const prefix='Resident clarification requested: ';
type Item={id:string;version:number;status:string;update:string|null};
type Question={caseId:string;version:number;available:boolean;question?:string;key?:string;canAnswer?:boolean;answer?:{id:string;note:string;receivedAt:string}|null};
export default function PropertyCaseClarification({tenantId,item,mode,disabled,onChanged}:{tenantId:string;item:Item;mode:'resident'|'reviewer';disabled:boolean;onChanged:()=>void}){
 const [current,setCurrent]=useState<Question|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);const ctl=useRef<AbortController|null>(null);
 useEffect(()=>()=>ctl.current?.abort(),[]);
 async function run(action:'read'|'publish'|'answer',event?:FormEvent<HTMLFormElement>){event?.preventDefault();if(ctl.current||disabled)return;
  const data=event?new FormData(event.currentTarget):null;if(data&&data.get('confirm')!=='on')return;
  const question=String(data?.get('question')??'').trim(),answer=String(data?.get('answer')??'').trim();
  if(action==='answer'&&(!current?.available||!current.canAnswer||!current.question||!current.key))return;
  const controller=new AbortController();ctl.current=controller;setBusy(true);setMessage('');
  async function request(path:string,body?:object){if(controller.signal.aborted||getActiveTenantId()!==tenantId)throw Error();const res=await fetch('/api/modules/hoa-property-management/private-cases/'+encodeURIComponent(item.id)+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!res.ok||controller.signal.aborted||getActiveTenantId()!==tenantId)throw Error();return await res.json();}
  try{if(action==='publish'){const result=await request('/clarification',{expectedVersion:item.version,question,residentVisibleConfirmed:true});if(result.id!==item.id||result.version!==item.version+1||result.status!=='under_review'||result.update!==prefix+question)throw Error();setMessage('Clarification question recorded on the private report. No notice was sent.');onChanged();return;}
   if(action==='answer'){const result=await request('/clarification-answer',{expectedVersion:current!.version,key:current!.key,question:current!.question,answer,confirmed:true});if(result.caseId!==item.id||result.followup?.id!==current!.key||result.followup?.note!=='Reply to resident clarification: '+current!.question+'\nResident answer: '+answer)throw Error();}
   const info:Question=await request('/clarification');if(info.caseId!==item.id||!Number.isInteger(info.version)||info.version<item.version||typeof info.available!=='boolean'||info.available&&(!info.question||!info.key||typeof info.canAnswer!=='boolean'))throw Error();
   if(action==='answer'&&(!info.answer||info.answer.id!==current!.key))throw Error();setCurrent(info);setMessage(action==='answer'?'Your exact answer was recorded privately. The report remains open.':'');
  }catch{if(!controller.signal.aborted){setCurrent(null);setMessage('Current question or answer could not be verified. Refresh the report before trying again.');}}
  finally{if(ctl.current===controller){ctl.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 if(item.status!=='under_review'||mode==='resident'&&!item.update?.startsWith(prefix))return null;
 return <section aria-label="Private clarification" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h4 style={{margin:0}}>{mode==='reviewer'?'Ask resident for clarification':'Answer reviewer clarification'}</h4>
  <p>Only the original current resident and the assigned reviewer may access this exchange. It does not close the report or send a notice.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>void run('read')}>Check current clarification</button>
  {message&&<p role="status">{message}</p>}{current?.available&&<div><p>{current.question}</p>{current.answer&&<p style={{whiteSpace:'pre-wrap'}}>{current.answer.note}</p>}</div>}
  {mode==='reviewer'&&<form onSubmit={e=>void run('publish',e)} style={{display:'grid',gap:8}}><label>Exact resident-visible question<textarea name="question" required minLength={5} maxLength={220} rows={3} style={{width:'100%',boxSizing:'border-box'}} disabled={busy||disabled}/></label><label><input name="confirm" type="checkbox" required disabled={busy||disabled}/> I approve this exact question for the original resident.</label><button style={buttonStyles.primary} disabled={busy||disabled}>Record clarification question</button></form>}
  {mode==='resident'&&current?.available&&current.canAnswer&&<form onSubmit={e=>void run('answer',e)} style={{display:'grid',gap:8}}><label>Answer to current question<textarea name="answer" required maxLength={1000} rows={4} style={{width:'100%',boxSizing:'border-box'}} disabled={busy||disabled}/></label><label><input name="confirm" type="checkbox" required disabled={busy||disabled}/> Attach my answer to this exact question.</label><button style={buttonStyles.primary} disabled={busy||disabled}>Send clarification answer</button></form>}
 </section>;
}
