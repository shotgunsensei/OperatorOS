import {createHash} from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { CallCommandPhase35Error } from './callcommand-phase35.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Serialize retirement/assignment against the existing managed-number purchase and recovery lock. */
export async function withCallCommandRoutingLock<T>(tenant: string, operation: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    const result = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${'callcommand-number-purchase:'+tenant},0)) AS acquired`);
    if (result.rows[0]?.acquired !== true) throw new CallCommandPhase35Error('Another phone number or routing change is in progress. Refresh and try again.', 'CALLCOMMAND_ROUTING_BUSY', 409);
    return operation(tx);
  });
}

type RouteKind='profile'|'flow';
const tableFor=(kind:RouteKind)=>sql.identifier(kind==='profile'?'callcommand_profiles':'callcommand_flows');
const blockers:Record<string,string>={CALLCOMMAND_ROUTE_ASSIGNED:'This configuration is still assigned to a saved number. Assign a replacement on that phone line first.',
 CALLCOMMAND_ROUTE_PENDING_SETUP:'This configuration belongs to an unfinished number setup. Complete or resolve that setup first.',
 CALLCOMMAND_ROUTE_OPEN_CALL:'This configuration is still used by an open call. Wait until the carrier outcome has been reconciled.'};
async function routeReviews(tx:Tx,tenant:string,kind:RouteKind,selectedId?:string){
 const table=tableFor(kind),column=sql.identifier(kind==='profile'?'profile_id':'active_flow_id'),source=sql.identifier(kind==='profile'?'profile_id':'flow_id'),requested=sql.identifier(kind==='profile'?'requested_profile_id':'requested_flow_id');
 const scanLimit=150;
 const found=await tx.execute(sql`SELECT r.id,r.name,r.status,r.version,r.updated_at,${kind==='profile'?sql`r.is_default AS fallback_default`:sql`r.active_version`},
     EXISTS(SELECT 1 FROM callcommand_channels ch WHERE ch.tenant_id=${tenant} AND ch.${column}=r.id AND ch.deleted_at IS NULL AND ch.status<>'archived' AND ch.lifecycle_state<>'RELEASED') AS bound,
     (EXISTS(SELECT 1 FROM callcommand_setup_orders setup WHERE setup.tenant_id=${tenant} AND setup.${source}=r.id AND setup.status NOT IN ('ready','canceled')) OR
      EXISTS(SELECT 1 FROM callcommand_number_orders orders WHERE orders.tenant_id=${tenant} AND orders.${requested}=r.id AND orders.operation_type='provision' AND orders.provisioning_state NOT IN ('ACTIVE','RELEASED'))) AS pending,
     EXISTS(SELECT 1 FROM callcommand_calls c WHERE c.tenant_id=${tenant} AND c.${source}=r.id AND c.status IN ('queued','ringing','in_progress')) AS ongoing
   FROM ${table} r WHERE r.tenant_id=${tenant} AND r.product_mode='general' AND r.deleted_at IS NULL ${selectedId?sql`AND r.id=${selectedId}`:sql``}
   ORDER BY r.status='archived',r.name,r.id LIMIT ${scanLimit+1}`);
 if(found.rows.length>scanLimit)throw new CallCommandPhase35Error('Too many configurations for one cleanup review. Use the existing individual archive controls.','CALLCOMMAND_ROUTE_CLEANUP_LIMIT',409);
 return found.rows.map(row=>{
   const facts={id:String(row.id),kind,name:String(row.name),status:String(row.status),version:Number(row.version),updatedAt:new Date(String(row.updated_at)).toISOString(),
     activeVersion:kind==='flow'?Number(row.active_version):null,legacyFallbackDefault:kind==='profile'&&row.fallback_default===true};
   const blocker=facts.status==='archived'?null:row.bound===true?'CALLCOMMAND_ROUTE_ASSIGNED':row.pending===true?'CALLCOMMAND_ROUTE_PENDING_SETUP':row.ongoing===true?'CALLCOMMAND_ROUTE_OPEN_CALL':null;
   return {...facts,available:facts.status!=='archived'&&!blocker,blocker,digest:createHash('sha256').update(JSON.stringify([tenant,facts])).digest('hex')};
 });
}
async function archiveOne(tx:Tx,tenant:string,kind:RouteKind,id:string,expectedDigest?:string){
    // Lock the native parent before reading references in a separate statement,
    // so an in-flight referenced call insert is observed after its commit.
    await tx.execute(sql`SELECT id FROM ${tableFor(kind)} WHERE tenant_id=${tenant} AND id=${id} AND product_mode='general' AND deleted_at IS NULL FOR UPDATE`);
    const [current]=await routeReviews(tx,tenant,kind,id);
    if(!current)throw new CallCommandPhase35Error('This general-purpose configuration was not found.','CALLCOMMAND_ROUTE_NOT_FOUND',404);
    if(expectedDigest!==undefined&&(current.digest!==expectedDigest||current.status==='archived'))throw new CallCommandPhase35Error('A reviewed configuration changed. Reload before archiving.','CALLCOMMAND_ROUTE_VERSION_CONFLICT',409);
    if(current.status==='archived')return;
    if(!current.available)throw new CallCommandPhase35Error(blockers[current.blocker??'']??'This configuration is not available to archive.',current.blocker??'CALLCOMMAND_ROUTE_VERSION_CONFLICT',409);
    if (kind==='profile') await tx.execute(sql`UPDATE callcommand_profiles SET status='archived',is_default=FALSE,version=version+1,updated_at=NOW() WHERE tenant_id=${tenant} AND id=${id}`);
    else await tx.execute(sql`UPDATE callcommand_flows SET status='archived',updated_at=NOW() WHERE tenant_id=${tenant} AND id=${id}`);
}
/** Existing single archive retains identical native guards, records and history. */
export async function archiveGeneralCallCommandRoute(tenant:string,kind:RouteKind,id:string):Promise<void>{
    await withCallCommandRoutingLock(tenant,tx=>archiveOne(tx,tenant,kind,id));
}
export async function reviewGeneralCallCommandCleanup(tenant:string){
    return withCallCommandRoutingLock(tenant,async tx=>{
      return [...await routeReviews(tx,tenant,'profile'),...await routeReviews(tx,tenant,'flow')];
    });
}
/** A reviewed group archives atomically or none does; never removes native rows. */
export async function archiveGeneralCallCommandCleanup(tenant:string,selection:{id:string;kind:RouteKind;digest:string}[]){
    return withCallCommandRoutingLock(tenant,async tx=>{
      for(const selected of selection)await archiveOne(tx,tenant,selected.kind,selected.id,selected.digest);
      return selection.map(({id,kind})=>({id,kind,archived:true as const}));
    });
}
