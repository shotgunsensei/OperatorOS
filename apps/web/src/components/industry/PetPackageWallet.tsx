'use client';

import { useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {PetFreezeReplacement} from './PetFreezeReplacement';
import {PetPackageReconciliation} from './PetPackageReconciliation';
import { PetPackageRenewal } from './PetPackageRenewal';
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
export const petVisitServices={training:'Private training',walking:'Dog walk',in_home:'In-home care'};
export function packageBalance(pack:Row, bookings:Row[], adjustments:Row[]=[]){
  const visits=bookings.filter(b=>b.data.packageId===pack.id);
  const reserved=visits.filter(b=>creditState(pack,b)==='reserved').length, used=visits.filter(b=>creditState(pack,b)==='used').length;
  const entries=adjustments.filter(entry=>entry.data.packageId===pack.id);
  const net=entries.reduce((sum,row)=>sum+(row.data.action==='restore'?1:-1),0);
  return {reserved,used,available:Number(pack.data.credits)+net-reserved-used,visits,entries,net};
}
export function eligibleVisitPackages({petId,packages,bookings,adjustments,freezes,date,service,manager}:{
  petId:string;packages:Row[];bookings:Row[];adjustments:Row[];freezes:Row[];date:string;service:string;manager:boolean;
}){
  return packages.filter(p=>p.data.petId===petId&&(!manager||packageBalance(p,bookings,adjustments).available>0)&&
    !freezes.some(row=>row.data.packageId===p.id&&row.status==='active'&&date>=String(row.data.from)&&date<=String(row.data.through))&&
    (!p.data.serviceType||(p.data.serviceType===service&&date>=String(p.data.validFrom)&&date<=String(p.data.validThrough))));
}
export function VisitPackagePicker({usable,bookings,adjustments,manager,value,onChange}:{
  usable:Row[];bookings:Row[];adjustments:Row[];manager:boolean;value:string;onChange:(id:string)=>void;
}){
  return <label style={stack}>Use a visit package<select style={input} name="packageId" value={value} onChange={event=>onChange(event.target.value)}>
    <option value="">No package · book directly</option>
    {value&&!usable.some(row=>row.id===value)&&<option value={value} disabled>Previously selected package unavailable</option>}
    {usable.map(p=><option key={p.id} value={p.id}>{p.title}{manager?' · '+packageBalance(p,bookings,adjustments).available+' available':''}</option>)}</select></label>;
}
const normalizeLedgerSearch=(value:string)=>value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().trim();

function PackageBookingLedger({pack,visits}:{pack:Row;visits:Row[]}){
  const [search,setSearch]=useState('');
  const [state,setState]=useState<keyof typeof creditLabels|''>('');
  const searchInput=useRef<HTMLInputElement>(null);
  const words=normalizeLedgerSearch(search).split(/\s+/).filter(Boolean);
  const matching=visits.filter(visit=>{
    const source=normalizeLedgerSearch(visit.title+' '+String(visit.data.date??'')+' '+String(visit.data.startTime??''));
    return (!state||creditState(pack,visit)===state)&&words.every(word=>source.includes(word));
  }).sort((a,b)=>(String(b.data.date)+b.data.startTime).localeCompare(String(a.data.date)+a.data.startTime));
  return <details><summary>Booking ledger ({visits.length})</summary>
    <section aria-label={pack.title+' booking ledger'} style={{...stack,paddingBlock:8,minWidth:0,overflowWrap:'anywhere'}}>
      <label style={stack}>Find a package visit<input type="search" ref={searchInput} value={search} maxLength={120}
        onChange={event=>setSearch(event.currentTarget.value)} style={{...input,minHeight:44}} placeholder="Visit title, date or time"/></label>
      <label style={stack}>Credit status<select value={state} onChange={event=>setState(event.currentTarget.value as typeof state)}
        style={{...input,minHeight:44}}>
        <option value="">All credit statuses</option>
        {Object.entries(creditLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      {(search||state)&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
        onClick={()=>{setSearch('');setState('');searchInput.current?.focus();}}>Clear booking ledger filters</button>}
      <p style={muted} role="status">{matching.length} of {visits.length} loaded visits shown. Package balances are unchanged.</p>
      {matching.length===0?<p style={muted}>No loaded visits match these filters.</p>:<ul style={{paddingInlineStart:18,marginBlock:0}}>
      {matching.map(b=><li key={b.id}>{String(b.data.date)} · {String(b.data.startTime)} · {b.title}: {creditLabels[creditState(pack,b)]} ({b.status.replaceAll('_',' ')})</li>)}</ul>}
    </section>
  </details>;
}

function PackageCorrection({pack,balance,store}:{pack:Row;balance:ReturnType<typeof packageBalance>;store:Store}){
  const [selection,setSelection]=useState('');
  const visitKey=(visit:Row)=>visit.id+':'+visit.version;
  const usable=balance.visits.filter(visit=>creditState(pack,visit)==='used'&&(!pack.data.serviceType||
    (visit.data.serviceType===pack.data.serviceType&&typeof visit.data.date==='string'&&
      visit.data.date>=String(pack.data.validFrom)&&visit.data.date<=String(pack.data.validThrough)))&&!balance.entries.some(entry=>entry.data.visitId===visit.id&&entry.data.action==='reverse'));
  if(!usable.length)return null;
  const selected=usable.find(visit=>visitKey(visit)===selection);
  const restored=balance.entries.some(entry=>entry.data.visitId===selected?.id&&entry.data.action==='restore');
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!selected)return;
    const f=new FormData(event.currentTarget);
    try{
      await store.create({kind:'package_adjustment',title:restored?'Reverse a restored visit credit':'Restore a used visit credit',
        data:{packageId:pack.id,visitId:selected.id,visitVersion:selected.version,action:restored?'reverse':'restore',reason:String(f.get('reason'))}});
      setSelection('');
    }catch{}
  }
  return <details><summary>Correct a used credit</summary><form aria-label={'Correct '+pack.title} style={stack} onSubmit={event=>void save(event)}>
    <label style={stack}>Original used visit<select value={selected?selection:''} onChange={e=>setSelection(e.target.value)} required style={input}>
      <option value="">Choose a used visit</option>{usable.map(visit=><option key={visit.id} value={visitKey(visit)}>{visit.data.date} · {visit.data.startTime} · {visit.title}</option>)}
    </select></label>
    {selection&&!selected&&<p role="status">The selected visit changed. Choose the exact used visit again.</p>}
    {selected&&<><label style={stack}>Reason<select name="reason" required style={input} key={String(restored)}>
      {restored?<option value="reverse_error">Correct an erroneous restoration</option>:<>
        <option value="service_recovery">Service recovery</option><option value="recording_correction">Recording correction</option></>}
    </select></label>
    <p style={muted}>{restored?'A reversal subtracts one unspent credit.':'A restoration adds one credit.'} The original visit is unchanged.</p>
    <div><button disabled={store.working||store.refreshRequired||(restored&&balance.available<1)} style={buttonStyles.secondary}>{restored?'Reverse restored credit':'Restore one credit'}</button></div></>}
  </form></details>;
}
function PackageFreeze({pack,bookings,freezes,store,canWrite,tenantId}:{pack:Row;bookings:Row[];freezes:Row[];store:Store;canWrite:boolean;tenantId:string}){
  const records=freezes.filter(row=>row.data.packageId===pack.id);
  const approve=canWrite&&store.canManage;
  if(!approve&&!records.some(row=>row.status==='active'))return null;
  async function plan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const node=event.currentTarget,form=new FormData(node);
    try{
      await store.create({kind:'package_freeze',title:'Visit package freeze',status:'draft',data:{packageId:pack.id,from:String(form.get('freezeFrom')),
        through:String(form.get('freezeThrough')),reason:String(form.get('freezeReason'))}});
      node.reset();
    }catch{}
  }
  return <details><summary>Package freezes</summary>
    <p style={muted}>A freeze blocks using this package on the selected service dates. It doesn’t change credits or extend the original expiry.</p>
    {approve&&<form aria-label={'Review freeze for '+pack.title} style={stack} onSubmit={event=>void plan(event)}>
      <label style={stack}>Freeze from<input type="date" name="freezeFrom" style={input} required
        min={pack.data.validFrom?String(pack.data.validFrom):undefined} max={pack.data.validThrough?String(pack.data.validThrough):undefined}/></label>
      <label style={stack}>Freeze through<input type="date" name="freezeThrough" style={input} required
        min={pack.data.validFrom?String(pack.data.validFrom):undefined} max={pack.data.validThrough?String(pack.data.validThrough):undefined}/></label>
      <label style={stack}>Freeze reason<select name="freezeReason" style={input}><option value="client_pause">Customer requested pause</option>
        <option value="operating_pause">Business scheduling pause</option></select></label>
      <div><button style={buttonStyles.secondary} disabled={store.working||store.refreshRequired}>Review package freeze</button></div>
    </form>}
    {records.filter(row=>approve||row.status==='active').map(row=>{
      const conflicts=bookings.filter(visit=>visit.data.packageId===pack.id&&['booked','arrived'].includes(visit.status)&&
        String(visit.data.date)>=String(row.data.from)&&String(visit.data.date)<=String(row.data.through));
      return <article key={row.id} aria-label={'Freeze '+row.data.from+' to '+row.data.through} style={{...stack,padding:'8px 0'}}>
        <strong>{row.data.from} to {row.data.through} · {row.status==='active'?'Active freeze':row.status==='draft'?'Review needed':row.status==='thawed'?'Thawed':'Voided'}</strong>
        {approve&&row.status==='draft'&&<>
          {conflicts.length>0?<ul>{conflicts.map(visit=><li key={visit.id}>{visit.data.date} · {visit.data.startTime} · {visit.title}</li>)}</ul>
            :<p style={muted}>No current conflicts shown. Activation checks the booking ledger again.</p>}
          <div><button type="button" style={buttonStyles.primary} disabled={store.working||store.refreshRequired||conflicts.length>0}
            onClick={()=>void store.update(row,{status:'active'}).catch(()=>{})}>Activate package freeze</button>{' '}
            <button type="button" style={buttonStyles.secondary} disabled={store.working||store.refreshRequired}
              onClick={()=>void store.update(row,{status:'voided'}).catch(()=>{})}>Void freeze draft</button></div>
        </>}
        {approve&&<PetFreezeReplacement tenantId={tenantId} pack={pack} freeze={row} ready={!store.loading&&!store.working&&!store.refreshRequired} reload={store.reload}/>}
        {approve&&row.status==='active'&&<div><button type="button" style={buttonStyles.secondary} disabled={store.working||store.refreshRequired}
          onClick={()=>{if(window.confirm('Thaw this freeze? Existing credit and expiry terms will not change.'))
            void store.update(row,{status:'thawed'}).catch(()=>{});}}>Thaw package</button></div>}
      </article>;
    })}
  </details>;
}
export function PetPackageWallet({pet,packages,bookings,adjustments,freezes,store,canWrite,tenantId}:{pet:Row;packages:Row[];bookings:Row[];adjustments:Row[];freezes:Row[];store:Store;canWrite:boolean;tenantId:string}){
  const [dated,setDated]=useState(false);
  const [issue,setIssue]=useState(false),[notice,setNotice]=useState('');
  const owned=packages.filter(p=>p.data.petId===pet.id);
  const issueAllowed=canWrite&&store.canManage;
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault(); const f=new FormData(e.currentTarget);
    try {await store.create({kind:'visit_package',title:String(f.get('label')??'').trim(),data:{petId:pet.id,credits:Number(f.get('credits')),noShowPolicy:String(f.get('noShowPolicy')),
      ...(dated?{serviceType:String(f.get('serviceType')),validFrom:String(f.get('validFrom')),validThrough:String(f.get('validThrough'))}:{})}});
      setIssue(false);setNotice('Package issued. Its credits are now available when booking this pet.');}catch(err){setNotice(err instanceof Error?err.message:'Could not issue the package.');}
  }
  return <section style={band} aria-label="Pet visit packages"><span style={caps}>Care passport / visit balance</span><h3 style={{margin:0}}>{pet.title}’s visit packages</h3>
    {!owned.length&&<p style={muted}>No package yet. Visits can still be booked individually.</p>}
    {store.canManage&&owned.length>0&&<PetPackageReconciliation key={tenantId+':'+owned.map(row=>row.id+':'+row.version).sort().join(',')}
      tenantId={tenantId} packages={owned} ready={!store.loading&&!store.working&&!store.refreshRequired}/> }

    {owned.map(p=>{const balance=packageBalance(p,bookings,adjustments);return <article key={p.id} aria-label={p.title+' visit package'} style={{...stack,padding:'12px 0',borderTop:'1px solid #776887'}}><strong>{p.title}</strong>
      {store.canManage&&<div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:8}}>{[['Available',balance.available],['Reserved',balance.reserved],['Used',balance.used]].map(([name,n])=>
        <div key={name} style={{...stack,gap:1}}><strong style={{fontSize:24}}>{n}</strong><small>{name}</small></div>)}</div>}
      {!store.canManage&&<p style={muted}>Balances are checked when booking. The manager sees the complete ledger.</p>}
      {p.data.serviceType&&<p style={muted}>{petVisitServices[p.data.serviceType as keyof typeof petVisitServices]} only · {p.data.validFrom} through {p.data.validThrough} (inclusive)</p>}
      <p style={muted}>{String(p.data.credits)} visits issued. Cancellation returns a credit. No-show: {p.data.noShowPolicy==='consume'?'use one credit':'return credit'}.</p>
      {balance.visits.length>0&&<PackageBookingLedger pack={p} visits={balance.visits}/>}
      {store.canManage&&balance.entries.length>0&&<details><summary>Credit corrections ({balance.entries.length})</summary><ul>
        {balance.entries.map(entry=><li key={entry.id}>{entry.data.action==='restore'?'+1 restored':'−1 reversal'} · {String(entry.data.reason).replaceAll('_',' ')}
          {' · '}{balance.visits.find(visit=>visit.id===entry.data.visitId)?.data.date??'Original visit'}</li>)}</ul></details>}
      <PetPackageRenewal pack={p} store={store} canWrite={canWrite}/>
      <PackageFreeze pack={p} bookings={bookings} freezes={freezes} store={store} canWrite={canWrite} tenantId={tenantId}/>
      {issueAllowed&&<PackageCorrection pack={p} balance={balance} store={store}/>}</article>;})}
    {issueAllowed&&<div><button type="button" style={buttonStyles.secondary} aria-expanded={issue} onClick={()=>setIssue(!issue)}>{issue?'Close issue form':'Issue visit package'}</button></div>}
    {issue&&issueAllowed&&<form style={stack} onSubmit={save}><label style={stack}>Package name<input name="label" style={input} required minLength={2} maxLength={160} placeholder="Six-visit training pass"/></label>
      <label style={stack}>Number of visits<input name="credits" style={input} type="number" required min={1} max={1000} step={1}/></label>
      <label style={stack}>If the pet does not show<select style={input} name="noShowPolicy" required defaultValue=""><option value="" disabled>Choose the agreed policy</option><option value="release">Return the credit</option><option value="consume">Use one credit</option></select></label>
      <label><input type="checkbox" checked={dated} onChange={e=>setDated(e.target.checked)}/> Limit by service and visit dates</label>
      {dated&&<><label style={stack}>Covered service<select name="serviceType" required style={input}>{Object.entries(petVisitServices).map(([key,label])=>
        <option key={key} value={key}>{label}</option>)}</select></label>
        <label style={stack}>Valid from<input type="date" name="validFrom" required style={input}/></label>
        <label style={stack}>Valid through<input type="date" name="validThrough" required style={input}/></label></>}
      <p style={muted}>One credit covers one visit for this pet. The terms are fixed once issued. This records an entitlement; it does not process payment.</p><div><button style={buttonStyles.primary} disabled={store.working||store.refreshRequired}>Issue credits to {pet.title}</button></div></form>}
    {notice&&<p style={muted} role="status">{notice}</p>}
  </section>;
}
