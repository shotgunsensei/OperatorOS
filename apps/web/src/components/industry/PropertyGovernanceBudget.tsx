'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/governance-budget';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Fund='operating'|'reserve';
type Direction='planned_inflow'|'planned_use';
type Line={id:string;fund:Fund;direction:Direction;category:string;cents:number;assumption:string|null};
type Edit=Omit<Line,'cents'|'assumption'> & {amount:string;assumption:string};
type Plan={id:string;title:string;startsOn:string;endsOn:string};
type Frozen=Plan & {revision:number;draftId:string;items:Line[];planned:Record<Fund,{plannedInflowCents:number;plannedUseCents:number}>;
  revisionReason:string|null;supersedesRevision:number|null;digest:string;approvedAt:string|null;approvalHash:string|null};
type Detail={current:Frozen;history:Array<{revision:number;approvedAt:string|null;approvalHash:string|null}>;
  canRevise:boolean;canApprove:boolean};
type Pending={id:string;path:string;body:unknown;kind:'draft'|'approve'};
const names={operating:'Operating plan',reserve:'Reserve plan',planned_inflow:'Planned inflow',planned_use:'Planned use'};
const usd=(value:number)=>'$'+Math.floor(value/100)+'.'+String(value%100).padStart(2,'0');
const errors:Record<number,string>={400:'Check the dates and both operating and reserve line amounts.',401:'Sign in again.',
  403:'Current HOA manager access is required.',404:'This plan revision is not available.',
  409:'The plan changed or requires a different eligible manager. Reload the current revision.'};
class BudgetError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
function cents(amount:string){
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(amount))return null;
  const [d,f='']=amount.split('.');
  const value=Number(d)*100+Number(f.padEnd(2,'0'));
  return Number.isInteger(value)&&value>=0&&value<=100000000?value:null;
}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new BudgetError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new BudgetError(403);
  if(!response.ok)throw new BudgetError(response.status);
  return await response.json() as T;
}
const empty=(fund:Fund):Edit=>({id:crypto.randomUUID(),fund,direction:'planned_use',category:'',amount:'',assumption:''});

/** Mount only for a current unfenced manager. Internal governance planning only. */
export default function PropertyGovernanceBudget({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [list,setList]=useState<Plan[]>([]);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [historic,setHistoric]=useState<Frozen|null>(null);
  const [editing,setEditing]=useState(false);
  const [items,setItems]=useState<Edit[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof BudgetError&&[401,403].includes(cause.status)){
          setList([]);setDetail(null);setHistoric(null);setEditing(false);setItems([]);setRetry(null);pending.current=null;
        }
        if(cause instanceof BudgetError&&[404,409].includes(cause.status)){setDetail(null);setHistoric(null);setEditing(false);}
        setError(cause instanceof BudgetError?cause.message:'Could not confirm the operation. Retry this exact request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const data=await request<{plans:Plan[]}>(tenantId,'',signal);
    if(!signal.aborted)setList(data.plans);
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[load,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const view=await request<Detail>(tenantId,ref(id),signal);
    if(!signal.aborted)setDetail(view);
  }
  function choose(id:string){setDetail(null);setHistoric(null);setEditing(false);setItems([]);if(id)void run(signal=>read(id,signal));}
  function begin(){setDetail(null);setHistoric(null);setItems([empty('operating'),empty('reserve')]);setEditing(true);}
  function change(id:string,patch:Partial<Edit>){setItems(before=>before.map(row=>row.id===id?{...row,...patch}:row));}
  function send(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof BudgetError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setEditing(false);setDetail(null);setHistoric(null);setItems([]);
      setNotice(draft.kind==='draft'?'Frozen governance plan draft saved.':'Independent planning approval recorded. Nothing was posted.');
      await read(draft.id,signal);await load(signal);
    });
  }
  const locked=busy||Boolean(retry);
  const current=detail?.current;
  function draft(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current)return;
    const data=new FormData(event.currentTarget);
    if(data.get('planning')!=='on')return;
    const lines:Line[]=[];
    for(const item of items){
      const amount=cents(item.amount.trim());
      if(amount===null){setError('Use valid planned dollar amounts with up to two decimal places.');return;}
      lines.push({id:item.id,fund:item.fund,direction:item.direction,category:item.category.trim(),cents:amount,assumption:item.assumption.trim()||null});
    }
    if(!lines.some(i=>i.fund==='reserve')||!lines.some(i=>i.fund==='operating')){setError('Include both operating and reserve plan lines.');return;}
    const planId=current?.id??crypto.randomUUID();
    send({id:planId,path:ref(planId)+'/drafts'+ref(crypto.randomUUID()),kind:'draft',body:{
      title:current?.title??String(data.get('title')??'').trim(),startsOn:current?.startsOn??String(data.get('start')??''),
      endsOn:current?.endsOn??String(data.get('end')??''),expectedRevision:current?.revision??null,
      revisionReason:String(data.get('reason')??'').trim()||null,items:lines,planningOnlyConfirmed:true,
    }});
  }
  function approve(event:FormEvent<HTMLFormElement>,plan:Frozen){
    event.preventDefault();
    if(!detail?.canApprove||pending.current||new FormData(event.currentTarget).get('planning')!=='on')return;
    send({id:plan.id,path:ref(plan.id)+'/revisions/'+plan.revision+'/approve',kind:'approve',body:{digest:plan.digest,planningOnlyConfirmed:true}});
  }
  const totals=(version:Frozen)=><div style={field}>{(['operating','reserve'] as const).map(fund=><section key={fund} style={card} aria-label={names[fund]}>
    <strong>{names[fund]}</strong><p>Planned inflows: {usd(version.planned[fund].plannedInflowCents)}</p>
    <p>Planned uses: {usd(version.planned[fund].plannedUseCents)}</p>
  </section>)}</div>;
  return <section style={card} aria-label="Internal HOA governance budget plan">
    <h2 style={{margin:0}}>Operating and reserve planning</h2>
    <p>Internal governance planning only. No actuals, balances, debt, transfers, bills, or payments.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>send(retry)}>Retry exact planning operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh plan list</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={begin}>Draft a governance plan</button>
    <label style={field}>Open governance plan<select style={{minWidth:0,width:'100%'}} value={current?.id??''}
      disabled={locked} onChange={event=>choose(event.target.value)}>
      <option value="">Select a plan</option>{list.map(row=><option key={row.id} value={row.id}>{row.title} · {row.startsOn}</option>)}
    </select></label>
    {editing&&<form style={card} key={current?.draftId??'new'} onSubmit={draft}>
      {!current&&<>
        <label style={field}>Plan title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
        <label style={field}>Plan start date<input name="start" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
        <label style={field}>Plan end date<input name="end" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
      </>}
      {current&&<label style={field}>Revision reason<textarea name="reason" rows={3} minLength={8} maxLength={300} required disabled={locked}/></label>}
      {items.map((row,index)=><fieldset key={row.id} style={field}>
        <legend>Planning line {index+1}</legend>
        <label style={field}>Fund<select value={row.fund} disabled={locked} onChange={e=>change(row.id,{fund:e.target.value as Fund})}>
          <option value="operating">Operating</option><option value="reserve">Reserve</option></select></label>
        <label style={field}>Planned direction<select value={row.direction} disabled={locked}
          onChange={e=>change(row.id,{direction:e.target.value as Direction})}>
          <option value="planned_inflow">Planned inflow</option><option value="planned_use">Planned use</option></select></label>
        <label style={field}>Category<input value={row.category} required minLength={2} maxLength={100} disabled={locked}
          onChange={e=>change(row.id,{category:e.target.value})}/></label>
        <label style={field}>Planned amount (USD)<input value={row.amount} inputMode="decimal" required disabled={locked}
          onChange={e=>change(row.id,{amount:e.target.value})}/></label>
        <label style={field}>Optional planning assumption<input value={row.assumption} maxLength={200} disabled={locked}
          onChange={e=>change(row.id,{assumption:e.target.value})}/></label>
        <button type="button" style={buttonStyles.secondary} disabled={locked||items.length<=2}
          onClick={()=>setItems(before=>before.filter(item=>item.id!==row.id))}>Remove line</button>
      </fieldset>)}
      <button type="button" style={buttonStyles.secondary} disabled={locked||items.length>=40}
        onClick={()=>setItems(before=>[...before,empty('operating')])}>Add planning line</button>
      <label><input name="planning" type="checkbox" required disabled={locked}/> These are plan assumptions only, not actual funds or an instruction to post.</label>
      <button style={buttonStyles.primary} disabled={locked}>Save frozen plan revision</button>
    </form>}
    {current&&!editing&&<section style={card} aria-label="Current governance revision">
      <h3 style={wrap}>{current.title}</h3>
      <p>Version {current.revision} · {current.startsOn} to {current.endsOn} · {current.approvedAt?'Reviewed planning only':'Frozen draft'}</p>
      {totals(current)}
      <ul style={{paddingInlineStart:18}}>{current.items.map(item=><li style={wrap} key={item.id}>
        {names[item.fund]} · {names[item.direction]} · {item.category}: {usd(item.cents)}{item.assumption&&' · '+item.assumption}
      </li>)}</ul>
      <p style={wrap}>Revision digest: {current.digest}</p>
      {current.approvalHash&&<p style={wrap}>Planning approval receipt: {current.approvalHash}</p>}
      {current.supersedesRevision&&<p style={wrap}>{current.approvedAt?'Supersedes':'Proposes superseding'} version {current.supersedesRevision}: {current.revisionReason}</p>}
      {detail?.canRevise&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>{
        setItems(current.items.map(item=>({...item,amount:usd(item.cents).slice(1),assumption:item.assumption??''})));
        setHistoric(null);setEditing(true);
      }}>Prepare next plan revision</button>}
      {detail?.canApprove&&<form style={field} onSubmit={event=>approve(event,current)}>
        <label><input name="planning" type="checkbox" required disabled={locked}/> I independently reviewed these exact planned amounts. This does not post or authorize funds.</label>
        <button style={buttonStyles.primary} disabled={locked}>Approve exact planning revision</button>
      </form>}
      {!detail?.canApprove&&!current.approvedAt&&<p>Another eligible manager must review this frozen revision.</p>}
      <section aria-label="Governance revision history">
        <h4>Revision history</h4>
        {detail?.history.map(version=><button type="button" key={version.revision} style={buttonStyles.secondary} disabled={locked}
          onClick={()=>void run(async signal=>{
            const old=await request<Frozen>(tenantId,ref(current.id)+'/revisions/'+version.revision,signal);
            if(!signal.aborted)setHistoric(old);
          })}>Open revision {version.revision}</button>)}
      </section>
    </section>}
    {historic&&<section style={card} aria-label="Historical budget revision">
      <h3>Revision {historic.revision}</h3>{totals(historic)}
      {historic.approvalHash&&<p style={wrap}>Original approval receipt: {historic.approvalHash}</p>}
    </section>}
  </section>;
}
