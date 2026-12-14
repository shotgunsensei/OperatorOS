'use client';
import PosNativeReceiptLine from './PosNativeReceiptLine';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export default function PosSaleAssociation({ops,source,row,basis,canEdit}:{
  ops:ReturnType<typeof useIndustryRecords>;source:IndustryRecord;row:number;basis:number;canEdit:boolean;
}){
  const [error,setError]=useState('');
  const saved=ops.records.find(r=>r.kind==='pos_sale_association'&&r.data.sourceId===source.id&&r.data.rowNumber===row);
  if(saved)return <details style={panel}>
    <summary>Recorded sale associated · {usd.format(Number(saved.data.basisCents)/100)}</summary>
    <p>Source row {row}. Reopen the matched native checkout line without entering its tender reference.</p>
    <PosNativeReceiptLine key={JSON.stringify([source.tenantId,source.id,source.version,source.data.sourceSha256,saved.id,saved.version,row])}
      source={source} association={saved} row={row}/>
    <p>Manager-attested source row. No inventory, sale, or balance changed.</p>
  </details>;
  const alreadyAssociated=new Set(ops.records.filter(r=>r.kind==='pos_sale_association').map(r=>r.data.stockId));
  const eligible=ops.records.filter(r=>r.kind==='stock_item'&&['sold','settled'].includes(r.status)&&
    r.data.saleCents===basis&&typeof r.data.checkoutReceiptId==='string'&&typeof r.data.checkoutTenderRef==='string'&&
    !alreadyAssociated.has(r.id));
  async function associate(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    const data=new FormData(event.currentTarget),stock=eligible.find(r=>r.id===data.get('stock'));
    if(!stock){setError('Choose an eligible already-recorded checkout item.');return;}
    try{
      await ops.create({kind:'pos_sale_association',title:'Manager-attested POS sale association',data:{
        sourceId:source.id,sourceSha256:String(source.data.sourceSha256),rowNumber:row,stockId:stock.id,expectedVersion:stock.version,
        sourceSku:String(data.get('sku')??''),sourceSaleOn:String(data.get('date')??''),
        externalReference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the POS association.');}
  }
  return <details style={panel}>
    <summary>Associate an existing checkout sale</summary>
    <p>Compare the original export’s fingerprint and this row’s SKU, sale date, external tender reference, and exact pre-tax proceeds. OperatorOS does not store or independently verify the external export.</p>
    {!eligible.length&&<p>No eligible recorded checkout item matches the exact reviewed cents.</p>}
    {eligible.length>0&&<form onSubmit={associate} aria-label={'Associate POS row '+row} style={panel}>
      <label>Existing checkout item <select name="stock" defaultValue="" required><option value="">Choose recorded item</option>
        {eligible.map(r=><option key={r.id} value={r.id}>{String(r.data.sku)} · {r.title} · {String(r.data.saleDate)}</option>)}
      </select></label>
      <label>Original export SKU <input name="sku" maxLength={48} required/></label>
      <label>Original export sale date (UTC) <input name="date" type="date" required/></label>
      <label>Original external tender reference <input name="reference" maxLength={90} required/></label>
      <label>Why these records match <textarea name="reason" minLength={8} maxLength={180} required/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified the original file fingerprint and source row. This links existing evidence only.</label>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" disabled={!canEdit} style={buttonStyles.primary}>Record reviewed association</button>
    </form>}
  </details>;
}
