'use client';
import PropertyGovernanceReview from './PropertyGovernanceReview';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PropertyAdvisoryReviewerRecovery,{type ReviewerRecoveryReceipt} from './PropertyAdvisoryReviewerRecovery';
type Choice={id:string;label:string};
type Officer={id:string;name:string};
type FollowUp={pollId:string;digest:string};
type Draft={followUpOf?:FollowUp;id:string;version:number;status:'draft'|'reviewed'|'returned'|'frozen'|'withdrawn';question:string;choices:Choice[];officerIds:string[];reviewerId:string;digest:string;
  canEdit:boolean;canReview:boolean;canFreeze:boolean;returnReason?:string;canWithdraw?:boolean;withdrawalReason?:string;canReplaceUnavailable?:boolean;reviewerRecoveryHistory?:ReviewerRecoveryReceipt[]};
type Content={followUpOf?:FollowUp;question:string;choices:Choice[];officerIds:string[];reviewerId:string};
type Command={id:string;version:number;kind:'save'|'review'|'return'|'freeze'|'withdraw';content:Content;digest?:string;reason?:string;path:string;body:unknown};
const card={...cardStyle,display:'grid',gridTemplateColumns:'minmax(0, 1fr)',gap:space.sm,minWidth:0,maxWidth:'100%',boxSizing:'border-box',overflowWrap:'anywhere',padding:space.md} as const;
const field={display:'grid',gridTemplateColumns:'minmax(0, 1fr)',gap:4,minWidth:0,maxWidth:'100%',overflowWrap:'anywhere'} as const;
const control={minWidth:0,width:'100%',maxWidth:'100%',boxSizing:'border-box'} as const;
const buttons={primary:{...buttonStyles.primary,...control,whiteSpace:'normal',overflowWrap:'anywhere'},secondary:{...buttonStyles.secondary,...control,whiteSpace:'normal',overflowWrap:'anywhere'}} as const;
const root='/api/modules/hoa-property-management/advisory-polls/drafts';
const blank=():Content=>({question:'',choices:[{id:crypto.randomUUID(),label:''},{id:crypto.randomUUID(),label:''}],officerIds:[],reviewerId:''});
const same=(a:Content,b:Content)=>(a.followUpOf?.pollId??null)===(b.followUpOf?.pollId??null)&&(a.followUpOf?.digest??null)===(b.followUpOf?.digest??null)&&a.question===b.question&&a.reviewerId===b.reviewerId&&
  JSON.stringify(a.choices.map(c=>[c.id,c.label]))===JSON.stringify(b.choices.map(c=>[c.id,c.label]))&&
  JSON.stringify([...a.officerIds].sort())===JSON.stringify([...b.officerIds].sort());
class Refused extends Error{}
async function request<T>(tenant:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Refused('Select the correct organization.');
  const res=await fetch(root+path,{signal,cache:'no-store',credentials:'same-origin',redirect:'error',method:body?'PUT':'GET',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Refused('Organization changed.');
  if([400,401,403,404,409].includes(res.status))throw new Refused('Draft, reviewer or eligibility changed. Reload the reviewed drafts.');
  if(!res.ok)throw new Error('Draft operation not confirmed.');
  return await res.json() as T;
}
export default function PropertyReviewedAdvisoryDrafts({tenantId,officers,onFrozen,disabled,closedPolls=[]}:{tenantId:string;officers:Officer[];onFrozen:()=>void;disabled:boolean;closedPolls?:{id:string;question:string}[]}){
  const [list,setList]=useState<Draft[]>([]);
  const [selected,setSelected]=useState('');
  const [sourcePollId,setSourcePollId]=useState('');
  const [edit,setEdit]=useState<Content|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [returnReason,setReturnReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [pending,setPending]=useState<Command|null>(null);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const current=list.find(d=>d.id===selected),locked=disabled||busy||!!pending;
  function run(f:(signal:AbortSignal)=>Promise<void>){
    if(active.current||disabled)return;
    const c=new AbortController();active.current=c;setBusy(true);setError('');setNote('');
    void f(c.signal).catch(e=>{if(!c.signal.aborted){if(e instanceof Refused){setPending(null);setList([]);setSelected('');setEdit(null);}
      setError(e instanceof Refused?e.message:'Could not confirm the exact draft operation. Retry the same command.');}})
      .finally(()=>{if(active.current===c){active.current=null;setBusy(false);}});
  }
  async function load(signal:AbortSignal){
    const result=await request<{drafts:Draft[]}>(tenantId,'',signal);
    if(!signal.aborted){setList(result.drafts);setSelected(id=>result.drafts.some(d=>d.id===id)?id:'');}
    return result.drafts;
  }
  function send(command:Command){
    setPending(command);
    run(async signal=>{
      const result=await request<Draft|{draft:Draft;poll:{id:string;question:string;choices:Choice[];status:string}}>(tenantId,command.path,signal,command.body);
      const resultDraft='draft' in result?result.draft:result;
      if(resultDraft.id!==command.id||resultDraft.version!==command.version+1||!same(resultDraft,command.content)||
        resultDraft.status!==({save:'draft',review:'reviewed',return:'returned',freeze:'frozen',withdraw:'withdrawn'}[command.kind])||
        (command.digest!==undefined&&resultDraft.digest!==command.digest)||(command.kind==='return'&&resultDraft.returnReason!==command.reason)||(command.kind==='withdraw'&&resultDraft.withdrawalReason!==command.reason)||
        (command.kind==='freeze'&&(!('draft' in result)||result.poll.id!==command.id||result.poll.question!==command.content.question||
          JSON.stringify(result.poll.choices)!==JSON.stringify(command.content.choices))))throw new Error('Exact draft receipt mismatch.');
      const refreshed=await load(signal);
      if(signal.aborted)return;
      const found=refreshed.find(row=>row.id===command.id);
      if(!found||found.version!==resultDraft.version||found.digest!==resultDraft.digest||found.status!==resultDraft.status||!same(found,command.content)||(command.kind==='return'&&found.returnReason!==command.reason)||(command.kind==='withdraw'&&found.withdrawalReason!==command.reason))
        throw new Error('Current draft not confirmed.');
      setSelected(found.id);setEdit(null);setConfirmed(false);setReturnReason('');setPending(null);
      setNote(({save:'Private draft saved. No poll is open.',review:'Independent draft review recorded.',return:'Exact draft returned for correction. No poll is open.',freeze:'Reviewed advisory poll opened and eligibility frozen.',withdraw:'Exact private draft withdrawn. No poll was opened; the former reviewer no longer has draft access.'})[command.kind]);
      if(command.kind==='freeze')onFrozen();
    });
  }
  function startFollowUp(){if(!sourcePollId||locked)return;run(async signal=>{
      const id=sourcePollId;
      const res=await fetch('/api/modules/hoa-property-management/advisory-polls/'+encodeURIComponent(id)+'/follow-up-source',{signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenantId}});
      if(!res.ok||getActiveTenantId()!==tenantId||!res.headers.get('cache-control')?.includes('no-store'))throw new Refused('Only the original author may start a follow-up from an exact closed, non-cancelled poll.');
      const source=await res.json() as {pollId:string;digest:string;question:string;choiceLabels:string[]};
      if(source.pollId!==id||!/^([a-f0-9]{64})$/.test(source.digest)||typeof source.question!=='string'||!Array.isArray(source.choiceLabels)||source.choiceLabels.length<2||source.choiceLabels.length>5||source.choiceLabels.some(c=>typeof c!=='string'))throw new Refused('Closed source changed.');
      if(!signal.aborted){setSelected('');setEdit({question:source.question,choices:source.choiceLabels.map(label=>({id:crypto.randomUUID(),label})),officerIds:[],reviewerId:'',followUpOf:{pollId:id,digest:source.digest}});setConfirmed(false);setReturnReason('');}
    });}
  function submit(e:FormEvent){
    e.preventDefault();if(!edit||locked||!confirmed||edit.officerIds.length<5)return;
    const content={...edit,question:edit.question.trim(),choices:edit.choices.map(c=>({...c,label:c.label.trim()}))};
    const id=current?.id??crypto.randomUUID(),version=current?.version??0;
    send({id,version,kind:'save',content,path:'/'+id,body:{...content,expectedVersion:version,advisoryOnlyConfirmed:true}});
  }
  function action(kind:'review'|'return'|'freeze'){
    if(!current||locked||!confirmed||(kind==='freeze'?!current.canFreeze:!current.canReview)||kind==='return'&&returnReason.trim().length<8)return;
    send({id:current.id,version:current.version,kind,content:current,digest:current.digest,...(kind==='return'?{reason:returnReason.trim()}:{}),path:'/'+current.id+'/'+kind,
      body:{expectedVersion:current.version,digest:current.digest,advisoryOnlyConfirmed:true,...(kind==='return'?{reason:returnReason.trim()}: {})}});
  }
  function withdraw(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!current?.canWithdraw||locked)return;
    const form=new FormData(e.currentTarget),reason=String(form.get('reason')??'').trim();if(reason.length<8||form.get('confirm')!=='on')return;
    send({id:current.id,version:current.version,kind:'withdraw',content:current,digest:current.digest,reason,path:'/'+current.id+'/withdraw',body:{expectedVersion:current.version,digest:current.digest,reason,withdrawalConfirmed:true}});
  }
  function change(patch:Partial<Content>){setEdit(v=>v?{...v,...patch}:v);setConfirmed(false);}
  return <details style={card}><summary>Reviewed advisory poll drafts</summary>
    <p>Save a private proposal first. A different eligible officer reviews its exact question, choices and proposed roster; only the author can then open the actual nonbinding poll. No ballots or participation counts are visible here.</p>
    <button type="button" style={buttons.secondary} disabled={locked} onClick={()=>run(async signal=>{await load(signal);})}>Load reviewed drafts</button>
    <button type="button" style={buttons.secondary} disabled={locked} onClick={()=>{setSelected('');setEdit(blank());setConfirmed(false);setReturnReason('');}}>New reviewed draft</button>
    {!!closedPolls.length&&<section style={card}><h3>Plan a fresh advisory follow-up</h3><p>Only the original author can reuse the closed nonbinding question and labels as a new proposal. No prior roster, ballot, approval or results carried forward.</p><label style={field}>Closed advisory source<select style={control} value={sourcePollId} disabled={locked} onChange={e=>setSourcePollId(e.target.value)}><option value="">Choose a closed poll</option>{closedPolls.map(p=><option key={p.id} value={p.id}>{p.question}</option>)}</select></label><button type="button" style={buttons.secondary} disabled={locked||!sourcePollId} onClick={startFollowUp}>Prepare fresh follow-up draft</button></section>}
    {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}{busy&&<p role="status">Working on poll draft.</p>}
    {pending&&<button type="button" style={buttons.primary} disabled={busy||disabled} onClick={()=>send(pending)}>Retry exact draft operation</button>}
    <label style={field}>Open reviewed draft<select style={control} value={selected} disabled={locked} onChange={e=>{setSelected(e.target.value);setEdit(null);setConfirmed(false);setReturnReason('');}}>
      <option value="">Choose private draft</option>{list.map(d=><option key={d.id} value={d.id}>{d.question} · {d.status}</option>)}</select></label>
    {current&&!edit&&<section style={field}>
      <h3>{current.question}</h3>
      <PropertyGovernanceReview tenantId={tenantId} kind="advisory" sourceId={current.id} sourceVersion={current.version}/>{current.followUpOf&&<p>Linked prior closed advisory source {current.followUpOf.pollId}. Fresh independent review and eligibility only.</p>}<p>Version {current.version} · {current.status}</p>
      <ul>{current.choices.map(c=><li key={c.id}>{c.label}</li>)}</ul>
      <p>Proposed eligible officers: {current.officerIds.length}</p>
      <ul>{current.officerIds.map(id=><li key={id}>{officers.find(o=>o.id===id)?.name??'Previously selected officer'}</li>)}</ul>
      <p>Review officer: {officers.find(o=>o.id===current.reviewerId)?.name??'Previously selected officer'}</p>
      {current.reviewerRecoveryHistory?.map(r=><p key={r.requestId} style={{overflowWrap:'anywhere'}}>Retained reviewer recovery v{r.previousVersion} → v{r.newVersion}: {r.reason}. Prior {r.previousStatus==='reviewed'?'approval':'pending draft'} retained; fresh review required.</p>)}
      {current.canReplaceUnavailable&&<PropertyAdvisoryReviewerRecovery key={current.id+':'+current.version} tenantId={tenantId} draftId={current.id} version={current.version} digest={current.digest} reviewerId={current.reviewerId} officers={officers} disabled={locked} onChanged={()=>run(async signal=>{await load(signal);})}/>}

      {current.canEdit&&<button type="button" disabled={locked} style={buttons.secondary} onClick={()=>{setEdit({question:current.question,choices:current.choices,officerIds:current.officerIds,reviewerId:current.reviewerId,...(current.followUpOf?{followUpOf:current.followUpOf}:{})});setConfirmed(false);}}>Revise poll draft</button>}
      {(current.canReview||current.canFreeze)&&<label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the exact nonbinding question, choices and proposed eligible roster.</label>}
      {current.status==='returned'&&current.returnReason&&<p style={{overflowWrap:'anywhere'}}>Correction requested: {current.returnReason}</p>}
      {current.canReview&&<><button disabled={locked||!confirmed} type="button" style={buttons.primary} onClick={()=>action('review')}>Approve exact draft</button>
        <label style={field}>Correction direction (internal only)<textarea style={control} value={returnReason} minLength={8} maxLength={500} rows={3} disabled={locked}
          onChange={e=>{setReturnReason(e.target.value);setConfirmed(false);}}/></label>
        <button disabled={locked||!confirmed||returnReason.trim().length<8} type="button" style={buttons.secondary} onClick={()=>action('return')}>Return exact draft for correction</button></>}

      {current.status==='withdrawn'&&<p>Withdrawn privately. {current.withdrawalReason} No poll was opened.</p>}
      {current.canWithdraw===true&&<form key={'withdraw:'+current.version} style={field} onSubmit={withdraw}><h4>Withdraw exact proposal</h4><p>Keep this draft in your private history, remove reviewer access, and permanently prevent it from opening.</p><label style={field}>Withdrawal reason<textarea style={control} name="reason" required minLength={8} maxLength={500} rows={3} disabled={locked}/></label><label><input type="checkbox" name="confirm" required disabled={locked}/> Confirm withdrawal; no ballots or open poll are affected.</label><button type="submit" disabled={locked} style={buttons.secondary}>Withdraw private draft</button></form>}
      {current.canFreeze&&<button disabled={locked||!confirmed} type="button" style={buttons.primary} onClick={()=>action('freeze')}>Open reviewed poll</button>}
    </section>}
    {edit&&<form style={field} onSubmit={submit}>{edit.followUpOf&&<p>Fresh proposal from a verified closed poll. Select a new current roster and independent reviewer; no prior responses were copied.</p>}
      <label style={field}>Draft advisory question<textarea style={control} value={edit.question} minLength={8} maxLength={300} required disabled={locked} onChange={e=>change({question:e.target.value})}/></label>
      {edit.choices.map((choice,i)=><label key={choice.id} style={field}>Draft choice {i+1}<input style={control} value={choice.label} required minLength={2} maxLength={80} disabled={locked} onChange={e=>change({choices:edit.choices.map(c=>c.id===choice.id?{...c,label:e.target.value}:c)})}/></label>)}
      <button type="button" disabled={locked||edit.choices.length>=5} style={buttons.secondary} onClick={()=>change({choices:[...edit.choices,{id:crypto.randomUUID(),label:''}]})}>Add draft choice</button>
      <button type="button" disabled={locked||edit.choices.length<=2} style={buttons.secondary} onClick={()=>change({choices:edit.choices.slice(0,-1)})}>Remove draft choice</button>
      <fieldset style={{minWidth:0,maxHeight:220,overflowY:'auto'}}><legend>Proposed roster ({edit.officerIds.length}, 5–50)</legend>
        {officers.map(o=><label key={o.id} style={{display:'block',overflowWrap:'anywhere'}}><input type="checkbox" checked={edit.officerIds.includes(o.id)}
          disabled={locked||edit.officerIds.length>=50&&!edit.officerIds.includes(o.id)}
          onChange={e=>change({officerIds:e.target.checked?[...edit.officerIds,o.id]:edit.officerIds.filter(id=>id!==o.id)})}/> {o.name}</label>)}</fieldset>
      <label style={field}>Independent draft reviewer<select style={control} required disabled={locked} value={edit.reviewerId} onChange={e=>change({reviewerId:e.target.value})}>
        <option value="">Select a different eligible officer</option>{officers.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label><input type="checkbox" checked={confirmed} required disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> Advisory only. Submit for independent internal review, not an election.</label>
      <button style={buttons.primary} disabled={locked||!confirmed||edit.officerIds.length<5}>Save reviewed poll draft</button>
    </form>}
  </details>;
}
