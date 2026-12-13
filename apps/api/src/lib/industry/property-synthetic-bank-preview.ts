import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
export type SyntheticBankRow={ordinal:number;occurredOn:string;direction:'debit'|'credit';cents:number;duplicate:boolean};
export function parseSyntheticBankCsv(csv:string){
 if(csv.length>12000||/[^\x09\x0a\x0d\x20-\x7e]/.test(csv))return null;
 const lines=csv.replaceAll('\r\n','\n').trimEnd().split('\n');
 if(lines.some(line=>line.includes('\r'))||lines.shift()!=='SYNTHETIC-FIXTURE-V1'||lines.shift()!=='occurred_on,debit_cents,credit_cents'||
    lines.length<1||lines.length>100)return null;
 const rows:SyntheticBankRow[]=[];
 const keys=new Map<string,number>();
 for(const [index,line] of lines.entries()){
  const cells=line.split(',');
  if(cells.length!==3)return null;
  const [date,debit,credit]=cells.map(cell=>cell.trim());
  if(!/^20\d\d-\d{2}-\d{2}$/.test(date))return null;
  const check=new Date(date+'T00:00:00Z');
  if(!Number.isFinite(check.valueOf())||check.toISOString().slice(0,10)!==date)return null;
  // Missing, both populated, and zero are intentionally distinct from a debit/credit.
  if((debit==='')===(credit===''))return null;
  const value=debit||credit;
  if(!/^[1-9]\d{0,8}$/.test(value))return null;
  const direction=debit!==''?'debit':'credit';
  const key=[date,direction,value].join('|');
  keys.set(key,(keys.get(key)??0)+1);
  rows.push({ordinal:index+1,occurredOn:date,direction,cents:Number(value),duplicate:false});
 }
 for(const row of rows)row.duplicate=(keys.get([row.occurredOn,row.direction,row.cents].join('|'))??0)>1;
 const fingerprint=createHash('sha256').update(JSON.stringify(['hoa-synthetic-csv-preview-v1',rows.map(r=>[r.ordinal,r.occurredOn,r.direction,r.cents])])).digest('hex');
 return {fingerprint,rows};
}

type Preview={id:string;fingerprint:string;normalized_rows:SyntheticBankRow[];created_by:string;created_at:Date};
const fields='id,fingerprint,normalized_rows,created_by,created_at';
const view=(row:Preview)=>({id:row.id,fingerprint:row.fingerprint,rows:row.normalized_rows,createdAt:row.created_at,syntheticPreviewOnly:true as const});
export async function applyPropertySyntheticBankPreviewSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_synthetic_bank_previews(
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id uuid NOT NULL,fingerprint text NOT NULL CHECK(fingerprint~'^[a-f0-9]{64}$'),
  normalized_rows jsonb NOT NULL CHECK(CASE WHEN jsonb_typeof(normalized_rows)='array'
    THEN jsonb_array_length(normalized_rows) BETWEEN 1 AND 100 ELSE false END),
  created_by varchar(36) NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,id),
  CONSTRAINT hoa_synthetic_bank_preview_fingerprint_once UNIQUE(tenant_id,fingerprint)
 )`);
}
export async function verifyPropertySyntheticBankPreviewSchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_synthetic_bank_previews') AND convalidated AND conname IN
 ('hoa_synthetic_bank_previews_pkey','hoa_synthetic_bank_preview_fingerprint_once','hoa_synthetic_bank_previews_tenant_id_fkey',
 'hoa_synthetic_bank_previews_fingerprint_check','hoa_synthetic_bank_previews_normalized_rows_check')`);
 if(r.rows[0]?.total!==5)throw new Error('Synthetic HOA bank preview schema unavailable');
}
export function propertySyntheticBankPreviewService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(auth.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }

 async function prior(db:Query,tenant:string,id:string){
  return (await db.query<Preview>(`SELECT ${fields} FROM hoa_synthetic_bank_previews WHERE tenant_id=$1 AND id=$2`,[tenant,id])).rows[0];
 }
 function retry(existing:Preview,actor:PropertyActor,fingerprint:string){
  if(existing.created_by!==actor.userId||existing.fingerprint!==fingerprint)throw conflict();
  return {created:false,preview:view(existing)};
 }
 return {
  read(actor:PropertyActor,id:string){
   return managed(actor,async db=>{
    const result=await prior(db,actor.tenantId,id);
    if(!result||result.created_by!==actor.userId)throw missing();
    return view(result);
   });
  },
  create(actor:PropertyActor,id:string,csv:string){
   return managed(actor,async db=>{
    const normalized=parseSyntheticBankCsv(csv);
    if(!normalized)return null;
    const original=await prior(db,actor.tenantId,id);
    if(original)return retry(original,actor,normalized.fingerprint);
    const written=(await db.query<Preview>(`INSERT INTO hoa_synthetic_bank_previews
      (tenant_id,id,fingerprint,normalized_rows,created_by) VALUES($1,$2,$3,$4::jsonb,$5)
      ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [actor.tenantId,id,normalized.fingerprint,JSON.stringify(normalized.rows),actor.userId])).rows[0];
    if(written)return {created:true,preview:view(written)};
    const raced=await prior(db,actor.tenantId,id);
    if(!raced)throw conflict();
    return retry(raced,actor,normalized.fingerprint);
   });
  },
 };
}
