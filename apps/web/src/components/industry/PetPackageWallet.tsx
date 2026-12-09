'use client';

import { useState, type CSSProperties, type FormEvent } from 'react';
import { buttonStyles, semantic } from '@/lib/design-tokens';
import type { IndustryRecord, useIndustryRecords } from './useIndustryRecords';

type Store = ReturnType<typeof useIndustryRecords>;
type Row = IndustryRecord;
const stack: CSSProperties = { display:'grid',gap:8 };
const band: CSSProperties = { ...stack, padding:'clamp(14px,3vw,20px)',borderRadius:16, color:'#f9f2ff',
  background:'linear-gradient(125deg,#332742,#352d52 65%,#253d42)',border:'1px solid #827199' };
const caps:CSSProperties={ fontSize:11,fontWeight:800,letterSpacing:1.6,color:'#e6c3ff',textTransform:'uppercase' };
const muted:CSSProperties = { margin:0,fontSize:13,color:'#e4d5ed' };
const input:CSSProperties = { minWidth:0,width:'100%',minHeight:38,boxSizing:'border-box',borderRadius:7,padding:8,font:'inherit',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border };
const creditLabels = {reserved:'Reserved',used:'Used',released:'Released'} as const;
export function creditState(pack:Row, booking:Row):keyof typeof creditLabels {
  return booking.status==='completed'||(booking.status==='no_show'&&pack.data.noShowPolicy==='consume')?'used':
    ['cancelled','no_show'].includes(booking.status)?'released':'reserved';
}
export function packageBalance(pack:Row, bookings:Row[]) {
  const visits=bookings.filter(b=>b.data.packageId===pack.id);
  const reserved=visits.filter(b=>creditState(pack,b)==='reserved').length, used=visits.filter(b=>creditState(pack,b)==='used').length;
  return {reserved,used,available:Number(pack.data.credits)-reserved-used,visits};
}
export function VisitPackagePicker({petId,packages,bookings}:{petId:string;packages:Row[];bookings:Row[]}) {
  const usable=packages.filter(p=>p.data.petId===petId&&packageBalance(p,bookings).available>0);
  return <label style={stack}>Use a visit package<select style={input} name="packageId" defaultValue=""><option value="">No package · book directly</option>
    {usable.map(p=><option key={p.id} value={p.id}>{p.title} · {packageBalance(p,bookings).available} available</option>)}</select></label>;
}
export function PetPackageWallet({pet,packages,bookings,store,canWrite}:{pet:Row;packages:Row[];bookings:Row[];store:Store;canWrite:boolean}){
  const [issue,setIssue]=useState(false),[notice,setNotice]=useState('');
  const owned=packages.filter(p=>p.data.petId===pet.id);
  const issueAllowed=canWrite&&store.canManage;
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault(); const f=new FormData(e.currentTarget);
    try {await store.create({kind:'visit_package',title:String(f.get('label')??'').trim(),data:{petId:pet.id,credits:Number(f.get('credits')),noShowPolicy:String(f.get('noShowPolicy'))}});
      setIssue(false);setNotice('Package issued. Its credits are now available when booking this pet.');}catch(err){setNotice(err instanceof Error?err.message:'Could not issue the package.');}
  }
  return <section style={band} aria-label="Pet visit packages"><span style={caps}>Care passport / visit balance</span><h3 style={{margin:0}}>{pet.title}’s visit packages</h3>
    {!owned.length&&<p style={muted}>No package yet. Visits can still be booked individually.</p>}
    {owned.map(p=>{const balance=packageBalance(p,bookings);return <article key={p.id} style={{...stack,padding:'12px 0',borderTop:'1px solid #776887'}}><strong>{p.title}</strong>
      <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:8}}>{[['Available',balance.available],['Reserved',balance.reserved],['Used',balance.used]].map(([name,n])=>
        <div key={name} style={{...stack,gap:1}}><strong style={{fontSize:24}}>{n}</strong><small>{name}</small></div>)}</div>
      <p style={muted}>{String(p.data.credits)} visits issued. Cancellation returns a credit. No-show: {p.data.noShowPolicy==='consume'?'use one credit':'return credit'}.</p>
      {balance.visits.length>0&&<details><summary>Booking ledger ({balance.visits.length})</summary><ul style={{paddingInlineStart:18}}>
      {balance.visits.slice().sort((a,b)=>(String(b.data.date)+b.data.startTime).localeCompare(String(a.data.date)+a.data.startTime)).map(b=><li key={b.id}>
        {String(b.data.date)} · {String(b.data.startTime)} · {b.title}: {creditLabels[creditState(p,b)]} ({b.status.replaceAll('_',' ')})</li>)}</ul></details>}</article>;})}
    {issueAllowed&&<div><button type="button" style={buttonStyles.secondary} aria-expanded={issue} onClick={()=>setIssue(!issue)}>{issue?'Close issue form':'Issue visit package'}</button></div>}
    {issue&&issueAllowed&&<form style={stack} onSubmit={save}><label style={stack}>Package name<input name="label" style={input} required minLength={2} maxLength={160} placeholder="Six-visit training pass"/></label>
      <label style={stack}>Number of visits<input name="credits" style={input} type="number" required min={1} max={1000} step={1}/></label>
      <label style={stack}>If the pet does not show<select style={input} name="noShowPolicy" required defaultValue=""><option value="" disabled>Choose the agreed policy</option><option value="release">Return the credit</option><option value="consume">Use one credit</option></select></label>
      <p style={muted}>One credit covers one visit for this pet. The terms are fixed once issued. This records an entitlement; it does not process payment.</p><div><button style={buttonStyles.primary} disabled={store.working||store.refreshRequired}>Issue credits to {pet.title}</button></div></form>}
    {notice&&<p style={muted} role="status">{notice}</p>}
  </section>;
}
