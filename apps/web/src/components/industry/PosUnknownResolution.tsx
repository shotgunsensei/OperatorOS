'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {matchConsignmentTag} from './consignment-label';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function PosUnknownResolution({ops,source,row,canEdit}:{
  ops:ReturnType<typeof useIndustryRecords>;source:IndustryRecord;row:number;canEdit:boolean;
}){
  const [barcode,setBarcode]=useState('');
  const [selected,setSelected]=useState<IndustryRecord>();
  const [error,setError]=useState('');
  const resolved=ops.records.find(record=>record.kind==='pos_unknown_resolution'&&record.data.sourceId===source.id&&record.data.rowNumber===row);
  if(resolved)return <details style={panel}>
    <summary>Follow-up: exact active barcode reviewed</summary>
    <p>{String(resolved.data.observedSku)} · {String(resolved.data.stockTitle)} · Stock version {String(resolved.data.expectedVersion)}</p>
    <p>Evidence {String(resolved.data.reference)} · {String(resolved.data.reason)}</p>
    <p>Resolution {resolved.id} · Manager {String(resolved.data.reviewerId)}</p>
    <p>The original row remains unknown as originally reviewed. No stock, sale or balance changed.</p>
  </details>;
  function scan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setSelected(undefined);
    const matches=matchConsignmentTag(ops.records.filter(item=>item.kind==='stock_item'),barcode);
    if(!matches.length){setError('No inventory item matches that exact barcode.');return;}
    if(matches.length!==1){setError('That barcode is ambiguous. The original row remains unresolved.');return;}
    if(!['received','on_floor'].includes(matches[0].status)){
      setError('Only received or on-floor items qualify. No resolution was recorded.');return;
    }
    setSelected(matches[0]);
  }
  async function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!selected)return;
    const form=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'pos_unknown_resolution',title:'Reviewed originally unknown POS SKU',data:{
        sourceId:source.id,sourceSha256:String(source.data.sourceSha256),rowNumber:row,stockId:selected.id,expectedVersion:selected.version,
        observedSku:String(selected.data.sku),reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),
        reviewed:form.get('reviewed')==='on',
      }});
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm this evidence. Refresh and scan again.');}
  }
  return <details style={panel}>
    <summary>Resolve originally unknown SKU</summary>
    <p>Match the original file fingerprint, find this original row, and scan its exact current stock barcode. An alias or ambiguous tag cannot be resolved here.</p>
    <form aria-label={'Scan original POS barcode for row '+row} style={panel} onSubmit={scan}>
      <label>Exact barcode from original row <input value={barcode} required maxLength={48} onChange={event=>{setBarcode(event.target.value);setSelected(undefined);setError('');}}/></label>
      <button type="submit" disabled={!canEdit} style={buttonStyles.secondary}>Find exact active item</button>
    </form>
    {selected&&<form aria-label={'Review unknown SKU row '+row} style={panel} onSubmit={confirm}>
      <p>{String(selected.data.sku)} · {selected.title} · Stock version {selected.version}</p>
      <label>Resolution evidence reference <input name="reference" required minLength={3} maxLength={80}/></label>
      <label>What establishes the match? <textarea name="reason" required minLength={8} maxLength={240}/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified the original file fingerprint, row barcode, and active stock item. This updates evidence only.</label>
      <button type="submit" disabled={!canEdit} style={buttonStyles.primary}>Record reviewed SKU resolution</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}
