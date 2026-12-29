'use client';

import {useState,type CSSProperties} from 'react';
import type {IndustryData} from './useIndustryRecords';

const fields=[
  {id:'careWater',label:'Water',options:{offered:'Offered',not_needed:'Not needed',needs_followup:'Needs follow-up'}},
  {id:'careActivity',label:'Planned activity',options:{completed:'Completed',adapted:'Adapted',not_applicable:'Not applicable'}},
  {id:'careCondition',label:'End-of-visit observation',options:{settled:'Settled',needs_followup:'Needs follow-up',not_observed:'Not observed'}},
] as const;
type Data=Record<string,unknown>;
export type CareObservations={careWater:string;careActivity:string;careCondition:string};
export function validCareObservations(value:unknown):value is CareObservations{
  if(!value||typeof value!=='object'||Object.keys(value).length!==3)return false;
  const choices=value as CareObservations;
  return fields.every(({id,options})=>typeof choices[id]==='string'&&Object.hasOwn(options,choices[id]));
}
export function readCareObservations(form:FormData):CareObservations|null{
  if(!form.has('includeCareChecklist'))return null;
  const values={careWater:String(form.get('careWater')??''),careActivity:String(form.get('careActivity')??''),
    careCondition:String(form.get('careCondition')??'')};
  return validCareObservations(values)?values:null;
}
export function careChecklistText(data:Data){
  if(typeof data.careRecordedAt!=='string')return '';
  return ['Care checklist',...fields.map(({id,label,options})=>label+': '+(Object.entries(options).find(([key])=>key===data[id])?.[1]??'Not recorded')),
    'Recorded by the assigned worker at '+data.careRecordedAt+' (UTC)'].join('\n');
}
export function careChecklistSubmission(form:FormData):IndustryData{
  if(!form.has('includeCareChecklist'))return {};
  return {careWater:String(form.get('careWater')??''),careActivity:String(form.get('careActivity')??''),
    careCondition:String(form.get('careCondition')??''),shareCareChecklist:form.has('includeReport')&&form.has('shareCareChecklist')};
}

export function PetCareChecklist({canShare,inputStyle,recovered}:{canShare:boolean;inputStyle:CSSProperties;recovered?:CareObservations}){
  const [enabled,setEnabled]=useState(Boolean(recovered));
  const [choices,setChoices]=useState<CareObservations>(recovered??{careWater:'',careActivity:'',careCondition:''});
  return <fieldset style={{display:'grid',gap:8}}>
    <legend>Care checklist</legend>
    <label><input type="checkbox" name="includeCareChecklist" checked={enabled} onChange={event=>{setEnabled(event.target.checked);if(!event.target.checked)setChoices({careWater:'',careActivity:'',careCondition:''});}}/>
      Record the care I provided on this visit</label>
    {enabled&&<>
      <p>The assigned account and recorded time are added when this completion is saved. This is an internal attestation, not a signature from the owner.</p>
      {fields.map(({id,label,options})=><div key={id} style={{display:'grid',gap:6}}>
        <div role="group" aria-label={label+' quick observations'} style={{display:'flex',flexWrap:'wrap',gap:6}}>
          {Object.entries(options).map(([value,description])=><button type="button" key={value} aria-label={label+': '+description} aria-pressed={choices[id]===value}
            style={{...inputStyle,width:'auto',flex:'1 1 100px',minHeight:44,borderColor:choices[id]===value?'#67b89e':undefined,outline:choices[id]===value?'2px solid #67b89e':undefined}}
            onClick={()=>setChoices(current=>({...current,[id]:value}))}>{description}</button>)}
        </div>
        <label style={{display:'grid',gap:4}}>{label}<select name={id} aria-label={label} value={choices[id]} onChange={event=>setChoices(current=>({...current,[id]:event.target.value}))} required style={inputStyle}>
          <option value="" disabled>Choose an observation</option>
          {Object.entries(options).map(([value,description])=><option value={value} key={value}>{description}</option>)}
        </select></label>
      </div>)}
      {canShare&&<label><input type="checkbox" name="shareCareChecklist"/> Include these observations and the timestamp in the owner report</label>}
    </>}
  </fieldset>;
}
