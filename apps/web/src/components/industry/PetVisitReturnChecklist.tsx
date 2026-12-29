'use client';
import {useState,type CSSProperties} from 'react';
import {cardStyle,semantic} from '@/lib/design-tokens';
import type {IndustryData} from './useIndustryRecords';

const fields=[
 {id:'returnPet',label:'Pet handback',options:{returned_as_instructed:'Returned to designated location as instructed',handed_to_authorized_person:'Handed back to authorized person',not_verified:'Handback not verified'}},
 {id:'returnEntry',label:'Entry / exit',options:{secured_as_instructed:'Secured as instructed',not_applicable:'Not applicable to this visit',not_verified:'Not verified'}},
 {id:'returnEquipment',label:'Service equipment',options:{returned_as_instructed:'Returned as instructed',not_applicable:'Not applicable to this visit',not_verified:'Not verified'}},
] as const;
type Data=Record<string,unknown>;export type ReturnObservations=Record<typeof fields[number]['id'],string>;
export function validReturnObservations(value:unknown):value is ReturnObservations{if(!value||typeof value!=='object'||Object.keys(value).length!==3)return false;const choices=value as ReturnObservations;return fields.every(f=>typeof choices[f.id]==='string'&&Object.hasOwn(f.options,choices[f.id]));}
export function readReturnObservations(form:FormData):ReturnObservations|null{if(!form.has('includeReturnChecklist'))return null;const values={returnPet:String(form.get('returnPet')??''),returnEntry:String(form.get('returnEntry')??''),returnEquipment:String(form.get('returnEquipment')??'')};return validReturnObservations(values)?values:null;}
export const supportsPetReturn=(service:unknown)=>service==='walking'||service==='in_home';
const verifiedReturn=(data:Data)=>supportsPetReturn(data.serviceType)&&typeof data.returnRecordedAt==='string'&&Number.isFinite(Date.parse(data.returnRecordedAt))&&typeof data.returnRecordedBy==='string'&&data.returnRecordedBy===data.actualCompletionWorkerId&&fields.every(f=>Object.hasOwn(f.options,String(data[f.id])));
export function petReturnConcern(data:Data){return verifiedReturn(data)&&fields.some(f=>data[f.id]==='not_verified');}
export function petReturnSubmission(form:FormData):IndustryData{
 if(!form.has('includeReturnChecklist'))return {};
 return {returnPet:String(form.get('returnPet')??''),returnEntry:String(form.get('returnEntry')??''),returnEquipment:String(form.get('returnEquipment')??''),returnFollowup:String(form.get('returnFollowup')??'')};
}
export function PetVisitReturnChecklist({inputStyle,recovered}:{inputStyle:CSSProperties;recovered?:ReturnObservations}){
 const [enabled,setEnabled]=useState(Boolean(recovered)),[choices,setChoices]=useState<ReturnObservations>(recovered??{returnPet:'',returnEntry:'',returnEquipment:''});
 const concern=Object.values(choices).includes('not_verified');
 return <fieldset style={{display:'grid',gap:8,minWidth:0}}><legend>Service handback and departure</legend>
  <label><input type="checkbox" name="includeReturnChecklist" checked={enabled} onChange={e=>{setEnabled(e.target.checked);if(!e.target.checked)setChoices({returnPet:'',returnEntry:'',returnEquipment:''});}}/> Record my actual handback and departure observations</label>
  {enabled&&<><p style={{color:semantic.textMuted}}>Review the visit's existing instructions. Confirm only what you actually observed. This is private staff evidence, not an owner signature or a safety certification.</p>
   {fields.map(f=><label key={f.id} style={{display:'grid',gap:4}}>{f.label}<select required name={f.id} value={choices[f.id]} style={inputStyle} onChange={e=>setChoices(old=>({...old,[f.id]:e.target.value}))}><option value="" disabled>Choose actual observation</option>{Object.entries(f.options).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>)}
   {concern?<><label style={{display:'grid',gap:4}}>Private operational follow-up required<textarea required name="returnFollowup" maxLength={300} style={inputStyle} placeholder="What remains unverified and needs staff attention? Do not enter keys, codes or contact details."/></label>{recovered&&<p>Recovered choices do not include notes. Enter the current follow-up again before completing.</p>}<p role="status">An unverified departure item will remain visible in the service workday. Existing safety and management procedures remain separate; recording this is not emergency help.</p></>:<input type="hidden" name="returnFollowup" value=""/>}
  </>}
 </fieldset>;
}
export function PetRecordedReturn({data}:{data:Data}){
 if(!verifiedReturn(data)||typeof data.returnRecordedAt!=='string')return null;
 return <section aria-label="Private recorded service handback" style={{...cardStyle,padding:12,display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'}}><strong>Recorded handback &amp; departure</strong>
 {fields.map(f=><span key={f.id}>{f.label}: {Object.entries(f.options).find(([value])=>value===data[f.id])?.[1]}</span>)}
 {petReturnConcern(data)&&<><strong>Recorded operational follow-up (not a resolved outcome)</strong><p>{String(data.returnFollowup??'')}</p></>}
 <small>Recorded by the assigned worker at {new Date(data.returnRecordedAt).toLocaleString()} · staff only</small></section>;
}
