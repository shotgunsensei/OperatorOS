'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

type Role='consignor'|'bookkeeper';
type Scope={tenantId:string;statementId:string;version:number;role:Role};
type Proof={statementId:string;version:number;month:string;openingCents:number;salePayableCents:number;
  recordedPaidCents:number;recordedReturnCents:number;adjustmentCents:number;closingCents:number;
  verified:true;role:Role;disposition:'archived-records-only'};
const totals=['openingCents','salePayableCents','recordedPaidCents','recordedReturnCents','adjustmentCents','closingCents'] as const;
const labels=['Opening payable','Sales share','Recorded external payouts','Recorded returns','Corrections','Closing payable'];
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function exactProof(value:unknown,scope:Scope):value is Proof{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const p=value as Partial<Proof>,keys=['statementId','version','month',...totals,'verified','role','disposition'];
  if(Object.keys(p).length!==keys.length||keys.some(k=>!Object.hasOwn(p,k))||p.statementId!==scope.statementId||p.version!==scope.version||
    p.role!==scope.role||p.verified!==true||p.disposition!=='archived-records-only'||typeof p.month!=='string'||
    !/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(p.month)||totals.some(k=>!Number.isSafeInteger(p[k])))return false;
  const n=p as Proof;
  return n.salePayableCents>=0&&n.recordedPaidCents>=0&&n.recordedReturnCents>=0&&
    BigInt(n.openingCents)+BigInt(n.salePayableCents)-BigInt(n.recordedPaidCents)-BigInt(n.recordedReturnCents)+BigInt(n.adjustmentCents)===BigInt(n.closingCents);
}
const sameScope=(a:Scope,b:Scope)=>a.tenantId===b.tenantId&&a.statementId===b.statementId&&a.version===b.version&&a.role===b.role;

/** Unmounted reader for the signed, read-only statement pilot. */
export default function ConsignmentStatementPilot({tenantId,statementId,version,role}:Scope){
  const [state,setState]=useState<{scope:Scope;phase:'loading'|'error'|'ready';proof?:Proof;error?:string}>();
  const current=useRef<AbortController|null>(null);
  const open=useCallback(async()=>{
    current.current?.abort();
    const ctl=new AbortController();current.current=ctl;
    const scope={tenantId,statementId,version,role};
    setState({scope,phase:'loading'});
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Select this shop before opening the statement.');
      const res=await fetch('/api/modules/consignment/statement-pilot/'+encodeURIComponent(statementId)+'?version='+version,
        {method:'GET',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId}});
      if(!res.ok)throw new Error(res.status===409?'Archived source verification failed. No amounts shown.':'Exact archived statement unavailable. No amounts shown.');
      const payload:unknown=await res.json();
      if(getActiveTenantId()!==tenantId||!exactProof(payload,scope))throw new Error('The response did not match this shop, statement, or version. No amounts shown.');
      if(!ctl.signal.aborted)setState({scope,phase:'ready',proof:payload});
    }catch(e){
      if(!ctl.signal.aborted)setState({scope,phase:'error',error:e instanceof TypeError?
        'Statement could not be read. Retry this exact statement.':e instanceof Error?e.message:'Statement could not be read.'});
    }
  },[tenantId,statementId,version,role]);
  useEffect(()=>{void open();return()=>current.current?.abort();},[open]);
  const active=getActiveTenantId()===tenantId;
  const scoped=state&&sameScope(state.scope,{tenantId,statementId,version,role})&&active?state:undefined;
  const proof=scoped?.phase==='ready'?scoped.proof:undefined;
  return <section aria-label="Archived consignor statement" style={{...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0}}>
    <h2>Archived consignor statement</h2>
    <p>Recorded history only. This is not a bank reconciliation or authorization to move funds.</p>
    {!active?<p role="alert">Select this shop before opening the statement. No amounts shown.</p>:scoped?.phase==='error'?<p role="alert">{scoped.error}</p>:!proof?<p role="status">Reading exact archive…</p>:<>
      <p role="status">Verified archived statement · {proof.month} · {proof.role==='bookkeeper'?'Bookkeeper review':'Consignor view'}</p>
      <dl style={{display:'grid',gap:space.sm,margin:0}}>
        {totals.map((key,i)=><div key={key} style={{display:'flex',justifyContent:'space-between',flexWrap:'wrap',gap:space.sm}}>
          <dt>{labels[i]}</dt><dd style={{margin:0,fontWeight:key==='closingCents'?700:400}}>{money.format(proof[key]/100)}</dd>
        </div>)}
      </dl>
    </>}
    <button type="button" style={buttonStyles.secondary} disabled={scoped?.phase==='loading'} onClick={()=>void open()}>
      {scoped?.phase==='error'?'Retry statement':'Reopen exact statement'}
    </button>
  </section>;
}
