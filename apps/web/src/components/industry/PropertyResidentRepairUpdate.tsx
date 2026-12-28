'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Scope={handoffId:string;caseId:string;sourceVersion:number;snapshotDigest:string};
type Preview={state:'ready';handoffId:string;caseId:string;sourceVersion:number;snapshotDigest:string;reviewDigest:string;preview:string};
type Receipt={state:'published';handoffId:string;caseId:string;sourceVersion:number;publishedVersion:number;reviewDigest:string;current:boolean};
const digest=/^[a-f0-9]{64}$/;
const neutral='Management reviewed the internal maintenance evidence. Your report remains under review.';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};

export default function PropertyResidentRepairUpdate({tenantId,source,disabled}:{tenantId:string;source:Scope;disabled:boolean}){
  const [preview,setPreview]=useState<Preview|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[checked,setChecked]=useState(false);
  const [pending,setPending]=useState<Preview|null>(null),[retryAllowed,setRetryAllowed]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const valid=(r:Preview|Receipt)=>r&&r.handoffId===source.handoffId&&r.caseId===source.caseId&&r.sourceVersion===source.sourceVersion&&digest.test(r.reviewDigest);
  const exactPreview=(r:Preview|Receipt):r is Preview=>valid(r)&&r.state==='ready'&&r.snapshotDigest===source.snapshotDigest&&typeof r.preview==='string'&&
    [...r.preview].length<=300&&(r.preview===neutral||r.preview.endsWith('\n'+neutral));
  const exactReceipt=(r:Preview|Receipt,expected?:Preview):r is Receipt=>valid(r)&&r.state==='published'&&r.publishedVersion===source.sourceVersion+1&&typeof r.current==='boolean'&&
    (!expected||r.reviewDigest===expected.reviewDigest);
  async function run(action:'read'|'publish'){
    if(controller.current||disabled||action==='publish'&&(!preview||!checked||pending&&!retryAllowed))return;
    const ctl=new AbortController();controller.current=ctl;setBusy(true);setError('');setRetryAllowed(false);
    const basis=action==='publish'?preview:null;
    if(basis)setPending(basis);
    if(action==='read'){setPreview(null);setChecked(false);setReceipt(null);}
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Organization changed.');
      const response=await fetch('/api/modules/hoa-property-management/maintenance-handoffs/'+encodeURIComponent(source.handoffId)+'/resident-update',{
        method:basis?'PUT':'GET',credentials:'same-origin',signal:ctl.signal,cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,...(basis?{'Content-Type':'application/json'}:{})},
        ...(basis?{body:JSON.stringify({sourceVersion:basis.sourceVersion,snapshotDigest:basis.snapshotDigest,reviewDigest:basis.reviewDigest,residentVisibleConfirmed:true})}:{})});
      const data=await response.json();if(ctl.signal.aborted||getActiveTenantId()!==tenantId)throw new Error('Organization changed.');
      if(!response.ok){
        if([400,401,403,404,409].includes(response.status)){setPreview(null);setChecked(false);setPending(null);setReceipt(null);}
        throw new Error('Publication is unavailable or the source changed.');
      }
      if(exactReceipt(data,basis??pending??undefined)){
        setReceipt(data);setPreview(null);setChecked(false);setPending(null);
      }else if(!basis&&exactPreview(data)&&(!pending||data.reviewDigest===pending.reviewDigest&&data.preview===pending.preview)){
        setPreview(data);setRetryAllowed(Boolean(pending));
      }else throw new Error('The exact update or receipt could not be verified.');
    }catch{
      if(!ctl.signal.aborted){setChecked(false);setError('No new outcome was confirmed. Check the retained update before trying again. Current reviewer and resident access are required.');}
    }finally{if(controller.current===ctl){controller.current=null;if(!ctl.signal.aborted)setBusy(false);}}
  }
  return <section aria-label="Resident-visible maintenance update" style={{...cardStyle,minWidth:0,display:'grid',gap:8,padding:12,overflowWrap:'anywhere'}}>
    <h4>Resident-visible status update</h4><p>Private evidence remains internal. Only the currently assigned reviewer who accepted this exact handoff may publish the neutral update to the original resident’s existing report. No message is sent; the report stays under review.</p>
    <button type="button" style={button} disabled={busy||disabled} onClick={()=>void run('read')}>{pending?'Check saved resident update':receipt?'Check retained update':'Preview resident-visible update'}</button>
    {error&&<p role="alert">{error}</p>}
    {receipt&&<p role="status">{receipt.current?'Exact resident-visible status recorded. The report remains under review.':'Original resident-visible status was recorded; a later case version exists. This is historical only.'}</p>}
    {preview&&<div style={{display:'grid',gap:8,minWidth:0}}>
      <strong>Exact text the resident will see</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{preview.preview}</p>
      <label><input type="checkbox" checked={checked} disabled={busy||disabled||Boolean(pending&&!retryAllowed)} onChange={e=>setChecked(e.target.checked)}/> I approve this exact text for the original resident’s private report.</label>
      <button type="button" style={button} disabled={busy||disabled||!checked||Boolean(pending&&!retryAllowed)} onClick={()=>void run('publish')}>{pending?'Retry the exact reviewed update':'Publish resident-visible status'}</button>
    </div>}
  </section>;
}
