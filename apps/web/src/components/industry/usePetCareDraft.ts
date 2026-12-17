'use client';

import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {authApi,getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {canSealPetCareRestart,discardPetCareRestart,openPetCareRestart,sealPetCareRestart} from './pet-care-restart-store';
import {readCareObservations,type CareObservations} from './PetCareChecklist';

type RestartSeal={id:string;scope:string;expires:number};
type Draft={tenantId:string;userId:string;visitId:string;version:number;values:CareObservations};
const slug='pet-service-manager';
class ScopeRejected extends Error{}
async function freshRestartScope(tenantId:string,row:IndustryRecord){
  const query=new URLSearchParams({visitId:row.id,expectedVersion:String(row.version)});
  const response=await fetch('/api/modules/'+slug+'/industry-operations/care-recovery-scope?'+query,{
    headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store'});
  if([400,401,403,404,409].includes(response.status))throw new ScopeRejected();
  if(!response.ok)throw new Error('Current visit scope could not be verified');
  const data:unknown=await response.json();
  if(!data||typeof data!=='object'||Object.keys(data).length!==1||!('scopeSeal' in data)||
    typeof data.scopeSeal!=='string'||!/^[a-f0-9]{64}$/.test(data.scopeSeal))throw new ScopeRejected();
  return data.scopeSeal;
}

export function usePetCareDraft(tenantId:string,canWrite:boolean){
  const {user,loading,captureIdentity}=useAuth();
  const [draft,setDraft]=useState<Draft|null>(null);
  const [restored,setRestored]=useState<(Draft&{receipt:number;restart?:RestartSeal})|null>(null);
  const [message,setMessage]=useState('');
  const [checking,setChecking]=useState(false);
  const action=useRef(0);
  const restoreReceipt=useRef(0);
  const lastKnownScope=useRef<{tenantId:string;userId:string}|null>(null);
  const savedRestart=useRef<{visitId:string;id:string}|null>(null);
  const restartBusy=useRef(false);
  useEffect(()=>{
    if(loading)return;
    const before=lastKnownScope.current;
    if(before&&(before.tenantId!==tenantId||before.userId!==user?.id)){
      savedRestart.current=null;
      if(canSealPetCareRestart())void discardPetCareRestart().catch(()=>{});
    }
    lastKnownScope.current=user?.id?{tenantId,userId:user.id}:null;
  },[tenantId,user?.id,loading]);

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
      savedRestart.current=null;
      if(canSealPetCareRestart())void discardPetCareRestart().catch(()=>{});
    };
    window.addEventListener('storage',onStorage);
    return ()=>window.removeEventListener('storage',onStorage);
  },[tenantId]);

  useEffect(()=>{
    const seal=restored?.restart;
    if(!seal)return;
    const timer=window.setTimeout(()=>{
      setRestored(null);setMessage('Saved choices expired. Enter the current observations manually.');
      void discardPetCareRestart(seal.id).catch(()=>{});
    },Math.max(0,seal.expires-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[restored]);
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
  async function restart(row:IndustryRecord,form?:FormData){
    if(checking||restartBusy.current||!trusted(row)||!user)return;
    if(!canSealPetCareRestart()){setMessage('Secure restart storage is unavailable. Keep the choices in this tab instead.');return;}
    if(!navigator.onLine){setMessage('Reconnect to verify the current visit. Nothing was submitted.');return;}
    const values=form?readCareObservations(form):null;
    if(form&&!values){setMessage('Fill the three checklist observations first.');return;}
    const identityStillCurrent=captureIdentity(user), sequence=++action.current;
    const own=()=>sequence===action.current&&identityStillCurrent()&&getActiveTenantId()===tenantId;
    restartBusy.current=true;setChecking(true);setMessage('');
    try{
      const scope=await freshRestartScope(tenantId,row);
      if(!own())return;
      if(values){
        const id=await sealPetCareRestart(scope,values);
        if(!own()){await discardPetCareRestart(id);return;}
        savedRestart.current={visitId:row.id,id};
        setMessage('Three choices secured on this browser for up to 20 minutes. Nothing was submitted.');
      }else{
        const saved=await openPetCareRestart(scope);
        if(!own())return;
        if(!saved){setMessage('No matching saved choices. They may have expired or the session or visit changed.');return;}
        savedRestart.current={visitId:row.id,id:saved.id};
        setRestored({tenantId,userId:user.id,visitId:row.id,version:row.version,values:saved.choices,
          receipt:++restoreReceipt.current,restart:{id:saved.id,scope,expires:saved.expires}});
        setMessage('Choices recovered. Review them and complete the visit yourself. Nothing was submitted.');
      }
    }catch(err){
      if(!own())return;
      if(err instanceof ScopeRejected){
        const saved=savedRestart.current;
        if(saved?.visitId===row.id){
          savedRestart.current=null;
          await discardPetCareRestart(saved.id).catch(()=>{});
        }
        if(own()){
          setRestored(value=>value?.visitId===row.id?null:value);
          setMessage('The current assignment or session could not be verified. Nothing was recovered.');
        }
      }else setMessage('Could not verify or open restart storage. Keep the choices in this tab and try again.');
    }finally{restartBusy.current=false;if(own())setChecking(false);}
  }
  async function checkBeforeSubmit(row:IndustryRecord):Promise<boolean>{
    const seal=restored?.restart;
    if(!seal)return true;
    if(!matching(row,restored)){setRestored(null);return false;}
    if(restartBusy.current||!user||!navigator.onLine)return false;
    const stillCurrent=captureIdentity(user), sequence=++action.current;
    const own=()=>sequence===action.current&&stillCurrent()&&getActiveTenantId()===tenantId;
    restartBusy.current=true;setChecking(true);
    try{
      if(Date.now()>=seal.expires||await freshRestartScope(tenantId,row)!==seal.scope||Date.now()>=seal.expires)
        throw new ScopeRejected();
      return own();
    }catch(err){
      if(own()){
        if(err instanceof ScopeRejected){
          await discardPetCareRestart(seal.id).catch(()=>{});
          if(own()){setRestored(null);setMessage('Saved choices expired or changed. Reopen the current visit before manually entering them.');}
        }else setMessage('Could not confirm the signed visit. Nothing was submitted.');
      }
      return false;
    }finally{restartBusy.current=false;if(own())setChecking(false);}
  }
  async function discardRestart(){
    if(restartBusy.current)return;
    try{await discardPetCareRestart();savedRestart.current=null;setRestored(null);setMessage('Saved restart choices discarded.');}
    catch{setMessage('Restart storage was unavailable.');}
  }
  function clearAfterCompletion(row:IndustryRecord){
    const saved=savedRestart.current;
    if(saved?.visitId===row.id){savedRestart.current=null;void discardPetCareRestart(saved.id).catch(()=>{});}
    discard(row);
  }
  return {trusted,matching:(row:IndustryRecord)=>matching(row,draft),forVisit:(row:IndustryRecord)=>matching(row,restored)?restored:null,
    save,discard,restore,restart,checkBeforeSubmit,discardRestart,clearAfterCompletion,message,checking};
}
