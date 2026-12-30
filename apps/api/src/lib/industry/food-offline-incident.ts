import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {disposablePilotDatabase} from './food-register-offline.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenant:string;actor:string;station:string;drawer:string};
const slug='food-truck-ops',kind='private_food_offline_recovery_incident_v1',id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/);
const state=z.enum(['locate-original-device','device-unavailable','awaiting-signed-reconciliation','review-native-result']);
const note=z.string().trim().min(5).max(240).refine(v=>![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127||c==='@'));
export const offlineIncidentInput=z.object({expectedActorId:id,grantId:id,basis:digest,previousId:id.nullable(),state,note,reviewed:z.literal(true)}).strict();
type Input=z.infer<typeof offlineIncidentInput>;
const record=offlineIncidentInput.omit({expectedActorId:true,reviewed:true}).extend({
 stationId:id,drawerId:id,actorId:id,recordedAt:z.string().datetime(),sourceState:z.enum(['pending','native-batch-recorded'])
}).strict();
type Row={id:string;actorId:string;status:string;version:number;data:unknown};
type Saved=z.infer<typeof record>&{id:string};
type Grant={grantId:string;createdAt:string;expiresAt:string;reconciledAt:string|null;sourceState:'pending'|'native-batch-recorded'};
export class OfflineIncidentError extends Error{
 constructor(readonly code:'OFFLINE_INCIDENT_NOT_FOUND'|'OFFLINE_INCIDENT_CHANGED'|'OFFLINE_INCIDENT_CONFLICT'){super(code);}
}
const fail=(code:OfflineIncidentError['code'])=>new OfflineIncidentError(code);
const fields=sql`id,created_by_user_id AS "actorId",status,version,data`;
const privateScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND module_slug=${slug} AND item_type=${kind} AND deleted_at IS NULL`;
const forDrawer=(s:Scope)=>sql`${privateScope(s)} AND data->>'stationId'=${s.station} AND data->>'drawerId'=${s.drawer}`;
const sourceBasis=(g:Grant,previous:Saved|null)=>createHash('sha256').update(JSON.stringify([g,previous?.id??null])).digest('hex');
function saved(row:Row):Saved{
 const p=record.safeParse(row.data);
 if(!p.success||row.actorId!==p.data.actorId||row.status!=='recorded'||row.version!==1||
   (p.data.state==='review-native-result')!==(p.data.sourceState==='native-batch-recorded'))throw fail('OFFLINE_INCIDENT_CHANGED');
 return {id:row.id,...p.data};
}
async function authorize(tx:Tx,s:Scope,write:boolean){
 const expected=disposablePilotDatabase(s.tenant),access=await resolveTenantModuleAccess(s.actor,s.tenant,slug);
 if(!expected||!access.hasAccess||!['manager','user'].includes(access.accessLevel))throw fail('OFFLINE_INCIDENT_NOT_FOUND');
 const d=(await tx.execute<{cashierId:string|null;role:string}>(sql`SELECT d.cashier_id AS "cashierId",m.role
  FROM food_register_drawers d JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
  JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
  WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${s.drawer}
    AND m.role IN ('owner','admin','member') AND current_database()=${expected}
    AND (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet)
  ${write?sql`FOR UPDATE OF d FOR SHARE OF m,u`:sql`FOR SHARE OF d,m,u`}`)).rows[0];
 if(!d?.cashierId||(access.accessLevel!=='manager'&&!['owner','admin'].includes(d.role)))throw fail('OFFLINE_INCIDENT_NOT_FOUND');
 return d;
}
async function source(tx:Tx,s:Scope,cashierId:string):Promise<Grant|null>{
 const rows=(await tx.execute<{grantId:string;createdAt:Date|string;expiresAt:Date|string;reconciledAt:Date|string|null;actorId:string|null;digest:string|null;batchGrant:string|null}>(sql`
  SELECT g.id AS "grantId",g.actor_id AS "actorId",g.created_at AS "createdAt",g.expires_at AS "expiresAt",g.reconciled_at AS "reconciledAt",
   b.digest,b.result->>'grantId' AS "batchGrant"
  FROM food_register_offline_grants g LEFT JOIN food_register_offline_cash_batches b
    ON b.tenant_id=g.tenant_id AND b.drawer_id=g.drawer_id AND b.grant_id=g.id
  WHERE g.tenant_id=${s.tenant} AND g.station_id=${s.station} AND g.drawer_id=${s.drawer} LIMIT 2`)).rows;
 if(!rows.length)return null;
 if(rows.length!==1)throw fail('OFFLINE_INCIDENT_CHANGED');
 const r=rows[0];
 if(r.actorId!==cashierId||(r.reconciledAt===null?(r.digest!==null||r.batchGrant!==null):!r.digest||!digest.safeParse(r.digest).success||r.batchGrant!==r.grantId))
  throw fail('OFFLINE_INCIDENT_CHANGED');
 return {grantId:r.grantId,createdAt:new Date(r.createdAt).toISOString(),expiresAt:new Date(r.expiresAt).toISOString(),
  reconciledAt:r.reconciledAt?new Date(r.reconciledAt).toISOString():null,sourceState:r.reconciledAt?'native-batch-recorded':'pending'};
}
async function history(tx:Tx,s:Scope,g:Grant){
 const rows=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${forDrawer(s)}
  ORDER BY created_at DESC,id DESC LIMIT 101`)).rows.map(saved);
 if(rows.length>100||rows.some(r=>r.grantId!==g.grantId||r.stationId!==s.station||r.drawerId!==s.drawer)||
   rows.some((r,index)=>r.previousId!==(rows[index+1]?.id??null)))throw fail('OFFLINE_INCIDENT_CHANGED');
 return rows;
}
export async function readOfflineIncident(s:Scope){return db.transaction(async tx=>{
 const d=await authorize(tx,s,false),grant=await source(tx,s,d.cashierId!),entries=grant?await history(tx,s,grant):[];
 return {stationId:s.station,drawerId:s.drawer,actorId:s.actor,grant,basis:grant?sourceBasis(grant,entries[0]??null):null,
  canReview:!!grant&&entries.length<100,entries};
},{isolationLevel:'repeatable read'});}
export async function recordOfflineIncident(s:Scope,command:string,input:Input){return db.transaction(async tx=>{
 if(input.expectedActorId!==s.actor)throw fail('OFFLINE_INCIDENT_NOT_FOUND');
 const d=await authorize(tx,s,true),g=await source(tx,s,d.cashierId!);if(!g)throw fail('OFFLINE_INCIDENT_NOT_FOUND');
 const previous=(await tx.execute<Row>(sql`SELECT ${fields} FROM module_workflow_items WHERE ${privateScope(s)} AND id=${command}`)).rows[0];
 if(previous){const r=saved(previous);if(r.actorId!==s.actor||r.stationId!==s.station||r.drawerId!==s.drawer||r.grantId!==input.grantId||
   r.basis!==input.basis||r.previousId!==input.previousId||r.state!==input.state||r.note!==input.note)throw fail('OFFLINE_INCIDENT_CONFLICT');
   return {created:false,value:r};}
 const entries=await history(tx,s,g),last=entries[0]??null;
 if(input.grantId!==g.grantId||input.basis!==sourceBasis(g,last)||input.previousId!==(last?.id??null)||entries.length>=100||
  (input.state==='review-native-result')!==(g.sourceState==='native-batch-recorded'))throw fail('OFFLINE_INCIDENT_CHANGED');
 const data=record.parse({stationId:s.station,drawerId:s.drawer,actorId:s.actor,grantId:g.grantId,basis:input.basis,
  previousId:input.previousId,state:input.state,note:input.note,sourceState:g.sourceState,recordedAt:new Date().toISOString()});
 const row=(await tx.execute<Row>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
  VALUES(${command},${s.tenant},${s.actor},${slug},${kind},'Private offline cash recovery incident','recorded',${JSON.stringify(data)}::jsonb,1)
  ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
 if(!row)throw fail('OFFLINE_INCIDENT_CONFLICT');
 return {created:true,value:saved(row)};
});}
