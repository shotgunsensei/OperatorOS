'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {PET_PREVIEW_MAX_BYTES,comparePetMigrationTotals,petMigrationControlKeys,petMigrationCorrectionsCsv,previewPetMigration,selectPetMigrationRows,type PetMigrationControls,type PetMigrationRowFilter} from './pet-migration-preview';

const style={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)'},
  wrap:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},
  note:{color:semantic.textMuted},
} satisfies Record<string,CSSProperties>;
type Preview=ReturnType<typeof previewPetMigration>;
type Status=Preview['rows'][number]['status'];
const blankControls:PetMigrationControls={households:'',pets:'',openingCredits:''};
const controlLabels={households:'Households',pets:'Pets',openingCredits:'Opening credits'};
const labels:Record<Status,string>={ready:'Ready to review',duplicate:'Exact repeat',blocked:'Blocked',incomplete:'Incomplete evidence'};

export function PetMigrationPreview({tenantId,canManage}:{tenantId:string;canManage:boolean}){
  const {user,loading,captureIdentity}=useAuth();
  const [preview,setPreview]=useState<Preview|null>(null);
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const [filter,setFilter]=useState<PetMigrationRowFilter>('all');
  const [sourceLine,setSourceLine]=useState('');
  const [expected,setExpected]=useState<PetMigrationControls>(blankControls);
  const [compared,setCompared]=useState(false);
  const generation=useRef(0);
  const previewCurrent=useRef<(()=>boolean)|null>(null);
  useEffect(()=>{
    generation.current++;previewCurrent.current=null;
    setPreview(null);setError('');setReading(false);setFilter('all');setSourceLine('');setExpected(blankControls);setCompared(false);
    return ()=>{generation.current++;};
  },[tenantId,canManage,user]);
  const show=canManage&&!loading&&user!==null&&getActiveTenantId()===tenantId;
  if(!show)return null;
  function clear(){
    generation.current++;previewCurrent.current=null;setPreview(null);setError('');setReading(false);setFilter('all');setSourceLine('');setExpected(blankControls);setCompared(false);
  }
  async function run(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!show||!user)return;
    clear();
    const token=generation.current;
    const identity=captureIdentity(user);
    const current=()=>generation.current===token&&identity()&&getActiveTenantId()===tenantId;
    const form=event.currentTarget;
    const entry=new FormData(form).get('csv');
    form.reset();
    if(!(entry instanceof File)||entry.size===0){setError('Choose a nonempty local CSV file.');return;}
    if(entry.size>PET_PREVIEW_MAX_BYTES){setError('Use a CSV file no larger than 256 KiB.');return;}
    setReading(true);
    try{
      const source=await entry.text();
      if(!current())return;
      const result=previewPetMigration(source);
      if(current()){previewCurrent.current=current;setPreview(result);}
    }catch(failure){
      if(current())setError(failure instanceof Error?failure.message:'Could not read this local file.');
    }finally{
      if(current())setReading(false);
    }
  }
  function downloadCorrections(){
    if(!preview||(!preview.counts.blocked&&!preview.counts.incomplete)||!show||!previewCurrent.current?.())return;
    const url=URL.createObjectURL(new Blob([petMigrationCorrectionsCsv(preview)],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='pet-migration-corrections.csv';link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const comparison=compared&&preview&&previewCurrent.current?.()?comparePetMigrationTotals(preview,expected):null;
  const selection=preview?selectPetMigrationRows(preview,filter,sourceLine):null;
  return <details aria-label="Private Pet migration preview" style={style.panel}>
    <summary>Migration dry run</summary>
    <p>Check up to 500 household, pet, and opening-credit rows from a local CSV. This does not upload the file, create records, verify funds, or merge by name.</p>
    <details><summary>CSV format and supported header aliases</summary>
      <pre style={style.wrap}>{'type,reference,household_ref,pet_ref,name,species,opening_credits\nhousehold,H-1,,,Example household,,\npet,P-1,H-1,,Example pet,Dog,\nopen_credit,C-1,,P-1,,,4'}</pre>
      <p>Alternate headers: record_type, external_ref, household_reference, pet_reference, display_name, pet_species, open_credits. Leave unused fields blank. References are exact and case-sensitive. Keep addresses, notes, access codes, GPS and payment fields out of the file.</p>
    </details>
    <form aria-label="Preview a local migration file" onSubmit={event=>void run(event)}>
      <label>Local CSV file <input type="file" name="csv" accept=".csv,text/csv" required/></label>{' '}
      <button type="submit" style={buttonStyles.primary} disabled={reading}>Validate locally</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {preview&&<section aria-label="Migration preview results" style={style.panel}>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" style={buttonStyles.secondary} onClick={clear}>Clear preview</button>
        {preview.counts.blocked+preview.counts.incomplete>0&&
          <button type="button" style={buttonStyles.secondary} onClick={downloadCorrections}>Download correction checklist</button>}
      </div>
      {preview.counts.blocked+preview.counts.incomplete>0&&
        <p style={style.note}>The checklist lists blocked or incomplete source line numbers and correction reasons only. It doesn’t include names, source references, or credit amounts.</p>}
      <h3>Source rows only</h3>
      <p>{preview.counts.ready} ready to review · {preview.counts.duplicate} exact repeats · {preview.counts.blocked} blocked · {preview.counts.incomplete} incomplete</p>
      <p>{preview.totals.households} households · {preview.totals.pets} pets · {preview.totals.openingCredits} opening credits in consistent rows (not posted)</p>
      <p style={style.note}>Existing Pet records have no source references to compare. Ready to review does not establish an existing match, ownership, service terms, or credit validity.</p>
      <details><summary>Compare with source totals</summary>
        <p>Enter the three totals from a separate report for the same batch, not the counts shown above. This is a local comparison, not import approval.</p>
        <form aria-label="Compare source control totals" onSubmit={event=>{
          event.preventDefault();
          if(previewCurrent.current?.())setCompared(true);
        }}>
          <fieldset style={{minWidth:0,margin:0}}>
            <legend>Expected totals from your source report</legend>
            {petMigrationControlKeys.map(key=><label key={key} style={{display:'block',marginBlock:8}}>
              {controlLabels[key]} <input inputMode="numeric" value={expected[key]} maxLength={16} style={{display:'block',maxWidth:'100%'}}
                onChange={event=>{setExpected({...expected,[key]:event.target.value});setCompared(false);}}/>
            </label>)}
          </fieldset>
          <button type="submit" style={buttonStyles.secondary}>Compare totals locally</button>
        </form>
        {comparison?.status==='invalid'&&<p role="alert">Enter three nonnegative whole numbers without commas.</p>}
        {comparison&&comparison.status!=='invalid'&&<div role="status">
          <p>{comparison.status==='unresolved'?'Not reconciled. Fix blocked or incomplete rows even if the numbers match.':
            comparison.status==='matched'?'All three source totals match after exact repeats were excluded. Nothing was imported.':
            'Source totals differ. Review the differences before using this file.'}</p>
          <ul>{petMigrationControlKeys.map(key=>{
            const value=comparison.difference[key];
            return <li key={key}>{controlLabels[key]}: {value===0?'matches':Math.abs(value)+(value>0?' above source total':' below source total')}</li>;
          })}</ul>
        </div>}
      </details>
      <details><summary>Applied header mapping</summary><ul>{preview.headers.map(item=><li key={item.canonical}>{item.header} → {item.canonical}</li>)}</ul></details>
      <fieldset style={{minWidth:0,marginBlock:8}}>
        <legend>Find source rows</legend>
        <label style={{display:'block',marginBottom:8}}>Show migration rows <select value={filter}
          onChange={event=>setFilter(event.target.value as PetMigrationRowFilter)} style={{maxWidth:'100%'}}>
          <option value="all">All rows</option><option value="corrections">Needs correction</option>
          {Object.entries(labels).map(([status,label])=><option key={status} value={status}>{label}</option>)}
        </select></label>
        <label>Exact CSV line <input inputMode="numeric" maxLength={16} value={sourceLine}
          aria-invalid={selection?.invalidLine||undefined} aria-describedby="pet-migration-row-result"
          style={{display:'block',maxWidth:'100%'}} onChange={event=>setSourceLine(event.target.value)}/></label>
      </fieldset>
      <p id="pet-migration-row-result" aria-live="polite">{selection?.invalidLine?'Enter a CSV line number of 2 or higher.':
        selection?.rows.length===0?'No rows match this line and filter.':
        `${selection?.rows.length??0} of ${preview.rows.length} source rows shown`}</p>
      <ul>{selection?.rows.map(row=>
        <li key={row.line}><strong>Line {row.line} · {row.reference} · {row.kind} · {labels[row.status]}</strong>: {row.detail}</li>)}</ul>
    </section>}
  </details>;
}
