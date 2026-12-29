'use client';
import {useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {useIndustryRecords,IndustryRecord,IndustryData} from './useIndustryRecords';
import PropertyAssetIntake from './PropertyAssetIntake';
import PropertyAssetMultiLocationIntake from './PropertyAssetMultiLocationIntake';
import PropertyAssetMultiLocationInspection from './PropertyAssetMultiLocationInspection';
import PropertyMaintenanceIntakeBatch from './PropertyMaintenanceIntakeBatch';
import PropertyAssetInspection from './PropertyAssetInspection';
import PropertyAssetReplacement from './PropertyAssetReplacement';
import PropertyAssetRelocation from './PropertyAssetRelocation';
import PropertyAssetAcceptedObservation from './PropertyAssetAcceptedObservation';
import PropertyAssetConditionFollowup from './PropertyAssetConditionFollowup';
import {confirmsNewMaintenanceOrder} from './property-maintenance-exact';

type Ops=ReturnType<typeof useIndustryRecords>;
const card:CSSProperties={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0};
const field:CSSProperties={display:'grid',gap:4,minWidth:0};
const wrap:CSSProperties={overflowWrap:'anywhere',minWidth:0};
const categories={plumbing:'Plumbing',electrical:'Electrical',exterior:'Exterior',grounds:'Grounds',common_area:'Common area',other:'Other'} as const;
const conditions={good:'Good',attention:'Needs attention',out_of_service:'Out of service',unknown:'Unknown'} as const;
const value=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const optional=(form:FormData,key:string)=>value(form,key)||null;
const sameData=(a:IndustryData,b:IndustryData)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>a[key]===b[key]);
function exactAsset(before:IndustryRecord,current:IndustryRecord|undefined,tenantId:string){
  return !!current&&current.kind==='property_asset'&&before.kind===current.kind&&current.tenantId===tenantId&&
    before.tenantId===tenantId&&current.id===before.id&&current.version===before.version&&current.title===before.title&&
    current.status===before.status&&sameData(current.data,before.data);
}
function confirmsAssetUpdate(before:IndustryRecord,status:string,data:IndustryData,saved:IndustryRecord){
  return saved.kind==='property_asset'&&saved.tenantId===before.tenantId&&saved.id===before.id&&saved.title===before.title&&
    saved.status===status&&saved.version===before.version+1&&sameData({...before.data,...data},saved.data);
}
export default function PropertyAssetRegister({tenantId,ops,canEdit,onOpenOrder}:{
  tenantId:string;ops:Ops;canEdit:boolean;onOpenOrder:(id:string)=>void;
}){
  const [selected,setSelected]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const assets=ops.records.filter(row=>row.kind==='property_asset');
  const units=ops.records.filter(row=>row.kind==='unit'&&row.tenantId===tenantId&&row.status==='active');
  const work=ops.records.filter(row=>row.kind==='maintenance');
  const asset=assets.find(row=>row.id===selected);
  const location=(id:unknown)=>{const unit=units.find(row=>row.id===id);return unit?`${unit.data.propertyName} / ${unit.data.unitCode}`:'Location unavailable';};
  const allowed=canEdit&&ops.canManage&&getActiveTenantId()===tenantId;
  async function attempt(event:FormEvent<HTMLFormElement>,action:(form:FormData)=>Promise<void>,reset=false){
    event.preventDefault();if(!allowed)return;
    const element=event.currentTarget;setError('');setNotice('');
    try{await action(new FormData(element));if(reset)element.reset();}
    catch(cause){setError(cause instanceof Error?cause.message:'Refresh the register before trying again.');}
  }
  async function register(form:FormData){
    const unitId=value(form,'unitId'),title=value(form,'title');
    if(!units.some(unit=>unit.id===unitId)||form.get('source')!=='on')throw new Error('Verify the existing property location before registering an asset.');
    const data:IndustryData={unitId,assetTag:value(form,'assetTag').toUpperCase(),locationKind:value(form,'locationKind'),
      locationDetail:value(form,'locationDetail'),category:value(form,'category'),manufacturer:optional(form,'manufacturer'),
      model:optional(form,'model'),serialNumber:optional(form,'serialNumber'),installedOn:optional(form,'installedOn'),
      condition:value(form,'condition'),conditionNote:optional(form,'conditionNote'),retiredReason:null,sourceConfirmed:true};
    const known=assets.map(row=>row.id);
    const saved=await ops.create({kind:'property_asset',status:'active',title,data},row=>
      row.kind==='property_asset'&&row.tenantId===tenantId&&row.status==='active'&&row.version===1&&
      !known.includes(row.id)&&row.title===title&&sameData(data,row.data));
    setSelected(saved.id);setNotice('Asset registered with its verified location.');
  }
  function current(before:IndustryRecord){
    const row=ops.records.find(item=>item.id===before.id);
    if(!allowed||!exactAsset(before,row,tenantId)||row?.status!=='active'||!units.some(unit=>unit.id===row.data.unitId))
      throw new Error('Reload the exact active asset and its property location.');
    return row;
  }
  async function condition(form:FormData,before:IndustryRecord){
    const row=current(before),data:IndustryData={condition:value(form,'condition'),conditionNote:optional(form,'conditionNote')};
    await ops.update(row,{data},saved=>confirmsAssetUpdate(row,'active',data,saved));
    setNotice('Asset condition recorded.');
  }
  async function correctIdentification(form:FormData,before:IndustryRecord){
    const row=current(before);
    if(form.get('sameAsset')!=='on'||openLinked.length)throw new Error('Confirm the same physical asset and resolve open linked work.');
    const data:IndustryData={manufacturer:optional(form,'manufacturer'),model:optional(form,'model'),
      serialNumber:optional(form,'serialNumber'),installedOn:optional(form,'installedOn')};
    if(Object.keys(data).every(key=>data[key]===row.data[key]))throw new Error('Enter an actual verified transcription correction.');
    const input={data,propertyAssetCorrectionReason:value(form,'reason')};
    await ops.update(row,input,saved=>confirmsAssetUpdate(row,'active',data,saved));
    setNotice('Same asset identification corrected; prior details retained privately.');
  }
  async function retire(form:FormData,before:IndustryRecord){
    const row=current(before);
    if(form.get('confirm')!=='on')throw new Error('Confirm the retirement and verify no outstanding work.');
    const data:IndustryData={retiredReason:value(form,'reason')};
    await ops.update(row,{status:'retired',data},saved=>confirmsAssetUpdate(row,'retired',data,saved));
    setNotice('Asset retired; original details and accepted work remain available.');
  }
  async function order(form:FormData,before:IndustryRecord){
    const row=current(before),title=value(form,'title');
    if(form.get('confirm')!=='on')throw new Error('Review the asset and confirm this actual maintenance need.');
    const data:IndustryData={unitId:row.data.unitId,assetId:row.id,assetVersion:row.version,assetReviewConfirmed:true,
      category:row.data.category,priority:value(form,'priority'),description:value(form,'description'),
      dueDate:value(form,'dueDate'),assignee:null,scheduledDate:null,resolution:null,reviewNote:null};
    const saved=await ops.create({kind:'maintenance',status:'reported',title,data},
      record=>confirmsNewMaintenanceOrder(tenantId,title,data,work.map(item=>item.id),record));
    setNotice('Asset-linked maintenance order recorded.');
    onOpenOrder(saved.id);
  }
  const linked=asset?work.filter(row=>row.data.assetId===asset.id):[];
  const openLinked=linked.filter(row=>row.status!=='accepted');
  return <section aria-label="Asset and common-area register" style={card}>
    <h2 style={{margin:0}}>Asset and common-area register</h2>
    <p>Track physical equipment against existing unit or shared-area codes. Classify the asset from association records, not ownership or residency. An asset is not a unit, access grant, dispatch or charge.</p>
    {error&&<p role="alert" style={wrap}>{error}</p>}{notice&&<p role="status">{notice}</p>}
    <PropertyAssetIntake tenantId={tenantId} units={units} assets={assets} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>
    <PropertyMaintenanceIntakeBatch tenantId={tenantId} units={units} assets={assets} disabled={!allowed||ops.working||ops.refreshRequired} onChanged={ops.reload}/>
    <PropertyAssetMultiLocationIntake tenantId={tenantId} units={units} assets={assets} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>
    <PropertyAssetMultiLocationInspection tenantId={tenantId} units={units} assets={assets} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>
    <PropertyAssetInspection tenantId={tenantId} units={units} assets={assets} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>
    <div style={{display:'grid',gap:space.md,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,19rem),1fr))'}}>
      <section aria-label="Registered assets" style={card}>
        <h3 style={{margin:0}}>Registered assets</h3>
        {!assets.length&&<p>No assets registered yet.</p>}
        {assets.map(row=><article key={row.id} style={card}>
          <strong style={wrap}>{row.title} · {String(row.data.assetTag)}</strong>
          <span style={wrap}>{location(row.data.unitId)} · {row.data.locationKind==='common_area'?'Common area':'Unit'} · {row.status==='retired'?'Retired':conditions[String(row.data.condition) as keyof typeof conditions]}</span>
          <span>{work.filter(item=>item.data.assetId===row.id&&item.status!=='accepted').length} open linked work orders</span>
          <button type="button" aria-pressed={selected===row.id} style={buttonStyles.secondary} onClick={()=>{setSelected(row.id);setError('');setNotice('');}}>Open asset<span className="sr-only">: {row.title}</span></button>
        </article>)}
      </section>
      <form aria-label="Register an asset" style={card} onSubmit={e=>void attempt(e,register,true)}>
        <h3 style={{margin:0}}>Register an asset</h3>
        <label style={field}>Asset name<input name="title" required maxLength={160} disabled={!allowed}/></label>
        <label style={field}>Unique asset tag<input name="assetTag" required minLength={2} maxLength={64} disabled={!allowed}/></label>
        <label style={field}>Existing unit or shared-area code<select name="unitId" defaultValue="" required disabled={!allowed} style={{maxWidth:'100%'}}>
          <option value="" disabled>Select existing location</option>{units.map(unit=><option key={unit.id} value={unit.id}>{location(unit.id)}</option>)}
        </select></label>
        <label style={field}>Asset location type<select name="locationKind" required disabled={!allowed}><option value="unit">Unit</option><option value="common_area">Common area</option></select></label>
        <label style={field}>Physical location detail<input name="locationDetail" required maxLength={160} placeholder="Mechanical room, stairwell, pump enclosure…" disabled={!allowed}/></label>
        <label style={field}>Asset category<select name="category" required disabled={!allowed}>{Object.entries(categories).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
        <label style={field}>Manufacturer<input name="manufacturer" maxLength={100} disabled={!allowed}/></label>
        <label style={field}>Model<input name="model" maxLength={100} disabled={!allowed}/></label>
        <label style={field}>Serial number<input name="serialNumber" maxLength={120} disabled={!allowed}/></label>
        <label style={field}>Installed date<input type="date" name="installedOn" disabled={!allowed}/></label>
        <label style={field}>Observed condition<select name="condition" defaultValue="unknown" disabled={!allowed}>{Object.entries(conditions).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <label style={field}>Condition note<textarea name="conditionNote" maxLength={1000} rows={3} disabled={!allowed}/></label>
        <label><input name="source" type="checkbox" required disabled={!allowed}/> I verified that the existing location code and selected unit/common-area classification match the actual asset location.</label>
        <button type="submit" style={buttonStyles.primary} disabled={!allowed||!units.length}>Save asset</button>
      </form>
    </div>
    <PropertyAssetReplacement tenantId={tenantId} asset={asset} unit={units.find(row=>row.id===asset?.data.unitId)} openWork={openLinked.length>0} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload} onOpen={setSelected}/>
    {asset&&<PropertyAssetRelocation key={asset.id} tenantId={tenantId} asset={asset} units={units} openWork={openLinked.length>0} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>}
    {asset&&<PropertyAssetAcceptedObservation key={asset.id} tenantId={tenantId} asset={asset} unit={units.find(row=>row.id===asset.data.unitId)} work={linked} allowed={allowed&&!ops.working&&!ops.refreshRequired} onChanged={ops.reload}/>}
    {asset&&<section aria-label="Registered asset details" key={asset.id+':'+asset.version} style={card}>
      <h3 style={wrap}>{asset.title} · {String(asset.data.assetTag)}</h3>
      <div style={wrap}>{location(asset.data.unitId)} · {String(asset.data.locationDetail)}</div>
      <div style={wrap}>Manufacturer: {String(asset.data.manufacturer??'Not recorded')} · Model: {String(asset.data.model??'Not recorded')} · Serial: {String(asset.data.serialNumber??'Not recorded')}</div>
      <div>Installed: {String(asset.data.installedOn??'Not recorded')} · Version {asset.version}</div>
      <div style={wrap}>Condition: {conditions[String(asset.data.condition) as keyof typeof conditions]} · {String(asset.data.conditionNote??'No observation')}</div>
      {asset.status==='retired'&&<p style={wrap}>Retired: {String(asset.data.retiredReason)}</p>}
      {asset.status==='active'&&<div style={card}>
        <form aria-label="Record asset condition" style={card} onSubmit={e=>void attempt(e,form=>condition(form,asset))}>
          <h4 style={{margin:0}}>Update actual condition</h4>
          <label style={field}>Current condition<select name="condition" defaultValue={String(asset.data.condition)} disabled={!allowed}>{Object.entries(conditions).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          <label style={field}>Current observation<textarea name="conditionNote" rows={3} maxLength={1000} defaultValue={String(asset.data.conditionNote??'')} disabled={!allowed}/></label>
          <button style={buttonStyles.secondary} disabled={!allowed}>Save observed condition</button>
        </form>
        {units.find(u=>u.id===asset.data.unitId)&&<PropertyAssetConditionFollowup key={asset.id+':'+asset.version} tenantId={tenantId} asset={asset} unit={units.find(u=>u.id===asset.data.unitId)!} disabled={!allowed||ops.working||ops.refreshRequired} onChanged={ops.reload}/>}
        <form aria-label="Create asset work order" style={card} onSubmit={e=>void attempt(e,form=>order(form,asset))}>
          <h4 style={{margin:0}}>Create linked maintenance work</h4>
          <label style={field}>Asset work title<input name="title" required maxLength={160} defaultValue={('Maintain '+asset.title).slice(0,160)} disabled={!allowed}/></label>
          <label style={field}>Actual issue or work required<textarea name="description" rows={3} required maxLength={2000} disabled={!allowed}/></label>
          <label style={field}>Priority<select name="priority" defaultValue="standard" disabled={!allowed}><option value="standard">Standard</option><option value="planned">Planned</option><option value="urgent">Urgent</option></select></label>
          <label style={field}>Work due date<input type="date" name="dueDate" required disabled={!allowed}/></label>
          <p>Creates an unassigned native work order pinned to asset version {asset.version} and its current unit or shared-area code. It does not schedule, dispatch or complete anything.</p>
          <label><input type="checkbox" name="confirm" required disabled={!allowed}/> I reviewed this asset and actual work need.</label>
          <button style={buttonStyles.primary} disabled={!allowed}>Record linked work order</button>
        </form>
        <form aria-label="Correct asset identification" style={card} onSubmit={e=>void attempt(e,form=>correctIdentification(form,asset))}>
          <h4 style={{margin:0}}>Correct identification details</h4>
          <p>Use only for verified transcription corrections on the same physical asset. Do not use for replacement, relocation or changes to its current condition.</p>
          {!!openLinked.length&&<p>Resolve linked open work before correcting identification details.</p>}
          <fieldset style={field} disabled={!allowed||ops.working||ops.refreshRequired||!!openLinked.length}>
            <label style={field}>Verified manufacturer<input name="manufacturer" maxLength={100} defaultValue={String(asset.data.manufacturer??'')}/></label>
            <label style={field}>Verified model<input name="model" maxLength={100} defaultValue={String(asset.data.model??'')}/></label>
            <label style={field}>Verified serial number<input name="serialNumber" maxLength={120} defaultValue={String(asset.data.serialNumber??'')}/></label>
            <label style={field}>Verified installed date<input type="date" name="installedOn" defaultValue={String(asset.data.installedOn??'')}/></label>
            <label style={field}>Correction reason<textarea name="reason" minLength={8} maxLength={500} required rows={2}/></label>
            <label><input name="sameAsset" type="checkbox" required/> I verified this is the same physical asset and these are corrected recorded facts.</label>
            <button type="submit" style={buttonStyles.secondary}>Save verified identification correction</button>
          </fieldset>
        </form>
        <form aria-label="Retire an asset" style={card} onSubmit={e=>void attempt(e,form=>retire(form,asset))}>
          <h4 style={{margin:0}}>Retire an asset</h4>
          {openLinked.length>0&&<p>Accept all {openLinked.length} linked open work orders before retiring.</p>}
          <label style={field}>Retirement reason<textarea name="reason" minLength={8} maxLength={500} required rows={2} disabled={!allowed||!!openLinked.length}/></label>
          <label><input type="checkbox" name="confirm" required disabled={!allowed||!!openLinked.length}/> Confirm retirement, preserving this asset and linked history.</label>
          <button style={buttonStyles.secondary} disabled={!allowed||!!openLinked.length}>Retire asset</button>
        </form>
      </div>}
      <section aria-label="Asset linked work history" style={card}>
        <h4 style={{margin:0}}>Linked maintenance history</h4>
        {!linked.length&&<p>No linked work recorded.</p>}
        {linked.map(row=><article key={row.id} style={card}><strong style={wrap}>{row.title}</strong><span>{row.status} · Recorded work location {location(row.data.unitId)} · Due {String(row.data.dueDate)} · Original asset version {String(row.data.assetVersion)}</span>
          <button type="button" style={buttonStyles.secondary} onClick={()=>onOpenOrder(row.id)}>Open linked work<span className="sr-only">: {row.title}</span></button></article>)}
      </section>
    </section>}
  </section>;
}
