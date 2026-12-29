'use client';
import ConsignmentOwnedStockWorklist from './ConsignmentOwnedStockWorklist';
import ConsignmentOwnedInspection from './ConsignmentOwnedInspection';
import ConsignmentIntakeCsv from './ConsignmentIntakeCsv';
import ConsignmentOwnedCustodyDocument from './ConsignmentOwnedCustodyDocument';
import ConsignmentOwnedReceipt from './ConsignmentOwnedReceipt';
import ConsignmentOwnedMissingDesk from './ConsignmentOwnedMissingDesk';
import ConsignmentOwnedBinCount from './ConsignmentOwnedBinCount';
import ConsignmentOwnedTagDesk from './ConsignmentOwnedTagDesk';
import ConsignmentOwnedTagBatch from './ConsignmentOwnedTagBatch';
import ConsignmentOwnedMovement from './ConsignmentOwnedMovement';
import ConsignmentOwnedMovementBatch,{type OwnedWorkStage} from './ConsignmentOwnedMovementBatch';
import {useRef,useState,type CSSProperties} from 'react';
import ConsignmentCameraScan from './ConsignmentCameraScan';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {type useIndustryRecords,type IndustryRecord} from './useIndustryRecords';

type Row={title:string;sku:string;condition:string;binCode:string;asking:string;cost:string};
type Line={title:string;sku:string;condition:string;binCode:string;askingCents:number;acquisitionCostCents:number};
const blank=():Row=>({title:'',sku:'',condition:'',binCode:'',asking:'',cost:''});
const panel:CSSProperties={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0,overflowWrap:'anywhere'};
const formStyle:CSSProperties={display:'grid',gap:8,minWidth:0};
const inputStyle:CSSProperties={width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44};
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
function cents(value:string,min:number){
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value))throw Error('Enter amounts with up to two decimals; enter zero cost explicitly if appropriate.');
  const [whole,decimal='']=value.split('.'),n=Number(whole)*100+Number(decimal.padEnd(2,'0'));
  if(n<min||n>99_999_999)throw Error('Amount outside supported range.');return n;
}
function exactLines(rows:Row[]):Line[]{
  const seen=new Set<string>();return rows.map(r=>{
    const title=r.title.trim(),sku=r.sku.trim().toUpperCase(),binCode=r.binCode.trim().toUpperCase();
    if(title.length<2||title.length>96||!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||seen.has(sku)||!r.condition||!/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(binCode))throw Error('Review each item title, distinct SKU, condition and exact physical bin.');
    seen.add(sku);return {title,sku,condition:r.condition,binCode,askingCents:cents(r.asking,1),acquisitionCostCents:cents(r.cost,0)};
  });
}
function receiptRows(receipt:IndustryRecord):Array<Line&{id:string}>|null{
  try{
    const lines=JSON.parse(String(receipt.data.receiptRows)),requested=JSON.parse(String(receipt.data.requestedRows));
    if(receipt.kind!=='owned_intake'||receipt.status!=='recorded'||receipt.data.ownership!=='shop_owned'||!Array.isArray(lines)||!Array.isArray(requested)||lines.length<1||lines.length>8||lines.length!==requested.length||lines.length!==receipt.data.itemCount||new Set(lines.map(r=>r.id)).size!==lines.length)return null;
    if(!lines.every((row,i)=>typeof row.id==='string'&&Object.entries(requested[i]).every(([k,v])=>row[k]===v)))return null;
    return lines;
  }catch{return null;}
}
export default function ConsignmentOwnedIntake({tenantId,ops,canEdit}:{tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
  const today=new Date().toISOString().slice(0,10),[rows,setRows]=useState<Row[]>([blank()]),[ref,setRef]=useState(''),[acquiredOn,setAcquiredOn]=useState(today),[basis,setBasis]=useState(''),[review,setReview]=useState<Line[]|null>(null),[verified,setVerified]=useState(false),[error,setError]=useState('');
  const [scan,setScan]=useState(''),[scanNotice,setScanNotice]=useState(''),[receivingBin,setReceivingBin]=useState('');
  const scanInput=useRef<HTMLInputElement>(null),movementStage=useRef<OwnedWorkStage>(null);
  const enabled=ops.canManage&&ops.consignmentOwnedIntake&&canEdit&&getActiveTenantId()===tenantId;
  const owned=ops.records.filter(r=>r.kind==='owned_stock_item'&&r.tenantId===tenantId),receipts=ops.records.filter(r=>r.kind==='owned_intake'&&r.tenantId===tenantId);
  const change=()=>{setReview(null);setVerified(false);setError('');};
  const update=(index:number,key:keyof Row,value:string)=>{change();setRows(old=>old.map((r,i)=>i===index?{...r,[key]:value}:r));};
  const reviewRef=ref.trim().toUpperCase();
  const captureReady=enabled&&!ops.loading&&!ops.working&&!ops.refreshRequired;
  const existingTags=ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)).map(r=>String(r.data.sku??'').trim().toUpperCase());
  const knownBins=[...new Set(owned.map(r=>String(r.data.binCode??'').trim().toUpperCase()).filter(b=>/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(b)))].sort();
  function capture(value=scan){
    if(!captureReady||getActiveTenantId()!==tenantId)return;
    const tag=value.trim().toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(tag)){setScanNotice('Enter a valid actual ownership tag. Nothing was staged.');return;}
    if(existingTags.includes(tag)||rows.some(r=>r.sku.trim().toUpperCase()===tag)){setScanNotice('This tag is already staged or assigned in the loaded shop stock.');return;}
    const empty=rows.findIndex(r=>!Object.values(r).some(Boolean));
    if(empty<0&&rows.length>=8){setScanNotice('This acquisition already has eight item rows. Review the current items before continuing.');return;}
    change();setRows(old=>empty>=0?old.map((r,i)=>i===empty?{...r,sku:tag}:r):[...old,{...blank(),sku:tag}]);
    setScan('');setScanNotice(tag+' staged. Enter actual condition, title, bin, asking price and recorded acquisition cost.');scanInput.current?.focus();
  }
  function fillObservedBin(){
    if(!captureReady||getActiveTenantId()!==tenantId)return;
    const bin=receivingBin.trim().toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(bin)){setScanNotice('Enter the exact physical receiving bin.');return;}
    const count=rows.filter(r=>r.sku.trim()&&!r.binCode.trim()).length;
    if(!count){setScanNotice('No staged tags need an initial bin. Existing observations were preserved.');return;}
    change();setRows(old=>old.map(r=>r.sku.trim()&&!r.binCode.trim()?{...r,binCode:bin}:r));setScanNotice('Recorded the selected physical bin on '+count+' staged row(s) only. Review every actual item before saving.');
  }
  async function save(){
    if(!enabled||!review||!verified)return;
    try{
      if(JSON.stringify(exactLines(rows))!==JSON.stringify(review)||!basis||acquiredOn>today)throw Error('Review the current ownership details again.');
      const requestedRows=JSON.stringify(review);
      await ops.create({kind:'owned_intake',title:'Reviewed shop-owned intake',status:'recorded',data:{reference:reviewRef,acquiredOn,ownershipBasis:basis,rows:requestedRows,verified:true}},saved=>saved.kind==='owned_intake'&&saved.status==='recorded'&&saved.data.reference===reviewRef&&saved.data.acquiredOn===acquiredOn&&saved.data.ownershipBasis===basis&&saved.data.requestedRows===requestedRows&&!!receiptRows(saved));
      setRows([blank()]);setReview(null);setVerified(false);setRef('');setScan('');setScanNotice('');setReceivingBin('');ops.reload();
    }catch(e){setError(e instanceof Error?e.message:'Could not confirm intake. Refresh and check the original reference before recording again.');}
  }
  return <section aria-label="Shop-owned inventory intake" style={panel}>
    <h2 style={{margin:0}}>Shop-owned inventory</h2><p>Record property the shop already owns, separately from consigned items. No consignor agreement, liability, purchase payment or checkout is created.</p>
    {!ops.consignmentOwnedIntake&&<p role="status">Shop-owned intake is not enabled. Existing acquisitions remain readable; do not register owned stock under a fictitious consignor.</p>}
    {ops.consignmentOwnedIntake&&<form style={formStyle} onSubmit={e=>{e.preventDefault();try{if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reviewRef)||!basis||!acquiredOn||acquiredOn>today)throw Error('Enter an existing acquisition reference, date and ownership basis.');const lines=exactLines(rows);if(JSON.stringify(lines).length>2000)throw Error('Shorten item descriptions or split this receipt.');setReview(lines);setVerified(false);setError('');}catch(e){setError(e instanceof Error?e.message:'Review the current items.');}}}>
      <label>Acquisition evidence reference<input required maxLength={80} style={inputStyle} value={ref} disabled={!enabled} onChange={e=>{change();setRef(e.target.value);}}/></label>
      <label>Already acquired on (UTC)<input required type="date" max={today} style={inputStyle} value={acquiredOn} disabled={!enabled} onChange={e=>{change();setAcquiredOn(e.target.value);}}/></label>
      <label>Ownership basis<select required style={inputStyle} value={basis} disabled={!enabled} onChange={e=>{change();setBasis(e.target.value);}}><option value="">Select confirmed basis</option><option value="purchased">Purchased by shop</option><option value="donated_to_shop">Donated to shop (ownership transferred)</option><option value="existing_shop_stock">Previously held shop-owned stock</option></select></label>
      <ConsignmentIntakeCsv mode="owned" tenantId={tenantId} enabled={enabled} existingTags={ops.records.filter(r=>r.kind==="stock_item"||r.kind==="owned_stock_item").map(r=>String(r.data.sku??""))} hasDraft={rows.some(r=>!!(r.title||r.sku||r.condition||r.binCode||r.asking||r.cost))} onStage={staged=>{change();setRows(staged);}}/>
      <section aria-label="Scan shop-owned receiving tags" style={panel}>
        <strong>Receive a physical shop-owned lot</strong><p>Scan each already acquired item first. Scans stage identity only, never ownership, cost, price or condition.</p>
        <label>Scan next owned tag<input ref={scanInput} style={inputStyle} value={scan} disabled={!captureReady} autoComplete="off" spellCheck={false} maxLength={48} onChange={e=>{setScan(e.target.value);setScanNotice('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();capture();}}}/></label>
        <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!captureReady||!scan.trim()} onClick={()=>capture()}>Stage scanned owned tag</button>
        <ConsignmentCameraScan tenantId={tenantId} disabled={!captureReady} onTag={tag=>capture(tag)}/>
        <small>{rows.filter(r=>r.sku.trim()).length} / 8 distinct tags staged. Native ownership intake rechecks all current assignments.</small>
        <label>Common physically observed receiving bin<input list="owned-receiving-known-bins" style={inputStyle} value={receivingBin} maxLength={51} disabled={!captureReady} onChange={e=>setReceivingBin(e.target.value)}/></label>
        <datalist id="owned-receiving-known-bins">{knownBins.map(bin=><option key={bin} value={bin}/>)}</datalist>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!captureReady||!receivingBin.trim()||!rows.some(r=>r.sku.trim()&&!r.binCode.trim())} onClick={fillObservedBin}>Confirm bin for staged items without a bin</button>
        <small>Use only when every affected item is physically in that bin. Previously entered bin observations are never overwritten.</small>
        {scanNotice&&<p role="status">{scanNotice}</p>}
      </section>
      {rows.map((r,i)=><fieldset key={i} style={{...panel,margin:0}}><legend>Owned item {i+1}</legend>
        <label>Item title<input required style={inputStyle} maxLength={96} value={r.title} disabled={!enabled} onChange={e=>update(i,'title',e.target.value)}/></label>
        <label>Unique SKU / tag<input required style={inputStyle} maxLength={48} value={r.sku} disabled={!enabled} onChange={e=>update(i,'sku',e.target.value)}/></label>
        <label>Actual condition<select required style={inputStyle} value={r.condition} disabled={!enabled} onChange={e=>update(i,'condition',e.target.value)}><option value="">Select condition</option>{['new','excellent','good','fair','needs_review'].map(c=><option key={c} value={c}>{c.replace('_',' ')}</option>)}</select></label>
        <label>Physical receiving bin<input required style={inputStyle} maxLength={51} value={r.binCode} disabled={!enabled} onChange={e=>update(i,'binCode',e.target.value)}/></label>
        <label>Asking price (USD)<input required style={inputStyle} inputMode="decimal" value={r.asking} disabled={!enabled} onChange={e=>update(i,'asking',e.target.value)}/></label>
        <label>Recorded acquisition cost (USD)<input required style={inputStyle} inputMode="decimal" value={r.cost} disabled={!enabled} onChange={e=>update(i,'cost',e.target.value)}/></label>
        {rows.length>1&&<button type="button" disabled={!enabled} style={buttonStyles.secondary} onClick={()=>{change();setRows(old=>old.filter((_,n)=>n!==i));}}>Remove item {i+1}</button>}
      </fieldset>)}
      <button type="button" disabled={!enabled||rows.length>=8} style={buttonStyles.secondary} onClick={()=>{change();setRows(old=>[...old,blank()]);}}>Add another owned item</button><button disabled={!enabled} style={buttonStyles.primary}>Review acquisition</button>
    </form>}
    {review&&<section style={panel} aria-label="Review shop ownership"><h3>Verify actual ownership and bins</h3>{review.map(l=><div style={formStyle} key={l.sku}><strong>{l.sku} · {l.title}</strong><span>{l.condition} · {l.binCode} · asking {money(l.askingCents)} · cost {money(l.acquisitionCostCents)}</span></div>)}<label><input type="checkbox" checked={verified} disabled={!enabled} onChange={e=>setVerified(e.target.checked)}/> I reviewed the actual acquisition evidence, confirmed the shop owns every item and verified the original tags and physical bins. None is held on a consignor’s behalf.</label><button type="button" disabled={!enabled||!verified} onClick={()=>void save()} style={buttonStyles.primary}>Record reviewed shop-owned intake</button></section>}
    {error&&<p role="alert">{error}</p>}
    {ops.canManage&&<ConsignmentOwnedStockWorklist key={'owned-worklist:'+tenantId} tenantId={tenantId} onStage={enabled?(...args)=>movementStage.current?.stage(...args)??false:undefined}/>}
    <h3>Original owned intake receipts ({receipts.length})</h3>{receipts.map(receipt=>{const lines=receiptRows(receipt);return <details key={receipt.id} style={panel}><summary>{String(receipt.data.reference)} · {String(receipt.data.receivedOn)} · {String(receipt.data.itemCount)} item(s)</summary>{lines?lines.map(l=><span key={l.id}>{l.sku} · {l.title} · {l.condition} · {l.binCode} · asking {money(l.askingCents)} · cost {money(l.acquisitionCostCents)}</span>):<p>Original receipt cannot be verified.</p>}<small>Original acquisition {String(receipt.data.acquiredOn)} · {String(receipt.data.ownershipBasis)}. Not a payment or consignor statement.</small>{lines&&<ConsignmentOwnedReceipt key={receipt.id+":"+receipt.version+":"+tenantId} receipt={receipt} lines={lines}/>}{lines&&<ConsignmentOwnedTagBatch key={JSON.stringify([receipt.id,owned.filter(r=>r.data.ownedIntakeId===receipt.id).map(r=>[r.id,r.version])])} tenantId={tenantId} intakeId={receipt.id} originalIds={lines.map(l=>l.id)} records={ops.records} canEdit={canEdit&&!ops.refreshRequired&&!ops.loading&&!ops.working}/>}</details>;})}
    {owned.length>0&&<ConsignmentOwnedTagDesk key={'owned-tag-desk:'+tenantId} tenantId={tenantId} records={ops.records} canEdit={canEdit&&!ops.refreshRequired&&!ops.loading&&!ops.working}/>}
    {owned.length>0&&ops.canManage&&<ConsignmentOwnedInspection key={'owned-inspection:'+tenantId} tenantId={tenantId} records={ops.records} canWrite={canEdit&&!ops.refreshRequired&&!ops.loading&&!ops.working} onSaved={ops.reload}/>}
    {owned.length>0&&<ConsignmentOwnedBinCount key={'owned-bin-count:'+tenantId} tenantId={tenantId} canEdit={canEdit&&ops.canManage} onSaved={ops.reload}/>}
    {owned.length>0&&<ConsignmentOwnedMissingDesk key={'owned-missing-desk:'+tenantId} tenantId={tenantId} canEdit={canEdit&&ops.canManage} onSaved={ops.reload}/>}
    <ConsignmentOwnedMovementBatch stageRef={movementStage} key={'owned-movement:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit} items={owned}/>
    <h3>Owned receiving inventory ({owned.filter(r=>r.status!=='retired').length})</h3>{owned.map(r=><article key={r.id} style={panel}><strong>{String(r.data.sku)} · {r.title}</strong><span>Shop-owned · {String(r.data.condition)} · {String(r.data.binCode)}</span><span>Asking {money(Number(r.data.askingPriceCents))} · acquisition cost {money(Number(r.data.acquisitionCostCents))}</span><small>Physical status: {r.status}. Shop-owned checkout is not enabled.</small><ConsignmentOwnedCustodyDocument key={r.id+':custody:'+r.version+':'+tenantId} item={r}/><ConsignmentOwnedMovement key={r.id+':'+r.version} tenantId={tenantId} item={r} ops={ops} canEdit={canEdit}/></article>)}
    <h3>Owned physical action receipts</h3>{ops.records.filter(r=>r.kind==='owned_stock_movement'&&r.tenantId===tenantId).map(r=><details key={r.id} style={panel}><summary>{String(r.data.reference)} · {String(r.data.sku)} · {String(r.data.action)}</summary><span>{String(r.data.expectedBin)} / {String(r.data.expectedCondition)} → {String(r.data.destination)} / {String(r.data.condition)} · {String(r.data.newStatus)}</span><span>{String(r.data.reason)} · {String(r.data.recordedOn)} · revision {String(r.data.newVersion)}</span><small>Original acquisition {String(r.data.intakeId)}. No payment recorded.</small></details>)}
  </section>;
}
