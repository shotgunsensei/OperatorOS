'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {ConstructionEquipmentExpiryGroup} from './ConstructionEquipmentExpiryGroup';
import {EquipmentExpiryFollowup} from './EquipmentExpiryFollowup';
type Row={editionId:string;projectId:string;jobTitle:string;assetTag:string;equipment:string;editionSha256:string;sourceSha256:string;endsOn:string;due:string;state:'planned'|'unplanned'};
type Cursor={due:string;id:string};
type Page={today:string;rows:Row[];next:Cursor|null;withheld:number};
const stack={...cardStyle,padding:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere' as const};
const same=(row:Row,other:Row)=>row.editionId===other.editionId&&row.projectId===other.projectId&&row.editionSha256===other.editionSha256&&row.sourceSha256===other.sourceSha256&&row.endsOn===other.endsOn;
/** The native per-edition follow-up owns all writes and exact authorization checks. */
export function EquipmentExpiryWorkbench({tenantId,canWrite}:{tenantId:string;canWrite:boolean}){
  const [page,setPage]=useState<Page>(),[selected,setSelected]=useState<Row>(),[message,setMessage]=useState(''),[notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[groupPending,setGroupPending]=useState(false);
  const active=useRef<AbortController>();
  async function load(ctrl:AbortController,after?:Cursor){
    const check=()=>{if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen the equipment workbench.');};
    check();
    const query=after?'?afterDue='+encodeURIComponent(after.due)+'&afterId='+encodeURIComponent(after.id):'';
    const response=await fetch('/api/modules/permit-warranty/equipment-warranty-expiry-workbench'+query,{cache:'no-store',credentials:'include',signal:ctrl.signal,headers:{'X-Tenant-Id':tenantId}});
    const data=await response.json();check();
    if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Current warranty date checks could not be loaded.');
    if(!Array.isArray(data.rows)||typeof data.today!=='string'||typeof data.withheld!=='number')throw new Error('The equipment workbench reply could not be verified.');
    return data as Page;
  }
  useEffect(()=>{
    const ctrl=new AbortController();active.current=ctrl;setBusy(true);setPage(undefined);setSelected(undefined);setMessage('');
    void load(ctrl).then(data=>{if(!ctrl.signal.aborted)setPage(data);},error=>{if(!ctrl.signal.aborted)setMessage(error instanceof Error?error.message:'Work could not be loaded.');}).finally(()=>{if(!ctrl.signal.aborted)setBusy(false);});
    return()=>ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,revision]);
  async function more(){
    if(busy||!page?.next||!active.current)return;
    const ctrl=active.current;setBusy(true);setMessage('');
    try{
      const data=await load(ctrl,page.next);
      if(ctrl.signal.aborted)return;
      if(data.today!==page.today)throw new Error('The UTC review date changed. Refresh to get current work.');
      setPage({...data,rows:[...page.rows,...data.rows.filter(r=>!page.rows.some(prior=>prior.editionId===r.editionId))],withheld:page.withheld+data.withheld});
    }catch(error){if(!ctrl.signal.aborted){setPage(undefined);setSelected(undefined);setMessage(error instanceof Error?error.message:'Could not load more work.');}}
    finally{if(!ctrl.signal.aborted)setBusy(false);}
  }
  function confirmed(action:'plan'|'reviewed'){
    setNotice(action==='plan'?'Date check planned in the native register. Refreshing the workbench.':'Written dates checked in the native register. No coverage decision was made.');
    setRevision(v=>v+1);
  }
  return <section aria-label="Equipment warranty date workbench" style={stack}>
    <h3>Equipment date checks across jobs</h3>
    <p>Take responsibility for current equipment ending in 30 UTC days, or finish your existing date checks. Other managers cannot take over an existing plan. No coverage decision, reminder or notice is made.</p>
    <button type="button" style={buttonStyles.secondary} disabled={busy||groupPending} onClick={()=>{setNotice('');setRevision(v=>v+1);}}>Refresh date checks</button>
    {busy&&<p role="status">Checking current asset editions and turnover evidence…</p>}
    {message&&<p role="alert">{message}</p>}{notice&&<p role="status">{notice}</p>}
    {page&&<div>
      {canWrite&&!selected&&<ConstructionEquipmentExpiryGroup key={tenantId} tenantId={tenantId} rows={page.rows} onPending={setGroupPending} onSaved={()=>{setNotice('Native date actions saved. Refreshing the workbench.');setRevision(v=>v+1);}}/>}
      {page.rows.length===0&&<p>{page.next?'No current actionable checks on this page. Load more candidates.':'No additional actionable checks in the loaded current scope.'}</p>}
      {page.withheld>0&&<p>{page.withheld} candidate(s) could not be verified as current. Reopen the native job register before relying on them.</p>}
      {page.rows.map(row=><article key={row.editionId} style={stack}>
        <h4>{row.jobTitle} · {row.assetTag}</h4><p>{row.equipment} · Stated end {row.endsOn} UTC</p>
        <p>{row.state==='planned'?'My check due '+row.due:'Unplanned · stated end '+row.due} UTC</p>
        <button type="button" style={buttonStyles.secondary} disabled={busy||groupPending} aria-expanded={!!selected&&same(row,selected)}
          onClick={()=>setSelected(previous=>previous&&same(row,previous)?undefined:row)}>{selected&&same(row,selected)?'Close date check':'Open date check for '+row.assetTag}</button>
        {selected&&same(row,selected)&&<EquipmentExpiryFollowup key={row.editionId+':'+row.editionSha256} tenantId={tenantId}
          projectId={row.projectId} editionId={row.editionId} editionSha256={row.editionSha256} sourceSha256={row.sourceSha256} endsOn={row.endsOn}
          canWrite={canWrite} onConfirmed={confirmed}/>}
      </article>)}
      {page.next&&<button type="button" style={buttonStyles.secondary} disabled={busy||groupPending} onClick={()=>void more()}>Load more date-check candidates</button>}
    </div>}
  </section>;
}
