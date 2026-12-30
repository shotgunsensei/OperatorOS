import {z} from 'zod';
import type {Pool,PoolClient} from 'pg';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyModuleSlug as slug,isPropertyPortalOnly} from './property-case-fence.js';
import {financeChart,financeDigest,financeId,financeSeal,financeFund,applyFinanceEvent} from './property-finance-core.js';
import {propertyFinanceChartDigest} from './property-finance-ledger.js';
type Fund=z.infer<typeof financeFund>;
const bad=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const deny=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const absent=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const chart=financeChart; // exact open command validator, no alternate chart shape
export const financeSetupDraft=z.object({requestId:financeId,reviewerId:financeId,preparerId:financeId,bookkeeperId:financeId,
 chart,confirmed:z.literal(true)}).strict();
type Draft=z.infer<typeof financeSetupDraft>;
type Membership={id:string;membership:string;name:string};
type SetupRow={id:string;author_id:string;reviewer_id:string;preparer_id:string;bookkeeper_id:string;memberships:string[];chart:Draft['chart'];digest:string;status:'draft'|'approved'|'enabled'|'withdrawn';created_at:Date;reviewed_at:Date|null;enabled_at:Date|null};
const fields='id,author_id,reviewer_id,preparer_id,bookkeeper_id,memberships,chart,digest,status,created_at,reviewed_at,enabled_at';
const scopeDigest=(tenant:string,fund:Fund,a:string,b:Draft,memberships:string[])=>financeDigest([tenant,fund,a,b.requestId,b.reviewerId,b.preparerId,b.bookkeeperId,memberships,b.chart]);
const view=(r:SetupRow)=>({id:r.id,authorId:r.author_id,reviewerId:r.reviewer_id,preparerId:r.preparer_id,bookkeeperId:r.bookkeeper_id,chart:r.chart,digest:r.digest,status:r.status,createdAt:r.created_at,reviewedAt:r.reviewed_at,enabledAt:r.enabled_at});
export async function applyPropertyFinanceSetupSchema(db:Pick<PoolClient,'query'>){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_finance_ledger.setup_requests(
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,fund text NOT NULL CHECK(fund IN ('operating','reserve')),id uuid NOT NULL,
 author_id varchar(36) NOT NULL,reviewer_id varchar(36) NOT NULL,preparer_id varchar(36) NOT NULL,bookkeeper_id varchar(36) NOT NULL,
 memberships text[] NOT NULL CHECK(cardinality(memberships)=4),chart jsonb NOT NULL,digest text NOT NULL CHECK(digest~'^[a-f0-9]{64}$'),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','enabled','withdrawn')),
 created_at timestamptz NOT NULL DEFAULT now(),reviewed_at timestamptz,enabled_at timestamptz,
 PRIMARY KEY(tenant_id,fund,id),CHECK(author_id<>reviewer_id AND preparer_id<>bookkeeper_id));
 CREATE TABLE IF NOT EXISTS hoa_finance_ledger.setup_audit(
 tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,fund text NOT NULL,id uuid NOT NULL,
 actor_id varchar(36) NOT NULL,request_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('approve','enable','disable','revoke','withdraw')),
 digest text NOT NULL CHECK(digest~'^[a-f0-9]{64}$'),reason text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,fund,id),FOREIGN KEY(tenant_id,fund,request_id) REFERENCES hoa_finance_ledger.setup_requests(tenant_id,fund,id) ON DELETE RESTRICT);
 CREATE UNIQUE INDEX IF NOT EXISTS hoa_finance_one_pending_setup ON hoa_finance_ledger.setup_requests(tenant_id,fund) WHERE status IN ('draft','approved');
 DROP TRIGGER IF EXISTS finance_setup_audit_guard ON hoa_finance_ledger.setup_audit;
 CREATE TRIGGER finance_setup_audit_guard BEFORE UPDATE OR DELETE ON hoa_finance_ledger.setup_audit FOR EACH ROW EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 DROP TRIGGER IF EXISTS finance_setup_audit_truncate ON hoa_finance_ledger.setup_audit;
 CREATE TRIGGER finance_setup_audit_truncate BEFORE TRUNCATE ON hoa_finance_ledger.setup_audit FOR EACH STATEMENT EXECUTE FUNCTION hoa_finance_ledger.no_mutate();
 REVOKE ALL ON hoa_finance_ledger.setup_requests,hoa_finance_ledger.setup_audit FROM PUBLIC;`);
}
export async function verifyPropertyFinanceSetupSchema(db:Pick<PoolClient,'query'>){
 const r=await db.query<{ok:boolean}>(`SELECT to_regclass('hoa_finance_ledger.setup_requests') IS NOT NULL AND to_regclass('hoa_finance_ledger.setup_audit') IS NOT NULL AS ok`);
 if(!r.rows[0]?.ok)throw Error('Finance setup schema unavailable');
}
export function propertyFinanceSetup(pool:Pick<Pool,'connect'>){
 async function eligible(db:PoolClient,tenant:string,id?:string){
  return (await db.query<Membership>(`SELECT m.user_id id,m.id::text membership,COALESCE(NULLIF(u.name,''),m.user_id) name
   FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE m.tenant_id=$1 AND m.role IN ('owner','admin') AND ($2::varchar IS NULL OR m.user_id=$2)
   AND EXISTS(SELECT 1 FROM tenant_user_module_access g JOIN modules mod ON mod.id=g.module_id AND mod.slug=$3 AND mod.archived_at IS NULL
    WHERE g.tenant_id=m.tenant_id AND g.user_id=m.user_id AND g.access_level IN ('user','manager','module_admin'))
   AND NOT EXISTS(SELECT 1 FROM hoa_case_portal_principals p WHERE p.tenant_id=m.tenant_id AND p.user_id=m.user_id)
   ORDER BY m.user_id LIMIT 101 FOR SHARE OF m,u`,[tenant,id??null,slug])).rows;
 }
 async function tx<T>(actor:PropertyActor,work:(db:PoolClient)=>Promise<T>){const db=await pool.connect();try{await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-finance-ledger:'+actor.tenantId]);
  if(!actor.manager||await isPropertyPortalOnly(db,actor.tenantId,actor.userId)||(await eligible(db,actor.tenantId,actor.userId)).length!==1)throw deny();
  const result=await work(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 async function exact(db:PoolClient,a:PropertyActor,fund:Fund,id:string){const row=(await db.query<SetupRow>(`SELECT ${fields} FROM hoa_finance_ledger.setup_requests WHERE tenant_id=$1 AND fund=$2 AND id=$3 FOR UPDATE`,[a.tenantId,fund,id])).rows[0];if(!row)throw absent();return row;}
 async function pins(db:PoolClient,tenant:string,ids:string[]){const p:string[]=[];for(const id of ids){const found=await eligible(db,tenant,id);if(found.length!==1)throw deny();p.push(found[0].membership);}return p;}
 function checked(a:PropertyActor,fund:Fund,b:Draft){const chart=b.chart;if(chart.openingSourceDigest!=='0'.repeat(64)||chart.openingLots.length||chart.openingBills.length||chart.accounts.some(c=>c.openingCents!==0))throw bad();
  if(!applyFinanceEvent({tenantId:a.tenantId,fund,period:'2000-01'},null,{id:b.requestId,actor:a.userId,role:'preparer',command:{type:'open',chart},source:null}))throw bad();
  if(b.reviewerId===a.userId||b.preparerId===b.bookkeeperId)throw bad();}
 async function audit(db:PoolClient,a:PropertyActor,fund:Fund,r:SetupRow,key:string,kind:string,reason:string){const digest=financeDigest([r.digest,kind,reason,a.userId]);const old=(await db.query<{actor_id:string;request_id:string;kind:string;digest:string}>(`SELECT actor_id,request_id,kind,digest FROM hoa_finance_ledger.setup_audit WHERE tenant_id=$1 AND fund=$2 AND id=$3`,[a.tenantId,fund,key])).rows[0];
  if(old){if(old.actor_id!==a.userId||old.request_id!==r.id||old.kind!==kind||old.digest!==digest)throw bad();return false;}
  await db.query(`INSERT INTO hoa_finance_ledger.setup_audit(tenant_id,fund,id,actor_id,request_id,kind,digest,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[a.tenantId,fund,key,a.userId,r.id,kind,digest,reason]);return true;}
 return {
  async overview(a:PropertyActor){return tx(a,async db=>{const candidates=await eligible(db,a.tenantId);if(candidates.length>100)throw bad();
   const rows=(await db.query<SetupRow&{fund:Fund}>(`SELECT fund,${fields} FROM hoa_finance_ledger.setup_requests WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 20`,[a.tenantId])).rows;
   const scopes=(await db.query(`SELECT fund,enabled,policy_ref,policy_digest,chart_digest,chart_version FROM hoa_finance_ledger.approved_scope WHERE tenant_id=$1`,[a.tenantId])).rows;
   const grants=(await db.query(`SELECT fund,user_id,role,active FROM hoa_finance_ledger.grants WHERE tenant_id=$1 ORDER BY fund,user_id LIMIT 100`,[a.tenantId])).rows;
   return {actorId:a.userId,candidates:candidates.map(({id,name})=>({id,name})),requests:rows.map(r=>({...view(r),fund:r.fund})),scopes,grants,activationAvailable:process.env.OPERATOROS_HOA_FINANCE_LEDGER_ENABLED==='1'&&process.env.OPERATOROS_HOA_FINANCE_ACTIVATION_ENABLED==='1'};});},
  async prepare(a:PropertyActor,fund:Fund,b:Draft){return tx(a,async db=>{checked(a,fund,b);const memberships=await pins(db,a.tenantId,[a.userId,b.reviewerId,b.preparerId,b.bookkeeperId]),digest=scopeDigest(a.tenantId,fund,a.userId,b,memberships);
   const old=(await db.query<SetupRow>(`SELECT ${fields} FROM hoa_finance_ledger.setup_requests WHERE tenant_id=$1 AND fund=$2 AND id=$3`,[a.tenantId,fund,b.requestId])).rows[0];if(old){if(old.author_id!==a.userId||old.digest!==digest)throw bad();return view(old);}
   if((await db.query(`SELECT 1 FROM hoa_finance_ledger.setup_requests WHERE tenant_id=$1 AND fund=$2 AND status IN ('draft','approved')`,[a.tenantId,fund])).rows.length)throw bad();
   const r=(await db.query<SetupRow>(`INSERT INTO hoa_finance_ledger.setup_requests(tenant_id,fund,id,author_id,reviewer_id,preparer_id,bookkeeper_id,memberships,chart,digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING ${fields}`,[a.tenantId,fund,b.requestId,a.userId,b.reviewerId,b.preparerId,b.bookkeeperId,memberships,JSON.stringify(b.chart),digest])).rows[0];return view(r);});},
  async transition(a:PropertyActor,fund:Fund,id:string,expected:string,key:string,action:'approve'|'enable'|'disable'|'revoke'|'withdraw',reason:string,userId?:string){return tx(a,async db=>{
   const r=await exact(db,a,fund,id);if(r.digest!==expected)throw bad();
   // Recover the same action only; ensure no earlier repeat mutates the current scope.
   if(!await audit(db,a,fund,r,key,action,reason+(userId?' '+userId:'')))return view(r);
   if(action==='approve'||action==='enable'){
    if(action==='approve'&&(r.status!=='draft'||a.userId!==r.reviewer_id)||action==='enable'&&(r.status!=='approved'||a.userId!==r.author_id))throw deny();
    const current=await pins(db,a.tenantId,[r.author_id,r.reviewer_id,r.preparer_id,r.bookkeeper_id]);if(financeDigest(current)!==financeDigest(r.memberships))throw bad();
    const parsed=financeSetupDraft.parse({requestId:r.id,reviewerId:r.reviewer_id,preparerId:r.preparer_id,bookkeeperId:r.bookkeeper_id,chart:r.chart,confirmed:true});
    checked({...a,userId:r.author_id},fund,parsed);if(scopeDigest(a.tenantId,fund,r.author_id,parsed,current)!==r.digest)throw bad();
    const c=r.chart,d=propertyFinanceChartDigest(c);
    if(action==='enable'){
     if(process.env.OPERATOROS_HOA_FINANCE_LEDGER_ENABLED!=='1'||process.env.OPERATOROS_HOA_FINANCE_ACTIVATION_ENABLED!=='1')throw deny();
     const old=(await db.query<{enabled:boolean;policy_ref:string;policy_digest:string;chart_digest:string;chart_version:number}>(`SELECT * FROM hoa_finance_ledger.approved_scope WHERE tenant_id=$1 AND fund=$2 FOR UPDATE`,[a.tenantId,fund])).rows[0];
     if(old?.enabled)throw bad();
     const history=(await db.query(`SELECT 1 FROM hoa_finance_ledger.events WHERE tenant_id=$1 AND fund=$2 LIMIT 1`,[a.tenantId,fund])).rows.length>0;
     if(history&&(!old||old.policy_ref!==c.policyRef||old.policy_digest!==c.policyDigest||old.chart_digest!==d||old.chart_version!==c.chartVersion))throw bad();
     await db.query(`INSERT INTO hoa_finance_ledger.approved_scope(tenant_id,fund,policy_ref,policy_digest,chart_digest,chart_version,enabled) VALUES($1,$2,$3,$4,$5,$6,true)
      ON CONFLICT(tenant_id,fund) DO UPDATE SET policy_ref=EXCLUDED.policy_ref,policy_digest=EXCLUDED.policy_digest,chart_digest=EXCLUDED.chart_digest,chart_version=EXCLUDED.chart_version,enabled=true`,[a.tenantId,fund,c.policyRef,c.policyDigest,d,c.chartVersion]);
     await db.query('UPDATE hoa_finance_ledger.grants SET active=false WHERE tenant_id=$1 AND fund=$2 AND active',[a.tenantId,fund]);
     for(const [user,member,role] of [[r.preparer_id,current[2],'preparer'],[r.bookkeeper_id,current[3],'reviewer']]){
      const g=await db.query(`INSERT INTO hoa_finance_ledger.grants(tenant_id,fund,user_id,membership_id,role,active) VALUES($1,$2,$3,$4,$5,true)
       ON CONFLICT(tenant_id,fund,user_id) DO UPDATE SET active=true WHERE hoa_finance_ledger.grants.membership_id=EXCLUDED.membership_id AND hoa_finance_ledger.grants.role=EXCLUDED.role RETURNING actor_ref`,[a.tenantId,fund,user,member,role]);
      if(g.rows.length!==1)throw bad();
     }
    }
    await db.query(`UPDATE hoa_finance_ledger.setup_requests SET status=$4,${action==='approve'?'reviewed_at':'enabled_at'}=now() WHERE tenant_id=$1 AND fund=$2 AND id=$3`,[a.tenantId,fund,id,action==='approve'?'approved':'enabled']);
   }else if(action==='withdraw'){
    if(!['draft','approved'].includes(r.status)||a.userId!==r.author_id&&a.userId!==r.reviewer_id)throw deny();
    await db.query(`UPDATE hoa_finance_ledger.setup_requests SET status='withdrawn' WHERE tenant_id=$1 AND fund=$2 AND id=$3`,[a.tenantId,fund,id]);
   }else {
    if(r.status!=='enabled'||a.userId!==r.author_id&&a.userId!==r.reviewer_id)throw deny();
    const newer=await db.query(`SELECT 1 FROM hoa_finance_ledger.setup_requests WHERE tenant_id=$1 AND fund=$2 AND status='enabled' AND enabled_at>$3 LIMIT 1`,[a.tenantId,fund,r.enabled_at]);if(newer.rows.length)throw bad();
    if(action==='disable'){await db.query('UPDATE hoa_finance_ledger.approved_scope SET enabled=false WHERE tenant_id=$1 AND fund=$2',[a.tenantId,fund]);await db.query('UPDATE hoa_finance_ledger.grants SET active=false WHERE tenant_id=$1 AND fund=$2 AND active',[a.tenantId,fund]);}
    else {if(!userId||![r.preparer_id,r.bookkeeper_id].includes(userId))throw bad();await db.query('UPDATE hoa_finance_ledger.grants SET active=false WHERE tenant_id=$1 AND fund=$2 AND user_id=$3',[a.tenantId,fund,userId]);}
   }
   return view(await exact(db,a,fund,id));});}
 };
}
