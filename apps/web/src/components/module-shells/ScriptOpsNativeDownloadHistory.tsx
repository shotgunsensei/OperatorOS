'use client';
import {Download} from 'lucide-react';
import styles from './NinjamationWorkdesk.module.css';
type Row=Record<string,unknown>;
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validText=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
function DownloadRow({row,versions,current}:{row:Row;versions:Row[];current:number}){
 const digest=sha(row.contentSha256)?row.contentSha256:null,matched=digest?versions.filter(v=>v.contentSha256===digest&&typeof v.versionNumber==='number'&&Number.isSafeInteger(v.versionNumber)):[];
 const edition=matched.length===1?Number(matched[0].versionNumber):null;
 const stamp=typeof row.createdAt==='string'&&Number.isFinite(Date.parse(row.createdAt))?new Date(row.createdAt):null;
 return <article className={styles.historyRow}>
  <div><strong>{validText(row.fileName,255)?row.fileName:'Recorded file name unavailable'}</strong>{stamp?<time dateTime={stamp.toISOString()}>{stamp.toLocaleString()}</time>:<small>Recorded date unavailable</small>}</div>
  <span className={styles.historyBadge}>{edition===null?(matched.length>1?'Shared digest':'Edition unconfirmed'):edition===current?'Current edition':`Revision ${edition}`}</span>
  <details><summary>Exact retained file digest</summary>{digest?<code>{digest}</code>:<p className={styles.historyEmpty}>Retained SHA-256 unavailable; do not infer the delivered file.</p>}</details>
 </article>;
}
export default function ScriptOpsNativeDownloadHistory({rows,versions,current}:{rows:unknown;versions:unknown;current:number}){
 const records=Array.isArray(rows)&&rows.length<=100&&rows.every(r=>r&&typeof r==='object'&&validText(r.id,128))&&new Set(rows.map(r=>r.id)).size===rows.length?rows as Row[]:null;
 const retained=Array.isArray(versions)&&versions.every(v=>v&&typeof v==='object')?versions as Row[]:[];
 return <section className={styles.details} id="scriptops-download-history" tabIndex={-1} aria-label="Recorded script download history">
  <header><Download size={20} aria-hidden="true"/><div><h3>Recorded download history</h3><p>Retained file names, SHA-256 and recorded dates, not proof that a script ran. This view does not disclose who used a file.</p></div></header>
  {records===null?<p role="status" className={styles.historyEmpty}>Download history is unavailable. Refresh this exact script to review its retained records.</p>:records.length===0?<p className={styles.historyEmpty}>No recorded downloads for this script.</p>:<>
   <small>{records.length===100?'Showing the latest 100 retained download records':`${records.length} retained download record${records.length===1?'':'s'}`}</small>
   <div className={styles.historyList}>{records.slice(0,5).map(r=><DownloadRow key={String(r.id)} row={r} versions={retained} current={current}/>)}</div>
   {records.length>5&&<details><summary>Show {records.length-5} more retained downloads</summary><div className={styles.historyList}>{records.slice(5).map(r=><DownloadRow key={String(r.id)} row={r} versions={retained} current={current}/>)}</div></details>}
  </>}
 </section>;
}
