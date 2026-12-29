'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import {consignmentReceiptCopy} from './consignment-receipt-copy';
import type {IndustryRecord} from './useIndustryRecords';
export default function ConsignmentReceiptCopy({receipt,tenantId,ready}:{receipt:IndustryRecord;tenantId:string;ready:boolean}){
 const [format,setFormat]=useState<'standard'|'thermal'>('thermal'),[notice,setNotice]=useState('');
 const valid=!!consignmentReceiptCopy(receipt,tenantId,format);
 function download(){if(!ready||getActiveTenantId()!==tenantId)return;const doc=consignmentReceiptCopy(receipt,tenantId,format);if(!doc){setNotice('Original receipt totals or item references did not reconcile. No copy downloaded.');return;}const url=URL.createObjectURL(new Blob([doc],{type:'text/html;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='original-checkout-copy-'+receipt.id+'.html';document.body.append(link);try{link.click();setNotice('Original record copy downloaded. Open the local HTML and print at actual size.');}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}}
 return <div style={{display:'grid',gap:6,minWidth:0}}><label>Original receipt copy format<select value={format} disabled={!ready} onChange={e=>setFormat(e.target.value as 'standard'|'thermal')}><option value="thermal">80 mm receipt paper</option><option value="standard">Standard paper</option></select></label><button type="button" style={buttonStyles.secondary} disabled={!ready||!valid} onClick={download}>Download printable original receipt copy</button>{!valid&&<small role="status">Original receipt lines or totals could not be reconciled; printing disabled.</small>}{notice&&<p role="status">{notice}</p>}</div>;
}
