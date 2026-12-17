'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

export default function ConsignmentBinCorrection({receipt,tenantId,ops,canEdit,onNotice}:{
  receipt:IndustryRecord;tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onNotice:(value:string)=>void;
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const working=useRef(false);
  const stock=ops.records.filter(item=>item.kind==='stock_item'&&item.tenantId===tenantId);
  const {expectedFrom:back,destination:from,sku,newVersion,stageAtMove,stockId}=receipt.data;
  const prior=ops.records.filter(row=>row.tenantId===tenantId&&row.kind==='bin_transfer'&&row.data.correctsId===receipt.id);
  const matches=typeof sku==='string'?matchConsignmentTag(stock,sku):[];
  const item=matches.length===1?matches[0]:undefined;
  const valid=receipt.tenantId===tenantId&&receipt.status==='recorded'&&!receipt.data.correctsId&&prior.length===0&&
    typeof back==='string'&&!!back&&typeof from==='string'&&!!from&&typeof sku==='string'&&
    item&&item.id===stockId&&item.data.sku===sku&&item.version===newVersion&&item.data.binTransferId===receipt.id&&
    ['received','on_floor'].includes(item.status)&&item.status===stageAtMove&&item.data.binCode===from;
  if(receipt.data.correctsId)return <p>Corrects original move {String(receipt.data.correctsId)}.</p>;
  if(prior.length===1)return <p>Correction recorded: {String(prior[0].data.reference)} · Move {prior[0].id}.</p>;
  if(!canEdit||!valid||!item)return null;
  async function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!valid||!item||!canEdit||getActiveTenantId()!==tenantId||ops.working||ops.refreshRequired||working.current)return;
    const fields=new FormData(event.currentTarget);
    if(fields.get('reviewed')!=='on')return;
    working.current=true;setBusy(true);setError('');onNotice('');
    try{
      await ops.create({kind:'bin_transfer',title:'Physical bin move correction',data:{
        stockId:item.id,expectedVersion:item.version,expectedFrom:String(from),destination:String(back),sku:String(sku),
        correctsId:receipt.id,reference:String(fields.get('reference')??''),reason:String(fields.get('reason')??''),reviewed:true,
      }});
      onNotice('Bin correction recorded. The original movement, price, stage and balances were preserved.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm this bin correction. Refresh before retrying.');}
    finally{working.current=false;setBusy(false);}
  }
  return <details>
    <summary>Correct this latest named-bin move</summary>
    <p>Use this only after you’ve physically verified {sku} back in {back}. This records a new movement from {from}; it does not erase the original.</p>
    <form key={item.id+':'+item.version} aria-label={'Correct bin move '+String(receipt.data.reference)} onSubmit={confirm}
      style={{display:'grid',minWidth:0,gap:space.sm}}>
      <label>Correction evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Why was this location corrected? <textarea name="reason" minLength={5} maxLength={180} required/></label>
      <label><input name="reviewed" type="checkbox" required/> I verified the exact tagged item is physically back in the previous named bin.</label>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" style={buttonStyles.secondary} disabled={busy||ops.working||ops.refreshRequired}>Record physically verified correction</button>
    </form>
  </details>;
}
