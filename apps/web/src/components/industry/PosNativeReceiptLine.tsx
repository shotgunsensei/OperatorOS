'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Line={sourceLine:number;recordedOn:string;originalItemCents:number;originalReceiptId:string;sku:string;stage:'sold'|'settled'|'sale_returned'};
const stage={sold:'Recorded sale',settled:'Settled sale',sale_returned:'Returned after sale'};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export default function PosNativeReceiptLine({source,association,row}:{source:IndustryRecord;association:IndustryRecord;row:number}){
 const [result,setResult]=useState<Line|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function open(){
  if(request.current)return;
  const controller=new AbortController();request.current=controller;setBusy(true);setResult(null);setError('');
  const tenantId=source.tenantId;
  try{
   if(getActiveTenantId()!==tenantId||association.tenantId!==tenantId)throw Error('Open the correct shop and original row.');
   const q=new URLSearchParams({sourceId:source.id,sourceVersion:String(source.version),sourceSha256:String(source.data.sourceSha256),
     associationVersion:String(association.version),row:String(row)});
   const response=await fetch('/api/modules/consignment/industry-operations/pos-native-line/'+encodeURIComponent(association.id)+'?'+q,
     {credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{'X-Tenant-Id':tenantId}});
   const body=await response.json();
   if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!response.ok)throw Error(typeof body.error==='string'?body.error:'Could not verify the original sale line.');
   setResult(body);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not verify the original sale line.');}
  finally{if(request.current===controller){request.current=null;if(!controller.signal.aborted)setBusy(false);}}
 }
 return <>
  <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void open()}>Open original checkout line</button>
  {error&&<p role="alert">{error}</p>}
  {result&&<section aria-label="Verified original checkout line" style={panel}>
   <strong>{result.sku} · {usd.format(result.originalItemCents/100)} before tax</strong>
   <span>Source row {result.sourceLine} · Recorded {result.recordedOn} UTC · {stage[result.stage]}</span>
   <small>Native receipt {result.originalReceiptId}. No tender reference or notes are included. Nothing is posted.</small>
  </section>}
 </>;
}
