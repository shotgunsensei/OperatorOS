'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {exactPetRoomProof,type PetRescheduleRoomSelection} from './pet-reschedule-room-proof';

export function PetRescheduleRoomCheck({tenantId,id,version,currentRoom,ready}:{
  tenantId:string;id:string;version:number;currentRoom?:string;ready:boolean;
}){
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  const button=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    const form=button.current?.form;
    const clear=()=>{pending.current?.abort();pending.current=null;setBusy(false);setNotice('');};
    const clearIfRoomTermsChange=(event:Event)=>{
      if((event.target instanceof HTMLInputElement||event.target instanceof HTMLSelectElement)&&
        ['date','start','duration','roomReplacement'].includes(event.target.name))clear();
    };
    form?.addEventListener('input',clearIfRoomTermsChange);
    form?.addEventListener('change',clearIfRoomTermsChange);
    form?.addEventListener('reset',clear);
    if(!ready)clear();
    return ()=>{
      pending.current?.abort();pending.current=null;
      form?.removeEventListener('input',clearIfRoomTermsChange);
      form?.removeEventListener('change',clearIfRoomTermsChange);
      form?.removeEventListener('reset',clear);
    };
  },[ready]);
  async function check(){
    const form=button.current?.form;
    if(!form||!ready||pending.current||getActiveTenantId()!==tenantId)return;
    const data=new FormData(form);
    const selection:PetRescheduleRoomSelection={visitId:id,expectedVersion:version,roomId:String(data.get('roomReplacement')||currentRoom||''),
      date:String(data.get('date')??''),startTime:String(data.get('start')??''),duration:Number(data.get('duration'))};
    if(!selection.roomId||!selection.date||!selection.startTime||!Number.isInteger(selection.duration)||
      selection.duration<5||selection.duration>480){
      setNotice('Choose a managed room, date, start time and valid duration first.');return;
    }
    const controller=new AbortController();pending.current=controller;setNotice('');setBusy(true);
    try{
      const query=new URLSearchParams(Object.entries(selection).map(([key,value])=>[key,String(value)]));
      const reply=await fetch('/api/modules/pet-service-manager/industry-operations/reschedule-room-check?'+query,{cache:'no-store',
        credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
      if(!reply.ok)throw new Error();
      const message=exactPetRoomProof(selection,await reply.json());
      if(!message)throw new Error();
      if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setNotice(message);
    }catch{
      if(!controller.signal.aborted)setNotice('Recorded room capacity could not be verified for these terms. No reservation was made.');
    }finally{
      if(pending.current===controller){pending.current=null;setBusy(false);}
    }
  }
  return <div>
    <button ref={button} type="button" style={buttonStyles.secondary} disabled={!ready||busy}
      onClick={()=>void check()}>Check selected room capacity</button>
    {notice&&<p role="status">{notice}</p>}
  </div>;
}
