'use client';

import {useEffect,useId,useRef,useState} from 'react';

type Scope={tenantId:string;sessionIdentity:string;role:'preparer'|'reviewer'};
type Props={scope:Scope;currentScope:()=>Scope|null};
type MoneyRow={cash:string;checks:string};
type Count={state:'count-matches'|'tender-mismatch';batchVersion:1;fundCount:number;
  expectedCashCents:number;expectedCheckCents:number;countedCashCents:number;countedCheckCents:number;
  cashVarianceCents:number;checkVarianceCents:number};
type Receipt={batchId:string;requestId:string;recordedAt:string;result:Count};
type Preview={batchId:string;version:1;fundCount:number};
type Submission={kind:'prepare';requestId:string;allocations:{slot:number;cashCents:number;checkCents:number}[]} |
 {kind:'review';requestId:string;batchId:string;cashCents:number;checkCents:number};

const endpoint='/api/modules/church-ops/industry-operations/giving-review';
const max=999_999_999;
const blank=()=>({cash:'',checks:''});
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const wholeCents=(value:number)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
const fundCount=(value:number)=>Number.isInteger(value)&&value>=1&&value<=100;
const same=(a:Scope|null,b:Scope)=>a?.tenantId===b.tenantId&&a.sessionIdentity===b.sessionIdentity&&a.role===b.role;
function toCents(text:string){
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(text)) return null;
  const [units,fraction='']=text.split('.');
  return Number(units)*100+Number(fraction.padEnd(2,'0'));
}
const dollars=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const variance=(value:number)=>value===0?'Matches':dollars(Math.abs(value))+(value<0?' short':' over');
const button='min-h-11 rounded-lg border border-slate-400 px-4 py-2 focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50';
const field='min-h-11 w-full rounded-lg border border-slate-400 bg-transparent px-3';

function exactReceipt(value:unknown,id:string):value is Receipt{
  if(!value||typeof value!=='object')return false;
  const {batchId,requestId,recordedAt,result}=value as Partial<Receipt>;
  if(batchId!==id || !uuid(requestId) || typeof recordedAt!=='string' || !Number.isFinite(Date.parse(recordedAt)) ||
    !result || result.batchVersion!==1 || !fundCount(result.fundCount))return false;
  const {expectedCashCents,expectedCheckCents,countedCashCents,countedCheckCents,cashVarianceCents,checkVarianceCents}=result;
  return [expectedCashCents,expectedCheckCents,countedCashCents,countedCheckCents].every(wholeCents) &&
    cashVarianceCents===countedCashCents-expectedCashCents && checkVarianceCents===countedCheckCents-expectedCheckCents &&
    result.state===(cashVarianceCents===0&&checkVarianceCents===0?'count-matches':'tender-mismatch');
}

// Only mounted by an isolated fixture; role props are display only. No
// customer routing, browser storage, network retries, or background writes.
export function ChurchGivingReviewPilot(props:Props){
  const {scope}=props;
  if(!same(props.currentScope(),scope))return null;
  return <GivingSession key={JSON.stringify([scope.tenantId,scope.sessionIdentity,scope.role])} {...props}/>;
}
function GivingSession({scope,currentScope}:Props){
  const title=useId(), abort=useRef<AbortController|null>(null);
  const [rows,setRows]=useState<MoneyRow[]>([blank()]);
  const [count,setCount]=useState<MoneyRow>(blank);
  const [reference,setReference]=useState('');
  const [prepared,setPrepared]=useState<string>();
  const [preview,setPreview]=useState<Preview>();
  const [receipt,setReceipt]=useState<Receipt>();
  const [working,setWorking]=useState(false);
  const [pending,setPending]=useState<Submission>();
  const [status,setStatus]=useState('');
  useEffect(()=>()=>abort.current?.abort(),[]);
  const blocked=working||!!pending;

  async function call(path:string,signal:AbortSignal,body?:object){
    if(!same(currentScope(),scope)||signal.aborted)throw new Error();
    const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',
      cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':scope.tenantId,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!response.ok)throw new Error();
    const found=await response.json();
    if(!same(currentScope(),scope)||signal.aborted)throw new Error();
    return found;
  }
  async function run(task:(signal:AbortSignal)=>Promise<void>){
    if(abort.current||!same(currentScope(),scope))return;
    const control=new AbortController();
    abort.current=control;setWorking(true);setStatus('');
    try{await task(control.signal);}
    catch{if(!control.signal.aborted && same(currentScope(),scope))
      setStatus('Could not confirm the result. Nothing will be resubmitted automatically.');}
    finally{abort.current=null;if(!control.signal.aborted)setWorking(false);}
  }

  function submit(command:Submission){
    void run(async signal=>{
      setPending(command);
      const base={requestId:command.requestId,confirmed:true};
      if(command.kind==='prepare'){
        const result=await call('',signal,{...base,allocations:command.allocations});
        const saved=result.receipt;
        if(!uuid(saved?.batchId)||saved.version!==1||saved.requestId!==command.requestId)throw new Error();
        setPrepared(saved.batchId);setReference(saved.batchId);setRows([blank()]);setReceipt(undefined);
        setStatus('Batch saved. Give the reference to the assigned reviewer.');
      }else{
        const result=await call('/'+command.batchId+'/review',signal,
          {...base,version:1,cashCents:command.cashCents,checkCents:command.checkCents});
        const saved=result.receipt;
        if(!exactReceipt(saved,command.batchId)||saved.requestId!==command.requestId||
          saved.result.countedCashCents!==command.cashCents||saved.result.countedCheckCents!==command.checkCents)throw new Error();
        setReceipt(saved);setPreview(undefined);setCount(blank());
        setStatus(saved.result.state==='count-matches'?'Independent review saved. Counts match.':'Independent review saved. Differences need follow-up.');
      }
      setPending(undefined);
    });
  }
  function prepare(){
    const evidence=rows.map(({cash,checks},index)=>({slot:index+1,cashCents:toCents(cash),checkCents:toCents(checks)}));
    if(!evidence.every((line):line is {slot:number;cashCents:number;checkCents:number}=>
      line.cashCents!==null&&line.checkCents!==null))return setStatus('Enter both amounts for each fund. Use 0 when there is none.');
    if(evidence.reduce((total,line)=>total+line.cashCents+line.checkCents,0)>max)return setStatus('The batch is above the pilot limit.');
    submit({kind:'prepare',requestId:crypto.randomUUID(),allocations:evidence});
  }
  function find(){
    const id=reference.trim().toLowerCase();
    setPreview(undefined);setReceipt(undefined);setCount(blank());
    if(!uuid(id))return setStatus('Enter the complete batch reference.');
    void run(async signal=>{
      const result=await call('/'+id,signal);
      if(exactReceipt(result.receipt,id)){
        setReceipt(result.receipt);setStatus('Saved review reopened.');
      }else if(scope.role==='reviewer'&&result.preview?.batchId===id&&result.preview.version===1&&fundCount(result.preview.fundCount)){
        setPreview(result.preview);setStatus('Batch found. Enter the amounts you counted independently.');
      }else throw new Error();
    });
  }
  function review(){
    if(!preview)return;
    const cashCents=toCents(count.cash),checkCents=toCents(count.checks);
    if(cashCents===null||checkCents===null||cashCents+checkCents>max)return setStatus('Enter both counted amounts. Use 0 when there is none.');
    submit({kind:'review',requestId:crypto.randomUUID(),batchId:preview.batchId,cashCents,checkCents});
  }
  const inputs=(amounts:MoneyRow,change:(key:keyof MoneyRow,value:string)=>void)=>(
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {(['cash','checks'] as const).map(key=><label key={key} className="block">
        <span>{key==='cash'?'Cash (USD)':'Checks (USD)'}</span>
        <input type="text" inputMode="decimal" maxLength={10} autoComplete="off" className={field}
          disabled={blocked} value={amounts[key]} onChange={event=>change(key,event.target.value)}/>
      </label>)}
    </div>
  );
  return <section aria-labelledby={title} aria-busy={working} className="max-w-xl space-y-4 rounded-xl border p-4">
    <header><p className="text-sm">Church Ops · Private pilot</p>
      <h2 id={title} className="text-xl font-semibold">Giving batch review</h2>
      <p>Use anonymous totals only. This does not move money, confirm a bank deposit, or post to a ledger.</p>
    </header>
    {scope.role==='preparer'&&!prepared&&<form className="space-y-3" onSubmit={event=>{event.preventDefault();prepare();}}>
      {rows.map((row,index)=><fieldset key={index} className="space-y-2">
        <legend>Fund {index+1}</legend>
        {inputs(row,(key,value)=>setRows(prev=>prev.map((item,i)=>i===index?{...item,[key]:value}:item)))}
      </fieldset>)}
      <button className={button} type="button" disabled={blocked||rows.length>=100}
        onClick={()=>setRows(prev=>[...prev,blank()])}>Add numbered fund</button>{' '}
      {rows.length>1&&<button className={button} type="button" disabled={blocked}
        onClick={()=>setRows(prev=>prev.slice(0,-1))}>Remove last fund</button>}{' '}
      <button className={button} disabled={blocked}>Save batch for review</button>
    </form>}
    {prepared&&<p>Reference to share with the reviewer: <code className="break-all">{prepared}</code></p>}
    <form onSubmit={event=>{event.preventDefault();find();}} className="space-y-2">
      <label className="block">Batch reference<input className={field} maxLength={36} value={reference}
        disabled={blocked} autoComplete="off" spellCheck={false} onChange={event=>{
          setReference(event.target.value);setPreview(undefined);setReceipt(undefined);setCount(blank());setStatus('');
        }}/></label>
      <button className={button} disabled={blocked}>{scope.role==='reviewer'?'Find exact batch':'Reopen saved review'}</button>
    </form>
    {preview&&<form className="space-y-2" onSubmit={event=>{event.preventDefault();review();}}>
      <p>{preview.fundCount} numbered fund {preview.fundCount===1?'allocation':'allocations'} · revision {preview.version}</p>
      <p>Enter your own count. The prepared amounts stay hidden until you submit.</p>
      {inputs(count,(key,value)=>setCount(prev=>({...prev,[key]:value})))}
      <button className={button} disabled={blocked}>Confirm independent count</button>
    </form>}
    {pending&&!working&&<button className={button} type="button" onClick={()=>submit(pending)}>Retry this exact submission</button>}
    {receipt&&<section className="space-y-2 rounded-lg border p-3" aria-label="Saved review">
      <h3 className="font-semibold">{receipt.result.state==='count-matches'?'Counts match':'Counts differ'}</h3>
      <dl>
        <dt>Cash</dt><dd>{dollars(receipt.result.countedCashCents)} counted / {dollars(receipt.result.expectedCashCents)} prepared · {variance(receipt.result.cashVarianceCents)}</dd>
        <dt>Checks</dt><dd>{dollars(receipt.result.countedCheckCents)} counted / {dollars(receipt.result.expectedCheckCents)} prepared · {variance(receipt.result.checkVarianceCents)}</dd>
      </dl>
      <p className="text-sm">Recorded <time dateTime={receipt.recordedAt}>{new Date(receipt.recordedAt).toLocaleString()}</time></p>
    </section>}
    <p role="status" aria-live="polite" className="text-sm">{working?'Checking the exact batch…':status}</p>
  </section>;
}
