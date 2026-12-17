'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { buttonStyles, cardStyle, space } from '@/lib/design-tokens';
import { getActiveTenantId } from '@/lib/auth';
import { CHURCH_ROSTER_FILE_LIMIT, guessChurchRosterColumns, mapChurchRosterCsv, parseChurchRosterCsv, planChurchRoster,
  type ChurchRosterColumns, type ChurchRosterProposal, type ChurchRosterRow } from '../../../../../packages/sdk/src/church-roster-import.js';

type Counts={added:number;existing:number;repeated:number};
type Preview=Counts & {rows:ChurchRosterProposal[];previewDigest:string};
type Pending=Preview & {mapped:ChurchRosterRow[];requestId:string};
type Receipt=Counts & {requestId:string};
const base='/api/modules/church-ops/industry-operations/roster-import';
const emptyColumns:ChurchRosterColumns={name:null,team:null};
const actions={add:'Add to roster',existing:'Existing; no change',repeated:'Repeated in file; skip'};
const sameCounts=(a:Counts,b:Counts)=>a.added===b.added&&a.existing===b.existing&&a.repeated===b.repeated;

function checkedPreview(outcome:Preview,mapped:ChurchRosterRow[]):Preview|null {
  if(typeof outcome?.previewDigest!=='string'||!/^[a-f0-9]{64}$/.test(outcome.previewDigest)||
     !Array.isArray(outcome.rows)||outcome.rows.length!==mapped.length)return null;
  // The signed server can see existing roster entries. Locally we can still
  // verify the exact file order, names, teams and repeat positions.
  const expected=planChurchRoster(mapped,[]);
  const rows:ChurchRosterProposal[]=[];
  const counts:Counts={added:0,existing:0,repeated:0};
  for(const [index,local] of expected.entries()){
    const actual=outcome.rows[index];
    if(!actual||actual.name!==local.name||actual.team!==local.team)return null;
    const action=actual.action;
    if(local.action==='repeated'?action!=='repeated':action!=='add'&&action!=='existing')return null;
    rows.push({name:local.name,team:local.team,action});
    counts[action==='add'?'added':action]++;
  }
  return sameCounts(outcome,counts)?{...counts,rows,previewDigest:outcome.previewDigest}:null;
}

class RequestError extends Error {
  constructor(readonly code:string,message:string){super(message);}
}
async function submit<T>(tenantId:string,path:string,body:unknown):Promise<T> {
  if(getActiveTenantId()!==tenantId)throw new Error('Select this organization again before importing.');
  const response=await fetch(base+path,{
    method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(body),
  });
  const result=await response.json();
  if(!response.ok)throw new RequestError(typeof result?.code==='string'?result.code:'',
    typeof result?.error==='string'?result.error:'Could not finish the roster request.');
  if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Reopen the roster to verify what saved.');
  return result as T;
}

export default function ChurchRosterImport({tenantId,canManage,disabled,onComplete}:{
  tenantId:string;canManage:boolean;disabled:boolean;onComplete:()=>void;
}) {
  const [csv,setCsv]=useState<ReturnType<typeof parseChurchRosterCsv>|null>(null);
  const [columns,setColumns]=useState<ChurchRosterColumns>(emptyColumns);
  const [pending,setPending]=useState<Pending|null>(null);
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const busy=useRef(false);
  const fileInput=useRef<HTMLInputElement>(null);

  async function run(job:()=>Promise<void>) {
    if(busy.current||!canManage||disabled)return;
    busy.current=true;setWorking(true);setError('');
    try {await job();}
    catch(error) {
      if(error instanceof RequestError&&error.code==='CHURCH_ROSTER_PREVIEW_STALE')setPending(null);
      setError(error instanceof Error?error.message:'The import could not be confirmed.');
    } finally {busy.current=false;setWorking(false);}
  }
  function readFile(event:ChangeEvent<HTMLInputElement>) {
    const file=event.currentTarget.files?.[0];
    setCsv(null);setPending(null);setReceipt(null);setColumns(emptyColumns);setError('');
    if(!file)return;
    void run(async()=>{
      if(file.size>CHURCH_ROSTER_FILE_LIMIT)throw new Error('Choose a CSV no larger than 64 KB.');
      const parsed=parseChurchRosterCsv(await file.text());
      setCsv(parsed);setColumns(guessChurchRosterColumns(parsed.headers));
    });
  }
  function changeColumn(which:keyof ChurchRosterColumns,value:string) {
    setPending(null);setError('');
    setColumns(previous=>({...previous,[which]:value===''?null:Number(value)}));
  }
  async function preview() {
    if(!csv||columns.name===null||columns.team===null)return;
    const mapped=mapChurchRosterCsv(csv,{name:columns.name,team:columns.team});
    setPending(null);
    const outcome=checkedPreview(await submit<Preview>(tenantId,'/preview',{rows:mapped}),mapped);
    if(!outcome)throw new Error('The preview response could not be verified. Check the mapped columns and preview again.');
    setPending({...outcome,mapped,requestId:crypto.randomUUID()});
  }
  async function confirm() {
    if(!pending?.added)return;
    try {
      const result=await submit<{receipt:Receipt}>(tenantId,'/commit',{
        rows:pending.mapped,requestId:pending.requestId,previewDigest:pending.previewDigest,
      });
      if(result?.receipt?.requestId!==pending.requestId||!sameCounts(result.receipt,pending))
        throw new Error('The receipt did not match this review.');
      setReceipt({requestId:pending.requestId,added:pending.added,existing:pending.existing,repeated:pending.repeated});
      setPending(null);setCsv(null);setColumns(emptyColumns);
      if(fileInput.current)fileInput.current.value='';
      onComplete();
    } catch(error) {
      if(error instanceof RequestError)throw error;
      throw new Error('Could not confirm the result. Keep this review open and retry Confirm import to check the same batch.');
    }
  }

  if(!canManage)return null;
  return <details style={{ ...cardStyle, padding:space.md,overflowWrap:'anywhere' }}>
    <summary>Import volunteer roster CSV</summary>
    <p>Review up to 100 rows. Only volunteer names and teams are sent for preview. Existing records, including inactive volunteers, are not changed.</p>
    <label>Roster CSV <input ref={fileInput} type="file" accept=".csv,text/csv" disabled={disabled||working} onChange={readFile}/></label>
    {csv&&<div style={{display:'grid',gap:space.sm,marginBlock:space.sm}}>
      {(['name','team'] as const).map(key=><label key={key}>{key==='name'?'Volunteer name column':'Team column'} <select
        value={columns[key]??''} disabled={disabled||working} onChange={event=>changeColumn(key,event.target.value)}>
        <option value="">Choose column</option>
        {csv.headers.map((header,index)=><option key={index} value={index}>{header || 'Blank header'} (column {index+1})</option>)}
      </select></label>)}
      <button type="button" style={buttonStyles.secondary} disabled={disabled||working||columns.name===null||columns.team===null||columns.name===columns.team}
        onClick={()=>void run(preview)}>Preview roster import</button>
    </div>}
    {working&&<p role="status">Checking roster…</p>}
    {error&&<p role="alert">{error}</p>}
    {pending&&<section aria-label="Roster import preview">
      <h4>Review import before saving</h4>
      <p>{pending.added} new · {pending.existing} existing · {pending.repeated} repeated in file. Nothing has been added yet.</p>
      <ul>{pending.rows.map((row,index)=><li key={index}>{row.name} · {row.team} · {actions[row.action]}</li>)}</ul>
      {pending.added>0&&<button type="button" style={buttonStyles.primary}
        disabled={disabled||working} onClick={()=>void run(confirm)}>Confirm import</button>}
    </section>}
    {receipt&&<p role="status">Imported {receipt.added} volunteers. Left {receipt.existing} existing and skipped {receipt.repeated} repeated rows.</p>}
  </details>;
}
