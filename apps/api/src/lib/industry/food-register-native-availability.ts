import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {readCurrentRegisterStopInTransaction} from './food-pickup-menu.js';
import {NativePosCapError,readNativePosCapSnapshot} from './food-native-pos-cap.js';
import {readPickupWindowAvailability} from './food-pickup-allocation.js';

// Read-only exact current stop admission facts, available to the assigned cashier.
// Totals are snapshots and cannot reserve a unit or admit an order.
export async function readRegisterNativeAvailability(s:{tenant:string;actor:string;station:string}){
 return db.transaction(async tx=>{
  const stop=await readCurrentRegisterStopInTransaction(tx,s);
  const asOf=(await tx.execute<{at:Date|string}>(sql`SELECT statement_timestamp() AS at`)).rows[0]?.at;
  if(!asOf)throw new NativePosCapError('REGISTER_NATIVE_CAP_SCOPE');
  const snapshotAt=new Date(asOf).toISOString();
  if(!stop)return {stationId:s.station,stop:null,snapshotAt,caps:null,windows:null};
  const windows=await readPickupWindowAvailability(tx,{...s,stop:stop.stopId,manager:false});
  if(windows&&(windows.menuId!==stop.menuId||windows.planRevision!==stop.planRevision))throw new NativePosCapError('REGISTER_NATIVE_CAP_SCOPE');
  const caps=await readNativePosCapSnapshot(tx,s,stop);
  return {stationId:s.station,stop,snapshotAt,caps,windows:windows?.windows??null};
 },{isolationLevel:'repeatable read'});
}
