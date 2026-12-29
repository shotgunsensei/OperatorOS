'use client';

import { useEffect,useRef,useState,type CSSProperties,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';

const section={...cardStyle,display:'grid',gap:10,padding:'clamp(12px, 3vw, 18px)',minWidth:0} satisfies CSSProperties;
const input={boxSizing:'border-box',width:'100%',minHeight:44,border:'1px solid '+semantic.border,
  borderRadius:6,padding:8,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:46} satisfies CSSProperties;
type Cashier={id:string;name:string};
function message(error:unknown) {
  if(error&&typeof error==='object'&&'error' in error&&typeof error.error==='string')return error.error;
  return 'The station setup could not be confirmed. Retry using the same details.';
}
export default function FoodTruckRegisterSetup({tenant,created}:{tenant:string;created:(id:string,label:string)=>void}) {
  const [page,setPage]=useState<Cashier[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [shown,setShown]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [label,setLabel]=useState('');
  const [cashier,setCashier]=useState('');
  const [attempt,setAttempt]=useState<{id:string;label:string;cashier:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [next,setNext]=useState<{after?:string}|null>(null);
  const writing=useRef(false);
  useEffect(()=>{
    if(!next)return;
    const controller=new AbortController();
    const load=async()=>{
      let marker=next.after, results:Cashier[]=[];
      let more:string|null=null;
      // Some early pages can have only read-only members. Examine several
      // bounded pages per interaction, with explicit continuation if needed.
      for(let i=0;i<4;i++){
        const result=await api.cashiers(tenant,marker,controller.signal);
        results=result.cashiers;more=result.nextCursor;
        if(more&&more===marker)throw new Error('Cashier list could not be loaded.');
        if(results.length||!more)break;
        marker=more;
      }
      if(!controller.signal.aborted){
        setPage(rows=>[...new Map([...rows,...results].map(x=>[x.id,x])).values()]);
        setCursor(more);
      }
    };
    void load().catch(e=>{if(!controller.signal.aborted)setError(message(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[tenant,next]);
  const load=(after?:string)=>{setError('');setLoading(true);setNext({after});};
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(writing.current||!label.trim()||!cashier||getActiveTenantId()!==tenant||!navigator.onLine)return;
    const cmd=attempt??{id:crypto.randomUUID(),label:label.trim(),cashier};
    writing.current=true;setBusy(true);setAttempt(cmd);setError('');setStatus('');
    try{
      const station=await api.createStation(tenant,cmd.id,cmd.label,cmd.cashier);
      if(getActiveTenantId()!==tenant||station.id!==cmd.id||station.label!==cmd.label||station.cashierId!==cmd.cashier)throw Error('The original station setup response could not be confirmed.');
      setAttempt(null);setLabel('');setCashier('');
      setStatus('Station '+station.label+' created.');
      created(station.id,station.label);
    }catch(error){
      if(error&&typeof error==='object'&&'code' in error&&
        (error.code==='REGISTER_CASHIER_NOT_FOUND'||error.code==='REGISTER_INVALID_STATION_COMMAND'))setAttempt(null);
      setError(message(error));
    }finally{writing.current=false;setBusy(false);}
  }
  if(!shown)return <div><button type="button" style={btn} onClick={()=>{setShown(true);load();}}>Set up a register station</button></div>;
  return <form style={section} aria-label="Station setup" onSubmit={e=>void submit(e)}>
    <h3 style={{margin:0}}>New register station</h3>
    <p style={{margin:0}}>A station assignment does not grant access to Food Truck Ops.</p>
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
    {loading&&<p role="status">Loading eligible cashiers…</p>}
    {!loading&&!page.length&&!cursor&&!error&&<p>No write-enabled cashiers found.</p>}
    <label>Station name<input style={input} required maxLength={100} value={label} disabled={busy||!!attempt} onChange={e=>setLabel(e.target.value)}/></label>
    <label>Assigned cashier<select style={input} required disabled={busy||!!attempt||!page.length} value={cashier} onChange={e=>setCashier(e.target.value)}>
      <option value="">Choose a cashier</option>{page.map(user=><option key={user.id} value={user.id}>{user.name}</option>)}
    </select></label>
    {cursor&&<div><button type="button" style={btn} disabled={loading||busy} onClick={()=>load(cursor)}>Load more cashiers</button></div>}
    {error&&!loading&&!page.length&&<div><button type="button" style={btn} onClick={()=>load()}>Reload cashiers</button></div>}
    <div><button style={btn} disabled={busy||!label.trim()||!cashier}>{attempt?'Retry station setup':'Create station'}</button></div>
  </form>;
}
