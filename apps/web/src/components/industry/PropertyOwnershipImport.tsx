'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Choice={id:string;name:string};
type Directory={units:Choice[];principals:Choice[]};
type Row={transferId:string;unitId:string;ownerAccountId:string;effectiveOn:string};
type Reviewed=Row&{unitName:string;ownerName:string;expectedPriorId:string|null;priorEffectiveOn:string|null};
type Receipt={id:string;unitId:string;ownerAccountId:string;effectiveOn:string;recordedAt:string;priorId:string|null};
const root='/api/modules/hoa-property-management/primary-owner-ledger/imports';
const header='unit,owner,effectiveOn';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',minWidth:0} as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function exactDate(value:string){
  const day=new Date(value+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(day.valueOf())&&
    day.toISOString().slice(0,10)===value&&value>='2000-01-01'&&value<='2099-12-31';
}
// Small bounded RFC-style CSV reader. Quotes may enclose commas and escaped
// quotes; malformed quoting is rejected rather than silently shifting columns.
function csv(text:string){
  const records:string[][]=[];let row:string[]=[];let cell='';let quoted=false;let closed=false;
  const endCell=()=>{row.push(cell.trim());cell='';closed=false;};
  const endRow=()=>{endCell();if(row.some(value=>value!==''))records.push(row);row=[];};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=ch;continue;}
    if(ch===','){endCell();continue;}
    if(ch==='\r'||ch==='\n'){if(ch==='\r'&&text[i+1]==='\n')i++;endRow();continue;}
    if(closed){if(ch===' '||ch==='\t')continue;throw new Error('Unexpected characters after a quoted CSV field.');}
    if(ch==='"'){if(cell.trim())throw new Error('Quote CSV fields from their beginning.');cell='';quoted=true;continue;}
    cell+=ch;
  }
  if(quoted)throw new Error('Close the quoted CSV field.');
  endRow();return records;
}
function parse(text:string,directory:Directory):Row[]{
  if(text.length>20000)throw new Error('Keep this import below 20,000 characters.');
  const [head,...rows]=csv(text.replace(/^\uFEFF/,''));
  if(head?.join(',')!==header||!rows.length||rows.length>20)throw new Error('Use the header unit,owner,effectiveOn and 1–20 data rows.');
  function choice(value:string,choices:Choice[],label:string,line:number){
    const matches=choices.filter(item=>item.id.toLowerCase()===value.toLowerCase()||item.name.trim()===value);
    if(matches.length!==1)throw new Error(`Row ${line}: select one exact authorized ${label} by name or ID.`);
    return matches[0].id;
  }
  const taken=new Set<string>();
  return rows.map((row,index)=>{
    const line=index+2;
    if(row.length!==3||!exactDate(row[2]))throw new Error(`Row ${line}: use three fields and a valid YYYY-MM-DD effective date.`);
    const unitId=choice(row[0],directory.units,'unit',line);
    if(taken.has(unitId))throw new Error(`Row ${line}: each unit may appear once per import.`);
    taken.add(unitId);
    return {transferId:crypto.randomUUID(),unitId,ownerAccountId:choice(row[1],directory.principals,'owner account',line),effectiveOn:row[2]};
  });
}
class ImportError extends Error{
  constructor(readonly status:number){super(({
    400:'Check the import rows and source confirmation.',
    401:'Sign in again.',403:'Current HOA manager access is required.',
    404:'One or more selected units or accounts are no longer available.',
    409:'An import row changed, is already recorded under another reference, or is not a later distinct designation. Nothing new was recorded. Review the current unit timelines before re-previewing.',
  } as Record<number,string>)[status]??'Could not confirm the import.');}
}
async function request<T>(tenantId:string,preview:boolean,body:unknown,signal:AbortSignal):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new ImportError(403);
  const response=await fetch(root+(preview?'/preview':''),{method:preview?'POST':'PUT',credentials:'same-origin',
    cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(getActiveTenantId()!==tenantId)throw new ImportError(403);
  if(!response.ok)throw new ImportError(response.status);
  return await response.json() as T;
}
function sameRow(a:Row,b:Row){
  return a.transferId===b.transferId&&a.unitId===b.unitId&&a.ownerAccountId===b.ownerAccountId&&a.effectiveOn===b.effectiveOn;
}
export default function PropertyOwnershipImport({tenantId,directory,disabled,onLocked,onCommitted,onOpen,onDenied}:{
  tenantId:string;directory:Directory;disabled:boolean;onLocked:(locked:boolean)=>void;onCommitted:()=>void;
  onOpen:(unitId:string,effectiveOn:string)=>void;onDenied:()=>void;
}){
  const [text,setText]=useState(header+'\n');
  const [preview,setPreview]=useState<Reviewed[]|null>(null);
  const [pending,setPending]=useState<Reviewed[]|null>(null);
  const [receipts,setReceipts]=useState<Receipt[]|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>{onLocked(busy||Boolean(pending));return ()=>onLocked(false);},[busy,pending,onLocked]);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  const locked=disabled||busy||Boolean(pending);
  function change(value:string){setText(value);setPreview(null);setConfirmed(false);setReceipts(null);setError('');}
  function addRow(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked)return;
    const form=new FormData(event.currentTarget);
    const unit=String(form.get('unit')??''),owner=String(form.get('owner')??''),date=String(form.get('date')??'');
    if(!unit||!owner||!exactDate(date))return;
    change(text.trimEnd()+'\n'+[unit,owner,date].join(',')+'\n');
  }
  function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');
    void(async()=>{try{await fn(controller.signal);}catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof ImportError&&[401,403].includes(cause.status))onDenied();
        setError(cause instanceof Error?cause.message:'Could not confirm the import.');
      }
    }finally{if(active.current===controller){active.current=null;setBusy(false);}}})();
  }
  function review(){
    if(locked)return;
    setPreview(null);setConfirmed(false);setReceipts(null);
    run(async signal=>{
      const rows=parse(text,directory);
      const result=await request<{rows:Reviewed[]}>(tenantId,true,{rows},signal);
      if(signal.aborted)return;
      if(!Array.isArray(result.rows)||result.rows.length!==rows.length||result.rows.some((row,index)=>
        !sameRow(row,rows[index])||typeof row.unitName!=='string'||typeof row.ownerName!=='string'||
        (row.expectedPriorId!==null&&(!uuid.test(row.expectedPriorId)||!row.priorEffectiveOn||!exactDate(row.priorEffectiveOn)))||
        (row.expectedPriorId===null&&row.priorEffectiveOn!==null)))
        throw new Error('The preview did not match the submitted records. Review again.');
      setPreview(result.rows);
    });
  }
  function save(rows:Reviewed[]){
    if(disabled||active.current)return;
    setPending(rows);
    run(async signal=>{
      try{
        const bodyRows=rows.map(({transferId,unitId,ownerAccountId,effectiveOn,expectedPriorId})=>
          ({transferId,unitId,ownerAccountId,effectiveOn,expectedPriorId}));
        const result=await request<{events:Receipt[]}>(tenantId,false,{rows:bodyRows,sourceConfirmed:true},signal);
        if(signal.aborted)return;
        if(!Array.isArray(result.events)||result.events.length!==rows.length||result.events.some((receipt,index)=>
          (receipt.id!==rows[index].transferId||receipt.unitId!==rows[index].unitId||
            receipt.ownerAccountId!==rows[index].ownerAccountId||receipt.effectiveOn!==rows[index].effectiveOn||
            receipt.priorId!==rows[index].expectedPriorId)))throw new Error('The saved receipts did not match. Retry this exact import to reconcile its outcome.');
        setPending(null);setReceipts(result.events);setPreview(null);setConfirmed(false);setText(header+'\n');onCommitted();
      }catch(cause){
        if(!signal.aborted&&cause instanceof ImportError&&[400,401,403,404,409].includes(cause.status)){
          setPending(null);setPreview(null);setConfirmed(false);
        }
        throw cause;
      }
    });
  }
  const name=(choices:Choice[],id:string)=>choices.find(item=>item.id===id)?.name??'Previously selected account or unit';
  return <section aria-label="Import dated ownership designations" style={card}>
    <h3 style={{margin:0}}>Import dated ownership designations</h3>
    <p>Paste up to 20 distinct units from a CSV, matching active in-tenant unit and account names or IDs. Review every date and prior receipt before saving. This does not establish legal title, change occupants or access, post balances, or send notices.</p>
    <form style={card} onSubmit={addRow}>
      <h4 style={{margin:0}}>Add a row using verified choices</h4>
      <label style={field}>Import unit<select name="unit" required disabled={locked} style={{maxWidth:'100%'}}>
        <option value="">Select a unit</option>{directory.units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label style={field}>Import owner account<select name="owner" required disabled={locked} style={{maxWidth:'100%'}}>
        <option value="">Select an account</option>{directory.principals.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <label style={field}>Import effective date<input name="date" type="date" min="2000-01-01" max="2099-12-31" required disabled={locked}/></label>
      <button type="submit" style={buttonStyles.secondary} disabled={locked}>Add row to import</button>
    </form>
    <label style={field}>Ownership CSV<textarea rows={6} value={text} disabled={locked} spellCheck={false} maxLength={20000}
      onChange={event=>change(event.target.value)} style={{boxSizing:'border-box',width:'100%',minWidth:0}}/></label>
    <small>Header: unit,owner,effectiveOn. Dates use YYYY-MM-DD; quote names containing commas. Use IDs when a name is ambiguous.</small>
    <button type="button" disabled={locked} style={buttonStyles.secondary} onClick={review}>Preview import</button>
    {busy&&<p role="status">Checking import…</p>}{error&&<p role="alert" style={wrap}>{error}</p>}
    {pending&&<div style={card}><p>The original import may have been recorded. Do not enter a replacement batch; retry these exact references to recover the original outcomes.</p>
      <button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>save(pending)}>Retry exact import</button></div>}
    {preview&&!pending&&<section aria-label="Review ownership import" style={card}>
      <h4 style={{margin:0}}>Review {preview.length} designation{preview.length===1?'':'s'}</h4>
      {preview.map(row=><div key={row.transferId} style={card}>
        <strong style={wrap}>{row.unitName}</strong><span style={wrap}>{row.ownerName} · Effective {row.effectiveOn}</span>
        <span style={wrap}>Prior: {row.expectedPriorId??'Initial designation'}{row.priorEffectiveOn?' · '+row.priorEffectiveOn:''}</span>
      </div>)}
      <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={locked}/> I verified all unit, owner, date and prior designation records against the association's source records.</label>
      <button type="button" disabled={locked||!confirmed} onClick={()=>save(preview)} style={buttonStyles.primary}>Record reviewed import</button>
    </section>}
    {receipts&&<section aria-label="Ownership import receipts" style={card}>
      <h4 style={{margin:0}}>Confirmed {receipts.length} recorded designation{receipts.length===1?'':'s'}</h4>
      {receipts.map(receipt=><div key={receipt.id} style={card}>
        <strong style={wrap}>{name(directory.units,receipt.unitId)}</strong>
        <span style={wrap}>{name(directory.principals,receipt.ownerAccountId)} · {receipt.effectiveOn}</span>
        <span style={wrap}>Receipt: {receipt.id}</span>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>onOpen(receipt.unitId,receipt.effectiveOn)}>Open designation timeline</button>
      </div>)}
    </section>}
  </section>;
}
