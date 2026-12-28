'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
export function FrozenCustodyTerms({item}:{item:IndustryRecord}){
  if(typeof item.data.custodyTermsSnapshot!=='string')return <small>No frozen custody terms on this intake. Do not assume terms from later revisions or transfer ownership automatically.</small>;
  try{
    const fields=JSON.parse(item.data.custodyTermsSnapshot) as {expiresOn:string;minimumNoticeDays:number;donationAllowed:boolean};
    return <small>Frozen expiry starts {fields.expiresOn} UTC · Minimum pickup notice {fields.minimumNoticeDays} day(s) ·
      {fields.donationAllowed?' Donation needs separate approval and a witnessed handoff.':' Donation not permitted by the recorded terms.'}</small>;
  }catch{return <small>Frozen custody terms could not be read. Review the original intake before acting.</small>;}
}
export default function ConsignmentCustodyTerms({ops,consignors,canEdit,today}:{
  ops:ReturnType<typeof useIndustryRecords>;consignors:IndustryRecord[];canEdit:boolean;today:string;
}){
  const [status,setStatus]=useState(''),[error,setError]=useState('');
  const history=ops.records.filter(row=>row.kind==='custody_terms').sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn)));
  async function record(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setStatus('');
    const form=event.currentTarget,data=new FormData(form);
    try{
      await ops.create({kind:'custody_terms',title:'Consignor custody terms',data:{
        consignorId:String(data.get('party')??''),effectiveOn:String(data.get('effective')??''),
        saleWindowDays:Number(data.get('saleDays')),minimumNoticeDays:Number(data.get('noticeDays')),
        donationAllowed:data.get('donation')==='permitted',sourceReference:String(data.get('reference')??''),reviewed:data.get('reviewed')==='on',
      }});
      form.reset();setStatus('Custody terms recorded for future intakes. Existing stock was not changed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the custody terms.');}
  }
  return <section aria-label="Consignor custody terms" style={panel}>
    <h2>Consignor custody terms</h2>
    <p>Enter terms already approved outside OperatorOS. A new revision applies only to new intake on or after its effective UTC date. It never sends notices or transfers ownership.</p>
    {consignors.length>0&&<form aria-label="Record approved custody terms" onSubmit={record} style={panel}>
      <label>Custody consignor <select name="party" defaultValue="" required><option value="">Choose consignor</option>
        {consignors.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
      <label>Custody effective date (UTC) <input name="effective" type="date" min={today} required/></label>
      <label>Sale window (days from intake) <input name="saleDays" type="number" min={1} max={365} required/></label>
      <label>Minimum pickup notice (days) <input name="noticeDays" type="number" min={1} max={180} required/></label>
      <label>Donation policy <select name="donation" defaultValue="" required><option value="">Choose verified terms</option>
        <option value="not-permitted">Not permitted</option><option value="permitted">May be separately approved</option></select></label>
      <label>Approved terms reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label><input type="checkbox" name="reviewed" required/> I verified these terms against the approved source. This does not authorize a handoff.</label>
      <button disabled={!canEdit||!consignors.length} style={buttonStyles.primary}>Record approved custody terms</button>
    </form>}
    {status&&<p role="status">{status}</p>}
    {error&&<p role="alert">{error}</p>}
    <section aria-label="Custody terms history">
      <h3>Custody terms history</h3>
      {!history.length&&<p>No approved custody terms are recorded.</p>}
      {history.map(row=><details key={row.id} style={panel}>
        <summary>{consignors.find(party=>party.id===row.data.consignorId)?.title??'Consignor'} · {String(row.data.effectiveOn)} UTC</summary>
        <p>{String(row.data.saleWindowDays)} day sale window · {String(row.data.minimumNoticeDays)} day minimum pickup notice</p>
        <p>{row.data.donationAllowed?'May be separately approved':'Donation not permitted'} · Source {String(row.data.sourceReference)}</p>
      </details>)}
    </section>
  </section>;
}
