'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
type Command={requestId:string;unitId:string;unitVersion:number;assetId:string;assetVersion:number;workId:string;workVersion:number;condition:string;observation:string;observedAfterAcceptedWork:true};
type Receipt={requestId:string;unitId:string;assetId:string;beforeVersion:number;afterVersion:number;workId:string;workVersion:number;condition:string;beforeCondition:string;observationDigest:string};
const field={display:'grid',gap:6,minWidth:0} as const;
const root='/api/modules/hoa-property-management/industry-operations/asset-intake/accepted-work-observation';
export default function PropertyAssetAcceptedObservation({tenantId,unit,asset,work,allowed,onChanged}:{tenantId:string;unit?:IndustryRecord;asset:IndustryRecord;work:IndustryRecord[];allowed:boolean;onChanged:()=>void}){
 const [choice,setChoice]=useState(''),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const candidates=work.filter(w=>w.tenantId===tenantId&&w.status==='accepted'&&w.data.unitId===unit?.id&&w.data.assetId===asset.id&&w.data.assetVersion===asset.version);
 const selected=candidates.find(w=>w.id===choice);
 async function apply(command:Command,recover:boolean){
  if(!allowed||active.current||getActiveTenantId()!==tenantId)return;
  const ctl=new AbortController();active.current=ctl;setBusy(true);setMessage('');if(!recover)setPending(command);
  try{
   const r=await fetch(root+(recover?'/recover':''),{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(command)});
   if(!r.ok){if(!recover&&[400,401,403,404,409].includes(r.status)){setPending(null);setMessage('Current independent accepted work or asset version did not qualify. Reload before recording any new observations.');return;}throw Error();}
   const value=await r.json() as Receipt;
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(command.observation))),hash=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
   if(ctl.signal.aborted||getActiveTenantId()!==tenantId||value.requestId!==command.requestId||value.unitId!==command.unitId||
    value.assetId!==command.assetId||value.beforeVersion!==command.assetVersion||value.afterVersion!==command.assetVersion+1||value.workId!==command.workId||
    value.workVersion!==command.workVersion||value.condition!==command.condition||value.observationDigest!==hash)throw Error();
   setReceipt(value);setPending(null);setChoice('');setMessage('Actual asset observation saved against this independently accepted work. No new maintenance, payment or notice.');
   onChanged();
  }catch{if(!ctl.signal.aborted)setMessage('Could not confirm this exact asset observation. Check the original saved receipt before starting another.');}
  finally{if(active.current===ctl){active.current=null;if(!ctl.signal.aborted)setBusy(false);}}
 }
 function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!unit||!selected||pending||asset.status!=='active')return;
  const data=new FormData(event.currentTarget);if(data.get('confirmed')!=='on')return;
  void apply({requestId:crypto.randomUUID(),unitId:unit.id,unitVersion:unit.version,assetId:asset.id,assetVersion:asset.version,workId:selected.id,workVersion:selected.version,
    condition:String(data.get('condition')??''),observation:String(data.get('observation')??'').trim(),observedAfterAcceptedWork:true},false);}
 if(!candidates.length&&!pending&&!receipt&&!message)return null;
 return <section style={{...cardStyle,...field,padding:12,overflowWrap:'anywhere'}} aria-label="Observe asset after accepted work">
  <h4>Record actual condition after accepted maintenance</h4><p>Use an independently accepted work order pinned to this exact current asset version. Record what you personally observed; acceptance by itself does not prove the asset is good. The original maintenance evidence and history remain unchanged.</p>
  {!pending&&candidates.length>0&&<form style={field} onSubmit={submit}>
   <label style={field}>Accepted work order<select value={choice} onChange={e=>setChoice(e.target.value)} disabled={!allowed||busy} required><option value="">Choose exact accepted work</option>{candidates.map(w=><option key={w.id} value={w.id}>{w.title} · v{w.version}</option>)}</select></label>
   {selected&&<div><strong>Existing accepted resolution</strong><p>{String(selected.data.resolution)}</p><strong>Independent review</strong><p>{String(selected.data.reviewNote)}</p></div>}
   <label style={field}>Actual observed condition<select name="condition" defaultValue={String(asset.data.condition)} required disabled={!allowed||busy}><option value="good">Good</option><option value="attention">Needs attention</option><option value="out_of_service">Out of service</option><option value="unknown">Unknown</option></select></label>
   <label style={field}>Actual post-work observation<textarea name="observation" rows={3} required minLength={8} maxLength={1000} disabled={!allowed||busy}/></label>
   <label><input type="checkbox" name="confirmed" required disabled={!allowed||busy}/> I personally observed this exact asset after the accepted work.</label><button type="submit" disabled={!allowed||busy||!selected} style={buttonStyles.primary}>Record observed condition</button>
  </form>}
  {pending&&<><button type="button" style={buttonStyles.secondary} disabled={!allowed||busy} onClick={()=>void apply(pending,true)}>Check original accepted work observation receipt</button><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>{setPending(null);onChanged();}}>Discard recovery and reload asset</button></>}
  {message&&<p role="status">{message}</p>}{receipt&&<p>Observed condition {receipt.condition}; asset revision {receipt.beforeVersion} → {receipt.afterVersion} · Work {receipt.workId}</p>}
 </section>;
}
