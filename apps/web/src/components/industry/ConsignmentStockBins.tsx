'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
export default function ConsignmentStockBins({ops,canEdit,notice,onNotice}:{
  ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;notice:string;onNotice:(value:string)=>void;
}){
  const [scan,setScan]=useState('');
  const [selected,setSelected]=useState<IndustryRecord>();
  const [error,setError]=useState('');
  const stock=ops.records.filter(item=>item.kind==='stock_item');
  const history=ops.records.filter(item=>item.kind==='bin_transfer');
  function find(event:FormEvent<HTMLFormElement>){
    event.preventDefault();onNotice('');setError('');setSelected(undefined);
    const results=matchConsignmentTag(stock,scan);
    if(!results.length){setError('No inventory item has this exact tag.');return;}
    if(results.length!==1){setError('This tag matches more than one stock item. No move was recorded.');return;}
    const item=results[0];
    if(!['received','on_floor'].includes(item.status)){
      setError('Only received or on-floor items can move bins. Release a held item first.');return;
    }
    setSelected(item);
  }
  async function move(event:FormEvent<HTMLFormElement>){
    event.preventDefault();onNotice('');setError('');
    if(!selected)return;
    const data=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'bin_transfer',title:'Stock bin movement',data:{
        stockId:selected.id,expectedVersion:selected.version,expectedFrom:String(selected.data.binCode??'')||null,
        destination:String(data.get('destination')??''),sku:String(selected.data.sku),
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
      onNotice('Bin movement recorded. Price, stock stage and balances were not changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the bin move. Refresh and scan again.');}
  }
  return <section aria-label="Stock bins" style={panel}>
    <h2>Stock bins</h2>
    <p>Scan a received or on-floor item to assign its first bin or record a completed move. Bin codes can include areas, for example SHOP/FLOOR/A2.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    <form aria-label="Find stock by exact tag" onSubmit={find}>
      <label>Exact stock tag <input required maxLength={48} value={scan} onChange={event=>setScan(event.target.value)}/></label>{' '}
      <button disabled={!canEdit} style={buttonStyles.secondary}>Find stock tag</button>
    </form>
    {selected&&<form key={selected.id+':'+selected.version} aria-label="Review stock bin movement" onSubmit={move} style={panel}>
      <strong>{String(selected.data.sku)} · {selected.title}</strong>
      <span>Source bin: {String(selected.data.binCode??'Unassigned')}</span>
      <label>Destination bin <input name="destination" required maxLength={51}/></label>
      <label>Movement reference <input name="reference" required minLength={3} maxLength={80}/></label>
      <label>Why was it moved? <textarea name="reason" required minLength={5} maxLength={180}/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified the source and placed the item in the destination bin.</label>
      <button disabled={!canEdit} style={buttonStyles.primary}>Record reviewed bin move</button>
    </form>}
    <section aria-label="Stock movement history">
      <h3>Stock movement history</h3>
      {!history.length&&<p>No bin moves are recorded.</p>}
      {history.map(item=><details key={item.id} style={panel}>
        <summary>{String(item.data.reference)} · {String(item.data.sku)} · {String(item.data.expectedFrom??'Unassigned')} to {String(item.data.destination)}</summary>
        <p>{String(item.data.stockTitle)} · {String(item.data.reason)}</p>
        <p>Movement {item.id}</p>
      </details>)}
    </section>
  </section>;
}
