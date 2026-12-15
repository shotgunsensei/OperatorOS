'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0};
export default function ConsignmentInventoryCsv({tenantId,consignors}:{tenantId:string;consignors:IndustryRecord[]}){
  const [mode,setMode]=useState('active'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const today=new Date().toISOString().slice(0,10),recent=new Date(Date.now()-29*86_400_000).toISOString().slice(0,10);
  async function download(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setError('');setStatus('');
    const form=new FormData(event.currentTarget),from=String(form.get('from')??''),through=String(form.get('through')??'');
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Reselect the shop before downloading its CSV.');
      const query=new URLSearchParams({consignorId:String(form.get('consignor')??''),mode,from,through});
      const response=await fetch('/api/modules/consignment/industry-operations/stock-export?'+query.toString(),{
        credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId},
      });
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed before the download. Reopen the report.');
      if(!response.ok){
        const data=await response.json().catch(()=>null);
        throw new Error(typeof data?.error==='string'?data.error:'Could not prepare a complete stock CSV.');
      }
      if(!response.headers.get('content-type')?.toLowerCase().startsWith('text/csv'))throw new Error('The stock CSV was not returned.');
      const blob=await response.blob();
      if(getActiveTenantId()!==tenantId)throw new Error('The shop changed before the download. Reopen the report.');
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='consignment-stock-'+mode+'-'+from+'-'+through+'.csv';
      document.body.append(link);link.click();link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setStatus('Stock CSV downloaded locally.');
    }catch(err){setError(err instanceof Error?err.message:'Could not download the stock CSV.');}
    finally{setBusy(false);}
  }
  return <details style={panel}>
    <summary>Download consignor stock CSV</summary>
    <p>Download one consignor’s recorded stock facts to this device. Amounts are integer cents, not current payout amounts. No file is sent to a provider.</p>
    <form aria-label="Download consignor stock CSV" style={panel} onSubmit={download}>
      <label>CSV consignor <select name="consignor" required defaultValue=""><option value="">Choose consignor</option>
        {consignors.map(party=><option key={party.id} value={party.id}>{party.title}</option>)}
      </select></label>
      <label>CSV stock lane <select value={mode} onChange={event=>setMode(event.target.value)}>
        <option value="active">Active stock by recorded intake date</option>
        <option value="sold">Sold, settled and reversed stock by recorded sale date</option>
      </select></label>
      <label>CSV from date (UTC) <input type="date" name="from" defaultValue={recent} max={today} required/></label>
      <label>CSV through date (UTC) <input type="date" name="through" defaultValue={today} max={today} required/></label>
      <p>{mode==='active'?'Age uses the app intake timestamp, not time on the shelf.':'Undated sales are not included by a sale-date filter; review report exceptions separately.'}</p>
      <button disabled={busy||!consignors.length} style={buttonStyles.primary}>Download scoped stock CSV</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {status&&<p role="status">{status}</p>}
  </details>;
}
