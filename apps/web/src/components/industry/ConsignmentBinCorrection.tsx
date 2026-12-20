'use client';
import {useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {confirmRetainedMove,matchesMovement,type ReviewedMove} from './consignment-bin-receipt';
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
    const reference=String(fields.get('reference')??'').trim().toUpperCase();
    const reason=String(fields.get('reason')??'').trim();
    if(fields.get('reviewed')!=='on'||!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||reason.length<5||reason.length>180){
      setError('Enter a valid correction reference and reason, and confirm the physical return.');return;
    }
    const stage=item.status;
    const submission:ReviewedMove={stockId:item.id,expectedVersion:item.version,expectedFrom:String(from),
      destination:String(back),sku:String(sku),correctsId:receipt.id,reference,reason,reviewed:true};
    working.current=true;setBusy(true);setError('');onNotice('');
    try{
      let recovered=false;
      try{
        await ops.create({kind:'bin_transfer',title:'Physical bin move correction',data:submission},
          saved=>matchesMovement(saved,tenantId,submission,stage));
      }catch(err){
        const cause=err instanceof Error?err.cause:undefined;
        const status=cause&&typeof cause==='object'&&'status' in cause?cause.status:undefined;
        if(typeof status==='number'&&status>=400&&status<500&&status!==408)throw err;
        recovered=await confirmRetainedMove(tenantId,submission,stage).catch(()=>false);
        if(!recovered)throw new Error('Could not verify this exact bin correction. Check the current bin history before recording another move.');
      }
      if(getActiveTenantId()!==tenantId)return;
      onNotice(recovered?'Verified the retained bin correction and current stock location. No move was retried.':
        'Bin correction recorded. The original movement, price, stage and balances were preserved.');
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
