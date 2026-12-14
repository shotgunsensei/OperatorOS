'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import PropertyReceivableReview from './PropertyReceivableReview';
type Unit={id:string;label:string};
type Props={tenantId:string;reviewId:string;units:Unit[]};

export default function PropertyReceivableReviewEntry({tenantId,reviewId,units}:Props){
 const {user,loading,authError,captureIdentity}=useAuth();
 const selectionVersion=useRef(0);
 const [choice,setChoice]=useState<{unitId:string;valid:()=>boolean}|null>(null);
 const [unavailable,setUnavailable]=useState<{valid:()=>boolean}|null>(null);
 const [sourceUnavailable,setSourceUnavailable]=useState<{valid:()=>boolean}|null>(null);
 useEffect(()=>{
  selectionVersion.current++;
  setChoice(null);setUnavailable(null);setSourceUnavailable(null);
  const invalidate=(event:StorageEvent)=>{if(event.key===null||event.key==='activeTenantId'){selectionVersion.current++;setChoice(null);setUnavailable(null);setSourceUnavailable(null);}};
  window.addEventListener('storage',invalidate);
  return()=>window.removeEventListener('storage',invalidate);
 },[tenantId,reviewId,user,loading,authError]);
 const label=units.find(unit=>unit.id===choice?.unitId);
 const eligible=user&&!loading&&!authError&&getActiveTenantId()===tenantId&&units.length>0;
 if(!eligible||unavailable?.valid())return null;
 return <section aria-label="Review held assessment source evidence" style={{display:'grid',gap:8,minWidth:0}}>
  <label>Unit for historical source review
   <select style={{display:'block',width:'100%',minWidth:0}} value={choice?.valid()&&label?label.id:''}
     onChange={event=>{
      const id=event.target.value;
      const owned=captureIdentity(user);
      const version=++selectionVersion.current;
      setSourceUnavailable(null);
      setChoice(id&&units.some(unit=>unit.id===id)?{unitId:id,valid:()=>owned()&&selectionVersion.current===version&&getActiveTenantId()===tenantId}:null);
     }}>
    <option value="">Select one reviewed unit</option>
    {units.map(unit=><option key={unit.id} value={unit.id}>{unit.label} · {unit.id.slice(-6)}</option>)}
   </select>
  </label>
  {sourceUnavailable?.valid()&&<p role="status">That exact historical source is unavailable. Choose another unit to review.</p>}
  {choice&&label&&choice.valid()&&<PropertyReceivableReview key={label.id} tenantId={tenantId} reviewId={reviewId} unitId={label.id}
    isCurrent={choice.valid} onUnavailable={exactSourceMissing=>{
      if(!choice.valid())return;
      if(exactSourceMissing)setSourceUnavailable({valid:choice.valid});
      else setUnavailable({valid:choice.valid});
      setChoice(null);
    }}/>}
 </section>;
}
