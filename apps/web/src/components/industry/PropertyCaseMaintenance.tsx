'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Command={expectedVersion:number;title:string;description:string;category:string;priority:string;dueDate:string;operationalOnlyConfirmed:true};
const stages=['reported','assigned','scheduled','awaiting_acceptance','accepted'];
export default function PropertyCaseMaintenance({tenantId,item,disabled}:{tenantId:string;item:{id:string;version:number};disabled:boolean}){
  const [pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[saved,setSaved]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function send(command:Command,recover=false){
    if(disabled||active.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setMessage('');setPending(command);
    try{
      const response=await fetch('/api/modules/hoa-property-management/private-cases/'+encodeURIComponent(item.id)+'/create-maintenance'+(recover?'/recover':''),{method:recover?'POST':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(command)});
      if(getActiveTenantId()!==tenantId||controller.signal.aborted)return;
      if(!response.ok){if(!pending&&!recover&&[400,404,409].includes(response.status))setPending(null);if([401,403].includes(response.status)){setPending(null);setSaved(true);}throw Error();}
      const receipt=await response.json();
      if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(receipt.caseId!==item.id||receipt.sourceVersion!==command.expectedVersion||typeof receipt.workId!=='string'||!/^[0-9a-f-]{36}$/i.test(receipt.workId)||!stages.includes(receipt.workStatus))throw Error();
      setSaved(true);setPending(null);setMessage('Native work '+receipt.workId+' confirmed: '+receipt.workStatus.replaceAll('_',' ')+'. The private repair report and resident update are unchanged.');
    }catch{if(!controller.signal.aborted)setMessage('Could not confirm this exact work order. Check the original before any retry; no case update was sent.');}
    finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending||saved)return;const fields=new FormData(event.currentTarget);
    if(fields.get('confirm')!=='on')return;
    void send({expectedVersion:item.version,title:String(fields.get('title')).trim(),description:String(fields.get('description')).trim(),category:String(fields.get('category')),priority:String(fields.get('priority')),dueDate:String(fields.get('due')),operationalOnlyConfirmed:true});
  }
  return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Create separate operational maintenance</summary>
    <p>Open one unassigned native work order for the same verified unit. Write only operational work instructions; never copy the resident report, names, contact details, entry codes or private staff notes. This does not close the report, dispatch work or notify anyone.</p>
    {!saved&&<form onSubmit={submit} style={{display:'grid',gap:space.sm}}>
      <fieldset disabled={disabled||busy||!!pending} style={{display:'grid',gap:space.sm,minWidth:0}}>
        <label>Work title <input name="title" required minLength={4} maxLength={160}/></label>
        <label>Operational instructions <textarea name="description" required minLength={10} maxLength={2000} rows={4}/></label>
        <label>Category <select name="category">{['plumbing','electrical','exterior','grounds','common_area','other'].map(v=><option key={v}>{v}</option>)}</select></label>
        <label>Priority <select name="priority" defaultValue="standard">{['urgent','standard','planned'].map(v=><option key={v}>{v}</option>)}</select></label>
        <label>Due date <input name="due" type="date" required/></label>
        <label><input name="confirm" type="checkbox" required/> I reviewed this exact report and authored a separate operational-only work scope.</label>
      </fieldset>
      {pending?<><button type="button" disabled={disabled||busy} style={buttonStyles.primary} onClick={()=>void send(pending,true)}>Check original work order</button><button type="button" disabled={disabled||busy} style={buttonStyles.secondary} onClick={()=>void send(pending)}>Retry exact work order</button></>:<button disabled={disabled||busy} style={buttonStyles.primary}>Create unassigned maintenance</button>}
    </form>}
    {message&&<p role="status" style={{overflowWrap:'anywhere'}}>{message}</p>}
  </details>;
}
