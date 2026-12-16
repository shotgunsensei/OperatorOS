'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const endpoint='/api/modules/pet-service-manager/industry-operations/completed-care-handoff/correction';
const fields={water:'Water',activity:'Planned activity',condition:'End-of-visit condition'} as const;
type Field=keyof typeof fields;
const options:Record<Field,Record<string,string>>={
  water:{offered:'Offered',not_needed:'Not needed',needs_followup:'Needs follow-up'},
  activity:{completed:'Completed',adapted:'Adapted',not_applicable:'Not applicable'},
  condition:{settled:'Settled',needs_followup:'Needs follow-up',not_observed:'Not observed'},
};
const labels={none:'No correction recorded',pending:'Worker correction awaiting independent manager review',
  approved:'Internal correction approved',declined:'Internal correction declined'};
type View={visitVersion:number;original:Record<Field,string>;state:keyof typeof labels;canPropose:boolean;canApprove:boolean;canDecline:boolean;canDownloadOwnerAddendum?:boolean;
  proposal:{id:string;field:Field;original:string;corrected:string}|null};
type Command={action:'propose';field:Field;value:string;verified:true}|{action:'decide';proposalId:string;outcome:'approved'|'declined'};

export function PetCareCorrection({tenantId,visitId,version,ready}:{
  tenantId:string;visitId:string;version:number;ready:boolean;
}){
  const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [field,setField]=useState<Field>('water'),[value,setValue]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function run(command?:Command){
    if(!ready||pending.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');setView(null);
    try{
      const query='?'+new URLSearchParams({visitId,expectedVersion:String(version)});
      const response=await fetch(endpoint+(command?'':query),{method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',
        headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},signal:controller.signal,
        ...(command?{body:JSON.stringify({visitId,expectedVersion:version,...command})}:{})});
      if(!response.ok)throw new Error('Could not confirm the current correction. Check the exact completed visit and try again.');
      const next=await response.json() as View;
      if(next?.visitVersion!==version||!Object.hasOwn(labels,next.state)||!next.original)
        throw new Error('Could not verify the care correction response.');
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId){setView(next);setValue('');}
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not confirm correction.');}
    finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  async function downloadOwnerAddendum(){
    const proposalId=view?.proposal?.id;
    if(!ready||pending.current||!view?.canDownloadOwnerAddendum||!proposalId||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');
    try{
      const query=new URLSearchParams({visitId,expectedVersion:String(version),ownerAddendumProposal:proposalId});
      const response=await fetch(endpoint+'?'+query,{credentials:'same-origin',cache:'no-store',
        headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
      if(!response.ok)throw new Error('The approved addendum could not be verified. Check the exact completed visit again.');
      const file=await response.json() as {visitId?:string;visitVersion?:number;proposalId?:string;content?:string};
      if(file.visitId!==visitId||file.visitVersion!==version||file.proposalId!==proposalId||
        typeof file.content!=='string'||!file.content.startsWith('Visit checklist correction\n')||file.content.length>320)
        throw new Error('The addendum did not match this visit and correction.');
      if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      const url=URL.createObjectURL(new Blob([file.content],{type:'text/plain;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='visit-checklist-correction.txt';
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(error){
      if(!controller.signal.aborted){setView(null);setError(error instanceof Error?error.message:'No addendum was downloaded.');}
    }finally{if(!controller.signal.aborted){pending.current=null;setBusy(false);}}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(view?.canPropose&&Object.hasOwn(options[field],value)&&value!==view.original[field]&&new FormData(event.currentTarget).has('verified'))
      void run({action:'propose',field,value,verified:true});
  }
  return <section aria-label="Internal completed checklist correction" style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Correct a recorded checklist choice</strong>
    <p style={{color:semantic.textMuted}}>The completing worker can propose one corrected choice for independent review. The original report and any shared copy remain unchanged. A manager can separately download an approved addendum for a checklist already shared.</p>
    <button type="button" style={buttonStyles.secondary} disabled={!ready||busy} onClick={()=>void run()}>Check checklist correction</button>
    {error&&<p role="alert">{error}</p>}
    {view&&<><p role="status">{labels[view.state]}</p>
      {view.proposal&&Object.hasOwn(fields,view.proposal.field)&&<p>{fields[view.proposal.field]}: {options[view.proposal.field][view.proposal.original]} → {options[view.proposal.field][view.proposal.corrected]}</p>}
      {view.canPropose&&<form aria-label="Propose exact checklist correction" onSubmit={submit} style={{display:'grid',gap:8}}>
        <label>Checklist field <select value={field} onChange={event=>{setField(event.target.value as Field);setValue('');}}>
          {Object.entries(fields).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
        <p>Original: {options[field][view.original[field]]}</p>
        <label>Corrected choice <select value={value} onChange={event=>setValue(event.target.value)} required>
          <option value="">Choose the corrected observation</option>
          {Object.entries(options[field]).filter(([id])=>id!==view.original[field]).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
        <label><input name="verified" type="checkbox" required/> I verified the corrected choice for this exact visit.</label>
        <button type="submit" style={buttonStyles.primary} disabled={!ready||busy}>Submit internal correction</button>
      </form>}
      {view.proposal&&view.canApprove&&<button type="button" style={buttonStyles.primary} disabled={!ready||busy}
        onClick={()=>void run({action:'decide',proposalId:view.proposal!.id,outcome:'approved'})}>Approve internal correction</button>}
      {view.proposal&&view.canDownloadOwnerAddendum&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy}
        onClick={()=>void downloadOwnerAddendum()}>Download owner checklist addendum</button>}
      {view.proposal&&view.canDecline&&<button type="button" style={buttonStyles.secondary} disabled={!ready||busy}
        onClick={()=>void run({action:'decide',proposalId:view.proposal!.id,outcome:'declined'})}>Decline internal correction</button>}
    </>}
  </section>;
}
