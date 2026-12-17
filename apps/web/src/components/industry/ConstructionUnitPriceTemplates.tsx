'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents} from './field-service-reports';

type Category='labor'|'material'|'allowance';
type Line={label:string;unit:string;category:Category;unitPriceCents:number};
type Header={templateId:string;title:string;version:number;sha256:string};
type Template=Header&{lines:Line[]};
type TemplateVersion={template:Template;versions:Header[]};
type Price={labor:number;material:number;allowance:number};
type Ledger={estimate:{id:string;status:string;version:number;prices:Price};hasMore:boolean;
  snapshots:Array<{id:string;sha256:string;packet:{templateTitle:string;templateVersion:number;appliedEstimateVersion:number;amount:number;before:Price;totals:Price}}>;};
type Editable={label:string;unit:string;category:Category;amount:string};
const card={...cardStyle,padding:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const stack={display:'grid',gap:space.sm,maxWidth:'38rem'};
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:number)=>currency.format(v/100);
const blank=():Editable=>({label:'',unit:'',category:'labor',amount:''});
const qty=(value:string)=>{
  const m=/^(0|[1-9]\d{0,6})(?:\.(\d{1,3}))?$/.exec(value.trim());
  if(!m)throw new Error('Enter a nonnegative quantity with up to three decimals.');
  const result=Number(m[1])*1000+Number((m[2]??'').padEnd(3,'0'));
  if(result>1_000_000_000)throw new Error('The quantity is too large.');
  return result;
};
const edit=(line:Line):Editable=>({...line,amount:(line.unitPriceCents/100).toFixed(2)});

export function ConstructionUnitPriceTemplates({tenantId,projectId,estimateId,canWrite,reopen}:{
  tenantId:string;projectId:string;estimateId:string;canWrite:boolean;reopen:()=>void;
}){
  const [headers,setHeaders]=useState<Header[]>();
  const [selected,setSelected]=useState<TemplateVersion>();
  const [ledger,setLedger]=useState<Ledger>();
  const [quantities,setQuantities]=useState<string[]>([]);
  const [editing,setEditing]=useState(false);
  const [title,setTitle]=useState('');
  const [lines,setLines]=useState<Editable[]>([blank()]);
  const [prior,setPrior]=useState<{id:string;version:number}>();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [working,setWorking]=useState(false);
  const [applied,setApplied]=useState(false);
  const ctrl=useRef<AbortController>();
  const pending=useRef<{key:string;id:string}>();
  const lock=useRef(false);
  const prefix='/api/modules/permit-warranty';
  const catalog=prefix+'/unit-price-templates';
  const estimates=prefix+'/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/unit-price-snapshots';
  function exact(){if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this estimate.');}
  async function api<T>(path:string,init:RequestInit={}){
    exact();
    const response=await fetch(path,{...init,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const body=await response.json();exact();
    if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'The unit-price request could not be confirmed.');
    return body as T;
  }
  useEffect(()=>{
    const c=new AbortController();ctrl.current=c;pending.current=undefined;lock.current=false;
    setHeaders(undefined);setLedger(undefined);setSelected(undefined);setQuantities([]);setEditing(false);setPrior(undefined);
    setConfirmed(false);setWorking(false);setApplied(false);setError('');setMessage('');
    async function load(){
      try{
        const get=async(path:string)=>{
          if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this estimate.');
          const response=await fetch(path,{signal:c.signal,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId}});
          const body=await response.json();
          if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not load price templates.');
          if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this estimate.');
          return body;
        };
        const [library,prices]=await Promise.all([get(catalog),get(estimates)]);
        if(!c.signal.aborted){setHeaders(library.templates);setLedger(prices);}
      }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not load price templates.');}
    }
    void load();return()=>c.abort();
  },[catalog,estimates,tenantId]);

  async function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(lock.current||!ctrl.current)return;
    const {signal}=ctrl.current;
    lock.current=true;setWorking(true);setError('');setMessage('');
    try{await fn(signal);}
    catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'The update could not be confirmed.');}
    finally{if(!signal.aborted){lock.current=false;setWorking(false);}}
  }
  function requestId(path:string,data:object){
    const key=path+JSON.stringify(data);
    if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
    return pending.current.id;
  }
  async function choose(id:string,version:number|undefined,signal:AbortSignal){
    const next=await api<TemplateVersion>(catalog+'/'+encodeURIComponent(id)+(version?'?version='+version:''),{signal});
    if(!signal.aborted){setSelected(next);setQuantities(next.template.lines.map(()=> '0'));setConfirmed(false);}
  }
  function start(template?:Template){
    setPrior(template?{id:template.templateId,version:template.version}:undefined);
    setTitle(template?.title??'');setLines(template?template.lines.map(edit):[blank()]);setEditing(true);
  }
  function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!canWrite)return;
    void run(async signal=>{
      const path=prior?catalog+'/'+prior.id+'/versions':catalog;
      const data={title:title.trim(),lines:lines.map(l=>({label:l.label.trim(),unit:l.unit.trim(),category:l.category,
        unitPriceCents:Number(estimateDollarsToCents(l.amount))})),...(prior?{expectedVersion:prior.version}:{})};
      const result=await api<{template:Template}>(path,{signal,method:'POST',body:JSON.stringify({...data,requestId:requestId(path,data)})});
      if(signal.aborted)return;
      pending.current=undefined;setEditing(false);setPrior(undefined);
      const library=await api<{templates:Header[]}>(catalog,{signal});
      if(signal.aborted)return;
      setHeaders(library.templates);
      await choose(result.template.templateId,result.template.version,signal);
      if(!signal.aborted)setMessage('Template version '+result.template.version+' saved. Earlier versions were not changed.');
    });
  }
  function apply(){
    if(!canWrite||!confirmed||!selected||ledger?.estimate.status!=='draft')return;
    void run(async signal=>{
      const {template}=selected,data={templateId:template.templateId,templateVersion:template.version,templateSha256:template.sha256,
        expectedEstimateVersion:ledger.estimate.version,quantitiesMilli:quantities.map(qty)};
      await api(estimates,{signal,method:'POST',body:JSON.stringify({...data,requestId:requestId(estimates,data)})});
      if(signal.aborted)return;
      pending.current=undefined;setConfirmed(false);setApplied(true);setMessage('Versioned prices applied to this estimate draft. Nothing was sent or contracted.');
      const next=await api<Ledger>(estimates,{signal});if(!signal.aborted)setLedger(next);
    });
  }
  function change(i:number,field:keyof Editable,value:string){
    setLines(old=>old.map((l,n)=>i===n?{...l,[field]:value}:l));
  }
  const summary=ledger?.estimate.prices;
  let preview:number|undefined;
  if(selected){
    try{
      const sum=selected.template.lines.reduce((total,line,i)=>total+(BigInt(line.unitPriceCents)*BigInt(qty(quantities[i]??'0'))+500n)/1000n,0n);
      if(sum>0n&&sum<=999_999_999n)preview=Number(sum);
    }catch{/* Invalid quantities remain editable; the server price is authoritative. */}
  }
  return <section aria-label="Reusable unit-price templates" style={card}>
    <h4>Reusable unit-price templates</h4>
    <p>Choose an exact saved version and quantities to price an estimate draft. Each line rounds to the nearest cent. Nothing here submits an estimate or represents a contracted price.</p>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {canWrite&&headers&&<button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>start()}>New unit-price template</button>}
    {!!headers?.length&&<label>Saved template <select value={selected?.template.templateId??''} disabled={working}
      onChange={e=>void run(signal=>choose(e.target.value,undefined,signal))}>
      <option value="" disabled>Choose a template</option>{headers.map(h=><option key={h.templateId} value={h.templateId}>{h.title}</option>)}</select></label>}
    {selected&&<>
      <label>Exact template version <select value={selected.template.version} disabled={working}
        onChange={e=>void run(signal=>choose(selected.template.templateId,Number(e.target.value),signal))}>
        {selected.versions.map(h=><option key={h.version} value={h.version}>Version {h.version}</option>)}</select></label>
      {canWrite&&selected.versions[0]?.version===selected.template.version&&<button type="button" style={buttonStyles.secondary}
        disabled={working} onClick={()=>start(selected.template)}>Draft a new template version</button>}
      <ol>{selected.template.lines.map((l,i)=><li key={i}>
        <strong>{l.label}</strong> · {money(l.unitPriceCents)} per {l.unit} · {l.category}
        {ledger?.estimate.status==='draft'&&canWrite&&<label style={{display:'block'}}> Quantity for {l.label}
          <input aria-label={'Quantity for '+l.label} inputMode="decimal" value={quantities[i]??'0'} onChange={e=>{
            setConfirmed(false);setQuantities(prev=>prev.map((n,index)=>index===i?e.target.value:n));
          }}/></label>}
      </li>)}</ol>
      {canWrite&&ledger?.estimate.status==='draft'&&<>
        {preview!==undefined&&<p>Draft price preview: {money(preview)}</p>}
        {summary&&<p>Current draft: {money(summary.labor)} labor · {money(summary.material)} materials · {money(summary.allowance)} allowance</p>}
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Replace these three draft pricing categories with the exact selected template quantities.</label>
        <button type="button" style={buttonStyles.secondary} disabled={!confirmed||working||preview===undefined} onClick={apply}>Apply selected prices to draft</button>
      </>}
    </>}
    {editing&&<form style={stack} onSubmit={save}>
      <h5>{prior?'New immutable version':'New reusable template'}</h5>
      <label>Template title <input value={title} onChange={e=>setTitle(e.target.value)} minLength={2} maxLength={160} required/></label>
      {lines.map((l,i)=><fieldset key={i} style={{...stack,minWidth:0}}>
        <legend>Unit-price line {i+1}</legend>
        <label>Line label <input aria-label={'Line '+(i+1)+' label'} value={l.label} onChange={e=>change(i,'label',e.target.value)} maxLength={120} required/></label>
        <label>Unit <input aria-label={'Line '+(i+1)+' unit'} value={l.unit} onChange={e=>change(i,'unit',e.target.value)} maxLength={40} required/></label>
        <label>Price category <select aria-label={'Line '+(i+1)+' category'} value={l.category} onChange={e=>change(i,'category',e.target.value)}>
          <option value="labor">Labor</option><option value="material">Materials</option><option value="allowance">Allowance</option></select></label>
        <label>Unit price (USD) <input aria-label={'Line '+(i+1)+' unit price'} value={l.amount} inputMode="decimal" onChange={e=>change(i,'amount',e.target.value)} required/></label>
        {lines.length>1&&<button type="button" style={buttonStyles.secondary} onClick={()=>setLines(old=>old.filter((_,n)=>i!==n))}>Remove line {i+1}</button>}
      </fieldset>)}
      <button type="button" style={buttonStyles.secondary} disabled={lines.length>=18||working} onClick={()=>setLines(old=>[...old,blank()])}>Add price line</button>
      <button type="submit" style={buttonStyles.secondary} disabled={working}>Save immutable template version</button>
      <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setEditing(false)}>Cancel editing</button>
    </form>}
    {applied&&<button type="button" style={buttonStyles.secondary} onClick={reopen}>Open refreshed estimate card</button>}
    {ledger&&<><h5>Price snapshots for this exact estimate</h5>
      {!ledger.snapshots.length&&<p>No versioned unit prices have been applied.</p>}
      <ol>{ledger.snapshots.map(entry=><li key={entry.id}>
        <strong>{entry.packet.templateTitle} · Version {entry.packet.templateVersion}</strong>
        <p>Applied draft version {entry.packet.appliedEstimateVersion} · {money(entry.packet.amount)} · {summary&&['labor','material','allowance'].every(
          k=>summary[k as Category]===entry.packet.totals[k as Category])?'matches current recorded pricing':'historical pricing snapshot'}</p>
      </li>)}</ol>
      {ledger.hasMore&&<p>Showing the most recent 20 price snapshots.</p>}
    </>}
  </section>;
}
