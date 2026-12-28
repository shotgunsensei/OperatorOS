'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Source={caseId:string;title:string;unitId:string;revision:number;decisionHash:string;decidedOn:string};
type Officer={id:string;name:string};
type Row={title:string;directive:string;inspectorId:string;dueOn:string};
type Draft={requestId:string;source:Source;rows:Row[]};
type Receipt=Row&{id:string;caseId:string;unitId:string;sourceRevision:number;sourceHash:string;initialDue:string;nextDue:string|null;state:string};
const root='/api/modules/hoa-property-management/architectural-conditions/plans/';
const field={display:'grid',gap:4,minWidth:0} as const;
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const blank=():Row=>({title:'',directive:'',inspectorId:'',dueOn:''});
class Refused extends Error{}
export default function PropertyArcConditionPlan({tenantId,sources,officers,disabled,onSaved}:{tenantId:string;sources:Source[];officers:Officer[];disabled:boolean;onSaved:()=>void}){
  const [selected,setSelected]=useState('');
  const [rows,setRows]=useState<Row[]>([blank(),blank()]);
  const [confirm,setConfirm]=useState(false);
  const [pending,setPending]=useState<Draft|null>(null);
  const [saved,setSaved]=useState<Receipt[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  const source=sources.find(row=>row.caseId===selected);
  const locked=disabled||busy||!!pending;
  function change(index:number,key:keyof Row,value:string){
    setRows(all=>all.map((row,i)=>i===index?{...row,[key]:value}:row));setConfirm(false);setSaved([]);
  }
  async function commit(draft:Draft){
    if(current.current||disabled)return;
    const controller=new AbortController();current.current=controller;setBusy(true);setError('');setSaved([]);setPending(draft);
    try{
      if(getActiveTenantId()!==tenantId)throw new Refused('Select the correct organization.');
      const res=await fetch(root+encodeURIComponent(draft.requestId),{method:'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
        headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({caseId:draft.source.caseId,revision:draft.source.revision,
          decisionHash:draft.source.decisionHash,conditions:draft.rows,internalOnlyConfirmed:true})});
      if(getActiveTenantId()!==tenantId)throw new Refused('Organization changed.');
      if([400,401,403,404,409].includes(res.status))throw new Refused('The exact source, scopes, dates, or independent inspectors did not qualify. Review the current recommendation.');
      if(!res.ok)throw new Error('The plan response was not confirmed.');
      const receipt=await res.json() as {requestId:string;conditions:Receipt[]};
      if(receipt.requestId!==draft.requestId||!Array.isArray(receipt.conditions)||receipt.conditions.length!==draft.rows.length||
        new Set(receipt.conditions.map(row=>row.id)).size!==draft.rows.length||
        !receipt.conditions.every((row,index)=>row.id&&row.caseId===draft.source.caseId&&row.unitId===draft.source.unitId&&
          row.sourceRevision===draft.source.revision&&row.sourceHash===draft.source.decisionHash&&
          row.title===draft.rows[index].title&&row.directive===draft.rows[index].directive&&row.inspectorId===draft.rows[index].inspectorId&&
          row.initialDue===draft.rows[index].dueOn))
        throw new Error('The response did not match the complete inspection plan.');
      if(controller.signal.aborted)return;
      setSaved(receipt.conditions);setPending(null);setConfirm(false);setRows([blank(),blank()]);onSaved();
    }catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof Refused)setPending(null);
        setError(cause instanceof Refused?cause.message:'Could not confirm all saved conditions. Retry the exact same plan; no new request ID will be created.');
      }
    }finally{if(current.current===controller){current.current=null;setBusy(false);}}
  }
  function submit(e:FormEvent){
    e.preventDefault();if(!source||!confirm||locked)return;
    const normalized=rows.map(row=>({...row,title:row.title.trim(),directive:row.directive.trim()}));
    if(new Set(normalized.map(row=>row.title.toLowerCase())).size!==normalized.length){setError('Each condition needs a distinct title.');return;}
    void commit({requestId:crypto.randomUUID(),source,rows:normalized});
  }
  return <section style={card} aria-label="Architectural multi-condition inspection plan">
    <h3 style={{margin:0}}>Plan multiple independent inspections</h3><p>Schedule 2–5 distinct internal conditions from one exact recommendation. Every condition is recorded together or none is. No legal approval or resident notice.</p>
    {error&&<p role="alert">{error}</p>}{busy&&<p role="status">Recording the inspection plan.</p>}
    {saved.length>0&&<div role="status"><strong>{saved.length} internal conditions recorded.</strong>
      <ul style={{overflowWrap:'anywhere'}}>{saved.map(row=><li key={row.id}>{row.title} · Original due {row.initialDue}</li>)}</ul></div>}
    <form style={field} onSubmit={submit}>
      <label style={field}>Inspection plan source<select required value={selected} disabled={locked}
        onChange={e=>{setSelected(e.currentTarget.value);setConfirm(false);setSaved([]);}}>
        <option value="">Choose exact recommended version</option>{sources.map(row=><option key={row.caseId} value={row.caseId}>{row.title} · v{row.revision}</option>)}</select></label>
      {source&&<small style={{overflowWrap:'anywhere'}}>Unit {source.unitId} · Decision receipt {source.decisionHash}</small>}
      {rows.map((row,index)=><fieldset key={index} style={{...field,border:'1px solid currentColor',padding:space.sm,margin:0}} disabled={locked}>
        <legend>Condition {index+1}</legend>
        <label style={field}>Condition {index+1} title<input style={{minWidth:0}} value={row.title} minLength={4} maxLength={120} required onChange={e=>change(index,'title',e.target.value)}/></label>
        <label style={field}>Condition {index+1} scope<textarea style={{minWidth:0}} value={row.directive} minLength={8} maxLength={600} rows={3} required onChange={e=>change(index,'directive',e.target.value)}/></label>
        <label style={field}>Condition {index+1} inspector<select required value={row.inspectorId} onChange={e=>change(index,'inspectorId',e.target.value)}>
          <option value="">Choose independent officer</option>{officers.map(officer=><option key={officer.id} value={officer.id}>{officer.name}</option>)}</select></label>
        <label style={field}>Condition {index+1} due<input type="date" style={{minWidth:0}} min={source?.decidedOn} required value={row.dueOn} onChange={e=>change(index,'dueOn',e.target.value)}/></label>
        {rows.length>2&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setRows(all=>all.filter((_,i)=>i!==index));setConfirm(false);}}>Remove condition {index+1}</button>}
      </fieldset>)}
      <button type="button" disabled={locked||rows.length>=5} style={buttonStyles.secondary} onClick={()=>{setRows(all=>[...all,blank()]);setConfirm(false);}}>Add another condition</button>
      <label><input type="checkbox" checked={confirm} disabled={locked} required onChange={e=>setConfirm(e.currentTarget.checked)}/> I reviewed every condition, inspector, due date and exact recommendation. Internal only.</label>
      {pending?<button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>void commit(pending)}>Retry exact inspection plan</button>:
        <button disabled={locked||!source||!confirm} style={buttonStyles.primary}>Record complete inspection plan</button>}
    </form>
  </section>;
}
