'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {authApi,getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {readCareObservations,type CareObservations} from './PetCareChecklist';

type Draft={tenantId:string;userId:string;visitId:string;version:number;values:CareObservations};
const slug='pet-service-manager';

export function usePetCareDraft(tenantId:string,canWrite:boolean){
  const {user,loading,captureIdentity}=useAuth();
  const [draft,setDraft]=useState<Draft|null>(null);
  const [restored,setRestored]=useState<(Draft&{receipt:number})|null>(null);
  const [message,setMessage]=useState('');
  const [checking,setChecking]=useState(false);
  const action=useRef(0);
  const restoreReceipt=useRef(0);

  useEffect(()=>{
    action.current++;
    setDraft(null);setRestored(null);setMessage('');setChecking(false);
    return ()=>{action.current++;};
  },[tenantId,user,canWrite]);
  useEffect(()=>{
    const onStorage=(event:StorageEvent)=>{
      if(event.key!==null&&event.key!=='activeTenantId')return;
      if(getActiveTenantId()===tenantId)return;
      action.current++;
      setDraft(null);setRestored(null);setMessage('');setChecking(false);
    };
    window.addEventListener('storage',onStorage);
    return ()=>window.removeEventListener('storage',onStorage);
  },[tenantId]);

  function trusted(row:IndustryRecord){
    return Boolean(!loading&&canWrite&&user?.id&&getActiveTenantId()===tenantId&&row.tenantId===tenantId&&
      row.kind==='service_booking'&&row.status==='arrived'&&row.data.workerQualificationId&&
      row.data.actualArrivalWorkerId===user.id&&typeof row.data.actualArrivedAt==='string');
  }
  function matching(row:IndustryRecord,value:Draft|null){
    return Boolean(value&&trusted(row)&&value.tenantId===tenantId&&value.userId===user?.id&&
      value.visitId===row.id&&value.version===row.version);
  }
  function save(row:IndustryRecord,form:FormData){
    if(!trusted(row)||!user)return;
    const values=readCareObservations(form);
    if(!values){setMessage('Fill all three care observations before keeping them in this tab.');return;}
    action.current++;setChecking(false);
    setDraft({tenantId,userId:user.id,visitId:row.id,version:row.version,values});
    setMessage('Checklist choices kept in this tab only. Nothing was submitted or attested.');
  }
  function discard(row:IndustryRecord){
    if(draft?.visitId!==row.id)return;
    action.current++;setChecking(false);setDraft(null);setRestored(null);setMessage('');
  }
  async function restore(row:IndustryRecord){
    if(checking||!matching(row,draft)||!draft||!user)return;
    if(!navigator.onLine){setMessage('Reconnect and then choose Recover checklist. Nothing was submitted.');return;}
    const saved=draft;
    const identityStillCurrent=captureIdentity(user);
    const sequence=++action.current;
    const own=()=>sequence===action.current&&identityStillCurrent()&&getActiveTenantId()===tenantId;
    setChecking(true);setMessage('');
    try{
      const liveIdentity=await authApi.me();
      if(!own())return;
      if(liveIdentity.user?.id!==saved.userId){
        setDraft(null);setRestored(null);setMessage('The signed-in account changed. Checklist choices were discarded.');
        return;
      }
      let found:IndustryRecord|undefined;
      let after:string|undefined;
      const cursors=new Set<string>();
      do{
        const page=await industryOperationsApi.list(slug,tenantId,after);
        if(!own())return;
        if(page.records.some(record=>record.tenantId!==tenantId))throw new Error('Wrong workspace.');
        found=page.records.find(record=>record.id===saved.visitId);
        after=page.nextCursor??undefined;
        if(after&&cursors.has(after))throw new Error('Could not confirm this visit.');
        if(after)cursors.add(after);
      }while(after&&!found&&cursors.size<30);
      if(!own())return;
      if(after&&!found&&cursors.size>=30)throw new Error('Could not confirm this visit.');
      if(!found||!matching(found,saved)){
        setDraft(null);setRestored(null);setMessage('The visit changed or is no longer assigned to this account. Checklist choices were discarded.');
        return;
      }
      setRestored({...saved,receipt:++restoreReceipt.current});
      setMessage('Choices recovered. Review them and complete the visit yourself. Nothing was submitted.');
    }catch(err){
      if(!own())return;
      const status=typeof err==='object'&&err&&'status' in err?err.status:undefined;
      if(status===401||status===403){
        setDraft(null);setRestored(null);setMessage('The session can no longer edit this visit. Checklist choices were discarded.');
      }else setMessage('Could not confirm this visit online. The choices are still held in this tab.');
    }finally{
      if(own())setChecking(false);
    }
  }
  return {trusted,matching:(row:IndustryRecord)=>matching(row,draft),forVisit:(row:IndustryRecord)=>matching(row,restored)?restored:null,
    save,discard,restore,message,checking};
}
