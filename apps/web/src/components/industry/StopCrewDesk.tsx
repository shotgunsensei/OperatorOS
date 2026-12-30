'use client';

import { useState, type CSSProperties, type FormEvent } from 'react';
import { buttonStyles, semantic } from '@/lib/design-tokens';
import type { IndustryRecord, useIndustryRecords } from './useIndustryRecords';
import FoodTruckCrewBriefFromPrep from './FoodTruckCrewBriefFromPrep';

type Store = ReturnType<typeof useIndustryRecords>;
type DeskProps = { stop: IndustryRecord; store: Store; canWrite: boolean };
const band: CSSProperties = { display:'grid', gap:12, padding:'clamp(14px,3vw,22px)', borderRadius:16,
  border:'1px solid #9e593e', background:'linear-gradient(128deg,#35201d,#291e22 64%,#422129)', color:'#fff4e4', minWidth:0 };
const stack: CSSProperties = { display:'grid',gap:8 };
const rail: CSSProperties = { display:'flex',gap:8,alignItems:'center',flexWrap:'wrap' };
const muted: CSSProperties = { color:'#ecd0bd', margin:0,fontSize:13 };
const tag: CSSProperties = { color:'#ffce85',letterSpacing:1.5,fontSize:11,fontWeight:800,textTransform:'uppercase' };
const input: CSSProperties = { padding:9, width:'100%', minWidth:0, boxSizing:'border-box', font:'inherit', border:'1px solid '+semantic.border, color:semantic.text, background:semantic.bg, borderRadius:7 };
const btn = buttonStyles.secondary;
export const briefsFor = (records:IndustryRecord[], id:string) => records.filter(r=>r.kind==='crew_brief'&&r.data.eventId===id)
  .sort((a,b)=>Number(b.data.revision)-Number(a.data.revision));
const dollars = (cents:number) => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const money = [['salesCents','Net sales (exclude tax and tips)'],['foodCents','Food & packaging'],['laborCents','Direct labor'],['feesCents','Stop & processing fees']] as const;

export function StopCrewDesk({stop,store,canWrite}:DeskProps) {
  const briefs = briefsFor(store.records,stop.id), current=briefs[0];
  const receipts=store.records.filter(r=>r.kind==='crew_ack'), forBrief=(id:string)=>receipts.filter(r=>r.data.briefId===id);
  const mine=current && forBrief(current.id).some(r=>r.data.acknowledgedByMe===true);
  const active=!['closed','cancelled'].includes(stop.status), busy=store.loading||store.working||store.refreshRequired;
  const [compose,setCompose]=useState(false), [notice,setNotice]=useState(''),[prepBriefBlocked,setPrepBriefBlocked]=useState(false);
  const stamp=(r:IndustryRecord)=>new Date(r.updatedAt).toLocaleString();
  async function publish(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(prepBriefBlocked)return;const instructions=String(new FormData(e.currentTarget).get('instructions')??'').trim();
    const revision=Number(current?.data.revision??0)+1;
    try {
      await store.create({kind:'crew_brief',title:'Crew brief '+revision,data:{eventId:stop.id,revision,instructions}});
      setCompose(false);setNotice('Edition '+revision+' published. Earlier acknowledgements remain with their original edition.');
    } catch(err) {setNotice(err instanceof Error?err.message:'Could not publish the brief.');}
  }
  async function acknowledge(){
    if(!current) return;
    try {await store.create({kind:'crew_ack',title:'Crew acknowledgement',data:{briefId:current.id}});setNotice('Your acknowledgement is saved.');}
    catch(err){setNotice(err instanceof Error?err.message:'Could not save acknowledgement.');}
  }
  return <section style={band} aria-label="Crew briefing board">
    <div style={rail}><span aria-hidden="true" style={{borderRadius:10,padding:'6px 9px',background:'#ac4926',fontSize:18}}>⚑</span>
      <div><span style={tag}>Line call / crew channel</span><h3 style={{margin:0}}>Crew briefing board</h3></div></div>
    {current?<><div style={rail}><strong>Edition {String(current.data.revision)}</strong><span style={muted}>{stamp(current)}</span></div>
      <p style={{margin:0,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{String(current.data.instructions)}</p>
      <div style={rail}><strong>{forBrief(current.id).length} {forBrief(current.id).length===1?'acknowledgement':'acknowledgements'}</strong>
        {mine?<span style={muted}>You acknowledged this edition.</span>:canWrite&&active&&<button type="button" style={btn} disabled={busy} onClick={()=>void acknowledge()}>Acknowledge as me</button>}</div>
      </>:<p style={muted}>No edition published. Put the load-in change, sold-out item or shift handoff here so the crew can acknowledge the same instructions.</p>}
    {canWrite&&active&&<div><button type="button" style={btn} disabled={busy||prepBriefBlocked} aria-expanded={compose} onClick={()=>setCompose(!compose)}>{compose?'Close editor':current?'Write revised brief':'Write first crew brief'}</button></div>}
    {compose&&canWrite&&active&&!prepBriefBlocked&&<form style={stack} onSubmit={publish}><label style={stack}>Instructions for this edition
      <textarea name="instructions" required maxLength={1200} rows={3} style={input} defaultValue={String(current?.data.instructions??stop.data.brief??'')} /></label>
      <small>A new edition needs fresh acknowledgements. Nothing is sent by email or text.</small><div><button style={buttonStyles.primary} disabled={busy}>Publish crew brief</button></div></form>}
    {canWrite&&store.canManage&&<FoodTruckCrewBriefFromPrep key={stop.id+':prep-brief'} stop={stop} records={store.records} previousRevision={Number(current?.data.revision??0)} disabled={busy||compose} onSaved={store.reload} onBlocked={setPrepBriefBlocked}/>}
    {briefs.length>1&&<details><summary>Earlier editions ({briefs.length-1})</summary>{briefs.slice(1).map(b=><article key={b.id} style={{marginTop:10,borderTop:'1px solid #845443',paddingTop:8}}>
      <strong>Edition {String(b.data.revision)}</strong><span style={muted}> · {stamp(b)} · {forBrief(b.id).length} acknowledged</span><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{String(b.data.instructions)}</p></article>)}</details>}
    {notice&&<p role="status" style={muted}>{notice}</p>}
  </section>;
}

export const actualsComplete = (row:IndustryRecord|undefined):boolean => !!row && money.every(([key])=>typeof row.data[key]==='number');

export function StopActuals({stop,store,canWrite}:DeskProps) {
  const [editing,setEditing]=useState(false),[notice,setNotice]=useState('');
  if(!store.canManage||stop.status!=='closed') return null;
  const row=store.records.find(r=>r.kind==='event_actuals'&&r.data.eventId===stop.id);
  const complete=actualsComplete(row);
  const contribution=complete?Number(row!.data.salesCents)-Number(row!.data.foodCents)-Number(row!.data.laborCents)-Number(row!.data.feesCents):null;
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const f=new FormData(e.currentTarget);
    const cents: Record<string,number|null>={};
    for(const [key] of money) {const v=String(f.get(key)??'').trim(); if(!v){cents[key]=null; continue;}
      if(!/^\d+(\.\d{1,2})?$/.test(v)){setNotice('Enter dollars with up to two decimal places, or leave unknowns empty.');return;}
      const [whole,part='']=v.split('.');cents[key]=Number(whole)*100+Number(part.padEnd(2,'0'));}
    if(Object.values(cents).every(v=>v===null)){setNotice('Enter at least one known actual.');return;}
    try{if(row)await store.update(row,{data:cents});else await store.create({kind:'event_actuals',title:'Stop actuals',data:{eventId:stop.id,...cents}});
      setEditing(false);setNotice('Manager actuals saved.');}catch(err){setNotice(err instanceof Error?err.message:'Could not save actuals.');}
  }
  return <section style={{...band,borderColor:'#655348',background:'#282329'}} aria-label="Manager stop contribution"><span style={tag}>Manager desk / closeout</span><h3 style={{margin:0}}>Stop contribution</h3>
    <strong style={{fontSize:22}}>{contribution===null?'Not calculated':dollars(contribution)}</strong>
    <p style={muted}>Net sales minus the three recorded direct costs, not net profit. A blank is unknown, never zero. These figures stay out of the crew run sheet.</p>
    {row&&<dl style={{display:'grid',gridTemplateColumns:'1fr auto',gap:'4px 12px',margin:0}}>{money.map(([key,label])=><div key={key} style={{display:'contents'}}><dt>{label}</dt><dd style={{margin:0,textAlign:'right'}}>{typeof row.data[key]==='number'?dollars(Number(row.data[key])):'Unknown'}</dd></div>)}</dl>}
    {canWrite&&<button type="button" style={btn} aria-expanded={editing} onClick={()=>setEditing(!editing)}>{editing?'Close actuals editor':row?'Update recorded actuals':'Enter recorded actuals'}</button>}
    {editing&&canWrite&&<form onSubmit={save} style={stack}>{money.map(([key,label])=><label key={key} style={stack}>{label} (USD)<input name={key} style={input} type="number" min={0} max={9999999.99} step=".01" placeholder="Unknown" defaultValue={typeof row?.data[key]==='number'?(Number(row.data[key])/100).toFixed(2):''}/></label>)}
      <div><button style={buttonStyles.primary} disabled={store.working||store.refreshRequired}>Save manager actuals</button></div></form>}
    {notice&&<p role="status" style={muted}>{notice}</p>}
  </section>;
}
