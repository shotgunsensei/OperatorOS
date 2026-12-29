'use client';
import {useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringCloseoutDesk,type FoodCateringCloseoutReceipt} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
export default function FoodTruckCateringCloseout({tenant,inquiry,quote,disabled,onRecorded}:{tenant:string;inquiry:string;quote:string;disabled:boolean;onRecorded:()=>void}){
 const [desk,setDesk]=useState<FoodCateringCloseoutDesk|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[pending,setPending]=useState<{id:string;basis:string}|null>(null),lock=useRef(false);
 async function run(fn:()=>Promise<void>){if(lock.current||disabled||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');try{await fn();}catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';if(['HANDOFF_CHANGED','HANDOFF_CONFLICT','CATERING_INVALID','HANDOFF_NOT_FOUND'].includes(code)){setPending(null);setDesk(null);setChecked(false);setMessage('The exact closeout changed or was refused. Reload current records.');}else setMessage('Exact closeout could not be confirmed. Reload or retry the original reference if present.');}finally{lock.current=false;setBusy(false);}}
 async function load(){const r=await api.cateringCloseout(tenant,inquiry,quote);if(getActiveTenantId()!==tenant||r.inquiryId!==inquiry||r.quoteId!==quote||!Array.isArray(r.lines)||!Array.isArray(r.blocked)||!/^[a-f0-9]{64}$/.test(r.basis))throw Error();setDesk(r);setChecked(false);}
 async function save(m:{id:string;basis:string}){setPending(m);const r=await api.recordCateringCloseout(tenant,inquiry,quote,m.id,{basis:m.basis,confirmedInternalOnly:true});if(getActiveTenantId()!==tenant||r.id!==m.id||r.basis!==m.basis||r.inquiryId!==inquiry||r.quoteId!==quote)throw Error();setPending(null);setChecked(false);await load();setMessage('Internal prep closeout confirmed. Original quote and payment status remain unchanged.');onRecorded();}
 function download(r:FoodCateringCloseoutReceipt){const href=URL.createObjectURL(new Blob([JSON.stringify({format:'operatoros-food-catering-internal-closeout-v1',...r},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=href;a.download='catering-internal-closeout-'+r.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);}
 return <details><summary>Final internal catering prep closeout</summary><section aria-label="Internal catering prep closeout" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Close internal preparation only after every approved line has an exact dispatch disposition or an independently observed zero-prepared shortage. This does not confirm customer delivery, payment, invoicing or stock movements.</p>
  <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>void run(load)}>Review all approved prep lines</button>
  {message&&<p role="status">{message}</p>}{desk&&<><strong>{desk.recorded?'Internal prep closed':desk.eligible?'All approved portions accounted for':'Not ready for internal closeout'}</strong>
   {desk.blocked.length>0&&<p>Lines needing current final disposition: {desk.blocked.join(', ')}. Check receiving and internal dispatch or independent total-shortage review.</p>}
   {desk.lines.map(l=><article key={l.lineNo} style={{...cardStyle,padding:8}}><strong>Line {l.lineNo}: {l.item}</strong><p>{l.plannedUnits} approved; {l.preparedUnits} prepared; {l.shortfall} short; {l.dispatchedUnits} dispatched internally; {l.retainedUnits} retained.</p></article>)}
   {desk.recorded&&<button type="button" style={button} onClick={()=>download(desk.recorded!)}>Download original internal closeout</button>}
   {desk.eligible&&!pending&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed every approved line and its actual final internal disposition, including shortages.</label>
    <button type="button" style={button} disabled={busy||disabled||!checked} onClick={()=>void run(()=>save({id:crypto.randomUUID(),basis:desk.basis}))}>Record final internal prep closeout</button></>}
  </>}{pending&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>void run(()=>save(pending))}>Retry original internal closeout</button>}
 </section></details>;
}
