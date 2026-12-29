'use client';
import {useState,useRef,useEffect,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
import {canPrintThermalStockTag,consignmentLabelDocument,matchConsignmentTag,stockTagBarcode,stockTagCode128,consignmentWideCode128LabelDocument} from './consignment-label';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const snapshot=(r:IndustryRecord)=>JSON.stringify([r.id,r.version,r.data.sku,r.status,r.title,r.data.binCode,r.data.condition]);
export default function ConsignmentOwnedTagDesk({tenantId,records,canEdit}:{tenantId:string;records:IndustryRecord[];canEdit:boolean}){
 const [entered,setEntered]=useState(''),[pin,setPin]=useState<{tag:string;basis:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[]);
 const rows=records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind));
 const matches=pin?matchConsignmentTag(rows,pin.tag):[],item=matches.length===1&&matches[0].kind==='owned_stock_item'&&snapshot(matches[0])===pin?.basis?matches[0]:null;
 const eligible=!!item&&item.status==='received'&&canEdit&&!busy&&getActiveTenantId()===tenantId;
 function lookup(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(busy)return;setPin(null);setError('');
  const key=entered.trim(),found=matchConsignmentTag(rows,key);
  if(found.length!==1||found[0].kind!=='owned_stock_item'){setError('No unique shop-owned tag. Verify this barcode in the correct inventory; no label can be printed.');return;}
  setPin({tag:key,basis:snapshot(found[0])});
 }
 async function print(format:'standard'|'thermal'|'wide128'){
  if(!eligible||!item||ctl.current)return;const controller=new AbortController();ctl.current=controller;setBusy(true);setError('');const timeout=setTimeout(()=>controller.abort(),8000);
  try{
   const sku=String(item.data.sku),res=await fetch('/api/modules/consignment/industry-operations/owned-tag-reprint',{method:'POST',cache:'no-store',credentials:'same-origin',signal:controller.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({id:item.id,version:item.version,sku})});
   const value=await res.json();
   if(controller.signal.aborted||getActiveTenantId()!==tenantId)return;
   if(!res.ok)throw new Error('Could not verify the exact current owned tag. Refresh inventory.');
   if(value.id!==item.id||value.version!==item.version||value.sku!==sku||value.title!==item.title||value.bin!==item.data.binCode||value.condition!==item.data.condition||value.ownership!=='shop_owned'||value.checkoutAllowed!==false)throw new Error('Returned custody tag does not match this exact item.');
   const caption='SHOP-OWNED / CUSTODY ONLY / NO CHECKOUT',html=format==='wide128'?consignmentWideCode128LabelDocument(value.title,value.sku,caption):consignmentLabelDocument(value.title,value.sku,caption,format);
   if(!html)throw new Error('This tag does not fit the selected label format.');
   const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=format==='thermal'?'shop-owned-custody-4x2.html':format==='wide128'?'shop-owned-custody-wide-code128.html':'shop-owned-custody-tag.html';document.body.append(a);
   try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }catch(e){if(getActiveTenantId()===tenantId)setError(controller.signal.aborted?'Tag verification timed out. Try again with a connection.':e instanceof Error?e.message:'Could not verify this tag.');}
  finally{clearTimeout(timeout);ctl.current=null;setBusy(false);}
 }
 return <section aria-label="Shop-owned barcode desk" style={panel}>
  <h3>Find and print shop-owned tags</h3><p>Scan a stable tag to locate the owned item, its bin and condition. Custody labels are distinct from consigned sale tags and never authorize checkout.</p>
  <form style={panel} onSubmit={lookup}><label>Scan owned inventory tag <input value={entered} onChange={e=>{setEntered(e.target.value);setPin(null);setError('');}} maxLength={48} autoComplete="off" disabled={busy} required/></label><button style={buttonStyles.secondary} disabled={busy||!entered.trim()}>Find exact owned tag</button></form>
  {error&&<p role="alert">{error}</p>}
  {pin&&!item&&<p role="status">The exact loaded item changed or became ambiguous. Scan it again before printing.</p>}
  {item&&<section style={panel} aria-label="Exact owned tag"><strong>{item.title}</strong><span>{String(item.data.sku)}; {String(item.data.binCode)}; {String(item.data.condition)}; {item.status}</span>
    {item.status!=='received'?<p>This item is not eligible for a new custody label.</p>:<>
      <button type="button" style={buttonStyles.secondary} disabled={!eligible} onClick={()=>void print('standard')}>{stockTagBarcode(String(item.data.sku))?'Download owned barcode tag':'Download text-only owned custody tag'}</button>
      {!canPrintThermalStockTag(String(item.data.sku))&&stockTagCode128(String(item.data.sku))&&<button type="button" style={buttonStyles.secondary} disabled={!eligible} onClick={()=>void print('wide128')}>Download wide Code 128 custody tag</button>}
      {canPrintThermalStockTag(String(item.data.sku))&&<button type="button" style={buttonStyles.secondary} disabled={!eligible} onClick={()=>void print('thermal')}>Download owned 4 x 2-inch custody tag</button>}
    </>}
  </section>}
 </section>;
}
