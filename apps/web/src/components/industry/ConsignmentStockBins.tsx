'use client';
import {useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {getActiveTenantId} from '@/lib/auth';
import {currentBinMoveStock,type BinMovePin} from './consignment-bin-selection';
import ConsignmentBinCorrection from './ConsignmentBinCorrection';
import type {useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
export default function ConsignmentStockBins({tenantId,ops,canEdit,notice,onNotice}:{
  tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;notice:string;onNotice:(value:string)=>void;
}){
  const [scan,setScan]=useState('');
  const [pin,setPin]=useState<BinMovePin>();
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const input=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const stock=ops.records.filter(item=>item.kind==='stock_item'&&item.tenantId===tenantId);
  const selected=pin?currentBinMoveStock(tenantId,scan,pin,stock):null;
  const locked=!canEdit||ops.loading||ops.working||ops.refreshRequired||busy;
  const history=ops.records.filter(item=>item.kind==='bin_transfer');
  function find(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(locked||pending.current)return;
    onNotice('');setError('');setPin(undefined);
    if(getActiveTenantId()!==tenantId){setError('Reselect this shop before reviewing a bin move.');return;}
    const results=matchConsignmentTag(stock,scan);
    if(!results.length){setError('No inventory item has this exact tag.');return;}
    if(results.length!==1){setError('This tag matches more than one stock item. No move was recorded.');return;}
    const item=results[0];
    if(!['received','on_floor'].includes(item.status)){
      setError('Only received or on-floor items can move bins. Release a held item first.');return;
    }
    const from=item.data.binCode??'';
    if(typeof from!=='string'||typeof item.data.sku!=='string'){setError('This item has conflicting tag or source bin evidence.');return;}
    setPin({tag:scan,id:item.id,version:item.version,status:item.status,sku:item.data.sku,from:from||null});
  }
  async function move(event:FormEvent<HTMLFormElement>){
    event.preventDefault();onNotice('');setError('');
    if(locked||pending.current||!pin||getActiveTenantId()!==tenantId)return;
    const exact=currentBinMoveStock(tenantId,scan,pin,stock);
    if(!exact){setPin(undefined);setError('Original stock or source changed. Scan the exact tag again.');return;}
    const data=new FormData(event.currentTarget);
    pending.current=true;setBusy(true);
    try{
      await ops.create({kind:'bin_transfer',title:'Stock bin movement',data:{
        stockId:exact.id,expectedVersion:exact.version,expectedFrom:pin.from,
        destination:String(data.get('destination')??''),sku:pin.sku,
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
      setPin(undefined);setScan('');
      onNotice('Bin movement recorded. Price, stock stage and balances were not changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the bin move. Refresh and scan again.');}
    finally{pending.current=false;setBusy(false);}
  }
  return <section aria-label="Stock bins" style={panel}>
    <h2>Stock bins</h2>
    <p>Scan a received or on-floor item to assign its first bin or record a completed move. Bin codes can include areas, for example SHOP/FLOOR/A2.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    <form aria-label="Find stock by exact tag" onSubmit={find}>
      <label>Exact stock tag <input ref={input} required maxLength={48} value={scan} disabled={locked} autoComplete="off" autoCorrect="off"
        autoCapitalize="none" spellCheck={false} enterKeyHint="search"
        onChange={event=>{setScan(event.target.value);setPin(undefined);setError('');onNotice('');}}/></label>{' '}
      <button disabled={locked||!scan.trim()} style={buttonStyles.secondary}>Find stock tag</button>{' '}
      {scan&&<button type="button" disabled={locked} style={buttonStyles.secondary} onClick={()=>{
        setScan('');setPin(undefined);setError('');onNotice('');input.current?.focus();
      }}>Clear bin tag</button>}
    </form>
    {!locked&&pin&&!selected&&<p role="status">The original stock or source bin changed. Scan the exact tag again.</p>}
    {selected&&(!locked||busy)&&<form key={selected.id+':'+selected.version} aria-label="Review stock bin movement" onSubmit={move} style={panel}>
      <strong>{String(selected.data.sku)} · {selected.title}</strong>
      <span>Source bin: {String(selected.data.binCode??'Unassigned')}</span>
      <label>Destination bin <input name="destination" required maxLength={51}/></label>
      <label>Movement reference <input name="reference" required minLength={3} maxLength={80}/></label>
      <label>Why was it moved? <textarea name="reason" required minLength={5} maxLength={180}/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified the source and placed the item in the destination bin.</label>
      <button disabled={locked} style={buttonStyles.primary}>Record reviewed bin move</button>
    </form>}
    <section aria-label="Stock movement history">
      <h3>Stock movement history</h3>
      {!history.length&&<p>No bin moves are recorded.</p>}
      {history.map(item=><details key={item.id} style={panel}>
        <summary>{String(item.data.reference)} · {String(item.data.sku)} · {String(item.data.expectedFrom??'Unassigned')} to {String(item.data.destination)}</summary>
        <p>{String(item.data.stockTitle)} · {String(item.data.reason)}</p>
        <p>Movement {item.id}</p>
        <ConsignmentBinCorrection receipt={item} tenantId={tenantId} ops={ops} canEdit={canEdit} onNotice={onNotice}/>
      </details>)}
    </section>
  </section>;
}
