'use client';
import {useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

type Decision='approve'|'reject';
type Props={sourceVersion:number;sha256:string;findings:number;busy:boolean;onDecision:(decision:Decision,note:string)=>void};
const field={display:'block',boxSizing:'border-box' as const,width:'100%',minHeight:44,color:'inherit',background:'transparent'};
const checks=[
 ['source','Source behavior and expected output'],
 ['scope','Intended platform or permission scope'],
 ['failure','Failure handling or rollback'],
 ['privacy','Sensitive data handling'],
 ['dependency','Dependencies or prerequisites'],
] as const;
export function ScriptOpsReviewWorksheet({sourceVersion,sha256,findings,busy,onDecision}:Props){
 const [open,setOpen]=useState(false),[decision,setDecision]=useState<Decision>('approve'),[check,setCheck]=useState('source'),[observation,setObservation]=useState(''),[limits,setLimits]=useState('');
 const note=['Review focus: '+(checks.find(c=>c[0]===check)?.[1]??'Source behavior'),
  'Actual review: '+observation.trim(),...(limits.trim()?['Limits / follow-up: '+limits.trim()]:[])].join('\n');
 const valid=Number.isSafeInteger(sourceVersion)&&sourceVersion>0&&/^[a-f0-9]{64}$/.test(sha256);
 return <section aria-label="Guided source review" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere',padding:space.md,marginTop:12}}>
  <strong>Guided source review</strong><p style={{margin:0}}>Optional fast review: record what you actually checked, then make the native decision. No script is executed and no new approval authority is granted.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!valid} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close guided review':'Start guided review'}</button>
  {open&&<>
   <p style={{margin:0}}>Exact immutable source revision {sourceVersion} / {findings} recorded safety finding{findings===1?'':'s'}. A clean analysis is not proof of safe execution.</p>
   <small>SHA-256: <code>{sha256}</code></small>
   <label>Review decision<select value={decision} style={field} disabled={busy} onChange={e=>setDecision(e.target.value as Decision)}><option value="approve">Approve current source edition</option><option value="reject">Return to author for changes</option></select></label>
   <label>Review focus<select style={field} value={check} disabled={busy} onChange={e=>setCheck(e.target.value)}>{checks.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   <label>Actual review observation<textarea style={{...field,minHeight:90}} maxLength={850} value={observation} disabled={busy} onChange={e=>setObservation(e.target.value)} placeholder="Record what you actually read or checked; no credentials or secrets."/></label>
   <label>Limits or required follow-up (optional)<textarea style={{...field,minHeight:65}} maxLength={850} value={limits} disabled={busy} onChange={e=>setLimits(e.target.value)} placeholder="Record unresolved limitations or changes for the next reviewer."/></label>
   <details><summary>Preview saved review note</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{note}</pre></details>
   <button type="button" style={buttonStyles.primary} disabled={busy||!valid||!observation.trim()||note.length>2000} onClick={()=>onDecision(decision,note)}>{decision==='approve'?'Record approval with guided note':'Return current source with guided note'}</button>
   <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setObservation('');setLimits('');setCheck('source');setDecision('approve');setOpen(false);}}>Discard unsaved review note</button>
  </>}
 </section>;
}
