'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Command={requestId:string;revision:number;packetDigest:string;reason:string;internalOnlyConfirmed:true};
export default function PropertyArcStaffWithdrawal({tenantId,caseId,revision,digest,disabled,onChanged}:{tenantId:string;caseId:string;revision:number;digest:string;disabled:boolean;onChanged:()=>void}){
  const [pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function save(command:Command,recover=false){
    if(disabled||active.current||getActiveTenantId()!==tenantId)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setPending(command);setMessage('');
    try{
      const response=await fetch('/api/modules/hoa-property-management/architectural-review/'+encodeURIComponent(caseId)+'/withdraw-staff-packet'+(recover?'/recover':''),{method:recover?'POST':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});
      if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!response.ok){if([401,403,404].includes(response.status)||!pending&&!recover&&[400,409].includes(response.status))setPending(null);throw Error();}
      const result=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(result.caseId!==caseId||result.revision!==revision||result.requestId!==command.requestId||result.packetDigest!==digest||result.reason!==command.reason||typeof result.withdrawnAt!=='string'||!/^[a-f0-9]{64}$/.test(result.digest))throw Error();
      setPending(null);setMessage('Exact private staff withdrawal confirmed. Original packet is retained, not decided.');onChanged();
    }catch{if(!ctl.signal.aborted)setMessage('Withdrawal not confirmed. Check the exact original before retrying. Resident-origin or previously decided packets cannot be withdrawn here.');}
    finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(pending)return;const f=new FormData(e.currentTarget);if(f.get('confirm')==='on')void save({requestId:crypto.randomUUID(),revision,packetDigest:digest,reason:String(f.get('reason')).trim(),internalOnlyConfirmed:true});}
  return <details style={{...cardStyle,minWidth:0,padding:space.md}}><summary>Withdraw this staff-only draft from review</summary>
    <p>For internal requests entered in error or no longer needed. Withdrawal is irreversible and removes current reviewer evidence access, but preserves the original packet and routing history. It records no recommendation, resident disposition, notice or approval.</p>
    <form onSubmit={submit} style={{display:'grid',gap:space.sm}}><fieldset disabled={disabled||busy||!!pending} style={{display:'grid',gap:space.sm,minWidth:0}}>
      <label>Internal withdrawal reason<textarea name="reason" required minLength={8} maxLength={600} rows={3}/></label>
      <label><input name="confirm" type="checkbox" required/> I confirm this exact staff-only request should leave the internal review queue.</label>
    </fieldset>
    {pending?<><button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={()=>void save(pending,true)}>Check original withdrawal</button><button type="button" disabled={busy||disabled} style={buttonStyles.secondary} onClick={()=>void save(pending)}>Retry exact withdrawal</button></>:<button style={buttonStyles.primary} disabled={busy||disabled}>Withdraw internal packet</button>}
    </form>{message&&<p role="status">{message}</p>}
  </details>;
}
