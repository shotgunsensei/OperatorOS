'use client';
import {useState,type CSSProperties} from 'react';
import {ArrowRight,Beaker,ClipboardList,Clock,SearchCheck,ShieldCheck} from 'lucide-react';
import AppLogo from '@/components/AppLogo';
import type {FaultlineAssignment,FaultlineChallengeSummary,FaultlineSessionBundle} from '@/lib/auth';
type Session=FaultlineSessionBundle['session'];
type Props={sessions:Session[];assignments:FaultlineAssignment[];challenges:FaultlineChallengeSummary[];daily:Record<string,any>;userId?:string;canWrite:boolean;hrefFor:(path:string)=>string};
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id);
const action:CSSProperties={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:8,minHeight:44,padding:'8px 14px',borderRadius:8,background:'#bba1e7',color:'#190f2c',fontWeight:850,textDecoration:'none',boxSizing:'border-box'};
const panel:CSSProperties={padding:14,border:'1px solid #51416d',borderRadius:10,background:'#171426',minWidth:0,overflowWrap:'anywhere'};
export default function FaultlineMissionDesk({sessions,assignments,challenges,daily,userId,canWrite,hrefFor}:Props){
 const active=sessions.filter(s=>validId(s.id)&&s.state==='active'&&s.mode!=='preview');
 const [selectedId,setSelectedId]=useState('');const selected=active.find(s=>s.id===selectedId)??active[0];
 const title=selected?.challengeTitle??selected?.challengeSlug??'Saved investigation';
 const mine=assignments.filter(a=>!!userId&&a.assigneeUserId===userId&&['assigned','in_progress'].includes(a.status)).sort((a,b)=>String(a.dueAt??'9999').localeCompare(String(b.dueAt??'9999')))[0];
 const published=challenges.filter(c=>validId(c.id)&&c.status==='published'&&typeof c.title==='string');
 const dailyTitle=typeof daily.challenge?.title==='string'?daily.challenge.title:null;
 return <section aria-label="FaultlineLab investigation mission desk" style={{border:'1px solid #705c9a',borderRadius:15,overflow:'hidden',minWidth:0,background:'#0e0b1b',color:'#f2efff'}}>
  <header style={{padding:'clamp(16px,4vw,30px)',background:'linear-gradient(100deg,#0a0716f5,#120c22b5 64%,#100a2060),url("/app-brand/faultlinelab-hero.webp") center/cover #0a0716',borderBottom:'1px solid #705c9a',overflowWrap:'anywhere'}}>
   <div style={{display:'flex',gap:10,alignItems:'center'}}><AppLogo slug="faultlinelab" name="FaultlineLab" size={44}/><span style={{color:'#dbc9ff',fontSize:12,fontWeight:800,letterSpacing:'.14em'}}>FAULTLINELAB / INVESTIGATION CONTROL</span></div>
   <h2 style={{fontSize:'clamp(23px,4vw,37px)',lineHeight:1.15,margin:'12px 0'}}>{selected?(canWrite?'Resume '+title:'Review '+title):'Better diagnoses start with evidence.'}</h2>
   <p style={{margin:'5px 0 14px',color:'#ddd6f5',maxWidth:'67ch'}}>{selected?(canWrite?'Return to this exact saved simulation and its existing investigation state.':'Open this exact saved simulation for review. Read-only access cannot record new actions.'):'Choose a published simulation to investigate. Practice here does not provide access to a live system.'}</p>
   <a href={hrefFor(selected?'/sessions/'+selected.id:'/challenges')} style={action}>{selected?<SearchCheck size={18}/>:<Beaker size={18}/>} {selected?(canWrite?'Resume saved investigation':'Review saved investigation'):'Explore the library'} <ArrowRight size={18}/></a>
  </header>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,245px),1fr))',gap:12,padding:14}}>
   <section style={panel}><SearchCheck size={22} color="#67e8f9" aria-hidden="true"/><h3>Current simulations</h3>{active.length?<><label style={{display:'grid',gap:6}}>Saved active investigation<select value={selected.id} onChange={e=>setSelectedId(e.target.value)} style={{width:'100%',minHeight:44,boxSizing:'border-box',background:'#0d0b18',color:'#f2efff',border:'1px solid #66508b',borderRadius:7,padding:8}}>{active.map(s=><option key={s.id} value={s.id}>{s.challengeTitle??s.challengeSlug??'Saved case'}</option>)}</select></label><p>{selected.actionCount} recorded actions · {selected.unlockedEvidence.length} unlocked clues</p><small>Existing simulation data only; no production system activity.</small></>:<p>No active scored simulation returned.</p>}<p><a href={hrefFor('/runs')} style={{color:'#c4b5fd'}}>Review investigation history</a></p></section>
   <section style={panel}><ClipboardList size={22} color="#67e8f9" aria-hidden="true"/><h3>My assigned training</h3>{mine?<><strong>{mine.title||mine.challengeTitle}</strong><p>{mine.status.replace('_',' ')}{mine.dueAt?' · Due '+String(mine.dueAt).slice(0,10):' · No due date recorded'}</p></>:<p>No open personal assignment returned.</p>}<p><a href={hrefFor('/assignments')} style={{color:'#c4b5fd'}}>Open assignment queue</a></p></section>
   <section style={panel}><Clock size={22} color="#67e8f9" aria-hidden="true"/><h3>Daily investigation</h3>{dailyTitle?<><strong>{dailyTitle}</strong>{typeof daily.date==='string'&&<p>UTC date {daily.date}</p>}<p>{daily.outcome&&typeof daily.outcome.score==='number'?'Recorded score: '+daily.outcome.score:daily.outcome?'Daily outcome recorded':canWrite?'Open today’s challenge board to begin.':'Review the challenge board.'}</p></>:<p>No daily challenge returned.</p>}<p><a href={hrefFor('/challenges')} style={{color:'#c4b5fd'}}>Open daily challenge board</a></p></section>
   <section style={panel}><ShieldCheck size={22} color="#67e8f9" aria-hidden="true"/><h3>Published cases</h3>{published.slice(0,3).map(c=><p key={c.id}><a href={hrefFor('/challenges/'+c.id)} style={{color:'#c4b5fd'}}>{c.title}</a><br/><small>{c.category} · {c.difficulty}</small></p>)}{!published.length&&<p>No published case returned.</p>}</section>
  </div>
 </section>;
}
