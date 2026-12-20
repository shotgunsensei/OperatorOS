'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {exactPetRoomProof,type PetRescheduleRoomSelection} from './pet-reschedule-room-proof';

type RoomOption={id:string;label:string};
const notVerified='Recorded room capacity could not be verified for these terms. No reservation was made.';

export function PetRescheduleRoomCheck({tenantId,id,version,currentRoom,ready,alternatives=[]}:{
  tenantId:string;id:string;version:number;currentRoom?:string;ready:boolean;alternatives?:RoomOption[];
}){
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [compared,setCompared]=useState<{label:string;message:string}[]>([]);
  const pending=useRef<AbortController|null>(null);
  const button=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    const form=button.current?.form;
    const clear=()=>{pending.current?.abort();pending.current=null;setBusy(false);setNotice('');setCompared([]);};
    const clearIfRoomTermsChange=(event:Event)=>{
      if((event.target instanceof HTMLInputElement||event.target instanceof HTMLSelectElement)&&
        ['date','start','duration','roomReplacement','roomCompare'].includes(event.target.name))clear();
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
    const alternate=String(data.get('roomCompare')??'');
    const room=alternatives.find(option=>option.id===selection.roomId);
    const comparison=alternatives.find(option=>option.id===alternate);
    if(alternate&&(!room||!comparison||alternate===selection.roomId)){
      setNotice('Choose a different managed room for the comparison.');return;
    }
    const controller=new AbortController();pending.current=controller;setNotice('');setCompared([]);setBusy(true);
    async function read(terms:PetRescheduleRoomSelection){
      try{
        const query=new URLSearchParams(Object.entries(terms).map(([key,value])=>[key,String(value)]));
        const reply=await fetch('/api/modules/pet-service-manager/industry-operations/reschedule-room-check?'+query,{cache:'no-store',
          credentials:'same-origin',headers:{'X-Tenant-Id':tenantId},signal:controller.signal});
        return (reply.ok?exactPetRoomProof(terms,await reply.json()):null)??notVerified;
      }catch{return notVerified;}
    }
    try{
      if(room&&comparison){
        const [primary,other]=await Promise.all([read(selection),read({...selection,roomId:comparison.id})]);
        if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setCompared([
          {label:'Selected room: '+room.label,message:primary},{label:'Alternative room: '+comparison.label,message:other},
        ]);
      }else{
        const message=await read(selection);
        if(!controller.signal.aborted&&getActiveTenantId()===tenantId)setNotice(message);
      }
    }finally{
      if(pending.current===controller){pending.current=null;setBusy(false);}
    }
  }
  return <div style={{minWidth:0,overflowWrap:'anywhere'}}>
    {alternatives.length>1&&<label style={{display:'grid'}}>
      Compare with another managed room (optional)
      <select name="roomCompare" defaultValue="" disabled={!ready} style={{maxWidth:'100%',minWidth:0,minHeight:44}}>
        <option value="">Check only the selected room</option>
        {alternatives.map(room=><option key={room.id} value={room.id}>{room.label}</option>)}
      </select>
    </label>}
    <button ref={button} type="button" style={buttonStyles.secondary} disabled={!ready||busy}
      onClick={()=>void check()}>Check selected room capacity</button>
    {notice&&<p role="status">{notice}</p>}
    {compared.length>0&&<div role="status">{compared.map(row=><p key={row.label}><strong>{row.label}</strong>: {row.message}</p>)}
      <p>Comparing does not change the room or reserve either option.</p>
    </div>}
  </div>;
}
