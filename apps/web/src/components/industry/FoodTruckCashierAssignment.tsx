'use client';
import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterCashierReview,type FoodRegisterCashierAssignmentInput} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box',color:semantic.text,background:semantic.bg} satisfies CSSProperties;
type Pending={commandId:string;input:FoodRegisterCashierAssignmentInput};
export default function FoodTruckCashierAssignment({tenant,station,updated}:{tenant:string;station:string;updated:()=>void}){
 const [review,setReview]=useState<FoodRegisterCashierReview|null>(null),[roster,setRoster]=useState<{id:string;name:string}[]>([]),[next,setNext]=useState<string|null>(null);
 const [cashier,setCashier]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),current=()=>getActiveTenantId()===tenant;
 async function load(after?:string){if(lock.current||pending||!current())return;lock.current=true;setBusy(true);setNotice('');
  if(!after){setReview(null);setCashier('');setReason('');setConfirmed(false);setRoster([]);}
  try{const [r,p]=await Promise.all([api.cashierAssignmentReview(tenant,station),api.cashiers(tenant,after)]);
   if(!current()||r.id!==station||!Number.isSafeInteger(r.revision)||after&&(!review||r.revision!==review.revision||r.cashierId!==review.cashierId||r.activeDrawer!==review.activeDrawer))throw Error();
   setReview(r);setRoster(old=>[...new Map([...(after?old:[]),...p.cashiers].map(x=>[x.id,x])).values()]);setNext(p.nextCursor);
  }catch{setReview(null);setNotice('Could not verify the exact station, drawer status and eligible cashiers. Review again.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Pending){if(lock.current||!current()||!navigator.onLine)return;lock.current=true;setBusy(true);setNotice('');
  try{const r=await api.reassignCashier(tenant,station,m.commandId,m.input);
   if(!current()||r.stationId!==station||r.commandId!==m.commandId||r.revision!==m.input.expectedRevision+1||
    r.input.expectedCashierId!==m.input.expectedCashierId||r.input.cashierId!==m.input.cashierId||r.input.reason!==m.input.reason)throw Error();
   setPending(null);setReview(null);setCashier('');setReason('');setConfirmed(false);setNotice('Next-shift cashier assigned. Existing drawer, sealed history, sales and kitchen assignments were not transferred.');
   updated();
  }catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['REGISTER_STATION_CONFLICT','REGISTER_STATION_HAS_OPEN_DRAWER','REGISTER_CASHIER_NOT_FOUND'].includes(code)){setPending(null);setReview(null);setNotice('No reassignment confirmed. Recheck the drawer, station and cashier eligibility.');}
   else setNotice('Assignment outcome could not be confirmed. Keep this form open and retry the original reference.');}
  finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!review||review.activeDrawer||pending||busy||!confirmed||!roster.some(x=>x.id===cashier)||cashier===review.cashierId||reason.trim().length<3)return;
  const m={commandId:crypto.randomUUID(),input:{expectedCashierId:review.cashierId,expectedRevision:review.revision,cashierId:cashier,reason:reason.trim(),reviewed:true as const}};
  setPending(m);void persist(m);}
 return <details><summary>Assign the next shift cashier</summary><section aria-label="Next shift cashier" style={panel}>
  <h3 style={{margin:0}}>Assign the next shift cashier</h3><p>Change the cashier for this existing station only after its drawer is closed. This does not grant module access or transfer cash or prior receipts.</p>
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy} onClick={()=>void persist(pending)}>Retry original cashier reassignment</button>:<>
   <button type="button" style={button} disabled={busy} onClick={()=>void load()}>Review station and eligible cashiers</button>
   {review&&<><strong>{review.label}</strong><p>Current cashier: {review.cashierId?roster.find(x=>x.id===review.cashierId)?.name??'Current assigned cashier':'Unassigned'}</p>
    {review.activeDrawer?<p role="status">An open drawer must be closed and reconciled by its cashier before a new cashier can be assigned.</p>:
     <form onSubmit={submit} style={{display:'grid',gap:8}}>
      {next&&<button type="button" style={button} disabled={busy} onClick={()=>void load(next)}>Load more eligible cashiers</button>}
      <label>Next cashier<select style={field} value={cashier} required disabled={busy} onChange={e=>{setCashier(e.target.value);setConfirmed(false);}}><option value="">Choose cashier</option>{roster.filter(x=>x.id!==review.cashierId).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Internal shift handoff reason<textarea style={field} required minLength={3} maxLength={240} value={reason} disabled={busy} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the closed drawer and next cashier assignment.</label>
      <button style={{...buttonStyles.primary,minHeight:44}} disabled={busy||!confirmed||!cashier||reason.trim().length<3}>Assign reviewed next shift cashier</button>
     </form>}</>}
   </>}
 </section></details>;
}
