'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Action='take'|'complete'|'return';
type Receipt={id:string;action:Action;claimVersion:number;previousId:string|null;reason:string;priority?:string;nextStep?:string;recordedAt:string;recordedByMe:boolean};
type State={claimId:string;claimVersion:number;state:'untriaged'|'in_review'|'triaged'|'returned'|'historical';current:Receipt|null;history:Receipt[];canTake:boolean;canComplete:boolean;canReturn:boolean;coverage:'undecided';dispatchRecorded:false};
const stack={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const labels:Record<string,string>={take:'Responsibility taken',complete:'Internal triage completed',return:'Returned for fresh triage',
  routine:'Routine',prompt:'Prompt review',urgent:'Urgent review',inspect_site:'Review site conditions',review_documents:'Review available documents',clarify_report:'Clarify reported issue',review_dispatch:'Review possible dispatch'};
export function ConstructionCallbackTriage({tenantId,projectId,claimId,claimVersion,canWrite}:{tenantId:string;projectId:string;claimId:string;claimVersion:number;canWrite:boolean}){
  const [opened,setOpened]=useState(false),[value,setValue]=useState<State>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const active=useRef<AbortController>(),attempt=useRef<{key:string;requestId:string}>();
  const scope=tenantId+':'+projectId+':'+claimId+':'+claimVersion;
  const visible=useRef(scope);
  useEffect(()=>{visible.current=scope;setOpened(false);setValue(undefined);setBusy(false);setError('');setNotice('');attempt.current=undefined;return()=>{active.current?.abort();active.current=undefined;visible.current='';};},[scope]);
  const current=()=>visible.current===scope&&getActiveTenantId()===tenantId;
  async function api<T>(signal:AbortSignal,body?:Record<string,unknown>){
    if(!current())throw new Error('The selected organization or callback changed.');
    const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty/'+encodeURIComponent(claimId)+'/triage';
    const res=await fetch(path,{method:body?'POST':'GET',cache:'no-store',credentials:'include',signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
    const result=await res.json().catch(()=>null);
    if(!current())throw new Error('The selected organization or callback changed.');
    if(!res.ok)throw new Error(typeof result?.error==='string'?result.error:'The exact callback triage could not be confirmed.');
    return result as T;
  }
  async function read(signal:AbortSignal){
    const saved=await api<State>(signal);
    if(saved.claimId!==claimId||saved.claimVersion!==claimVersion||saved.coverage!=='undecided'||saved.dispatchRecorded!==false||!Array.isArray(saved.history))
      throw new Error('The callback version or triage reply changed. Reopen the current job.');
    if(!signal.aborted&&current())setValue(saved);
    return saved;
  }
  async function run(operation:(signal:AbortSignal)=>Promise<void>){
    if(active.current)return;
    const ctrl=new AbortController();active.current=ctrl;setBusy(true);setError('');setNotice('');
    try{await operation(ctrl.signal);}
    catch(error){if(!ctrl.signal.aborted&&current()){setValue(undefined);setError(error instanceof Error?error.message:'Could not confirm callback triage.');}}
    finally{if(active.current===ctrl){active.current=undefined;if(!ctrl.signal.aborted&&current())setBusy(false);}}
  }
  function submit(e:FormEvent<HTMLFormElement>,action:Action){
    e.preventDefault();
    if(!canWrite||!value||busy||!({take:value.canTake,complete:value.canComplete,return:value.canReturn}[action]))return;
    const form=new FormData(e.currentTarget);
    const body={action,expectedClaimVersion:claimVersion,previousId:value.current?.id??null,reason:String(form.get('reason')??'').trim(),
      ...(action==='take'?{priority:String(form.get('priority')),nextStep:String(form.get('nextStep'))}:{})};
    const key=JSON.stringify(body);if(attempt.current?.key!==key)attempt.current={key,requestId:crypto.randomUUID()};
    const requestId=attempt.current.requestId;
    void run(async signal=>{
      const reply=await api<{receipt:Receipt}>(signal,{...body,requestId});
      const saved=await read(signal);
      const receipt=saved.current;
      if(!receipt||receipt.id!==reply.receipt?.id||receipt.action!==action||receipt.claimVersion!==claimVersion||receipt.previousId!==body.previousId||
        receipt.reason!==body.reason||!receipt.recordedByMe||(action==='take'&&('priority' in body)&&
          (receipt.priority!==body.priority||receipt.nextStep!==body.nextStep)))throw new Error('The exact saved triage receipt could not be confirmed. Reload before any new action.');
      attempt.current=undefined;setNotice(labels[action]+'. No coverage or dispatch decision was made.');
    });
  }
  return <section aria-label="Internal callback triage" style={stack}>
    <button type="button" style={buttonStyles.secondary} aria-expanded={opened} disabled={busy} onClick={()=>{
      if(opened){setOpened(false);setValue(undefined);}else{setOpened(true);void run(async signal=>{await read(signal);});}
    }}>{opened?'Hide internal triage':'Open internal triage'}</button>
    {opened&&<div style={{display:'grid',gap:space.sm}}>
      <p>Coverage remains undecided. Triage does not schedule a visit, resolve a claim or contact anyone.</p>
      <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(async signal=>{setValue(undefined);await read(signal);})}>Reload exact callback triage</button>
      {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
      {busy&&<p>Checking current callback evidence…</p>}
      {value&&<>
        <p><strong>{value.state==='untriaged'?'Awaiting triage':value.state==='in_review'?'Triage in progress':value.state==='triaged'?'Internal triage finished':value.state==='returned'?'Returned to triage queue':'Historical triage; callback no longer reported'}</strong></p>
        {value.current&&<p>{labels[value.current.action]} · {value.current.recordedByMe?'Recorded by me':'Recorded by another manager'} · {value.current.reason}</p>}
        {value.current?.action==='take'&&<p>{labels[value.current.priority??'']} · {labels[value.current.nextStep??'']}</p>}
        {canWrite&&value.canTake&&<form style={stack} onSubmit={e=>submit(e,'take')}>
          <label>Review priority <select name="priority" required defaultValue="routine"><option value="routine">Routine</option><option value="prompt">Prompt review</option><option value="urgent">Urgent review</option></select></label>
          <label>Next internal action <select name="nextStep" required defaultValue="clarify_report"><option value="clarify_report">Clarify reported issue</option><option value="review_documents">Review available documents</option><option value="inspect_site">Review site conditions</option><option value="review_dispatch">Review possible dispatch</option></select></label>
          <label>Reason and next action <textarea name="reason" required minLength={6} maxLength={400}/></label>
          <button style={buttonStyles.primary} disabled={busy}>Take responsibility for triage</button>
        </form>}
        {canWrite&&value.canComplete&&<form style={stack} onSubmit={e=>submit(e,'complete')}>
          <label>Internal triage finding <textarea name="reason" required minLength={6} maxLength={400}/></label>
          <button style={buttonStyles.primary} disabled={busy}>Record internal triage completed</button>
        </form>}
        {canWrite&&value.canReturn&&<form style={stack} onSubmit={e=>submit(e,'return')}>
          <label>Reason for independent return <textarea name="reason" required minLength={6} maxLength={400}/></label>
          <button style={buttonStyles.secondary} disabled={busy}>Return for fresh triage</button>
        </form>}
        {value.history.length>0&&<details><summary>Immutable triage history ({value.history.length})</summary><ol>{value.history.map(entry=><li key={entry.id}>{labels[entry.action]} · callback v{entry.claimVersion} · {entry.recordedAt.slice(0,10)} · {entry.recordedByMe?'Me':'Another manager'} · {entry.reason}</li>)}</ol></details>}
      </>}
    </div>}
  </section>;
}
