'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Receipt={oldAssetId:string;oldTag:string;oldVersion:number;retiredVersion:number;newAssetId:string;newTag:string;newVersion:number;unitId:string};
type Command={requestId:string;unitId:string;unitVersion:number;oldAssetId:string;oldVersion:number;reason:string;replacementConfirmed:true;replacement:{title:string;assetTag:string;manufacturer:string|null;model:string|null;serialNumber:string|null;installedOn:string|null;condition:string;conditionNote:string|null}};
const root='/api/modules/hoa-property-management/industry-operations/asset-intake/replacement';
const card={...cardStyle,display:'grid',gap:10,minWidth:0,maxWidth:'100%',boxSizing:'border-box',overflowWrap:'anywhere'} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const input={width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box'} as const;
export default function PropertyAssetReplacement({tenantId,asset,unit,openWork,allowed,onChanged,onOpen}:{tenantId:string;asset?:IndustryRecord;unit?:IndustryRecord;openWork:boolean;allowed:boolean;onChanged:()=>void;onOpen:(id:string)=>void}){
 const [command,setCommand]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[history,setHistory]=useState<{assetId:string;lineage:Receipt[]}|null>(null);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const allowedNow=allowed&&getActiveTenantId()===tenantId;
 async function post(path:string,body:unknown,signal:AbortSignal){
  if(!allowedNow||getActiveTenantId()!==tenantId)throw Error('Current manager access is required.');
  const r=await fetch(root+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(getActiveTenantId()!==tenantId||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Scope or response changed.');
  if(!r.ok){const e=await r.json().catch(()=>({}));throw Error(e.error??'Could not confirm exact replacement.');}
  return r.json();
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current||!allowedNow)return;const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');setError('');void fn(ctl.signal).catch(e=>{if(!ctl.signal.aborted)setError(e.message??'Could not confirm exact replacement.');}).finally(()=>{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}});}
 function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!allowedNow||!asset||!unit||asset.status!=='active'||openWork||command||active.current||asset.tenantId!==tenantId||unit.tenantId!==tenantId||asset.data.unitId!==unit.id)return;
  const form=new FormData(event.currentTarget),v=(key:string)=>String(form.get(key)??'').trim(),o=(key:string)=>v(key)||null;
  if(form.get('confirm')!=='on')return;
  const draft:Command={requestId:crypto.randomUUID(),unitId:unit.id,unitVersion:unit.version,oldAssetId:asset.id,oldVersion:asset.version,reason:v('reason'),replacementConfirmed:true,replacement:{title:v('title'),assetTag:v('tag').toUpperCase(),manufacturer:o('manufacturer'),model:o('model'),serialNumber:o('serial'),installedOn:o('installed'),condition:v('condition'),conditionNote:o('observation')}};
  setCommand(draft);setReceipt(null);record(draft,false);
 }
 function record(draft:Command,recover:boolean){run(async signal=>{
  const r=await post(recover?'/recover':'',draft,signal),proof=r.receipt as Receipt;
  if(signal.aborted)return;
  if(r.requestId!==draft.requestId||!proof||proof.oldAssetId!==draft.oldAssetId||proof.oldVersion!==draft.oldVersion||proof.retiredVersion!==draft.oldVersion+1||proof.unitId!==draft.unitId||proof.newTag!==draft.replacement.assetTag||proof.newVersion!==1||proof.newAssetId===proof.oldAssetId||typeof proof.newAssetId!=='string')throw Error('Replacement outcome is not confirmed.');
  setCommand(null);setReceipt(proof);setMessage(recover?'Original native asset replacement receipt verified without repeating the write.':'Old asset retired and actual replacement registered together. Existing work history stays with the old asset.');setHistory(null);onChanged();
 });}
 function loadHistory(){const id=asset?.id;if(!id)return;setHistory(null);run(async signal=>{const r=await post('/history',{assetId:id},signal);if(signal.aborted)return;if(r.assetId!==id||!Array.isArray(r.lineage)||r.lineage.length>2||r.lineage.some((p:Receipt)=>!(p.oldAssetId===id||p.newAssetId===id)||p.oldAssetId===p.newAssetId||p.retiredVersion!==p.oldVersion+1||p.newVersion!==1))throw Error('Exact lineage could not be confirmed.');setHistory({assetId:id,lineage:r.lineage});});}
 if(!asset&&!command&&!receipt)return null;
 return <section aria-label="Physical asset replacement workbench" style={card}><h3 style={{margin:0}}>Replace installed equipment</h3><p>Retire the removed physical asset and register the actual replacement at the same verified location as one operation. Previous work stays attached to the original equipment. This does not move a recurring plan, authorize entry, dispatch work or post costs.</p>
 {asset&&<button type="button" style={buttonStyles.secondary} disabled={busy||!allowedNow} onClick={loadHistory}>Open exact replacement lineage</button>}
 {history&&history.assetId===asset?.id&&<div style={card}>{history.lineage.length===0?<p>No linked asset replacement recorded.</p>:history.lineage.map(p=><article key={p.oldAssetId} style={card}><strong>{p.oldTag} → {p.newTag}</strong><small>Retired original v{p.retiredVersion}; replacement registered v1</small><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen(p.oldAssetId)}>Open original asset</button><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen(p.newAssetId)}>Open replacement asset</button></article>)}</div>}
 {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
 {command?<article style={card}><strong>Replacement outcome not yet confirmed</strong><p>Check original {command.oldAssetId.slice(-6)} / v{command.oldVersion} and replacement tag {command.replacement.assetTag}.</p><button type="button" style={buttonStyles.secondary} disabled={busy||!allowedNow} onClick={()=>record(command,true)}>Check saved replacement receipt</button><button type="button" style={buttonStyles.secondary} disabled={busy||!allowedNow} onClick={()=>record(command,false)}>Retry exact reviewed replacement</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setCommand(null);onChanged();setMessage('Reloading current assets. Previous result remains unconfirmed; no duplicate was created by reload.');}}>Reload without repeating replacement</button></article>:asset?.status==='active'&&unit&&<form aria-label="Register verified physical replacement" key={asset.id+':'+asset.version} style={card} onSubmit={submit}><strong>{asset.title} — {String(asset.data.assetTag)} / v{asset.version}</strong><small>{String(unit.data.propertyName)} / {String(unit.data.unitCode)} / {String(asset.data.locationDetail)}</small>
 {openWork&&<p role="status">Accept linked open work before replacing the equipment.</p>}
 <fieldset style={field} disabled={!allowedNow||busy||openWork}><label style={field}>Reason original equipment was replaced<textarea style={input} name="reason" required minLength={8} maxLength={500} rows={2}/></label><label style={field}>Replacement equipment name<input style={input} name="title" defaultValue={asset.title} maxLength={160} required/></label><label style={field}>New unique asset tag<input style={input} name="tag" required minLength={2} maxLength={64}/></label>
 <label style={field}>New manufacturer<input style={input} name="manufacturer" maxLength={100}/></label><label style={field}>New model<input style={input} name="model" maxLength={100}/></label><label style={field}>New serial number<input style={input} name="serial" maxLength={120}/></label><label style={field}>Actually installed on<input style={input} type="date" name="installed"/></label>
 <label style={field}>Observed replacement condition<select style={input} name="condition" defaultValue="unknown">{['good','attention','out_of_service','unknown'].map(c=><option key={c}>{c}</option>)}</select></label><label style={field}>Actual replacement observation<textarea style={input} name="observation" rows={2} maxLength={1000}/></label>
 <label><input type="checkbox" name="confirm" required/> I physically verified this removed equipment and the actual newly installed replacement at this location.</label><button type="submit" style={buttonStyles.primary}>Record verified asset replacement</button></fieldset></form>}
 {receipt&&<article style={card}><strong>{receipt.oldTag} retired / {receipt.newTag} registered</strong><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen(receipt.newAssetId)}>Open newly registered replacement</button></article>}
 </section>;
}
