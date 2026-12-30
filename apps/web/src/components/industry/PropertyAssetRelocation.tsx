'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Move={requestId:string;assetId:string;assetVersion:number;fromUnitId:string;fromUnitVersion:number;toUnitId:string;toUnitVersion:number;locationKind:string;locationDetail:string;condition:string;observation:string;reason:string;actualMoveConfirmed:true};
type Receipt={requestId:string;assetId:string;assetTag:string;beforeVersion:number;afterVersion:number;fromUnitId:string;toUnitId:string;fromLocationKind:string;fromLocationDetail:string;toLocationKind:string;toLocationDetail:string;condition:string;observation:string;reason:string};
export default function PropertyAssetRelocation({tenantId,asset,units,allowed,openWork,onChanged}:{tenantId:string;asset:IndustryRecord;units:IndustryRecord[];allowed:boolean;openWork:boolean;onChanged:()=>void}){
  const [pending,setPending]=useState<Move|null>(null),[history,setHistory]=useState<Receipt[]|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const unit=units.find(u=>u.id===asset.data.unitId);
  const name=(id:string)=>{const u=units.find(row=>row.id===id);return u?String(u.data.propertyName)+' / '+String(u.data.unitCode):'Historical location '+id;};
  const exact=(r:Receipt)=>r&&r.assetId===asset.id&&r.assetTag===asset.data.assetTag&&Number.isInteger(r.beforeVersion)&&r.afterVersion===r.beforeVersion+1&&typeof r.fromUnitId==='string'&&typeof r.toUnitId==='string'&&r.fromUnitId!==r.toUnitId&&typeof r.fromLocationDetail==='string'&&typeof r.toLocationDetail==='string'&&typeof r.reason==='string';
  async function run(mode:'move'|'recover'|'history',command?:Move){
    if(!allowed||active.current||getActiveTenantId()!==tenantId)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setMessage('');if(command)setPending(command);
    try{
      const response=await fetch('/api/modules/hoa-property-management/industry-operations/asset-intake/relocation'+(mode==='move'?'':'/'+mode),{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},body:JSON.stringify(command??{assetId:asset.id})});
      if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!response.ok){if([401,403,404].includes(response.status)){setHistory(null);setPending(null);}else if(mode==='move'&&!pending&&[400,409].includes(response.status))setPending(null);throw Error();}
      const data=await response.json();if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
      if(mode==='history'){if(data.assetId!==asset.id||!Array.isArray(data.movements)||!data.movements.every(exact))throw Error();setHistory(data.movements);return;}
      const receipt:Receipt=data.receipt;
      if(!command||!exact(receipt)||receipt.requestId!==command.requestId||receipt.beforeVersion!==command.assetVersion||receipt.fromUnitId!==command.fromUnitId||receipt.toUnitId!==command.toUnitId||receipt.toLocationKind!==command.locationKind||receipt.toLocationDetail!==command.locationDetail||receipt.condition!==command.condition||receipt.observation!==command.observation||receipt.reason!==command.reason)throw Error();
      setPending(null);setHistory(null);setMessage('Retained physical equipment movement confirmed. Original maintenance remains at its recorded location; new work uses the current location.');onChanged();
    }catch{if(!controller.signal.aborted)setMessage('Could not confirm the exact equipment movement. Open work, preventive binding, replacement lineage or changed location may prevent it. Check history before another movement.');}
    finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!unit||pending||openWork||asset.status!=='active')return;const f=new FormData(event.currentTarget),get=(key:string)=>String(f.get(key)??'').trim(),destination=units.find(u=>u.id===get('destination')&&u.id!==unit.id);
    if(!destination||f.get('confirmed')!=='on')return;
    void run('move',{requestId:crypto.randomUUID(),assetId:asset.id,assetVersion:asset.version,fromUnitId:unit.id,fromUnitVersion:unit.version,toUnitId:destination.id,toUnitVersion:destination.version,locationKind:get('kind'),locationDetail:get('detail'),condition:get('condition'),observation:get('observation'),reason:get('reason'),actualMoveConfirmed:true});
  }
  return <details style={{...cardStyle,padding:space.md,minWidth:0}}><summary>Record actual physical equipment relocation</summary>
    <p>Same tagged equipment, new verified property location. Original accepted work remains at its original location. Resolve open work first; bound preventive plans and replacement lineage require separate review. No ownership, billing, access or service assignment changes.</p>
    <button type="button" disabled={!allowed||busy} style={buttonStyles.secondary} onClick={()=>void run('history')}>Load movement history</button>
    {history&&<div style={{overflowWrap:'anywhere'}}>{history.length===0?<p>No recorded movements.</p>:history.map(r=><p key={r.requestId}>{name(r.fromUnitId)} ({r.fromLocationDetail}) → {name(r.toUnitId)} ({r.toLocationDetail}) · v{r.beforeVersion} to v{r.afterVersion} · {r.reason}</p>)}</div>}
    {asset.status==='active'&&unit&&<form onSubmit={submit} style={{display:'grid',gap:space.sm}}>
      <fieldset disabled={!allowed||busy||!!pending||openWork} style={{display:'grid',gap:space.sm,minWidth:0}}>
        <p>Current recorded location: {name(unit.id)}</p>
        <label>Verified destination <select name="destination" defaultValue="" required><option value="">Choose another active location</option>{units.filter(u=>u.id!==unit.id).map(u=><option key={u.id} value={u.id}>{name(u.id)}</option>)}</select></label>
        <label>Destination kind <select name="kind"><option value="unit">Unit</option><option value="common_area">Common area</option></select></label>
        <label>Destination detail <input name="detail" maxLength={160} required/></label>
        <label>Observed condition at destination <select name="condition" defaultValue="unknown">{['good','attention','out_of_service','unknown'].map(v=><option key={v}>{v}</option>)}</select></label>
        <label>Actual observation <textarea name="observation" maxLength={1000} required rows={3}/></label>
        <label>Movement reason <textarea name="reason" minLength={8} maxLength={500} required rows={2}/></label>
        <label><input name="confirmed" type="checkbox" required/> I verified the same physical tag has actually moved to this destination and observed the recorded condition.</label>
      </fieldset>
      {pending?<><button disabled={busy||!allowed} type="button" style={buttonStyles.primary} onClick={()=>void run('recover',pending)}>Check original movement</button><button disabled={busy||!allowed} type="button" style={buttonStyles.secondary} onClick={()=>void run('move',pending)}>Retry exact movement</button></>:<button style={buttonStyles.primary} disabled={!allowed||busy||openWork||units.length<2}>Record verified movement</button>}
    </form>}
    {message&&<p role="status">{message}</p>}
  </details>;
}
