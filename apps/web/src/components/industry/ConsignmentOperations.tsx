'use client';

import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import PosReviewDesk from './PosReviewDesk';
import { useIndustryRecords } from './useIndustryRecords';
import { consignmentLabelDocument, matchConsignmentTag } from './consignment-label';

const usd = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'});
const panel:CSSProperties = {...cardStyle, padding:space.md, display:'grid',gap:space.sm,alignContent:'start',minWidth:0};
const grid:CSSProperties = {display:'grid',gap:space.md,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,17rem),1fr))'};
const row:CSSProperties = {display:'flex',alignItems:'center',gap:space.sm,flexWrap:'wrap'};
const field:CSSProperties = {display:'grid',gap:4};
const money = (value: number) => usd.format(value/100);
const stage: Record<string,string> = {received:'Received',on_floor:'On floor',held:'Held',sold:'Sale logged',settled:'Settlement recorded',sale_returned:'Sale reversed',returned:'Returned to consignor',withdrawn:'Awaiting pickup',picked_up:'Pickup completed',donated:'Authorized donation recorded'};
const tabs = ['Inventory','Consignors','Settlements','POS review'] as const;
type Tab = typeof tabs[number];
function amount(value: string, maximum: number, minimum: number) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) throw new Error('Enter an amount with up to two decimal places.');
  const [whole,fraction=''] = value.split('.');
  const cents = Number(whole)*100 + Number(fraction.padEnd(2,'0'));
  if (cents < minimum || cents > maximum) throw new Error('Enter an amount within the stated limits.');
  return cents;
}
function text(form: FormData, key: string) { return String(form.get(key) ?? '').trim(); }

export default function ConsignmentOperations({tenantId,canWrite}:{tenantId:string;canWrite:boolean}) {
  const ops=useIndustryRecords('consignment',tenantId,canWrite);
  const [tab,setTab]=useState<Tab>('Inventory');
  const [stageFilter,setStageFilter]=useState('all');
  const [search,setSearch]=useState('');
  const [scan,setScan]=useState('');
  const [,setClock]=useState(0);
  useEffect(()=>{
    if(!ops.records.some(record=>record.kind==='stock_item'&&record.status==='held'))return;
    const interval=setInterval(()=>setClock(value=>value+1),15_000);
    return ()=>clearInterval(interval);
  },[ops.records]);
  const [scannedSku,setScannedSku]=useState('');
  const [settlementConsignor,setSettlementConsignor]=useState('');
  const [correctionStatement,setCorrectionStatement]=useState('');
  const [selected,setSelected]=useState<string|null>(null);
  const [intakeConsignor,setIntakeConsignor]=useState('');
  useEffect(()=>{ if(selected) document.getElementById('consignment-stock-review')?.focus(); },[selected]);
  const [formError,setFormError]=useState('');
  const consignors=ops.records.filter(r=>r.kind==='consignor');
  const agreements=ops.records.filter(record=>record.kind==='consignor_agreement');
  const shopDate=new Date().toISOString().slice(0,10);
  const intakeAgreement=agreements.filter(record=>record.data.consignorId===intakeConsignor&&String(record.data.effectiveOn)<=shopDate)
    .sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)))[0];
  const stock=ops.records.filter(r=>r.kind==='stock_item');
  const unsettled=stock.filter(r=>r.status==='sold');
  const settled=stock.filter(r=>r.status==='settled');
  const returnedSales=stock.filter(r=>r.status==='sale_returned');
  const statementOwner=consignors.find(c=>c.id===settlementConsignor);
  const filterSettlement=(r:typeof stock[number])=>!settlementConsignor||r.data.consignorId===settlementConsignor;
  const visibleOutstanding=unsettled.filter(filterSettlement);
  const visibleHistory=settled.filter(filterSettlement);
  const visibleReturns=returnedSales.filter(filterSettlement);
  const closedPeriods=ops.records.filter(r=>r.kind==='period_statement'&&r.data.consignorId===settlementConsignor)
    .sort((a,b)=>String(b.data.month).localeCompare(String(a.data.month)));
  const adjustments=ops.records.filter(r=>r.kind==='period_adjustment'&&r.data.consignorId===settlementConsignor)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  const sourceStatement=closedPeriods.find(r=>r.id===correctionStatement);
  const eligibleCorrections=sourceStatement?stock.filter(r=>
    ['sold','settled','sale_returned'].includes(r.status)&&r.data.consignorId===statementOwner?.id&&
    String(r.data.saleDate)>=String(sourceStatement.data.periodStart)&&String(r.data.saleDate)<=String(sourceStatement.data.periodThrough)&&
    !adjustments.some(a=>a.data.saleId===r.id)): [];
  const lastMonth=new Date(shopDate.slice(0,7)+'-01T00:00:00Z');
  lastMonth.setUTCMonth(lastMonth.getUTCMonth()-1);
  const latestClosedMonth=lastMonth.toISOString().slice(0,7);
  const exactScan=matchConsignmentTag(stock,scannedSku);
  const visibleStock=scannedSku ? exactScan : stock.filter(r=>(stageFilter==='all'||r.status===stageFilter) &&
    [r.title,r.data.sku,consignors.find(c=>c.id===r.data.consignorId)?.title].some(v=>typeof v==='string'&&v.toLowerCase().includes(search.trim().toLowerCase())));
  const split=(r: typeof stock[number])=>{
    const sale=typeof r.data.saleCents==='number' ? r.data.saleCents : 0;
    const share=typeof r.data.consignorShareBps==='number' ? r.data.consignorShareBps : 0;
    const seller=Math.floor((sale*share+5000)/10_000);
    return {sale,seller,store:sale-seller};
  };
  const selectedItem=stock.find(r=>r.id===selected);
  const outstandingTotal=visibleOutstanding.reduce((sum,r)=>sum+split(r).seller,0);
  function downloadStockTag(record:typeof stock[number]) {
    if(!canWrite||ops.refreshRequired||record.tenantId!==tenantId||!['received','on_floor'].includes(record.status))return;
    const html=consignmentLabelDocument(record.title,String(record.data.sku),money(Number(record.data.askingPriceCents)));
    const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url; link.download='consignment-stock-tag.html';
    document.body.append(link);
    try {link.click();} finally {link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }
  function downloadStatement() {
    if (!ops.canManage||ops.refreshRequired||!statementOwner) return;
    const line=(value:unknown)=>String(value??'').replace(/\s+/g,' ').trim()||'Not recorded';
    const item=(r:typeof stock[number])=>[
      line(r.data.sku), line(r.title), 'Sold '+line(r.data.saleDate), 'Sale '+money(split(r).sale),
      'Consignor share '+money(split(r).seller),
      ...(r.status==='settled'?['Recorded '+line(r.data.settledDate),'Reference '+line(r.data.settlementReference)]:[]),
    ].join(' | ');
    const body=[
      'CONSIGNOR SETTLEMENT SUMMARY', line(statementOwner.title), 'Consignor reference: '+line(statementOwner.data.reference),
      'From records visible in this workspace. No payment was sent by OperatorOS.', '',
      'OUTSTANDING: '+money(outstandingTotal),
      ...(visibleOutstanding.length?visibleOutstanding.map(item):['None']), '',
      'RECORDED SETTLEMENTS', ...(visibleHistory.length?visibleHistory.map(item):['None']), '',
      'RECORDED FULL SALE RETURNS (external refunds only)',
      ...(visibleReturns.length?visibleReturns.map(r=>[
        line(r.data.sku),line(r.title),'Refunded item proceeds '+money(Number(r.data.refundedItemCents)),
        'Consignor payable reversed '+money(Number(r.data.returnConsignorCents)),'Date '+line(r.data.returnDate),
        'Sale ref '+line(r.data.saleReceiptReference),'Refund ref '+line(r.data.refundReceiptReference),
      ].join(' | ')):['None']), '',
    ].join('\n');
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url; link.download='consignor-settlement-summary.txt';
    document.body.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000); }
  }
  const periodLines=(r:typeof stock[number])=>[
    'UTC period '+String(r.data.periodStart)+' to '+String(r.data.periodThrough),
    'Opening payable: '+money(Number(r.data.openingCents)),
    'Sales added: '+money(Number(r.data.salePayableCents))+' ('+String(r.data.saleCount)+')',
    'Recorded payouts: '+money(Number(r.data.recordedPaidCents))+' ('+String(r.data.paidCount)+')',
    'Recorded returns: '+money(Number(r.data.recordedReturnCents))+' ('+String(r.data.refundCount)+')',
    'Next-period corrections posted in this month: '+money(Number(r.data.adjustmentCents??0))+' ('+String(r.data.adjustmentCount??0)+')',
    Number(r.data.closingCents)<0?'Closing credit carried forward: '+money(-Number(r.data.closingCents)):'Closing payable: '+money(Number(r.data.closingCents)),
  ];
  function downloadClosedPeriod(r:typeof stock[number]){
    if(!ops.canManage||ops.refreshRequired||!statementOwner||r.tenantId!==tenantId||r.data.consignorId!==statementOwner.id)return;
    const clean=(value:unknown)=>String(value??'').replace(/\s+/g,' ').trim();
    const body=['CLOSED CONSIGNOR STATEMENT',clean(r.data.consignorTitle),'Reference: '+clean(r.data.consignorReference),...periodLines(r),
      'Statement ID: '+r.id,'Source digest: '+String(r.data.sourceDigest),
      'Based on the external sales, settlements and returns recorded when this period closed. No payment was sent by OperatorOS.',''].join('\n');
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='consignor-closed-'+String(r.data.month)+'.txt';
    document.body.append(link);
    try {link.click();} finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }
  const holdExpired=(record:typeof stock[number])=>typeof record.data.holdUntil==='string'&&Date.parse(record.data.holdUntil)<=Date.now();
  const canLogSale=(record:typeof stock[number])=>record.status==='on_floor'||(record.status==='held'&&record.data.heldByMe===true&&!holdExpired(record));
  const canEdit=canWrite && !ops.loading && !ops.working && !ops.error && !ops.refreshRequired;
  const run=async (event: FormEvent<HTMLFormElement>,action:(input:FormData)=>Promise<unknown>, options:{reset?:boolean;close?:boolean}={})=>{
    event.preventDefault();
    if (!canEdit) return;
    const form=event.currentTarget;
    setFormError('');
    try { await action(new FormData(form)); if(options.reset!==false) form.reset(); if(options.close) setSelected(null); }
    catch(e){ setFormError(e instanceof Error ? e.message : 'This change was not saved.'); }
  };
  async function move(record:typeof stock[number], status:string) {
    if (!canEdit) return;
    setFormError('');
    try { await ops.update(record,{status}); }
    catch(e) { setFormError(e instanceof Error ? e.message : 'This change was not saved.'); }
  }
  return <section aria-labelledby="consignment-operations" style={{display:'grid',gap:space.md}}>
    <header style={{...panel,borderLeft:'4px solid #d97706'}}>
      <small>SHOP DESK / CONSIGNMENT</small>
      <h1 id="consignment-operations" style={{margin:0}}>From intake to settlement</h1>
      <p style={{margin:0,color:semantic.textMuted}}>Track stock, record completed sales, and see what's owed. This workspace does not take payments or move money.</p>
      {!ops.loading && !ops.error && <div style={row}><strong>{stock.filter(r=>r.status==='on_floor').length} on the floor</strong><span>·</span><strong>{unsettled.length} awaiting settlement</strong></div>}
    </header>
    <nav aria-label="Consignment work areas" style={row}>{tabs.filter(name=>name!=='POS review'||ops.canManage).map(name=><button key={name} type="button" aria-pressed={tab===name} style={tab===name?buttonStyles.primary:buttonStyles.secondary} onClick={()=>{setTab(name);setFormError('');setSelected(null)}}>{name}</button>)}<button type="button" onClick={()=>void ops.reload()} disabled={ops.loading||ops.working} style={buttonStyles.secondary}>Refresh records</button></nav>
    {!ops.loading&&!ops.error&&ops.canManage&&tab==='POS review'&&<PosReviewDesk key={tenantId} ops={ops} canEdit={canEdit}/>}
    {ops.error && <p role="alert">{ops.error}</p>}
    {formError && <p role="alert">{formError}</p>}
    {ops.refreshRequired && <p role="status">Refresh records before saving another change.</p>}
    {ops.loading && <p role="status">Loading shop records.</p>}
    {!ops.loading && !ops.error && tab==='Inventory' && <div style={grid}>
      <section style={panel} aria-label="Stock queue">
        <h2 style={{margin:0}}>Stock queue</h2>
        <form style={row} onSubmit={event=>{event.preventDefault();setSelected(null);setScannedSku(scan.trim());}}>
          <label style={field}>Scan or enter a tag<input value={scan} onChange={event=>setScan(event.target.value)} required maxLength={48}/></label>
          <button type="submit" style={buttonStyles.secondary}>Find exact tag</button>
          {scannedSku&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setScan('');setScannedSku('');}}>Clear tag lookup</button>}
        </form>
        {scannedSku&&<p role="status">{exactScan.length===0?'No item has this tag.':exactScan.length===1?'One exact tag match.':'Multiple items share this tag. Verify the item before recording a change.'}</p>}
        <label style={field}>Search inventory<input disabled={Boolean(scannedSku)} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Item, SKU, or consignor"/></label>
        <label style={field}>Show stage<select disabled={Boolean(scannedSku)} value={stageFilter} onChange={e=>setStageFilter(e.target.value)}><option value="all">All stages</option>{Object.entries(stage).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        {!scannedSku && !visibleStock.length && <p>{stock.length?'No items match these filters.':'No stock received in this workspace yet.'}</p>}
        <ul style={{display:'grid',gap:space.sm,listStyle:'none',padding:0,margin:0}}>
          {visibleStock.map(record=><li key={record.id} style={panel}>
            <strong>{record.title}</strong>
            <span>{String(record.data.sku)} · {stage[record.status]??record.status} · {money(Number(record.data.askingPriceCents))} asking</span>
            <small>{consignors.find(c=>c.id===record.data.consignorId)?.title??'Consignor not in current view'}</small>
            <small>{(Number(record.data.consignorShareBps)/100).toFixed(2)}% consignor share · {record.data.agreementEffectiveOn?'Agreement effective '+String(record.data.agreementEffectiveOn):'Manual intake split'}</small>
            {['withdrawn','picked_up','donated'].includes(record.status)&&<small>{String(record.data.custodyCause).replaceAll('_',' ')} · {record.status==='withdrawn'?(String(record.data.pickupDueOn)<shopDate?'Pickup overdue: ':'Pickup due: ')+String(record.data.pickupDueOn):'Handoff recorded '+String(record.data.handoffOn)}.</small>}
            {record.status==='sale_returned'&&<small>{record.data.returnDisposition==='quarantine'?'Held out of stock for inspection':'Returned to consignor'}</small>}
            {record.status==='held'&&<small>{record.data.heldByMe===true?'Held by you':'Held by another staff account'} · expires {typeof record.data.holdUntil==='string'?new Date(record.data.holdUntil).toLocaleTimeString():''}. No payment recorded.</small>}
            {canWrite && (['received','on_floor','held','withdrawn'].includes(record.status)||(ops.canManage&&['picked_up','donated'].includes(record.status))) && <div style={row}>
              {record.status==='received' && <button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>void move(record,'on_floor')}>Put on floor</button>}
              {record.status==='on_floor'&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>void move(record,'held')}>Hold item for 15 minutes</button>}
              {record.status==='held'&&(record.data.heldByMe===true||holdExpired(record))&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>void move(record,'on_floor')}>{holdExpired(record)?'Release expired hold':'Release hold'}</button>}
              {canLogSale(record) && <button type="button" style={buttonStyles.primary} disabled={!canEdit} aria-expanded={selected===record.id} onClick={()=>{setSelected(record.id);setFormError('')}}>Log sale</button>}
              <button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>{setSelected(record.id);setFormError('')}}>Review item</button>
              {['received','on_floor'].includes(record.status)&&<button type="button" style={buttonStyles.secondary} disabled={!canEdit} onClick={()=>downloadStockTag(record)}>Download printable tag</button>}
            </div>}
          </li>)}
        </ul>
      </section>
      <div style={{display:'grid',gap:space.md,alignContent:'start'}}>
        {canWrite && selectedItem && (['on_floor','received','held','withdrawn'].includes(selectedItem.status)||(ops.canManage&&['picked_up','donated'].includes(selectedItem.status))) && <section style={panel} aria-label="Selected stock item" id="consignment-stock-review" tabIndex={-1}>
          <h2 style={{margin:0}}>{selectedItem.title}</h2>
          {canLogSale(selectedItem) && <form style={field} onSubmit={e=>void run(e, async form=>ops.update(selectedItem,{status:'sold',data:{saleCents:amount(text(form,'sale'),99_999_999,1),saleDate:text(form,'date')}}), {close:true})}>
            <h3>Record a sale already completed</h3>
            <label style={field}>Item proceeds (USD)<input name="sale" required inputMode="decimal" pattern="[0-9]{1,6}(\.[0-9]{1,2})?" placeholder="125.00"/></label>
            <small>Enter item proceeds after discounts, excluding sales tax. The saved consignor split is applied to that amount.</small>
            <label style={field}>Sale date<input required type="date" name="date"/></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Save sale record</button>
          </form>}
          {ops.canManage&&['received','on_floor'].includes(selectedItem.status)&&<details><summary>Withdraw for pickup review</summary>
            <form style={field} onSubmit={e=>void run(e,form=>ops.update(selectedItem,{status:'withdrawn',data:{
              custodyCause:text(form,'cause'),noticeSentOn:text(form,'noticeDate'),noticeReference:text(form,'noticeRef'),pickupDueOn:text(form,'due'),
            }}),{close:true})}>
              <small>Removes the item from sale. It does not send a notice or change ownership.</small>
              <label style={field}>Withdrawal reason<select name="cause" required defaultValue=""><option value="">Select reason</option>
                <option value="expiry_reviewed">Expiration reviewed</option><option value="recall">Recall</option><option value="consignor_request">Consignor request</option>
              </select></label>
              <label style={field}>Date notice was sent (UTC)<input name="noticeDate" type="date" max={shopDate} required/></label>
              <label style={field}>Notice evidence reference<input name="noticeRef" maxLength={90} required/></label>
              <label style={field}>Pickup due date (UTC)<input name="due" type="date" required/></label>
              <button style={buttonStyles.primary} disabled={!canEdit}>Withdraw item</button>
            </form>
          </details>}
          {selectedItem.status==='withdrawn'&&<>
            <p>Pickup due {String(selectedItem.data.pickupDueOn)} (UTC). Passing the deadline never transfers ownership.</p>
            {ops.canManage&&<>
              <small>Recorded notice: {String(selectedItem.data.noticeReference)} · {String(selectedItem.data.noticeSentOn)}</small>
              {(['picked_up','donated'] as const).filter(status=>status!=='donated'||selectedItem.data.custodyCause!=='recall').map(status=><details key={status}>
                <summary>{status==='picked_up'?'Record completed pickup':'Record explicitly authorized donation'}</summary>
                <form style={field} onSubmit={e=>void run(e,form=>ops.update(selectedItem,{status,data:{
                  handoffOn:text(form,'handoffDate'),handoffReference:text(form,'handoffRef'),handoffRecipient:text(form,'recipient'),
                  ...(status==='donated'?{donationAuthorization:text(form,'authorization')}:{}),
                }}),{close:true})}>
                  <label style={field}>Completed handoff date (UTC)<input name="handoffDate" type="date" min={String(status==='donated'?selectedItem.data.pickupDueOn:selectedItem.data.noticeSentOn)} max={shopDate} required/></label>
                  <label style={field}>Handoff evidence reference<input name="handoffRef" maxLength={90} required/></label>
                  <label style={field}>Pickup or recipient reference<input name="recipient" maxLength={80} required/></label>
                  {status==='donated'&&<label style={field}>Separate donation authorization reference<input name="authorization" maxLength={90} required/></label>}
                  <label><input type="checkbox" required/> I verified the handoff{status==='donated'?' and explicit permission to donate':''}.</label>
                  <button style={buttonStyles.primary} disabled={!canEdit}>{status==='picked_up'?'Save pickup':'Save authorized donation'}</button>
                </form>
              </details>)}
            </>}
          </>}
          {ops.canManage&&['picked_up','donated'].includes(selectedItem.status)&&<div style={field} aria-label="Saved custody evidence">
            <strong>{selectedItem.status==='picked_up'?'Pickup completed':'Authorized donation recorded'}</strong>
            <span>Notice {String(selectedItem.data.noticeReference)} on {String(selectedItem.data.noticeSentOn)}</span>
            <span>Handoff {String(selectedItem.data.handoffReference)} on {String(selectedItem.data.handoffOn)} · {String(selectedItem.data.handoffRecipient)}</span>
            {selectedItem.status==='donated'&&<span>Authorization: {String(selectedItem.data.donationAuthorization)}</span>}
          </div>}
          <div style={row}>{['on_floor','received'].includes(selectedItem.status)&&<button type="button" disabled={!canEdit} style={buttonStyles.secondary} onClick={()=>{void move(selectedItem,'returned');setSelected(null)}}>Record return to consignor</button>}<button type="button" style={buttonStyles.secondary} onClick={()=>setSelected(null)}>Close item review</button></div>
        </section>}
        {canWrite && <form style={panel} onSubmit={e=>void run(e,async form=>ops.create({kind:'stock_item',title:text(form,'name'),status:'received',data:{consignorId:text(form,'consignor'),sku:text(form,'sku'),askingPriceCents:amount(text(form,'price'),99_999_999,1),consignorShareBps:amount(text(form,'split'),10_000,0),saleCents:null,saleDate:null,settledDate:null,settlementReference:null}}).then(saved=>{setIntakeConsignor('');return saved;}))}>
          <h2 style={{margin:0}}>Receive an item</h2>
          <label style={field}>Consignor<select name="consignor" required value={intakeConsignor} onChange={event=>setIntakeConsignor(event.target.value)}><option value="">Select consignor</option>{consignors.map(c=><option key={c.id} value={c.id}>{c.title} ({String(c.data.reference)})</option>)}</select></label>
          {!consignors.length && <button type="button" style={buttonStyles.secondary} onClick={()=>setTab('Consignors')}>Add your first consignor</button>}
          <label style={field}>Item name<input name="name" required minLength={2} maxLength={160}/></label>
          <label style={field}>SKU or tag number<input name="sku" required maxLength={48}/></label>
          <label style={field}>Asking price (USD)<input name="price" required inputMode="decimal" pattern="[0-9]{1,6}(\.[0-9]{1,2})?"/></label>
          {intakeAgreement ? <>
            <label style={field}>Consignor share (%)<input name="split" readOnly value={(Number(intakeAgreement.data.consignorShareBps)/100).toFixed(2)}/></label>
            <small>Agreement effective {String(intakeAgreement.data.effectiveOn)} (UTC). This split stays with the item.</small>
          </> : <label style={field}>Consignor share (%)<input name="split" required inputMode="decimal" maxLength={6} placeholder="60.00"/><small>No active agreement. The manual split will be frozen at intake.</small></label>}
          <button disabled={!canEdit||!consignors.length} style={buttonStyles.primary}>Receive stock</button>
        </form>}
      </div>
    </div>}
    {!ops.loading && !ops.error && tab==='Consignors' && <div style={grid}>
      <section style={panel} aria-label="Consignor directory">
        <h2 style={{margin:0}}>Consignor directory</h2>
        {!consignors.length && <p>No consignors are recorded.</p>}
        {consignors.map(c=><article key={c.id} style={panel}><strong>{c.title}</strong><span>{String(c.data.reference)}</span><small>{stock.filter(r=>r.data.consignorId===c.id).length} items · {unsettled.filter(r=>r.data.consignorId===c.id).length} sales awaiting settlement</small><button type="button" style={buttonStyles.secondary} onClick={()=>{setSettlementConsignor(c.id);setTab('Settlements');setFormError('');}}>Open settlements for {c.title}</button></article>)}
      </section>
      {canWrite && <form style={panel} onSubmit={e=>void run(e,form=>ops.create({kind:'consignor',status:'active',title:text(form,'label'),data:{reference:text(form,'reference')}}))}>
        <h2 style={{margin:0}}>Add a consignor</h2>
        <label style={field}>Name or business<input required name="label" minLength={2} maxLength={160}/></label>
        <label style={field}>Shop reference<input required name="reference" maxLength={80}/></label>
        <small>Use a shop reference, not a bank account or tax identifier.</small>
        <button disabled={!canEdit} style={buttonStyles.primary}>Save consignor</button>
      </form>}
      {ops.canManage&&canWrite&&<form style={panel} onSubmit={e=>void run(e,form=>ops.create({
        kind:'consignor_agreement',title:'Consignor agreement '+text(form,'start'),status:'recorded',
        data:{consignorId:text(form,'party'),effectiveOn:text(form,'start'),consignorShareBps:amount(text(form,'share'),10_000,0)},
      }))}>
        <h2 style={{margin:0}}>Record a consignor agreement</h2>
        <label style={field}>Agreement consignor<select name="party" required defaultValue=""><option value="">Select consignor</option>{consignors.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
        <label style={field}>Effective date (UTC)<input name="start" type="date" min={shopDate} required/></label>
        <label style={field}>Agreement consignor share (%)<input name="share" required inputMode="decimal" maxLength={6} placeholder="60.00"/></label>
        <small>Starts at midnight UTC. To change an agreement, record a later date. Earlier inventory keeps its original split.</small>
        <button disabled={!canEdit||!consignors.length} style={buttonStyles.primary}>Save agreement</button>
      </form>}
      <section style={panel} aria-label="Consignment agreement history">
        <h2 style={{margin:0}}>Agreement history</h2>
        {agreements.length===0&&<p>No written split revisions are recorded.</p>}
        {agreements.slice().sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn))).map(agreement=><div key={agreement.id}>
          <strong>{consignors.find(c=>c.id===agreement.data.consignorId)?.title??'Consignor'}</strong>
          <span> · {(Number(agreement.data.consignorShareBps)/100).toFixed(2)}% · {String(agreement.data.effectiveOn)} UTC</span>
        </div>)}
      </section>
    </div>}
    {!ops.loading && !ops.error && tab==='Settlements' && <>
      <div style={panel}>
        <label style={field}>Show settlements for<select value={settlementConsignor} onChange={e=>{setSettlementConsignor(e.target.value);setCorrectionStatement('');setFormError('');}}>
          <option value="">All consignors</option>{consignors.map(c=><option key={c.id} value={c.id}>{c.title} ({String(c.data.reference)})</option>)}
        </select></label>
        {ops.canManage&&statementOwner&&<button type="button" style={buttonStyles.secondary} disabled={ops.refreshRequired||ops.working} onClick={downloadStatement}>Download current settlement summary</button>}
      </div>
      {ops.canManage&&statementOwner&&<section style={panel} aria-label="Period close">
        <h2 style={{margin:0}}>Close a consignor month</h2>
        <p style={{margin:0}}>Review the current records before closing. Closing creates an immutable statement, not a payout. Keep any later correction’s original date and refer it to finance.</p>
        {canWrite&&<form style={field} onSubmit={e=>void run(e,form=>ops.create({
          kind:'period_statement',status:'closed',title:'Consignment statement '+text(form,'month'),
          data:{consignorId:statementOwner.id,month:text(form,'month')},
        }))}>
          <label style={field}>Statement month (UTC)<input name="month" type="month" max={latestClosedMonth} placeholder="YYYY-MM" pattern="[0-9]{4}-[0-9]{2}" required/></label>
          <label><input type="checkbox" required/> I’ve reviewed the recorded sales, payouts and returns for this month.</label>
          <button style={buttonStyles.primary} disabled={!canEdit}>Close month and save statement</button>
        </form>}
        {canWrite&&closedPeriods.length>0&&<details><summary>Record a next-period correction</summary>
          <form style={field} onSubmit={e=>void run(e,form=>ops.create({
            kind:'period_adjustment',status:'recorded',title:'Closed sale adjustment',
            data:{consignorId:statementOwner.id,statementId:text(form,'source'),saleId:text(form,'sale'),
              adjustmentCents:(text(form,'direction')==='decrease'?-1:1)*amount(text(form,'correction'),99_999_999,1),
              externalDate:text(form,'eventDate'),reference:text(form,'evidence'),reason:text(form,'reason')},
          }).then(saved=>{setCorrectionStatement('');return saved;}))}>
            <small>Enter the original evidence date. The correction posts to the next open month without changing the old statement, sending funds, or changing an item’s settlement.</small>
            <label style={field}>Original closed statement<select name="source" required value={correctionStatement} onChange={e=>setCorrectionStatement(e.target.value)}>
              <option value="">Select closed statement</option>{closedPeriods.map(record=><option key={record.id} value={record.id}>{String(record.data.month)}</option>)}
            </select></label>
            <label style={field}>Original sale<select name="sale" key={correctionStatement} required disabled={!eligibleCorrections.length} defaultValue="">
              <option value="">Select sale</option>{eligibleCorrections.map(record=><option key={record.id} value={record.id}>{record.title} · {String(record.data.sku)} · {money(split(record).seller)} original share</option>)}
            </select></label>
            {sourceStatement&&!eligibleCorrections.length&&<small>No eligible unadjusted sales in this statement.</small>}
            <label style={field}>Correction direction<select name="direction" required defaultValue="">
              <option value="">Select direction</option><option value="increase">Increase consignor payable</option><option value="decrease">Decrease consignor payable</option>
            </select></label>
            <label style={field}>Correction amount (USD)<input name="correction" inputMode="decimal" required/></label>
            <label style={field}>Original evidence date (UTC)<input name="eventDate" type="date" max={shopDate} required/></label>
            <label style={field}>External evidence reference<input name="evidence" maxLength={90} required/></label>
            <label style={field}>Correction reason<input name="reason" maxLength={180} required/></label>
            <label><input type="checkbox" required/> I confirmed the original sale, evidence and direction.</label>
            <button style={buttonStyles.primary} disabled={!canEdit||!eligibleCorrections.length}>Save correction</button>
          </form>
        </details>}
        {adjustments.length>0&&<section aria-label="Recorded next-period corrections">
          <h3>Recorded corrections</h3>
          {adjustments.map(r=><article key={r.id} style={panel}><strong>{money(Number(r.data.adjustmentCents))} · posted to {String(r.data.effectiveOn).slice(0,7)}</strong>
            <span>{String(r.data.reason)}</span><small>Evidence {String(r.data.reference)} dated {String(r.data.externalDate)}</small>
          </article>)}
        </section>}
        {!closedPeriods.length&&<p>No closed statements for this consignor.</p>}
        {closedPeriods.map(r=><article style={panel} key={r.id}>
          <strong>Closed {String(r.data.month)}</strong>
          <div>{periodLines(r).map(line=><div key={line}>{line}</div>)}</div>
          <button type="button" style={buttonStyles.secondary} disabled={ops.refreshRequired||ops.working} onClick={()=>downloadClosedPeriod(r)}>Download closed statement</button>
        </article>)}
      </section>}
      <div style={grid}>
      <section style={panel} aria-label="Unsettled sales">
        <h2 style={{margin:0}}>Outstanding settlements</h2><p style={{margin:0}}>{money(outstandingTotal)} owed across {visibleOutstanding.length} visible sales</p><small>Individual sale amounts exclude separate period corrections. See closed statements for net balances.</small>
        {!visibleOutstanding.length && <p>No unpaid sales are visible.</p>}
        {visibleOutstanding.map(record=>{const amounts=split(record);return <article key={record.id} style={panel}>
          <strong>{record.title}</strong><span>Consignor: {consignors.find(c=>c.id===record.data.consignorId)?.title??'Not in current view'}</span>
          <span>Sale {money(amounts.sale)} · Consignor {money(amounts.seller)} · Shop {money(amounts.store)}</span>
          <small>Sale date: {String(record.data.saleDate)}</small>
          {canWrite && <details><summary>Record an already completed settlement</summary><form style={field} onSubmit={e=>void run(e,form=>ops.update(record,{status:'settled',data:{...record.data,settledDate:text(form,'date'),settlementReference:text(form,'reference')}}))}>
            <label style={field}>Settlement date<input type="date" name="date" min={String(record.data.saleDate)} required/></label>
            <label style={field}>External receipt or batch reference<input name="reference" maxLength={90} required/></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Record settlement</button>
          </form></details>}
          {ops.canManage&&canWrite&&<details><summary>Record a full sale return</summary><form style={field} onSubmit={e=>void run(e,form=>ops.update(record,{status:'sale_returned',data:{
            returnDate:text(form,'returnDate'),saleReceiptReference:text(form,'saleReceipt'),refundReceiptReference:text(form,'refundReceipt'),
            refundedItemCents:amount(text(form,'refundedItem'),99_999_999,1),returnDisposition:text(form,'disposition'),
          }}))}>
            <small>Use only after a full external refund. This reverses the unpaid consignor amount. OperatorOS does not send a refund.</small>
            <label style={field}>External original sale receipt or line reference<input name="saleReceipt" maxLength={90} required/></label>
            <label style={field}>External refund receipt or line reference<input name="refundReceipt" maxLength={90} required/></label>
            <label style={field}>Refunded item proceeds, excluding tax (USD)<input name="refundedItem" defaultValue={(amounts.sale/100).toFixed(2)} required inputMode="decimal"/></label>
            <label style={field}>External refund date<input name="returnDate" type="date" min={String(record.data.saleDate)} max={shopDate} required/></label>
            <label style={field}>Stock disposition<select name="disposition" required defaultValue=""><option value="">Choose a disposition</option><option value="quarantine">Hold out of stock for inspection</option><option value="returned_to_consignor">Handed back to consignor</option></select></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Save sale return</button>
          </form></details>}
        </article>})}
      </section>
      <section style={panel} aria-label="Settlement history">
        <h2 style={{margin:0}}>Recorded history</h2>
        {!visibleHistory.length && <p>No settlements recorded in this view.</p>}
        {visibleHistory.map(record=><article key={record.id} style={panel}><strong>{record.title}</strong><span>{money(split(record).seller)} recorded on {String(record.data.settledDate)}</span><small>Reference: {String(record.data.settlementReference)}</small></article>)}
        <h3>Full sale returns</h3>
        {!visibleReturns.length&&<p>No full sale returns recorded in this view.</p>}
        {visibleReturns.map(record=><article key={record.id} style={panel}>
          <strong>{record.title}</strong><span>{money(Number(record.data.refundedItemCents))} external item refund · {money(Number(record.data.returnConsignorCents))} removed from consignor payable</span>
          <small>{String(record.data.returnDate)} · {record.data.returnDisposition==='quarantine'?'Held out of stock for inspection':'Returned to consignor'}</small>
          {ops.canManage&&<small>Sale {String(record.data.saleReceiptReference)} · Refund {String(record.data.refundReceiptReference)}</small>}
        </article>)}
      </section>
      </div>
    </>}
  </section>;
}
