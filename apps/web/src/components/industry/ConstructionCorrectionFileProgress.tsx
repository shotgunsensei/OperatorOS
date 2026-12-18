'use client';

import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';

const labels={
 awaiting_check:'Waiting for the file check.',
 check_unavailable:'The file check is not available yet.',
 checked:'File check complete. This does not verify the correction.',
 blocked:'This file did not pass the check.',
} as const;
const unavailable='Private file progress is unavailable for this correction.';
type Scope={tenantId:string;projectId:string;correctionId:string;revision:number};

function readState(value:unknown):keyof typeof labels|null{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||
    !('state' in value)||typeof value.state!=='string'||!Object.hasOwn(labels,value.state))return null;
 return value.state as keyof typeof labels;
}

export function ConstructionCorrectionFileProgress(scope:Scope){
 return <CurrentProgress key={JSON.stringify([scope.tenantId,scope.projectId,scope.correctionId,scope.revision])} {...scope}/>;
}

function CurrentProgress({tenantId,projectId,correctionId,revision}:Scope){
 const active=useRef<AbortController|null>(null);
 const [status,setStatus]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function check(){
  if(active.current)return;
  setStatus('');
  if(getActiveTenantId()!==tenantId||!Number.isInteger(revision)||revision<1||revision>2147483647){
   setStatus(unavailable);return;
  }
  const controller=new AbortController();
  active.current=controller;setBusy(true);
  try{
   const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/inspection-corrections/'+
    encodeURIComponent(correctionId)+'/revisions/'+revision+'/private-file-progress';
   const response=await fetch(path,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{Accept:'application/json','X-Tenant-Id':tenantId},signal:controller.signal});
   if(!response.ok)throw new Error('Status unavailable');
   const state=readState(await response.json());
   if(controller.signal.aborted)return;
   setStatus(state&&getActiveTenantId()===tenantId?labels[state]:unavailable);
  }catch{
   if(!controller.signal.aborted)setStatus(unavailable);
  }finally{
   if(!controller.signal.aborted&&active.current===controller){active.current=null;setBusy(false);}
  }
 }
 return <section aria-label="Private file progress" style={{display:'grid',gap:space.xs,minWidth:0,overflowWrap:'anywhere'}}>
  <button type="button" disabled={busy} style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
    onClick={()=>void check()}>Check private file progress</button>
  {(busy||status)&&<span role="status">{busy?'Checking current file status…':status}</span>}
 </section>;
}
