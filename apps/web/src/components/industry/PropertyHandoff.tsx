'use client';
import {useState,type CSSProperties,type FormEvent} from 'react';
import styles from './desk-handoff.module.css';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const box:CSSProperties={...cardStyle,padding:space.md,display:'grid',alignContent:'start',gap:space.sm,minWidth:0};
const grid:CSSProperties={display:'grid',gap:space.md,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,17rem),1fr))'};
const gap:CSSProperties={display:'grid',gap:4};
const next:Record<string,string>={reported:'Assign an owner',assigned:'Agree a visit date',scheduled:'Carry out the scheduled work',awaiting_acceptance:'Review the completed work'};
type Ops=ReturnType<typeof useIndustryRecords>;
export default function PropertyHandoff({ops,canEdit,today,onReview}:{ops:Ops;canEdit:boolean;today:string;onReview:(id:string)=>void}){
  const [filter,setFilter]=useState('all'),[picked,setPicked]=useState(''),[err,setErr]=useState(''),[saved,setSaved]=useState('');
  const open=ops.records.filter(r=>r.kind==='maintenance'&&r.status!=='accepted').sort((a,b)=>String(a.data.dueDate).localeCompare(String(b.data.dueDate))||a.title.localeCompare(b.title));
  const units=new Map(ops.records.filter(r=>r.kind==='unit').map(r=>[r.id,r]));
  const history=ops.records.filter(r=>r.kind==='board_decision').sort((a,b)=>String(b.data.decidedOn).localeCompare(String(a.data.decidedOn))||b.updatedAt.localeCompare(a.updatedAt));
  const relevant=(r:IndustryRecord)=>history.filter(d=>d.data.workOrderId===r.id);
  const overdue=(r:IndustryRecord)=>String(r.data.dueDate)<today;
  const list=open.filter(r=>filter==='all'||(filter==='unassigned'&&!r.data.assignee)||(filter==='late'&&overdue(r))||(filter==='decisions'&&relevant(r).length>0));
  async function decide(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!canEdit||!ops.canManage||!picked)return;
    const form=e.currentTarget,f=new FormData(form),val=(k:string)=>String(f.get(k)??'').trim();
    const data={workOrderId:picked,reference:val('reference'),decidedOn:val('day'),outcome:val('outcome'),direction:val('direction')};
    setErr('');setSaved('');
    try{await ops.create({kind:'board_decision',status:'recorded',title:'Board decision: '+data.reference,data});form.reset();setPicked('');setSaved('Decision recorded and linked to the work order.');}
    catch(e){setErr(e instanceof Error?e.message:'Could not save the decision.');}
  }
  if(!ops.canManage)return null;
  return <section className={styles.board} style={box} aria-label="Manager succession handoff"><header className={styles.boardHero}><small>BOARD OPERATIONS / SUCCESSION</small><h2>Successor handoff</h2><p>Start here when taking over the property. See who owns each open issue, what happens next, and which board direction applies. Nothing is sent or shared.</p></header>
    <div style={grid}>{[['Open orders',open.length],['Without an owner',open.filter(r=>!r.data.assignee).length],['Past due',open.filter(overdue).length]].map(([t,n])=><div key={t} style={box}><small>{t}</small><strong style={{fontSize:'1.65rem'}}>{n}</strong></div>)}</div>
    <label>Handoff view <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All open work</option><option value="unassigned">Needs an owner</option><option value="late">Past due</option><option value="decisions">With a board decision</option></select></label>
    <div style={grid}>{list.map(r=>{
      const u=units.get(String(r.data.unitId)),decisions=relevant(r);
      return <article key={r.id} className={overdue(r)?styles.late:styles.order} style={box}><small>{String(r.data.priority).toUpperCase()} · {u?String(u.data.propertyName)+' / '+String(u.data.unitCode):'Unit unavailable'}</small><h3 style={{margin:0}}>{r.title}</h3>
        <span><strong>Owner:</strong> {String(r.data.assignee??'Unassigned')}</span><span><strong>Due:</strong> {String(r.data.dueDate)}{overdue(r)?' · Past due':''}</span>
        <span><strong>Next step:</strong> {next[r.status]??'Review work order'}{r.status==='scheduled'&&r.data.scheduledDate?' · '+r.data.scheduledDate:''}</span>
        {decisions.length?<details open><summary>Board direction ({decisions.length})</summary><ol>{decisions.map(d=><li key={d.id}><strong>{String(d.data.outcome)} · {String(d.data.reference)}</strong><br/>{String(d.data.decidedOn)} · {String(d.data.direction)}</li>)}</ol></details>:<small>No board direction recorded for this issue.</small>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>onReview(r.id)}>Open work order: {r.title}</button>
        {canEdit&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setPicked(r.id);setErr('');setSaved('');document.getElementById('property-decision-editor')?.focus()}}>Record board direction</button>}
      </article>})}</div>
    {!list.length&&<p>{open.length?'No open orders in this view.':'No open work orders to hand off.'}</p>}
    {canEdit&&open.length>0&&<form id="property-decision-editor" tabIndex={-1} style={box} onSubmit={e=>void decide(e)}><h3>Link a board decision</h3><p>Record operational direction from an existing board decision. Use a reference instead of copying private minutes. Saved entries are manager-only and cannot be rewritten; add a later decision if direction changes.</p>
      <label style={gap}>Open work order<select required value={picked} onChange={e=>setPicked(e.target.value)}><option value="">Select work order</option>{open.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
      <div style={grid}><label style={gap}>Board reference<input required name="reference" placeholder="Resolution or minutes reference" maxLength={100}/></label><label style={gap}>Decision date<input required type="date" name="day" max={today}/></label><label style={gap}>Outcome<select required name="outcome" defaultValue=""><option value="">Select outcome</option><option value="authorized">Authorized</option><option value="deferred">Deferred</option><option value="declined">Declined</option></select></label></div>
      <label style={gap}>Direction for the next manager<textarea required name="direction" maxLength={500} placeholder="What may proceed, or what is needed before work can continue?"/></label>
      <button type="submit" disabled={!picked||!canEdit} style={buttonStyles.primary}>Save linked decision</button></form>}
    {err&&<p role="alert">{err}</p>}{saved&&<p role="status">{saved}</p>}
    {history.some(d=>!open.some(r=>r.id===d.data.workOrderId))&&<details><summary>Decisions on closed work orders</summary><ul>{history.filter(d=>!open.some(r=>r.id===d.data.workOrderId)).map(d=><li key={d.id}><strong>{ops.records.find(r=>r.id===d.data.workOrderId)?.title??'Order unavailable'}: {String(d.data.reference)}</strong> · {String(d.data.decidedOn)} · {String(d.data.outcome)} · {String(d.data.direction)}</li>)}</ul></details>}
  </section>;
}