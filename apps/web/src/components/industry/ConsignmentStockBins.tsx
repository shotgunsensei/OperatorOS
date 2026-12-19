'use client';
import {useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {currentBinMoveStock,type BinMovePin} from './consignment-bin-selection';
import {consignmentBinCode as binCode,matchesConsignmentMovementHistory,type BinHistoryDirection} from './consignment-bin-history';
import ConsignmentBinCorrection from './ConsignmentBinCorrection';
import type {useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const historyPageSize=20;

type ReviewedMove={stockId:string;expectedVersion:number;expectedFrom:string|null;destination:string;sku:string;
  reference:string;reason:string;reviewed:true};
function matchesMovement(row:IndustryRecord,tenantId:string,move:ReviewedMove,stage:string){
  return row?.tenantId===tenantId&&typeof row.id==='string'&&row.id.length>0&&
    row.kind==='bin_transfer'&&row.status==='recorded'&&row.data?.correctsId==null&&
    row.data.stageAtMove===stage&&row.data.newVersion===move.expectedVersion+1&&
    Object.entries(move).every(([key,value])=>row.data[key]===value);
}
async function confirmRetainedMove(tenantId:string,move:ReviewedMove,stage:string){
  const records=new Map<string,IndustryRecord>();
  const cursors=new Set<string>();
  const signal=AbortSignal.timeout(8500);
  let after:string|undefined;
  for(let count=0;count<12;count++){
    if(getActiveTenantId()!==tenantId)return false;
    const page=await industryOperationsApi.list('consignment',tenantId,after,signal);
    if(getActiveTenantId()!==tenantId||page.capabilities?.manager!==true)return false;
    for(const row of page.records){
      if(row.tenantId!==tenantId||records.has(row.id))return false;
      records.set(row.id,row);
    }
    if(page.nextCursor===null){
      const rows=[...records.values()];
      const moves=rows.filter(row=>row.kind==='bin_transfer'&&row.data.reference===move.reference);
      const stock=matchConsignmentTag(rows.filter(row=>row.kind==='stock_item'),move.sku);
      return moves.length===1&&stock.length===1&&matchesMovement(moves[0],tenantId,move,stage)&&
        stock[0].id===move.stockId&&stock[0].data.sku===move.sku&&stock[0].status===stage&&
        stock[0].version===move.expectedVersion+1&&stock[0].data.binCode===move.destination&&
        stock[0].data.binTransferId===moves[0].id;
    }
    if(!page.nextCursor||cursors.has(page.nextCursor))return false;
    after=page.nextCursor;cursors.add(after);
  }
  return false;
}
export default function ConsignmentStockBins({tenantId,ops,canEdit,notice,onNotice}:{
  tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;notice:string;onNotice:(value:string)=>void;
}){
  const [scan,setScan]=useState('');
  const [pin,setPin]=useState<BinMovePin>();
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const input=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const [historyFilter,setHistoryFilter]=useState('');
  const [historyBin,setHistoryBin]=useState('');
  const [historyDirection,setHistoryDirection]=useState<BinHistoryDirection>('either');
  const [historyOffset,setHistoryOffset]=useState(0);
  const historyInput=useRef<HTMLInputElement>(null);
  const stock=ops.records.filter(item=>item.kind==='stock_item'&&item.tenantId===tenantId);
  const selected=pin?currentBinMoveStock(tenantId,scan,pin,stock):null;
  const locked=!canEdit||ops.loading||ops.working||ops.refreshRequired||busy;
  const historyCurrent=!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
  const filtered=!!(historyFilter.trim()||historyBin.trim());
  const history=historyCurrent?ops.records
    .filter(item=>item.kind==='bin_transfer'&&item.tenantId===tenantId&&item.status==='recorded'&&
      matchesConsignmentMovementHistory(item.data,historyFilter,historyBin,historyDirection))
    .sort((left,right)=>right.updatedAt.localeCompare(left.updatedAt)||left.id.localeCompare(right.id)):[];
  const historyStart=Math.min(historyOffset,Math.max(0,(Math.ceil(history.length/historyPageSize)-1)*historyPageSize));
  const historyEnd=Math.min(historyStart+historyPageSize,history.length);
  function changeHistory(value:string){setHistoryFilter(value);setHistoryOffset(0);}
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
    const destination=String(data.get('destination')??'').trim().toUpperCase();
    const reference=String(data.get('reference')??'').trim().toUpperCase();
    const reason=String(data.get('reason')??'').trim();
    if(!binCode.test(destination)||destination===pin.from||!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||
      reason.length<5||reason.length>180||data.get('reviewed')!=='on'){
      setError('Enter a different valid bin, a movement reference and a reason, then verify the physical move.');return;
    }
    const submission:ReviewedMove={stockId:exact.id,expectedVersion:exact.version,expectedFrom:pin.from,
      destination,sku:pin.sku,reference,reason,reviewed:true};
    pending.current=true;setBusy(true);
    try{
      let recovered=false;
      try{
        await ops.create({kind:'bin_transfer',title:'Stock bin movement',data:submission},
          saved=>matchesMovement(saved,tenantId,submission,pin.status));
      }catch(err){
        const cause=err instanceof Error?err.cause:undefined;
        const status=cause&&typeof cause==='object'&&'status' in cause?cause.status:undefined;
        if(typeof status==='number'&&status>=400&&status<500&&status!==408)throw err;
        recovered=await confirmRetainedMove(tenantId,submission,pin.status).catch(()=>false);
        if(!recovered){
          setPin(undefined);
          throw new Error('Could not verify this exact bin move. Check the location and movement history before recording another move. Nothing was retried.');
        }
      }
      if(getActiveTenantId()!==tenantId)return;
      setPin(undefined);setScan('');
      onNotice(recovered?'Verified the retained bin movement and current stock location. No move was retried.':
        'Bin movement recorded. Price, stock stage and balances were not changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the bin move. Refresh and scan again.');}
    finally{pending.current=false;setBusy(false);}
  }
  return <section aria-label="Stock bins" style={panel}>
    <h2>Stock bins</h2>
    <p>Scan a received or on-floor item to assign its first bin or record a completed move. Bin codes can include areas, for example SHOP/FLOOR/A2.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {ops.refreshRequired&&<button type="button" style={buttonStyles.secondary} disabled={busy||ops.working}
      onClick={ops.reload}>Refresh stock locations and movement history</button>}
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
    <section aria-label="Stock movement history" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
      <h3>Stock movement history</h3>
      {!historyCurrent?<p role="status">Refresh or reselect this shop to view current stock movements.</p>:<>
        <label style={{display:'grid',gap:space.xs}}>Find exact stock tag or movement reference
          <input ref={historyInput} type="search" value={historyFilter} maxLength={80} autoComplete="off" autoCapitalize="characters"
            spellCheck={false} onChange={event=>changeHistory(event.currentTarget.value)}
            style={{width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box'}}/>
        </label>
        <label style={{display:'grid',gap:space.xs}}>Exact bin code
          <input type="search" value={historyBin} maxLength={51} autoComplete="off" autoCapitalize="characters"
            spellCheck={false} placeholder="SHOP/FLOOR/A2" onChange={event=>{setHistoryBin(event.currentTarget.value);setHistoryOffset(0);}}
            style={{width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box'}}/>
        </label>
        {historyBin.trim()&&<label style={{display:'grid',gap:space.xs}}>Bin movement direction
          <select value={historyDirection} onChange={event=>{setHistoryDirection(event.currentTarget.value as BinHistoryDirection);setHistoryOffset(0);}}
            style={{minHeight:44,minWidth:0}}>
            <option value="either">In or out</option><option value="in">Into this bin</option><option value="out">Out of this bin</option>
          </select>
        </label>}
        {(historyFilter||historyBin)&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
          onClick={()=>{changeHistory('');setHistoryBin('');setHistoryDirection('either');historyInput.current?.focus();}}>Clear movement filter</button>}
        {!history.length?<p role="status">{filtered?'No exact matches in loaded movement history.':'No bin moves are recorded.'}</p>:
          <p role="status">Showing {historyStart+1}–{historyEnd} of {history.length} loaded movements.</p>}
        {history.slice(historyStart,historyEnd).map(item=><details key={item.id} style={panel}>
          <summary>{String(item.data.reference)} · {String(item.data.sku)} · {String(item.data.expectedFrom??'Unassigned')} to {String(item.data.destination)}</summary>
          <p>{String(item.data.stockTitle)} · {String(item.data.reason)}</p>
          <p>Movement {item.id}</p>
          <ConsignmentBinCorrection receipt={item} tenantId={tenantId} ops={ops} canEdit={canEdit} onNotice={onNotice}/>
        </details>)}
        {(historyStart>0||historyEnd<history.length)&&<div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
          {historyStart>0&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
            onClick={()=>setHistoryOffset(historyStart-historyPageSize)}>Previous movements</button>}
          {historyEnd<history.length&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
            onClick={()=>setHistoryOffset(historyEnd)}>More movements</button>}
        </div>}
      </>}
    </section>
  </section>;
}
