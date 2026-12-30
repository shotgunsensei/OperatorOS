'use client';
import PropertyGovernanceReview from './PropertyGovernanceReview';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import PropertyArcDecisionRound from './PropertyArcDecisionRound';
import PropertyArcStaffWithdrawal from './PropertyArcStaffWithdrawal';
import PropertyArcRoutingRound from './PropertyArcRoutingRound';
import PropertyResidentArcIntake from './PropertyResidentArcIntake';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/architectural-review';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Choice={id:string;name:string};
type Guideline={documentId:string;title:string;revision:number;digest:string};
const originalProposal=(summary:string)=>summary.startsWith('[Indexed internal policy edition] ')&&summary.includes('\n')?summary.slice(summary.indexOf('\n')+1):summary;
type Outcome='recommended'|'not_recommended'|'more_information';
type Row={id:string;unitId:string|null;title:string;revision:number;status:'unassigned'|'assigned'|'recused'|'decided'|'withdrawn';
  draftId?:string;reviewerId?:string|null;summary?:string;digest?:string;outcome?:Outcome;decisionReason?:string;decisionHash?:string;decidedAt?:string};
type Details={current:Row;canEdit:boolean;canResubmit?:boolean;canReplaceUnavailable?:boolean;canAssign:boolean;canDecide:boolean;canRecuse:boolean;canWithdraw?:boolean;withdrawal?:{reason:string;withdrawnAt:string};
  history:Array<{revision:number;outcome:Outcome|null;decisionHash:string|null;decisionReason:string|null;reviewerId?:string|null;amendmentReason?:string|null;recusedAt?:string|null}>};
type Pending={caseId:string;path:string;body:unknown;action:'draft'|'resubmit'|'assign'|'recuse'|'decide'|'replace-unavailable'};
const outcomes={recommended:'Recommended internally',not_recommended:'Not recommended internally',more_information:'More information requested'};
const statuses={unassigned:'Awaiting reviewer',assigned:'Assigned',recused:'Reviewer recused',decided:'Internal decision recorded',withdrawn:'Withdrawn privately'};
const errors:Record<number,string>={400:'Check the required request fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'The request or unit is unavailable.',409:'This version changed or the reviewer is ineligible. Reload the request to verify current access.'};
class ArcError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new ArcError(403);
  const res=await fetch(root+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal,method:body===undefined?'GET':'PUT',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new ArcError(403);
  if(!res.ok)throw new ArcError(res.status);
  return await res.json() as T;
}

/** Mount only for a current unfenced HOA manager; never in the resident/vendor entry. */
export default function PropertyArchitecturalReview({tenantId,residentIntake=false}:{tenantId:string;residentIntake?:boolean}){
  return <Desk tenantId={tenantId} residentIntake={residentIntake} key={tenantId}/>;
}
function Desk({tenantId,residentIntake}:{tenantId:string;residentIntake:boolean}){
  const [options,setOptions]=useState<{units:Choice[];reviewers:Choice[];guidelines?:Guideline[]}|null>(null);
  const [queue,setQueue]=useState<Row[]>([]);
  const [details,setDetails]=useState<Details|null>(null);
  const [editing,setEditing]=useState(false);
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
        if(cause instanceof ArcError&&[401,403].includes(cause.status)){
          setOptions(null);setQueue([]);setDetails(null);setEditing(false);setRetry(null);pending.current=null;
        }
        setError(cause instanceof ArcError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const refresh=useCallback(()=>void run(async signal=>{
    const [directory,index]=await Promise.all([request<{units:Choice[];reviewers:Choice[];guidelines?:Guideline[]}>(tenantId,'/routing-options',signal),
      request<{requests:Row[]}>(tenantId,'',signal)]);
    if(!signal.aborted){setOptions(directory);setQueue(index.requests);}
  }),[run,tenantId]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const result=await request<Details>(tenantId,ref(id),signal);
    if(!signal.aborted)setDetails(result);
  }
  function open(id:string){setDetails(null);setEditing(false);if(id)void run(signal=>read(id,signal));}
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      let receipt:Row;
      try{
        receipt=await request<Row>(tenantId,draft.path,signal,draft.body);
        if(draft.action==='draft'||draft.action==='resubmit'){
          const command=draft.body as {unitId:string;summary:string;expectedRevision:number|null;guideline?:{documentId:string;revision:number;digest:string}};
          if(command.guideline){const text=receipt.summary??'',first=text.split('\n')[0],prefix='[Indexed internal policy edition] ';let pin:any;
            try{if(!first.startsWith(prefix))throw Error();pin=JSON.parse(first.slice(prefix.length));}catch{throw Error('Exact indexed edition was not confirmed.');}
            if(receipt.id!==draft.caseId||receipt.unitId!==command.unitId||receipt.revision!==(command.expectedRevision??0)+1||originalProposal(text)!==command.summary||pin.documentId!==command.guideline.documentId||pin.revision!==command.guideline.revision||pin.digest!==command.guideline.digest)throw Error('Exact indexed edition was not confirmed.');
          }
        }
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof ArcError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)){setDetails(null);setEditing(false);}
          }else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setEditing(false);setDetails(null);
      const safe={id:receipt.id,unitId:receipt.unitId,title:receipt.title,revision:receipt.revision,draftId:receipt.draftId,status:receipt.status};
      setQueue(rows=>rows.some(row=>row.id===receipt.id)?rows.map(row=>row.id===receipt.id?safe:row):[safe,...rows].slice(0,100));
      setNotice(({draft:'Frozen request version saved.',assign:'Reviewer assigned privately.',recuse:'Recusal recorded. Packet review access removed.',
        decide:'Exact internal decision recorded.','replace-unavailable':'Unchanged evidence assigned to an independent replacement in a new revision. Original packet preserved.',resubmit:'Revised proposal saved for a new review. The previous decision is unchanged.'})[draft.action]);
      await read(draft.caseId,signal);
    });
  }
  const current=details?.current;
  const resubmit=Boolean(current?.decisionHash&&details?.canResubmit);
  const earlier=(details?.history??[]).filter(row=>row.revision<(current?.revision??0)&&row.outcome&&row.decisionHash);
  const earlierRouting=(details?.history??[]).filter(row=>row.revision<(current?.revision??0)&&row.reviewerId&&!row.outcome);
  const locked=busy||Boolean(retry);
  function draft(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current)return;
    const data=new FormData(event.currentTarget),caseId=current?.id??crypto.randomUUID();
    const summary=String(data.get('summary')??'').trim();
    if(resubmit&&(!current?.decisionHash||data.get('fresh-review')!=='on'))return;
    if(resubmit&&summary===originalProposal(current?.summary??'')){
      setError('Change the proposal summary before asking for another review.');return;
    }
    const selectedGuideline=String(data.get('guideline')??''),guideline=options?.guidelines?.find(g=>g.documentId===selectedGuideline);
    if(selectedGuideline&&!guideline)return;
    save({caseId,path:ref(caseId)+'/drafts'+ref(crypto.randomUUID()),action:resubmit?'resubmit':'draft',body:{
      unitId:current?.unitId??String(data.get('unit')??''),title:current?.title??String(data.get('title')??'').trim(),expectedRevision:current?.revision??null,
      summary,amendmentReason:String(data.get('amendment')??'').trim()||null,
      ...(guideline?{guideline:{documentId:guideline.documentId,revision:guideline.revision,digest:guideline.digest}}:{}),
      ...(resubmit?{previousDecisionHash:current?.decisionHash}:{}),
    }});
  }
  function command(event:FormEvent<HTMLFormElement>,action:'assign'|'decide'|'recuse'){
    event.preventDefault();if(!current||pending.current)return;
    const data=new FormData(event.currentTarget),reason=String(data.get('reason')??'').trim();
    if(action==='decide'&&(!current.digest||data.get('internal')!=='on'))return;
    const body=action==='assign'?{reviewerId:String(data.get('reviewer')??'')}:action==='recuse'?{reason}:
      {digest:current.digest,internalOnlyConfirmed:true,outcome:String(data.get('outcome')??''),reason};
    save({caseId:current.id,path:ref(current.id)+'/revisions/'+current.revision+'/'+action,action,body});
  }
  function replaceUnavailable(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!current?.digest||!details?.canReplaceUnavailable||pending.current)return;
    const data=new FormData(event.currentTarget);if(data.get('unchanged')!=='on')return;
    save({caseId:current.id,path:ref(current.id)+'/revisions/'+current.revision+'/replace-unavailable',action:'replace-unavailable',body:{requestId:crypto.randomUUID(),digest:current.digest,replacementId:String(data.get('replacement')??''),reason:String(data.get('reason')??'').trim(),unchangedEvidenceConfirmed:true}});
  }
  return <section aria-label="Private architectural review" style={card}>
    <h2 style={{margin:0}}>Architectural requests</h2>
    <p>Internal committee recommendation only. No notices, permits, regulatory approval, fines or charges.</p>
    {residentIntake&&<PropertyResidentArcIntake tenantId={tenantId} mode="manager" onForwarded={refresh}/>}
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same {retry.action}</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh architectural queue</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked||!options?.units.length}
      onClick={()=>{setDetails(null);setEditing(true);}}>Create request draft</button>
    {options&&<PropertyArcRoutingRound tenantId={tenantId} rows={queue} units={options.units} reviewers={options.reviewers} disabled={locked||editing||!!details} refresh={refresh}/>}
    <PropertyArcDecisionRound tenantId={tenantId} disabled={locked||editing||!!details} refresh={refresh}/>
    <label style={field}>Open request<select style={{width:'100%',minWidth:0}} value={current?.id??''} disabled={locked}
      onChange={event=>open(event.target.value)}>
      <option value="">Select a request</option>
      {queue.map(row=><option key={row.id} value={row.id}>{row.title} · {statuses[row.status]}</option>)}
    </select></label>
    {editing&&<form key={current?.revision??'new'} onSubmit={draft} style={card}>
      {!current&&<>
        <label style={field}>Exact property unit<select style={{width:'100%',minWidth:0}} required name="unit" defaultValue="" disabled={locked}>
          <option value="">Select an active unit</option>{options?.units.map(unit=><option value={unit.id} key={unit.id}>{unit.name}</option>)}
        </select></label>
        <label style={field}>Request title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>
      </>}
      <label style={field}>Packet summary<textarea name="summary" rows={5} required minLength={10} maxLength={1500}
        defaultValue={originalProposal(current?.summary??'')} disabled={locked}/></label>
      {!!options?.guidelines?.length&&<label style={field}>Exact indexed internal guideline edition<select name="guideline" defaultValue="" disabled={locked}><option value="">No indexed guideline selected</option>{options.guidelines.map(g=><option key={g.documentId} value={g.documentId}>{g.title} · edition {g.revision}</option>)}</select><small>Select the independently verified applicable internal index entry. The exact edition remains in the frozen proposal digest. Reselect on a new version; no legal approval or document release.</small></label>}
      {current&&<label style={field}>Why this version changes<textarea name="amendment" rows={3} required minLength={8} maxLength={300} disabled={locked}/></label>}
      {resubmit&&<label><input type="checkbox" name="fresh-review" required disabled={locked}/> I changed the proposal and understand that it needs a new independent review.</label>}
      <button style={buttonStyles.primary} disabled={locked}>{resubmit?'Save revised proposal':'Save frozen request version'}</button>
    </form>}
    {current&&!editing&&<section style={card} aria-label="Selected architectural request">
      <h3 style={wrap}>{current.title}</h3>
      <PropertyGovernanceReview tenantId={tenantId} kind="guideline" sourceId={current.id} sourceVersion={current.revision}/>
      <p>Version {current.revision} · {statuses[current.status]}</p>
      <p style={wrap}>Unit: {options?.units.find(unit=>unit.id===current.unitId)?.name??current.unitId}</p>
      {current.summary&&<p style={wrap}>{current.summary}</p>}
      {current.digest&&<p style={wrap}>Packet digest: {current.digest}</p>}
      {current.decisionHash&&<p style={wrap}>Decision receipt: {current.decisionHash}</p>}
      {current.outcome&&<p style={wrap}>{outcomes[current.outcome]} · {current.decisionReason}</p>}
      {details?.withdrawal&&<p style={wrap}>Internal withdrawal recorded {details.withdrawal.withdrawnAt.slice(0,10)}: {details.withdrawal.reason}. No recommendation or resident disposition recorded.</p>}
      {details?.canWithdraw&&current.digest&&<PropertyArcStaffWithdrawal key={current.id+':'+current.revision} tenantId={tenantId} caseId={current.id} revision={current.revision} digest={current.digest} disabled={locked} onChanged={()=>{setQueue(rows=>rows.map(row=>row.id===current.id?{...row,status:'withdrawn'}:row));open(current.id);}}/>}

      {resubmit&&<button type="button" style={buttonStyles.secondary} disabled={locked}
        onClick={()=>setEditing(true)}>Revise and resubmit for another review</button>}
      {details?.canEdit&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setEditing(true)}>Prepare next version</button>}
      {!!earlier.length&&<details><summary>Earlier internal decisions</summary>
        <ol style={{paddingInlineStart:20}}>{earlier.map(row=><li key={row.revision} style={wrap}>
          Version {row.revision} · {row.outcome?outcomes[row.outcome]:''} · {row.decisionReason}<br/>Decision receipt: {row.decisionHash}
        </li>)}</ol>
      </details>}
      {!!earlierRouting.length&&<details><summary>Earlier reviewer routing</summary><ol>{earlierRouting.map(row=><li key={row.revision}>Version {row.revision} · {row.recusedAt?'Reviewer recused':'Assigned previously'} · {options?.reviewers.find(person=>person.id===row.reviewerId)?.name??'Prior reviewer'}{row.amendmentReason?' · '+row.amendmentReason:''}</li>)}</ol></details>}
      {details?.canAssign&&<form style={field} onSubmit={event=>command(event,'assign')}>
        <label style={field}>Designated reviewer<select name="reviewer" defaultValue="" required disabled={locked}>
          <option value="">Select an independent manager</option>{options?.reviewers.map(person=><option value={person.id} key={person.id}>{person.name}</option>)}
        </select></label>
        <small>Unit owners, residents and recused reviewers are rejected by the server.</small>
        <button style={buttonStyles.secondary} disabled={locked}>Assign reviewer</button>
      </form>}
      {details?.canReplaceUnavailable&&<form style={card} onSubmit={replaceUnavailable}>
        <h4 style={{margin:0}}>Replace unavailable reviewer</h4><p>The original assigned reviewer is no longer eligible. Freeze the same proposal in a new review version, without recording a recusal or changing the proposal.</p>
        <label style={field}>Replacement independent reviewer<select name="replacement" required defaultValue="" disabled={locked}><option value="">Select an eligible reviewer</option>{options?.reviewers.filter(p=>p.id!==current.reviewerId).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Replacement reason<textarea name="reason" rows={3} required minLength={8} maxLength={260} disabled={locked}/></label>
        <label><input type="checkbox" name="unchanged" required disabled={locked}/> Preserve the unchanged packet in a new version for independent review.</label><button style={buttonStyles.primary} disabled={locked}>Assign unchanged packet to replacement</button>
      </form>}
      {details?.canRecuse&&<form style={field} onSubmit={event=>command(event,'recuse')}>
        <label style={field}>Recusal reason<textarea name="reason" rows={2} required minLength={5} maxLength={300} disabled={locked}/></label>
        <button style={buttonStyles.secondary} disabled={locked}>Recuse from this request</button>
      </form>}
      {details?.canDecide&&<form style={field} onSubmit={event=>command(event,'decide')}>
        <label style={field}>Internal outcome<select name="outcome" defaultValue="" required disabled={locked}>
          <option value="">Choose a recommendation</option>{Object.entries(outcomes).map(([key,label])=><option value={key} key={key}>{label}</option>)}
        </select></label>
        <label style={field}>Decision reason<textarea name="reason" rows={4} required minLength={5} maxLength={600} disabled={locked}/></label>
        <label><input name="internal" type="checkbox" required disabled={locked}/> I reviewed this exact version and have no conflict. This is internal only.</label>
        <button style={buttonStyles.primary} disabled={locked}>Record internal decision</button>
      </form>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>open(current.id)}>Reload selected request</button>
    </section>}
  </section>;
}
