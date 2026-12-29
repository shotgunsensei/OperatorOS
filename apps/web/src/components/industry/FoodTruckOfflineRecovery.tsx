'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {readWorkspaceOfflineRecovery,type OfflineRecoveryEvidence} from './food-offline-recovery';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v/100);
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
export default function FoodTruckOfflineRecovery({tenant,drawer,actor,station}:{tenant:string;drawer:string;actor:string;station:string}){
  const [evidence,setEvidence]=useState<OfflineRecoveryEvidence|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[checked,setChecked]=useState(false);
  const locked=useRef(false);
  async function read(download=false,file?:File){
    if(locked.current||getActiveTenantId()!==tenant)return;
    locked.current=true;setBusy(true);setError('');setChecked(false);
    try{
      const value=await readWorkspaceOfflineRecovery(tenant,drawer,actor,station);
      if(getActiveTenantId()!==tenant)return;
      if(file){
        if(file.size>32768||value.state!=='reconciled')throw Error('Only an existing reconciled receipt index can be verified.');
        const raw=JSON.parse(await file.text()) as Record<string,unknown>;
        const {format,notice,...saved}=raw;
        if(format!=='operatoros-disposable-offline-receipt-index-v1'||typeof notice!=='string'||JSON.stringify(saved)!==JSON.stringify(value))
          throw Error('Saved receipt index does not match the original reconciled batch. No cash was posted.');
        setChecked(true);
      }
      if(download){
        if(value.state!=='reconciled'||!evidence||JSON.stringify(value)!==JSON.stringify(evidence))
          throw Error('The original receipt index changed. Review its latest state before downloading.');
        const file={format:'operatoros-disposable-offline-receipt-index-v1',notice:'Read-only original test-cash reconciliation evidence. No signing key, capture or replay authority.',...value};
        const url=URL.createObjectURL(new Blob([JSON.stringify(file,null,2)+'\n'],{type:'application/json'}));
        const a=document.createElement('a');try{a.href=url;a.download='offline-test-receipts-'+value.grantId+'.json';document.body.append(a);a.click();}
        finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
      }
      setEvidence(value);
    }catch(e){setEvidence(null);setError(e instanceof Error?e.message:'Could not verify the original offline batch. Do not collect again.');}
    finally{locked.current=false;setBusy(false);}
  }
  return <section aria-label="Original offline test receipt recovery" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <p style={{margin:0}}>Read-only recovery on a signed browser, including if the original browser data was lost. It does not restore signing keys, replay cash, or release an unresolved hold.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void read()}>Review original offline batch</button>
    <label>Verify saved offline receipt index<input type="file" accept=".json,application/json" disabled={busy} style={{display:'block',maxWidth:'100%'}}
      onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void read(false,file);}}/></label>
    {checked&&<p role="status">Saved receipt index matches the original reconciled batch. No cash was posted.</p>}
    {error&&<p role="alert">{error}</p>}
    {evidence&&<><small>Original grant {evidence.grantId}</small>
      {evidence.state==='pending'?<p role="status">Original drawer still held. No reconciled receipt index is available. Cash may have been received: use the original browser or ask a manager. Do not collect again.</p>:
        <article aria-label="Verified offline receipt index" style={{display:'grid',gap:6}}>
          <p role="status">Original test batch reconciled. No cash was posted by this check.</p>
          <small>Reconciled {evidence.reconciledAt.replace('T',' ').replace('Z',' UTC')}</small>
          <p>{evidence.sales.length} original receipt(s) | Recorded test cash {money(evidence.sales.reduce((sum,r)=>sum+r.appliedCents,0))}</p>
          {evidence.sales.map(r=><div key={r.receiptId}><strong>Receipt {r.receiptId}</strong><p style={{margin:0}}>Order {r.orderId} | Applied {money(r.appliedCents)} | Change {money(r.changeCents)}</p></div>)}
          <button type="button" style={button} disabled={busy} onClick={()=>void read(true)}>Download verified offline receipt index</button>
        </article>}
    </>}
  </section>;
}
