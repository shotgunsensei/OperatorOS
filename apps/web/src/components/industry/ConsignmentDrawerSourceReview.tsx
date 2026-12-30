'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {sameSealedDrawer,type SealedDrawerPin} from './consignment-drawer-proof-pin';
import ConsignmentDrawerHandoff from './ConsignmentDrawerHandoff';
import ConsignmentCashJournal from './ConsignmentCashJournal';
const pane={...cardStyle,padding:space.sm,minWidth:0,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const path='/api/modules/consignment/industry-operations/drawer-source-review';
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:number)=>usd.format(v/100);
type Archive={shiftOn:string;closedOn:string;openingCents:number;recordedCashCents:number;expectedCents:number;
  countedCents:number;varianceCents:number;receiptCount:number;receiptDigest?:string;cashDropCount?:number;cashDropCents?:number};
type Closed={id:string;version:number;archive:Archive|null};
type List={records:Closed[];nextOffset:number|null};
type Proof={archive:Closed;proof:{status:'verified'|'archive_unavailable'|'shift_unavailable'|'sources_missing'|'source_mismatch'|'source_limit';
  foundCount:number;receiptCount:number|null;missingCount:number|null;nextOffset:number|null;
  lines:Array<{id:string;recordedOn:string;tenderReference:string|null;cents:number}>;
}};
const labels={verified:'Original retained cash receipt IDs, amounts, and any confirmed custody drops match the seal.',
  archive_unavailable:'Original archive facts are incomplete.',shift_unavailable:'Original drawer opening or shift facts are incomplete.',
  sources_missing:'Fewer retained cash receipts were found than the close sealed.',
  source_mismatch:'Retained sources do not match the original sealed facts.',
  source_limit:'Retained sources exceed the verification limit. No partial proof is shown.'};
const pageSize=20;
const isDigest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function sameListedClose(expected:Closed,actual:Closed|undefined){
  if(!actual||actual.id!==expected.id||actual.version!==expected.version)return false;
  const a=expected.archive,b=actual.archive;
  if(!a)return b===null;
  return !!b&&isDigest(b.receiptDigest)&&a.shiftOn===b.shiftOn&&a.closedOn===b.closedOn&&
    a.openingCents===b.openingCents&&a.recordedCashCents===b.recordedCashCents&&a.expectedCents===b.expectedCents&&
    a.countedCents===b.countedCents&&a.varianceCents===b.varianceCents&&a.receiptCount===b.receiptCount&&a.cashDropCount===b.cashDropCount&&a.cashDropCents===b.cashDropCents;
}
function validProofPage({archive,proof}:Proof,offset:number){
  if(!proof||!Object.hasOwn(labels,proof.status)||!Array.isArray(proof.lines))return false;
  if(proof.status!=='verified')return proof.lines.length===0&&proof.nextOffset===null;
  const facts=archive.archive;
  if(!facts||!Number.isInteger(facts.receiptCount)||facts.receiptCount<0||facts.receiptCount>5000||
    proof.receiptCount!==facts.receiptCount||proof.foundCount!==facts.receiptCount||proof.missingCount!==0||
    offset>Math.max(0,facts.receiptCount-1)||proof.lines.length!==Math.min(pageSize,facts.receiptCount-offset)||
    proof.nextOffset!==(facts.receiptCount>offset+pageSize?offset+pageSize:null))return false;
  return new Set(proof.lines.map(line=>line?.id)).size===proof.lines.length&&proof.lines.every(line=>
    typeof line?.id==='string'&&line.id.length>0&&line.recordedOn===facts.shiftOn&&Number.isSafeInteger(line.cents)&&line.cents>=0&&
    (line.tenderReference===null||typeof line.tenderReference==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{2,89}$/.test(line.tenderReference)));
}
async function local<T>(tenantId:string,tail:string,signal:AbortSignal){
  if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop before opening its drawer archive.');
  const res=await fetch(path+tail,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',redirect:'error',signal});
  const data=await res.json();
  if(getActiveTenantId()!==tenantId)throw new Error('The shop changed. Reopen the drawer archive.');
  if(!res.ok)throw new Error(typeof data.error==='string'?data.error:'Could not verify retained receipts.');
  return data as T;
}
export default function ConsignmentDrawerSourceReview({tenantId,exact}:{tenantId:string;exact?:SealedDrawerPin}){
  const [page,setPage]=useState<List|null>(null),[result,setResult]=useState<Proof|null>(null),[selected,setSelected]=useState('');
  const [archiveOffset,setArchiveOffset]=useState(0),[lineOffset,setLineOffset]=useState(0);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const current=useRef<AbortController|null>(null);
  const establishedDigest=useRef<string|null>(null);
  const proofTitle=useRef<HTMLHeadingElement>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  useEffect(()=>{if(result)proofTitle.current?.focus();},[result]);
  async function request<T>(tail:string,received:(value:T)=>void){
    current.current?.abort();
    const ctl=new AbortController();current.current=ctl;setBusy(true);setError('');
    try{const data=await local<T>(tenantId,tail,ctl.signal);if(!ctl.signal.aborted)received(data);}
    catch(e){if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'Could not review closed drawer sources.');}
    finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  function load(offset:number){
    establishedDigest.current=null;setResult(null);setPage(null);setSelected('');
    void request<List>('?offset='+offset,value=>{setArchiveOffset(offset);setPage(value);});
  }
  const close=page?.records.find(record=>record.id===selected);
  function detail(offset:number){
    const target=exact??close;
    if(!target)return;
    setResult(null);
    void request<Proof>('/'+encodeURIComponent(target.id)+'?version='+target.version+'&offset='+offset,value=>{
      if((exact?!sameSealedDrawer(exact,value?.archive):!close||!sameListedClose(close,value?.archive))||
        (establishedDigest.current!==null&&value?.archive?.archive?.receiptDigest!==establishedDigest.current)||
        !validProofPage(value,offset))
        throw new Error('The response did not match this exact close. Receipt evidence was withheld.');
      establishedDigest.current=value.archive.archive?.receiptDigest??null;
      setLineOffset(offset);setResult(value);
    });
  }
  const archive=result?.archive.archive;
  const Panel=exact?'section':'details';
  return <Panel style={pane} aria-label={exact?'Exact drawer source evidence':undefined}>
    {exact?<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>detail(0)}>Verify receipts for this sealed variance</button>:<>
      <summary>Review original receipts for a closed drawer</summary>
      <p>Compare one rotated close with the exact cash receipts it sealed. This review does not change the count, contact a provider or certify a bank deposit.</p>
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>load(0)}>Load recent closed drawers</button>
    </>}
    {busy&&<p role="status">Checking original drawer evidence.</p>}{error&&<p role="alert">{error}</p>}
    {page&&<>
      {!page.records.length&&<p>No closed drawers found.</p>}
      {!!page.records.length&&<form aria-label="Verify retained drawer receipts" style={pane}
        onSubmit={(e:FormEvent)=>{e.preventDefault();detail(0);}}>
        <label>Closed drawer <select value={selected} required disabled={busy} style={{maxWidth:'100%'}}
          onChange={e=>{establishedDigest.current=null;setSelected(e.target.value);setResult(null);setError('');}}>
          <option value="">Choose a closed drawer</option>
          {page.records.map(close=><option key={close.id} value={close.id}>{close.archive?
            close.archive.closedOn+' UTC · '+money(close.archive.countedCents)+' counted · '+close.id.slice(-6):
            'Incomplete archive · '+close.id.slice(-6)}</option>)}
        </select></label>
        <button style={buttonStyles.primary} disabled={!close||busy}>Verify original cash receipts</button>
      </form>}
      {archiveOffset>0&&<button style={buttonStyles.secondary} disabled={busy} onClick={()=>load(Math.max(0,archiveOffset-pageSize))}>Newer closed drawers</button>}
      {page.nextOffset!==null&&<button style={buttonStyles.secondary} disabled={busy} onClick={()=>load(page.nextOffset!)}>Older closed drawers</button>}
    </>}
    {result&&<section aria-label="Sealed drawer receipt proof" style={pane}>
      <h3 ref={proofTitle} tabIndex={-1}>Sealed drawer receipt proof</h3>
      {archive&&<ul>
        <li>Opening float: {money(archive.openingCents)}</li><li>Recorded cash: {money(archive.recordedCashCents)}</li>
        {archive.cashDropCount!==undefined&&<li>Confirmed custody drops: {money(archive.cashDropCents??0)} · {archive.cashDropCount} bag(s)</li>}
        <li>Expected at close: {money(archive.expectedCents)}</li><li>Actually counted: {money(archive.countedCents)}</li>
        <li>Over or short: {money(archive.varianceCents)}</li>
      </ul>}
      <p>{labels[result.proof.status]}</p>
      {result.proof.receiptCount!==null&&<p>{result.proof.receiptCount} originally sealed · {result.proof.foundCount} retained sources found</p>}
      {!!result.proof.missingCount&&<p>At least {result.proof.missingCount} fewer sources than sealed. The seal does not identify the missing receipt.</p>}
      {result.proof.status==='verified'&&archive&&archive.receiptDigest&&
        <ConsignmentCashJournal key={tenantId+':'+result.archive.id+':'+result.archive.version+':'+archive.receiptDigest}
          tenantId={tenantId} closeId={result.archive.id} closeVersion={result.archive.version}
          archive={{...archive,receiptDigest:archive.receiptDigest}}/>}
      {result.proof.status==='verified'&&archive&&archive.receiptDigest&&<ConsignmentDrawerHandoff key={tenantId+':'+result.archive.id+':'+result.archive.version+':handoff'} tenantId={tenantId} closeId={result.archive.id} closeVersion={result.archive.version} receiptDigest={archive.receiptDigest}/>}
      {result.proof.status==='verified'&&<><p>{result.proof.lines.length?('Showing receipts '+(lineOffset+1)+'–'+(lineOffset+result.proof.lines.length)+' of '+result.proof.receiptCount+'.'):'This drawer sealed no cash receipts.'}</p><ul>
        {result.proof.lines.map(line=><li key={line.id}>{line.recordedOn} UTC · {money(line.cents)} · {
          line.tenderReference??'Reference withheld (not display-safe)'} <small>Original receipt {line.id}</small></li>)}
      </ul></>}
      {lineOffset>0&&<button disabled={busy} style={buttonStyles.secondary} onClick={()=>detail(Math.max(0,lineOffset-pageSize))}>Previous receipts</button>}
      {result.proof.nextOffset!==null&&<button disabled={busy} style={buttonStyles.secondary} onClick={()=>detail(result.proof.nextOffset!)}>Next receipts</button>}
    </section>}
  </Panel>;
}
