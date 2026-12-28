'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import PosHeaderMapping,{type MappedPosShape} from './PosHeaderMapping';
import PosSaleBatch,{type ReopenedMappedPos} from './PosSaleBatch';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
export default function PosMappedBatchDesk({source,ops,canEdit}:{source:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [mapped,setMapped]=useState<ReopenedMappedPos|null>(null),[error,setError]=useState(''),[saleLocked,setSaleLocked]=useState(false),[refundLocked,setRefundLocked]=useState(false),[completedSales,setCompletedSales]=useState<number[]>([]),[completedRefunds,setCompletedRefunds]=useState<number[]>([]);
 const locked=saleLocked||refundLocked,dirty=completedSales.length>0||completedRefunds.length>0;
 function reopen(bytes:Uint8Array,proof:MappedPosShape){
  if(locked||getActiveTenantId()!==source.tenantId)return;
  if(proof.sourceSha256!==source.data.sourceSha256||proof.mappingSha256!==source.data.mappingSha256||proof.normalizedRowsSha256!==source.data.normalizedRowsSha256||proof.profile!==source.data.sourceProfile||proof.rowHashes.length!==source.data.totalRows){setMapped(null);setError('The original source file or mapping does not match the saved commitments. Reopen the same original export and exact original column choices.');return;}
  setError('');setCompletedSales([]);setCompletedRefunds([]);setMapped({bytes,proof});
 }
 return <section style={panel} aria-label="Reopen exact mapped POS source"><h3>Match original mapped register rows to existing native records</h3><p>Reopen the original vendor item export. Recreate its exact original column mapping. File, mapping and ordered normalized row fingerprints must all agree before existing native matches can be selected. The original file and column contents remain on this device.</p>
 {!mapped?<PosHeaderMapping disabled={!canEdit||!!ops.working||!ops.consignmentPosReconciliation} initialProfile={source.data.sourceProfile==='item_lines'?'item_lines':'item_detail'} onReset={()=>{setMapped(null);setError('');}} onPreview={reopen}/>:<>
 <p role="status">Exact original source, mapping and ordered row fingerprints verified.</p><button type="button" disabled={locked} style={buttonStyles.secondary} onClick={()=>{setMapped(null);setError('');if(dirty)ops.reload();}}>Clear verified mapping and reopen original file</button>
 {dirty&&<><p>Confirmed links are saved. Finish either batch using this same verified file, then refresh the saved evidence.</p><button type="button" disabled={locked} style={buttonStyles.secondary} onClick={()=>ops.reload()}>Refresh saved POS evidence</button></>}
 <PosSaleBatch source={source} ops={ops} canEdit={canEdit&&!refundLocked} mappedInput={mapped} onLock={setSaleLocked} completedRows={completedSales} onConfirmed={rows=>setCompletedSales(old=>[...old,...rows])}/>
 <PosSaleBatch source={source} ops={ops} canEdit={canEdit&&!saleLocked} mappedInput={mapped} onLock={setRefundLocked} completedRows={completedRefunds} onConfirmed={rows=>setCompletedRefunds(old=>[...old,...rows])} refund/>
 </>}{error&&<p role="alert">{error}</p>}</section>;
}
