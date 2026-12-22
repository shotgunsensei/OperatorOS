'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {checkSplitJournalDraft,MAX_JOURNAL_LINES} from './property-journal-draft';

type Scope={tenantId:string;sessionIdentity:string;role:'preparer'|'reviewer'};
type Source={packetId:string;revision:number;fundId:'operating'|'reserve';periodId:string;chartVersion:number;accounts:readonly string[]};
type Props={scope:Scope;currentScope:()=>Scope|null;source?:Source};
type Line={accountId:string;side:'debit'|'credit';cents:number};
type Snapshot=Omit<Source,'accounts'>&{proposalId:string;balancedCents:number;lines:Line[]};
type Receipt=Snapshot&{state:'reviewed-not-posted'|'historical-not-posted';requestId:string};
type Field={label:string;amount:string};
type Pending={path:string;kind:'prepare'|'review';body:object;requestId:string;target?:Snapshot};
const endpoint='/api/modules/hoa-property-management/industry-operations/journal-review';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const same=(a:Scope|null,b:Scope)=>a?.tenantId===b.tenantId&&a.sessionIdentity===b.sessionIdentity&&a.role===b.role;
const empty=():Field=>({label:'',amount:''});
const size='min-h-11 rounded-lg border border-slate-400 px-3 py-2 focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50';
const money=(amount:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(amount/100);
function snapshot(value:unknown,reference:string):value is Snapshot{
  if(!value||typeof value!=='object')return false;
  const item=value as Snapshot;
  if(item.proposalId!==reference||!uuid(item.packetId)||!Number.isInteger(item.revision)||item.revision<1||
    !Number.isInteger(item.chartVersion)||item.chartVersion<1||!['operating','reserve'].includes(item.fundId)||
    typeof item.periodId!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(item.periodId)||!Array.isArray(item.lines)||
    !item.lines.every(line=>line&&['debit','credit'].includes(line.side)&&Number.isSafeInteger(line.cents)&&
      line.cents>0&&line.cents<=999_999_999&&typeof line.accountId==='string'&&/^[\w-]{1,60}$/.test(line.accountId)))return false;
  const rows=(side:Line['side'])=>item.lines.filter(line=>line.side===side)
    .map(line=>({fund:item.fundId,label:line.accountId,amount:(line.cents/100).toFixed(2)}));
  const check=checkSplitJournalDraft(rows('debit'),rows('credit'));
  return check.ok&&check.amountCents===item.balancedCents;
}
function receipt(value:unknown,reference:string):value is Receipt{
  if(!snapshot(value,reference))return false;
  const result=value as Receipt;
  return uuid(result.requestId)&&['reviewed-not-posted','historical-not-posted'].includes(result.state);
}
const sameSnapshot=(a:Snapshot,b:Snapshot)=>a.proposalId===b.proposalId&&a.packetId===b.packetId&&a.revision===b.revision&&
  a.fundId===b.fundId&&a.periodId===b.periodId&&a.chartVersion===b.chartVersion&&a.balancedCents===b.balancedCents&&
  a.lines.length===b.lines.length&&a.lines.every((row,index)=>row.accountId===b.lines[index].accountId&&row.side===b.lines[index].side&&row.cents===b.lines[index].cents);

// Fixture-only surface. Real authority is checked by the signed API on every
// request; this component displays only the supplied scoped pilot catalog.
export function PropertyJournalReviewPilot(props:Props){
  if(!same(props.currentScope(),props.scope))return null;
  const {scope,source}=props;
  return <Journal key={JSON.stringify([scope.tenantId,scope.sessionIdentity,scope.role,source])} {...props}/>;
}
function Journal({scope,currentScope,source}:Props){
  const title=useId(), abort=useRef<AbortController|null>(null);
  const [rows,setRows]=useState({debit:[empty()],credit:[empty()]});
  const [ref,setRef]=useState('');
  const [saved,setSaved]=useState<string>();
  const [view,setView]=useState<Snapshot>();
  const [record,setRecord]=useState<Receipt>();
  const [pending,setPending]=useState<Pending>();
  const [status,setStatus]=useState('');
  const [working,setWorking]=useState(false);
  useEffect(()=>()=>abort.current?.abort(),[]);
  const locked=working||!!pending;
  async function request(path:string,signal:AbortSignal,body?:object){
    if(!same(currentScope(),scope)||signal.aborted)throw new Error();
    const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
      headers:{'X-Tenant-Id':scope.tenantId,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!same(currentScope(),scope)||signal.aborted)throw new Error();
    if([400,401,403,404,409].includes(response.status))return null;
    if(!response.ok)throw new Error();
    const data=await response.json();
    if(!same(currentScope(),scope)||signal.aborted)throw new Error();
    return data;
  }
  async function run(task:(signal:AbortSignal)=>Promise<void>){
    if(abort.current||!same(currentScope(),scope))return;
    const controller=new AbortController();abort.current=controller;setWorking(true);setStatus('');
    try{await task(controller.signal);}
    catch{if(!controller.signal.aborted&&same(currentScope(),scope))
      setStatus('Could not confirm the result. Nothing is resent automatically.');}
    finally{abort.current=null;if(!controller.signal.aborted)setWorking(false);}
  }
  function submit(command:Pending){
    void run(async signal=>{
      setPending(command);
      const result=await request(command.path,signal,command.body);
      if(result===null){setPending(undefined);setView(undefined);setStatus('This exact proposal is unavailable. Reopen its current record before taking action.');return;}
      if(command.kind==='prepare'){
        const item=result.proposal;
        const expected=command.body as {packetId:string;revision:number};
        if(!uuid(item?.proposalId)||item.packetId!==expected.packetId||item.revision!==expected.revision||item.requestId!==command.requestId)throw new Error();
        setRef(item.proposalId);setSaved(item.proposalId);setRows({debit:[empty()],credit:[empty()]});
        setStatus('Balanced proposal saved for independent review. Nothing posted.');
      }else{
        const target=command.target;
        if(!target||!receipt(result.receipt,target.proposalId)||!sameSnapshot(result.receipt,target)||
          result.receipt.requestId!==command.requestId||result.receipt.state!=='reviewed-not-posted')throw new Error();
        setRecord(result.receipt);setView(undefined);setStatus('Independent review recorded. Nothing posted.');
      }
      setPending(undefined);
    });
  }
  function prepare(){
    if(!source)return;
    const both=(side:'debit'|'credit')=>rows[side].map(row=>({...row,fund:source.fundId}));
    const valid=checkSplitJournalDraft(both('debit'),both('credit'));
    if(!valid.ok){setStatus(valid.error);return;}
    const lines=(['debit','credit'] as const).flatMap(side=>rows[side].map(row=>{
      const [units,fraction='']=row.amount.trim().split('.');
      return {accountId:row.label,side,cents:Number(units)*100+Number(fraction.padEnd(2,'0'))};
    }));
    if(lines.some(line=>!source.accounts.includes(line.accountId)))return setStatus('Select an account from the current chart.');
    const {packetId,revision,fundId,periodId,chartVersion}=source,requestId=crypto.randomUUID();
    submit({kind:'prepare',path:'',requestId,body:{requestId,packetId,revision,fundId,periodId,chartVersion,lines,confirmed:true}});
  }
  function reopen(){
    const exact=ref.trim().toLowerCase();setView(undefined);setRecord(undefined);
    if(!uuid(exact))return setStatus('Enter the full proposal reference.');
    void run(async signal=>{
      const result=await request('/'+exact,signal);
      if(receipt(result?.receipt,exact)){
        setRecord(result.receipt);setStatus('Saved review reopened.');
      }else if(scope.role==='reviewer'&&snapshot(result?.preview,exact)){
        setView(result.preview);setStatus('Exact proposal loaded for independent review.');
      }else setStatus('This proposal is not available for review.');
    });
  }
  const displayed=record??view;
  return <section aria-labelledby={title} aria-busy={working} className="max-w-xl space-y-4 rounded-xl border p-4">
    <p>HOA &amp; Small Property · Private pilot</p><h2 id={title} className="text-xl font-semibold">Journal proposal review</h2>
    <p>This records a review only. It never posts an entry, moves funds, or closes a period.</p>
    {source&&scope.role==='preparer'&&!saved&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();prepare();}}>
      <p>{source.fundId} fund · {source.periodId} · chart {source.chartVersion}</p>
      {(['debit','credit'] as const).map(side=><fieldset key={side} className="min-w-0 space-y-2">
        <legend>{side==='debit'?'Debit':'Credit'}</legend>
        {rows[side].map((row,index)=>{
          const label=(side==='debit'?'Debit':'Credit')+' '+(index+1);
          const change=(key:keyof Field,value:string)=>setRows(all=>({...all,[side]:all[side].map((line,i)=>i===index?{...line,[key]:value}:line)}));
          return <div key={index} className="grid gap-2 sm:grid-cols-2">
            <label>{label} account<select className={size+' w-full'} disabled={locked} value={row.label} onChange={e=>change('label',e.target.value)}>
              <option value="">Choose account</option>{source.accounts.map(account=><option key={account}>{account}</option>)}
            </select></label>
            <label>{label} amount (USD)<input className={size+' w-full'} inputMode="decimal" autoComplete="off" maxLength={10}
              disabled={locked} value={row.amount} onChange={e=>change('amount',e.target.value)}/></label>
          </div>;
        })}
        <button type="button" className={size} disabled={locked||rows[side].length>=MAX_JOURNAL_LINES}
          onClick={()=>setRows(all=>({...all,[side]:[...all[side],empty()]}))}>Add {side} line</button>{' '}
        {rows[side].length>1&&<button type="button" className={size} disabled={locked}
          onClick={()=>setRows(all=>({...all,[side]:all[side].slice(0,-1)}))}>Remove last {side} line</button>}
      </fieldset>)}
      <button className={size} disabled={locked}>Save balanced proposal</button>
    </form>}
    {saved&&<p>Give the proposal reference to the reviewer: <code className="break-all">{saved}</code></p>}
    <form className="space-y-2" onSubmit={e=>{e.preventDefault();reopen();}}>
      <label className="block">Proposal reference<input className={size+' block w-full'} value={ref} maxLength={36} disabled={locked}
        onChange={e=>{setRef(e.target.value);setView(undefined);setRecord(undefined);setStatus('');}}/></label>
      <button className={size} disabled={locked}>Open exact proposal</button>
    </form>
    {displayed&&<section aria-label="Exact proposal" className="space-y-2 rounded-lg border p-3">
      <h3>{record?(record.state==='historical-not-posted'?'Historical review · not posted':'Reviewed · not posted'):'Pending independent review'}</h3>
      <p>{displayed.fundId} fund · {displayed.periodId} · chart {displayed.chartVersion} · source revision {displayed.revision}</p>
      <ul>{displayed.lines.map(line=><li key={line.accountId}>{line.side} · {line.accountId} · {money(line.cents)}</li>)}</ul>
      <p>{money(displayed.balancedCents)} on each side.</p>
      {view&&!record&&<button type="button" className={size} disabled={locked} onClick={()=>{
        const requestId=crypto.randomUUID();
        submit({kind:'review',path:'/'+view.proposalId+'/review',target:view,requestId,
          body:{requestId,packetId:view.packetId,revision:view.revision,confirmed:true}});
      }}>Confirm review without posting</button>}
    </section>}
    {pending&&!working&&<button type="button" className={size} onClick={()=>submit(pending)}>Retry this exact submission</button>}
    <p role="status" aria-live="polite">{working?'Checking the exact proposal…':status}</p>
  </section>;
}
