'use client';
import {useRef,useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {type IndustryRecord,type useIndustryRecords} from './useIndustryRecords';
const panel:CSSProperties={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0,overflowWrap:'anywhere'};
const input:CSSProperties={width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44};
const actions={move:'Move to another bin',quarantine:'Quarantine damaged / suspect item',release:'Release after condition inspection',retire:'Retire from active stock'} as const;
type Action=keyof typeof actions;
type Command={stockId:string;intakeId:string;expectedVersion:number;expectedStatus:string;expectedBin:string;expectedCondition:string;action:Action;destination:string;condition:string;reference:string;reason:string;verified:true};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export default function ConsignmentOwnedMovement({tenantId,item,ops,canEdit}:{tenantId:string;item:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [action,setAction]=useState<Action>('move'),[destination,setDestination]=useState(''),[condition,setCondition]=useState(''),[reference,setReference]=useState(''),[reason,setReason]=useState(''),[verified,setVerified]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<Command|null>(null),[checking,setChecking]=useState(false),[notice,setNotice]=useState('');
 const running=useRef(false);
 const currentBin=String(item.data.binCode),currentCondition=String(item.data.condition),available=item.status==='received'||item.status==='quarantined';
 const eligibleTag=ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)&&String(r.data.sku??'').trim().toUpperCase()===String(item.data.sku??'').trim().toUpperCase());
 const enabled=!pending&&!checking&&!ops.working&&!ops.refreshRequired&&!ops.loading&&eligibleTag.length===1&&eligibleTag[0].id===item.id&&canEdit&&ops.canManage&&ops.consignmentOwnedIntake&&item.tenantId===tenantId&&getActiveTenantId()===tenantId&&available&&uuid.test(String(item.data.ownedIntakeId));
 const nextBin=action==='retire'?currentBin:destination.trim().toUpperCase(),nextCondition=action==='quarantine'?'needs_review':action==='release'?condition:currentCondition;
 const newStatus=action==='quarantine'?'quarantined':action==='release'?'received':action==='retire'?'retired':item.status;
 const ready=enabled&&verified&&/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference.trim().toUpperCase())&&reason.trim().length>=8&&reason.trim().length<=180&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(nextBin)&&
  (action!=='move'||nextBin!==currentBin)&&(action!=='release'||(item.status==='quarantined'&&['new','excellent','good','fair'].includes(condition)))&&(action!=='quarantine'||item.status==='received');
 const reset=()=>{setVerified(false);setError('');};
 async function save(){
  if(!ready||running.current)return;
  const data:Command={stockId:item.id,intakeId:String(item.data.ownedIntakeId),expectedVersion:item.version,expectedStatus:item.status,expectedBin:currentBin,expectedCondition:currentCondition,action,destination:nextBin,condition:nextCondition,reference:reference.trim().toUpperCase(),reason:reason.trim(),verified:true};
  running.current=true;setPending(data);setNotice('');
  try{await ops.create({kind:'owned_stock_movement',title:'Reviewed shop-owned stock action',status:'recorded',data},saved=>saved.kind==='owned_stock_movement'&&saved.status==='recorded'&&saved.data.stockId===item.id&&saved.data.intakeId===data.intakeId&&saved.data.reference===data.reference&&saved.data.action===action&&saved.data.destination===nextBin&&saved.data.condition===nextCondition&&saved.data.expectedVersion===item.version&&saved.data.newVersion===item.version+1&&saved.data.newStatus===newStatus);setPending(null);ops.reload();}
  catch(e){setError(e instanceof Error?e.message:'The action could not be confirmed. Check the original request without repeating it.');}finally{running.current=false;}
 }
 async function recover(){
  if(!pending||running.current||!ops.canManage||getActiveTenantId()!==tenantId)return;
  const c=pending,status=c.action==='quarantine'?'quarantined':c.action==='release'?'received':c.action==='retire'?'retired':c.expectedStatus;
  running.current=true;setChecking(true);setError('');
  try{
   const r=await fetch('/api/modules/consignment/industry-operations/owned-movement-receipt',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(c)}),result=await r.json();
   if(getActiveTenantId()!==tenantId)return;
   if(!r.ok||!uuid.test(result.id)||!result.data||!Object.entries(c).filter(([k])=>k!=='verified').every(([k,v])=>result.data[k]===v)||result.data.newVersion!==c.expectedVersion+1||result.data.newStatus!==status)throw Error('Original exact owned action not confirmed. No additional stock action was attempted.');
   setPending(null);setVerified(false);setNotice('Exact original physical stock action confirmed. No additional stock action was submitted.');ops.reload();
  }catch(e){if(getActiveTenantId()===tenantId)setError(e instanceof Error?e.message:'Original stock action not confirmed.');}
  finally{running.current=false;setChecking(false);}
 }
 if(!available)return <small>Retired from active inventory. Original acquisition and physical action history remain retained; no sale or disposal payment recorded.</small>;
 return <details style={panel}><summary>Manage exact owned item</summary>
  <div style={{display:'grid',gap:8}}><small>Current {item.status} · {currentBin} · {currentCondition} · revision {item.version}</small>
   <label>Physical action<select style={input} value={action} disabled={!enabled} onChange={e=>{reset();setAction(e.target.value as Action);setDestination('');setCondition('');}}><option value="move">{actions.move}</option>{item.status==='received'&&<option value="quarantine">{actions.quarantine}</option>}{item.status==='quarantined'&&<option value="release">{actions.release}</option>}<option value="retire">{actions.retire}</option></select></label>
   {action!=='retire'&&<label>Verified destination bin<input style={input} value={destination} disabled={!enabled} maxLength={51} onChange={e=>{reset();setDestination(e.target.value);}}/></label>}
   {action==='release'&&<label>Condition after inspection<select style={input} value={condition} disabled={!enabled} onChange={e=>{reset();setCondition(e.target.value);}}><option value="">Select actual condition</option>{['new','excellent','good','fair'].map(c=><option key={c}>{c}</option>)}</select></label>}
   <label>Unique physical action reference<input style={input} value={reference} disabled={!enabled} maxLength={80} onChange={e=>{reset();setReference(e.target.value);}}/></label>
   <label>Reason and observed evidence<textarea style={input} value={reason} disabled={!enabled} maxLength={180} onChange={e=>{reset();setReason(e.target.value);}}/></label>
   <div role="status">Current {currentBin} / {currentCondition} → {nextBin||'choose bin'} / {nextCondition||'choose condition'} · {newStatus}. No original cost, asking price, ownership, sale or payable change.</div>
   <label><input type="checkbox" disabled={!enabled} checked={verified} onChange={e=>setVerified(e.target.checked)}/> I physically checked this exact original tag and confirm the action already took place.{action==='retire'?' I confirmed it is removed from active stock; this does not certify disposal or create a write-off.':''}</label>
   <button type="button" disabled={!ready} style={{...buttonStyles.primary,minHeight:44}} onClick={()=>void save()}>Record reviewed stock action</button>{pending&&<section style={panel}><strong>Original physical action reference {pending.reference}</strong><p>Check the exact actor-bound original receipt without resubmitting stock movement.</p><button type="button" style={buttonStyles.secondary} disabled={checking||!ops.canManage||ops.working} onClick={()=>void recover()}>Check original owned stock action</button><button type="button" style={buttonStyles.secondary} disabled={checking||ops.working} onClick={()=>{setPending(null);setVerified(false);ops.reload();}}>Exit and refresh physical evidence</button></section>}{eligibleTag.length!==1&&<p role="alert">This exact physical tag is ambiguous in loaded inventory. No action available.</p>}{notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  </div>
 </details>;
}
